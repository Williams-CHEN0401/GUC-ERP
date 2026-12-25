begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 品項照片：每個品項可放多張（外箱、型號標籤、實物），其中一張為主要照片，供倉儲配置、貨品主檔、取貨與進貨辨識實物。
-- 原圖存放在私有 Storage（inventory-item-photos），清單用的縮圖存在資料庫，才能一次讀取多張。
-- 品項仍以既有 inventory_items 為唯一主檔；本 migration 只新增資料表、函式與私有儲存桶，不修改既有物件。
do $guard$ begin
 if to_regprocedure('public.inventory_storage_read_allowed_v1(uuid)') is null
  or to_regprocedure('public.website_access_v1(uuid,text,text)') is null
  or to_regprocedure('public.has_app_permission_v1(uuid,text,text)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
  or to_regprocedure('public.increment_row_version()') is null
  or to_regprocedure('public.set_updated_at()') is null
  or to_regclass('public.inventory_items') is null
  or to_regclass('public.app_users') is null
  or to_regclass('storage.buckets') is null
 then raise exception 'Unexpected baseline: inventory item photo dependencies missing'; end if;
 if to_regclass('public.inventory_item_photos') is not null then raise exception 'Inventory item photos already installed'; end if;
 if exists (select 1 from storage.buckets where id = 'inventory-item-photos') then raise exception 'Storage bucket inventory-item-photos already exists'; end if;
end $guard$;

create table public.inventory_item_photos (
 id uuid primary key default gen_random_uuid(),
 inventory_item_id uuid not null references public.inventory_items(id) on delete cascade,
 kind text not null default 'box' check (kind in ('box','label','product','other')),
 caption text not null default '' check (char_length(caption) <= 100),
 is_primary boolean not null default false,
 storage_path text not null unique,
 mime_type text not null default 'image/jpeg' check (mime_type = 'image/jpeg'),
 file_size integer not null check (file_size between 1 and 1000000),
 width_px integer not null check (width_px between 1 and 4096),
 height_px integer not null check (height_px between 1 and 4096),
 sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web'),
 constraint inventory_item_photos_path_check check (storage_path = inventory_item_id::text || '/' || id::text || '.jpg'),
 -- 同一品項重複上傳同一張照片（例如網路逾時後重試）只保留一張。
 constraint inventory_item_photos_item_sha_key unique (inventory_item_id, sha256)
);
create unique index inventory_item_photos_primary_uidx on public.inventory_item_photos(inventory_item_id) where is_primary;
create index inventory_item_photos_created_by_idx on public.inventory_item_photos(created_by_user_id);
create index inventory_item_photos_updated_by_idx on public.inventory_item_photos(updated_by_user_id);

-- 縮圖（JPEG，最多 40 KB）：與照片一對一，不記入稽核（避免日誌存放圖片內容）。
create table public.inventory_item_photo_thumbs (
 photo_id uuid primary key references public.inventory_item_photos(id) on delete cascade,
 data bytea not null check (octet_length(data) between 1 and 40000)
);

create trigger inventory_item_photos_increment_row_version before update on public.inventory_item_photos
 for each row execute function public.increment_row_version();
create trigger inventory_item_photos_set_updated_at before update on public.inventory_item_photos
 for each row execute function public.set_updated_at();
create trigger inventory_item_photos_form_audit after insert or update or delete on public.inventory_item_photos
 for each row execute function audit_internal.capture_form('id');

alter table public.inventory_item_photos enable row level security;
alter table public.inventory_item_photo_thumbs enable row level security;
revoke all on public.inventory_item_photos, public.inventory_item_photo_thumbs from public, anon, authenticated;
grant select, insert, update, delete on public.inventory_item_photos, public.inventory_item_photo_thumbs to service_role;

-- 私有儲存桶：沒有任何 storage.objects 政策，只有後端服務可以讀寫。
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('inventory-item-photos', 'inventory-item-photos', false, 1000000, array['image/jpeg']);

-- 寫入權限：沿用既有網站登入與 inventory 模組的新增／修改／刪除權限。
create function public.inventory_item_photo_actor_v1(p_actor uuid, p_action text) returns text
language plpgsql security invoker set search_path='' as $$
declare v_actor text;
begin
 if p_action not in ('CREATE','UPDATE','DELETE')
  or not public.website_access_v1(p_actor,'erp','LOGIN')
  or not public.has_app_permission_v1(p_actor,'inventory','VIEW')
  or not public.has_app_permission_v1(p_actor,'inventory',p_action) then
  raise exception '沒有品項照片%權限。', case p_action when 'CREATE' then '新增' when 'UPDATE' then '修改' else '刪除' end;
 end if;
 select username into v_actor from public.app_users where id = p_actor and is_active;
 if v_actor is null then raise exception '無法確認操作帳號。'; end if;
 perform pg_catalog.set_config('app.actor', v_actor, true);
 return v_actor;
end $$;

-- 讀取：查看權限與倉儲配置相同（庫存、進貨或取貨任一）。
--  不帶條件：每個品項的主要照片與張數；photo_ids：縮圖內容（最多 60 張）；
--  inventory_item_id：該品項全部照片；photo_id：單張原圖的儲存路徑（只供 Gateway 讀取檔案，不回傳前端）。
create function public.inventory_item_photos_read_v1(p_actor uuid, p_filters jsonb default '{}') returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
 v_filters jsonb := coalesce(p_filters,'{}'); v_item uuid := nullif(v_filters->>'inventory_item_id','')::uuid;
 v_photo uuid := nullif(v_filters->>'photo_id','')::uuid; v_ids uuid[]; v_row jsonb;
begin
 if not public.inventory_storage_read_allowed_v1(p_actor) then raise exception '沒有品項照片查看權限。'; end if;
 if v_filters ? 'photo_ids' then
  if jsonb_typeof(v_filters->'photo_ids') is distinct from 'array' or jsonb_array_length(v_filters->'photo_ids') > 60 then raise exception '每次最多讀取 60 張縮圖。'; end if;
  select coalesce(array_agg(value::uuid),'{}') into v_ids from jsonb_array_elements_text(v_filters->'photo_ids');
  return jsonb_build_object('thumbs', coalesce((select jsonb_agg(jsonb_build_object('id',t.photo_id,'data',replace(encode(t.data,'base64'),E'\n','')))
   from public.inventory_item_photo_thumbs t where t.photo_id = any(v_ids)),'[]'));
 end if;
 if v_photo is not null then
  select jsonb_build_object('id',p.id,'storage_path',p.storage_path,'mime_type',p.mime_type) into v_row from public.inventory_item_photos p where p.id = v_photo;
  if v_row is null then raise exception '找不到照片，可能已被刪除，請重新載入。'; end if;
  return jsonb_build_object('photo', v_row);
 end if;
 if v_item is not null then
  return jsonb_build_object('inventory_item_id', v_item, 'photos', coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'kind',p.kind,'caption',p.caption,
    'is_primary',p.is_primary,'width_px',p.width_px,'height_px',p.height_px,'file_size',p.file_size,'row_version',p.row_version,
    'created_at',p.created_at,'created_by_name',u.display_name) order by p.is_primary desc, p.created_at, p.id)
   from public.inventory_item_photos p left join public.app_users u on u.id = p.created_by_user_id where p.inventory_item_id = v_item),'[]'));
 end if;
 return jsonb_build_object('summary', coalesce((select jsonb_agg(jsonb_build_object('inventory_item_id',s.inventory_item_id,'photo_id',s.photo_id,'count',s.n) order by s.inventory_item_id)
  from (select p.inventory_item_id, (array_agg(p.id order by p.is_primary desc, p.created_at, p.id))[1] as photo_id, count(*) as n
   from public.inventory_item_photos p group by p.inventory_item_id) s),'[]'));
end $$;

-- 新增：檔案已由 Gateway 檢查並上傳到 Storage；第一張自動設為主要照片。每個品項最多 8 張。
create function public.add_inventory_item_photo_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_item uuid := nullif(p_payload->>'inventory_item_id','')::uuid;
 v_kind text := coalesce(nullif(p_payload->>'kind',''),'box'); v_caption text := btrim(coalesce(p_payload->>'caption',''));
 v_sha text := p_payload->>'sha256'; v_count integer; v_primary boolean; v_row public.inventory_item_photos;
begin
 perform public.inventory_item_photo_actor_v1(p_actor,'CREATE');
 if v_id is null or v_item is null then raise exception '照片資料不完整，請重新上傳。'; end if;
 if v_kind not in ('box','label','product','other') then raise exception '照片內容種類不正確。'; end if;
 if char_length(v_caption) > 100 then raise exception '照片說明最多 100 字。'; end if;
 -- 鎖定品項，避免同時上傳時超過張數或出現兩張主要照片（不影響同時進行的進貨與取貨）。
 perform 1 from public.inventory_items where id = v_item for no key update;
 if not found then raise exception '找不到品項，請重新載入。'; end if;
 if exists (select 1 from public.inventory_item_photos where inventory_item_id = v_item and sha256 = v_sha) then raise exception '這張照片已經上傳過。'; end if;
 select count(*), coalesce(bool_or(is_primary),false) into v_count, v_primary from public.inventory_item_photos where inventory_item_id = v_item;
 if v_count >= 8 then raise exception '每個品項最多 8 張照片，請先刪除不需要的照片。'; end if;
 insert into public.inventory_item_photos(id,inventory_item_id,kind,caption,is_primary,storage_path,file_size,width_px,height_px,sha256,created_by_user_id,updated_by_user_id)
 values (v_id, v_item, v_kind, v_caption, not v_primary, v_item::text || '/' || v_id::text || '.jpg', (p_payload->>'file_size')::integer,
  (p_payload->>'width_px')::integer, (p_payload->>'height_px')::integer, v_sha, p_actor, p_actor) returning * into v_row;
 insert into public.inventory_item_photo_thumbs(photo_id,data) values (v_id, decode(p_payload->>'thumb','base64'));
 return jsonb_build_object('id',v_row.id,'inventory_item_id',v_item,'is_primary',v_row.is_primary,'row_version',v_row.row_version,'count',v_count+1);
end $$;

-- 修改照片內容種類、說明，或設為主要照片（原本的主要照片自動取消）。
create function public.update_inventory_item_photo_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_old public.inventory_item_photos; v_row public.inventory_item_photos;
 v_kind text; v_caption text; v_item uuid;
begin
 perform public.inventory_item_photo_actor_v1(p_actor,'UPDATE');
 -- 與新增、刪除相同的鎖定順序：先品項、再照片。
 select inventory_item_id into v_item from public.inventory_item_photos where id = v_id;
 perform 1 from public.inventory_items where id = v_item for no key update;
 select * into v_old from public.inventory_item_photos where id = v_id for update;
 if v_old.id is null or v_old.row_version is distinct from nullif(p_payload->>'row_version','')::integer then
  raise exception '此照片已被其他使用者更新或刪除，請重新載入。';
 end if;
 v_kind := case when p_payload ? 'kind' then p_payload->>'kind' else v_old.kind end;
 v_caption := case when p_payload ? 'caption' then btrim(coalesce(p_payload->>'caption','')) else v_old.caption end;
 if v_kind is null or v_kind not in ('box','label','product','other') then raise exception '照片內容種類不正確。'; end if;
 if char_length(v_caption) > 100 then raise exception '照片說明最多 100 字。'; end if;
 if coalesce((p_payload->>'is_primary')::boolean,false) and not v_old.is_primary then
  update public.inventory_item_photos set is_primary = false, updated_by_user_id = p_actor where inventory_item_id = v_old.inventory_item_id and is_primary;
 end if;
 update public.inventory_item_photos set kind = v_kind, caption = v_caption,
  is_primary = v_old.is_primary or coalesce((p_payload->>'is_primary')::boolean,false), updated_by_user_id = p_actor
 where id = v_id returning * into v_row;
 return jsonb_build_object('id',v_row.id,'inventory_item_id',v_row.inventory_item_id,'is_primary',v_row.is_primary,'row_version',v_row.row_version);
end $$;

-- 刪除照片：刪掉主要照片時，最早上傳的另一張自動成為主要照片。回傳儲存路徑供 Gateway 移除檔案。
create function public.delete_inventory_item_photo_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.inventory_item_photos; v_item uuid; v_next uuid;
begin
 perform public.inventory_item_photo_actor_v1(p_actor,'DELETE');
 select inventory_item_id into v_item from public.inventory_item_photos where id = p_id;
 perform 1 from public.inventory_items where id = v_item for no key update;
 select * into v_old from public.inventory_item_photos where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此照片已被其他使用者更新或刪除，請重新載入。';
 end if;
 delete from public.inventory_item_photos where id = p_id;
 if v_old.is_primary then
  select id into v_next from public.inventory_item_photos where inventory_item_id = v_item order by created_at, id limit 1;
  if v_next is not null then update public.inventory_item_photos set is_primary = true, updated_by_user_id = p_actor where id = v_next; end if;
 end if;
 return jsonb_build_object('deleted',1,'inventory_item_id',v_item,'storage_path',v_old.storage_path,'primary_id',v_next);
end $$;

revoke all on function public.inventory_item_photo_actor_v1(uuid,text), public.inventory_item_photos_read_v1(uuid,jsonb),
 public.add_inventory_item_photo_v1(uuid,jsonb), public.update_inventory_item_photo_v1(uuid,jsonb),
 public.delete_inventory_item_photo_v1(uuid,uuid,integer) from public, anon, authenticated;
grant execute on function public.inventory_item_photo_actor_v1(uuid,text), public.inventory_item_photos_read_v1(uuid,jsonb),
 public.add_inventory_item_photo_v1(uuid,jsonb), public.update_inventory_item_photo_v1(uuid,jsonb),
 public.delete_inventory_item_photo_v1(uuid,uuid,integer) to service_role;

comment on table public.inventory_item_photos is '品項照片（外箱、型號標籤、實物）；原圖在私有 Storage inventory-item-photos。';
comment on table public.inventory_item_photo_thumbs is '品項照片縮圖（JPEG），供清單一次讀取多張。';

notify pgrst,'reload schema';
commit;
