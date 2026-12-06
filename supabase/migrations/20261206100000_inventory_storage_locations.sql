begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 倉儲配置第一階段：只記品項放在哪一層（倉庫 → 排 → 組 → 層），不記各層數量。
-- 品項與種類沿用 inventory_items／product_categories；總庫存仍由既有帳計算。
-- 不修改既有資料表、庫存帳或任何既有函式；權限沿用 inventory 模組，稽核沿用 audit_internal.capture_form。
do $guard$ begin
 if to_regprocedure('public.has_app_permission_v1(uuid,text,text)') is null
  or to_regprocedure('public.website_access_v1(uuid,text,text)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
  or to_regprocedure('public.increment_row_version()') is null
  or to_regprocedure('public.set_updated_at()') is null
  or to_regclass('public.inventory_items') is null
  or to_regclass('public.product_categories') is null
  or to_regclass('public.app_users') is null
 then raise exception 'Unexpected baseline: inventory storage dependencies missing'; end if;
 if to_regclass('public.inventory_storage_locations') is not null then raise exception 'Inventory storage locations already installed'; end if;
end $guard$;

-- 位置階層：一張自我參照表，以 kind 區分倉庫／排／組／層。名稱可留空（畫面以代碼組成）。
create table public.inventory_storage_locations (
 id uuid primary key default gen_random_uuid(),
 parent_id uuid references public.inventory_storage_locations(id),
 kind text not null check (kind in ('warehouse','row','bay','tier')),
 code text not null check (code ~ '^[A-Z0-9]{1,10}$'),
 name text check (name is null or char_length(name) between 1 and 80),
 sort_order integer not null default 0 check (sort_order between 0 and 100000),
 is_active boolean not null default true,
 note text not null default '' check (char_length(note) <= 500),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web'),
 constraint inventory_storage_locations_root_check check ((kind = 'warehouse') = (parent_id is null))
);
create unique index inventory_storage_locations_code_uidx
 on public.inventory_storage_locations (coalesce(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), code);
create index inventory_storage_locations_parent_idx on public.inventory_storage_locations(parent_id);
create index inventory_storage_locations_created_by_idx on public.inventory_storage_locations(created_by_user_id);
create index inventory_storage_locations_updated_by_idx on public.inventory_storage_locations(updated_by_user_id);

-- 層的規劃種類（一層可規劃多個種類；沒有規劃的層不限種類）。
create table public.inventory_storage_location_categories (
 location_id uuid not null references public.inventory_storage_locations(id) on delete cascade,
 category_id uuid not null references public.product_categories(id) on delete cascade,
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 primary key (location_id, category_id)
);
create index inventory_storage_location_categories_category_idx on public.inventory_storage_location_categories(category_id);
create index inventory_storage_location_categories_created_by_idx on public.inventory_storage_location_categories(created_by_user_id);

-- 品項上架（指定）：一個品項可放多個層，同層同品項一筆，主要位置最多一個。
-- 品項刪除（既有 delete_inventory_item 只刪沒有歷程的品項）時連帶移除，並由稽核觸發器記錄。
create table public.inventory_storage_assignments (
 id uuid primary key default gen_random_uuid(),
 location_id uuid not null references public.inventory_storage_locations(id),
 inventory_item_id uuid not null references public.inventory_items(id) on delete cascade,
 is_primary boolean not null default false,
 note text not null default '' check (char_length(note) <= 200),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web'),
 constraint inventory_storage_assignments_location_item_key unique (location_id, inventory_item_id)
);
create unique index inventory_storage_assignments_primary_uidx on public.inventory_storage_assignments(inventory_item_id) where is_primary;
create index inventory_storage_assignments_item_idx on public.inventory_storage_assignments(inventory_item_id);
create index inventory_storage_assignments_created_by_idx on public.inventory_storage_assignments(created_by_user_id);
create index inventory_storage_assignments_updated_by_idx on public.inventory_storage_assignments(updated_by_user_id);

-- 路徑代碼（1F-A-2-3）與「祖先全部啟用」以遞迴查詢計算，不另存會隨改名失效的欄位。
create function public.inventory_storage_paths_v1()
returns table(id uuid, path_code text, effective_active boolean, depth integer)
language sql stable security invoker set search_path='' as $$
 with recursive tree as (
  select l.id, l.code as path_code, l.is_active as effective_active, 1 as depth
  from public.inventory_storage_locations l where l.parent_id is null
  union all
  select c.id, tree.path_code||'-'||c.code, tree.effective_active and c.is_active, tree.depth+1
  from public.inventory_storage_locations c join tree on c.parent_id = tree.id
 )
 select tree.id, tree.path_code, tree.effective_active, tree.depth from tree;
$$;
create function public.inventory_storage_path_code_v1(p_id uuid)
returns text language sql stable security invoker set search_path='' as $$
 with recursive up as (
  select l.id, l.parent_id, l.code, 0 as lvl from public.inventory_storage_locations l where l.id = p_id
  union all
  select p.id, p.parent_id, p.code, up.lvl+1 from public.inventory_storage_locations p join up on p.id = up.parent_id
 )
 select string_agg(up.code, '-' order by up.lvl desc) from up;
$$;
create function public.inventory_storage_active_v1(p_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 with recursive up as (
  select l.id, l.parent_id, l.is_active from public.inventory_storage_locations l where l.id = p_id
  union all
  select p.id, p.parent_id, p.is_active from public.inventory_storage_locations p join up on p.id = up.parent_id
 )
 select coalesce(bool_and(up.is_active), false) from up;
$$;

create function public.guard_inventory_storage_location_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
declare v_parent_kind text;
begin
 new.code := upper(btrim(coalesce(new.code,'')));
 new.name := nullif(btrim(coalesce(new.name,'')),'');
 new.note := btrim(coalesce(new.note,''));
 if tg_op = 'UPDATE' and (new.kind is distinct from old.kind or new.parent_id is distinct from old.parent_id) then
  raise exception '位置的層級與上層不可變更。';
 end if;
 if new.parent_id is not null then
  select kind into v_parent_kind from public.inventory_storage_locations where id = new.parent_id;
  if v_parent_kind is distinct from (case new.kind when 'row' then 'warehouse' when 'bay' then 'row' when 'tier' then 'bay' end) then
   raise exception '位置層級不正確：排要放在倉庫下、組要放在排下、層要放在組下。';
  end if;
 end if;
 return new;
end $$;
create trigger a_inventory_storage_location_guard before insert or update on public.inventory_storage_locations
 for each row execute function public.guard_inventory_storage_location_v1();

create function public.guard_inventory_storage_category_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if not exists (select 1 from public.inventory_storage_locations where id = new.location_id and kind = 'tier') then
  raise exception '種類規劃只能設定在「層」。';
 end if;
 return new;
end $$;
create trigger a_inventory_storage_category_guard before insert or update on public.inventory_storage_location_categories
 for each row execute function public.guard_inventory_storage_category_v1();

create function public.guard_inventory_storage_assignment_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 new.note := btrim(coalesce(new.note,''));
 if tg_op = 'UPDATE' and new.inventory_item_id is distinct from old.inventory_item_id then
  raise exception '上架紀錄的品項不可變更。';
 end if;
 if tg_op = 'INSERT' or new.location_id is distinct from old.location_id then
  if not exists (select 1 from public.inventory_storage_locations where id = new.location_id and kind = 'tier') then
   raise exception '品項只能指定到「層」。';
  end if;
  if not public.inventory_storage_active_v1(new.location_id) then raise exception '此位置已停用，不能放入品項。'; end if;
 end if;
 if tg_op = 'INSERT' and not exists (select 1 from public.inventory_items where id = new.inventory_item_id and inventory_status = 'active') then
  raise exception '已停用或不存在的品項不能上架。';
 end if;
 return new;
end $$;
create trigger a_inventory_storage_assignment_guard before insert or update on public.inventory_storage_assignments
 for each row execute function public.guard_inventory_storage_assignment_v1();

create trigger inventory_storage_locations_increment_row_version before update on public.inventory_storage_locations
 for each row execute function public.increment_row_version();
create trigger inventory_storage_locations_set_updated_at before update on public.inventory_storage_locations
 for each row execute function public.set_updated_at();
create trigger inventory_storage_assignments_increment_row_version before update on public.inventory_storage_assignments
 for each row execute function public.increment_row_version();
create trigger inventory_storage_assignments_set_updated_at before update on public.inventory_storage_assignments
 for each row execute function public.set_updated_at();
create trigger inventory_storage_locations_form_audit after insert or update or delete on public.inventory_storage_locations
 for each row execute function audit_internal.capture_form('id');
create trigger inventory_storage_location_categories_form_audit after insert or update or delete on public.inventory_storage_location_categories
 for each row execute function audit_internal.capture_form('location_id,category_id');
create trigger inventory_storage_assignments_form_audit after insert or update or delete on public.inventory_storage_assignments
 for each row execute function audit_internal.capture_form('id');

alter table public.inventory_storage_locations enable row level security;
alter table public.inventory_storage_location_categories enable row level security;
alter table public.inventory_storage_assignments enable row level security;
revoke all on public.inventory_storage_locations, public.inventory_storage_location_categories, public.inventory_storage_assignments from public, anon, authenticated;
grant select, insert, update, delete on public.inventory_storage_locations, public.inventory_storage_location_categories, public.inventory_storage_assignments to service_role;

-- 查看：與品名對照相同，ERP 登入權限加上庫存、進貨或取貨任一查看權限（取貨、進貨人員唯讀）。
create function public.inventory_storage_read_allowed_v1(p_actor uuid) returns boolean
language sql stable security invoker set search_path='' as $$
 select public.website_access_v1(p_actor,'erp','LOGIN') and (
  public.has_app_permission_v1(p_actor,'inventory','VIEW')
  or public.has_app_permission_v1(p_actor,'purchases','VIEW')
  or public.has_app_permission_v1(p_actor,'pickups','VIEW'));
$$;

-- 寫入：沿用 inventory 模組的新增／修改／刪除，並記錄操作者供稽核。
create function public.inventory_storage_actor_v1(p_actor uuid, p_action text) returns text
language plpgsql security invoker set search_path='' as $$
declare v_actor text;
begin
 if p_action not in ('CREATE','UPDATE','DELETE')
  or not public.website_access_v1(p_actor,'erp','LOGIN')
  or not public.has_app_permission_v1(p_actor,'inventory','VIEW')
  or not public.has_app_permission_v1(p_actor,'inventory',p_action) then
  raise exception '沒有倉儲配置%權限。', case p_action when 'CREATE' then '新增' when 'UPDATE' then '修改' else '刪除' end;
 end if;
 select username into v_actor from public.app_users where id = p_actor and is_active;
 if v_actor is null then raise exception '無法確認操作帳號。'; end if;
 perform pg_catalog.set_config('app.actor', v_actor, true);
 return v_actor;
end $$;

create function public.inventory_storage_read_v1(p_actor uuid, p_filters jsonb default '{}') returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare v_history uuid := nullif(coalesce(p_filters,'{}')->>'history_id','')::uuid; v_rows jsonb; v_manage boolean;
begin
 if not public.inventory_storage_read_allowed_v1(p_actor) then raise exception '沒有倉儲配置查看權限。'; end if;
 v_manage := public.has_app_permission_v1(p_actor,'inventory','VIEW');
 if v_history is not null then
  if not v_manage then raise exception '沒有倉儲配置歷程查看權限。'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('entity_type',a.entity_type,'action',a.action,'before_data',a.before_data,'after_data',a.after_data,
   'actor',coalesce(u.display_name,a.actor),'created_at',a.created_at) order by a.created_at desc, a.id desc),'[]') into v_rows
  from (
   select * from public.audit_logs l
   where l.event_kind = 'change'
    and l.entity_type in ('inventory_storage_locations','inventory_storage_assignments','inventory_storage_location_categories')
    and (l.entity_id = v_history or l.after_data->>'location_id' = v_history::text or l.before_data->>'location_id' = v_history::text)
   order by l.created_at desc, l.id desc limit 50
  ) a left join public.app_users u on u.id = a.actor_user_id;
  return jsonb_build_object('history', v_rows);
 end if;
 return jsonb_build_object(
  'locations', coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'parent_id',l.parent_id,'kind',l.kind,'code',l.code,'name',l.name,
    'path_code',p.path_code,'sort_order',l.sort_order,'is_active',l.is_active,'effective_active',p.effective_active,'note',l.note,
    'row_version',l.row_version,'updated_at',l.updated_at) order by p.depth, l.sort_order, l.code, l.id)
   from public.inventory_storage_locations l join public.inventory_storage_paths_v1() p on p.id = l.id),'[]'),
  'categories', coalesce((select jsonb_agg(jsonb_build_object('location_id',c.location_id,'category_id',c.category_id) order by c.location_id, c.category_id)
   from public.inventory_storage_location_categories c),'[]'),
  'assignments', coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'location_id',a.location_id,'inventory_item_id',a.inventory_item_id,
    'is_primary',a.is_primary,'note',a.note,'row_version',a.row_version,'updated_at',a.updated_at,'updated_by_name',u.display_name)
    order by a.location_id, a.created_at, a.id)
   from public.inventory_storage_assignments a left join public.app_users u on u.id = a.updated_by_user_id),'[]'),
  'permissions', jsonb_build_object('manage', v_manage,
   'create', v_manage and public.has_app_permission_v1(p_actor,'inventory','CREATE'),
   'update', v_manage and public.has_app_permission_v1(p_actor,'inventory','UPDATE'),
   'delete', v_manage and public.has_app_permission_v1(p_actor,'inventory','DELETE')));
end $$;

-- 新增或修改單一位置（倉庫、排、組、層）。層級與上層建立後不可變更。
create function public.save_storage_location_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_kind text := p_payload->>'kind';
 v_old public.inventory_storage_locations; v_parent public.inventory_storage_locations; v_row public.inventory_storage_locations;
 v_code text; v_name text; v_note text; v_sort integer;
begin
 perform public.inventory_storage_actor_v1(p_actor, case when v_id is null then 'CREATE' else 'UPDATE' end);
 if v_id is not null then
  select * into v_old from public.inventory_storage_locations where id = v_id for update;
  if v_old.id is null or v_old.row_version is distinct from nullif(p_payload->>'row_version','')::integer then
   raise exception '此位置已被其他使用者更新或刪除，請重新載入。';
  end if;
  if (p_payload ? 'kind' and v_kind is distinct from v_old.kind)
   or (p_payload ? 'parent_id' and nullif(p_payload->>'parent_id','')::uuid is distinct from v_old.parent_id) then
   raise exception '位置的層級與上層不可變更。';
  end if;
 end if;
 v_code := case when v_id is not null and not p_payload ? 'code' then v_old.code else upper(btrim(coalesce(p_payload->>'code',''))) end;
 v_name := case when v_id is not null and not p_payload ? 'name' then v_old.name else nullif(btrim(coalesce(p_payload->>'name','')),'') end;
 v_note := case when v_id is not null and not p_payload ? 'note' then v_old.note else btrim(coalesce(p_payload->>'note','')) end;
 if v_code !~ '^[A-Z0-9]{1,10}$' then raise exception '位置代碼限 1–10 個英文字母或數字。'; end if;
 if char_length(coalesce(v_name,'')) > 80 or char_length(v_note) > 500 then raise exception '名稱最多 80 字，備註最多 500 字。'; end if;
 if nullif(p_payload->>'sort_order','') is not null then
  v_sort := (p_payload->>'sort_order')::integer;
  if v_sort not between 0 and 100000 then raise exception '排序須為 0–100000 的整數。'; end if;
 end if;
 if p_payload ? 'is_active' and jsonb_typeof(p_payload->'is_active') <> 'boolean' then raise exception '啟用狀態格式不正確。'; end if;
 if v_id is null then
  if v_kind is null or v_kind not in ('warehouse','row','bay','tier') then raise exception '請選擇位置層級。'; end if;
  if v_kind = 'warehouse' then
   if nullif(p_payload->>'parent_id','') is not null then raise exception '倉庫不可有上層位置。'; end if;
  else
   select * into v_parent from public.inventory_storage_locations where id = nullif(p_payload->>'parent_id','')::uuid for share;
   if v_parent.id is null then raise exception '找不到上層位置，請重新載入。'; end if;
   if not public.inventory_storage_active_v1(v_parent.id) then raise exception '上層位置已停用，不能新增。'; end if;
  end if;
  if v_sort is null then
   select coalesce(max(sort_order)+1,1) into v_sort from public.inventory_storage_locations where parent_id is not distinct from v_parent.id;
  end if;
  insert into public.inventory_storage_locations(parent_id,kind,code,name,sort_order,note,created_by_user_id,updated_by_user_id)
  values (v_parent.id, v_kind, v_code, v_name, least(v_sort,100000), v_note, p_actor, p_actor) returning * into v_row;
 else
  update public.inventory_storage_locations
  set code = v_code, name = v_name, note = v_note, sort_order = coalesce(v_sort, v_old.sort_order),
   is_active = coalesce((p_payload->>'is_active')::boolean, v_old.is_active), updated_by_user_id = p_actor
  where id = v_id returning * into v_row;
 end if;
 return to_jsonb(v_row) || jsonb_build_object('path_code', public.inventory_storage_path_code_v1(v_row.id));
exception when unique_violation then
 raise exception '同一層級已有代碼「%」，請改用其他代碼。', v_code;
end $$;

-- 快速建立：一次建立倉庫＋排×組×層；已存在的節點不覆蓋，只補建缺少的（可重複執行）。
create function public.generate_storage_layout_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_wh_code text := upper(btrim(coalesce(p_payload->>'warehouse_code','')));
 v_wh_name text := nullif(btrim(coalesce(p_payload->>'warehouse_name','')),'');
 v_rows text[]; v_bays integer; v_tiers integer; v_wh public.inventory_storage_locations;
 v_row public.inventory_storage_locations; v_bay public.inventory_storage_locations;
 v_i integer; v_b integer; v_t integer; c_wh integer := 0; c_row integer := 0; c_bay integer := 0; c_tier integer := 0;
begin
 perform public.inventory_storage_actor_v1(p_actor,'CREATE');
 if v_wh_code !~ '^[A-Z0-9]{1,10}$' then raise exception '倉庫代碼限 1–10 個英文字母或數字。'; end if;
 if char_length(coalesce(v_wh_name,'')) > 80 then raise exception '倉庫名稱最多 80 字。'; end if;
 if jsonb_typeof(p_payload->'row_codes') is distinct from 'array' then raise exception '請填寫排代碼。'; end if;
 select array_agg(upper(btrim(e.value)) order by e.ord) into v_rows from jsonb_array_elements_text(p_payload->'row_codes') with ordinality e(value, ord);
 if coalesce(array_length(v_rows,1),0) not between 1 and 26
  or exists (select 1 from unnest(v_rows) c where c !~ '^[A-Z0-9]{1,10}$')
  or (select count(distinct c) from unnest(v_rows) c) <> array_length(v_rows,1) then
  raise exception '排代碼須為 1–26 個不重複的英文字母或數字。';
 end if;
 if jsonb_typeof(p_payload->'bays_per_row') is distinct from 'number' or jsonb_typeof(p_payload->'tiers_per_bay') is distinct from 'number' then
  raise exception '每排組數須為 1–20，每組層數須為 1–10。';
 end if;
 v_bays := (p_payload->>'bays_per_row')::integer; v_tiers := (p_payload->>'tiers_per_bay')::integer;
 if v_bays not between 1 and 20 or v_tiers not between 1 and 10 then raise exception '每排組數須為 1–20，每組層數須為 1–10。'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('inventory-storage-layout', 0));
 select * into v_wh from public.inventory_storage_locations where parent_id is null and code = v_wh_code for update;
 if v_wh.id is null then
  insert into public.inventory_storage_locations(parent_id,kind,code,name,sort_order,created_by_user_id,updated_by_user_id)
  values (null,'warehouse',v_wh_code,coalesce(v_wh_name, v_wh_code||' 倉庫'),
   (select coalesce(max(sort_order)+1,1) from public.inventory_storage_locations where parent_id is null), p_actor, p_actor)
  returning * into v_wh;
  c_wh := 1;
 elsif not public.inventory_storage_active_v1(v_wh.id) then
  raise exception '倉庫「%」已停用，請先啟用後再建立。', v_wh_code;
 end if;
 for v_i in 1..array_length(v_rows,1) loop
  select * into v_row from public.inventory_storage_locations where parent_id = v_wh.id and code = v_rows[v_i];
  if v_row.id is null then
   insert into public.inventory_storage_locations(parent_id,kind,code,sort_order,created_by_user_id,updated_by_user_id)
   values (v_wh.id,'row',v_rows[v_i],v_i,p_actor,p_actor) returning * into v_row;
   c_row := c_row + 1;
  elsif not v_row.is_active then continue;
  end if;
  for v_b in 1..v_bays loop
   select * into v_bay from public.inventory_storage_locations where parent_id = v_row.id and code = v_b::text;
   if v_bay.id is null then
    insert into public.inventory_storage_locations(parent_id,kind,code,sort_order,created_by_user_id,updated_by_user_id)
    values (v_row.id,'bay',v_b::text,v_b,p_actor,p_actor) returning * into v_bay;
    c_bay := c_bay + 1;
   elsif not v_bay.is_active then continue;
   end if;
   for v_t in 1..v_tiers loop
    if not exists (select 1 from public.inventory_storage_locations where parent_id = v_bay.id and code = v_t::text) then
     insert into public.inventory_storage_locations(parent_id,kind,code,sort_order,created_by_user_id,updated_by_user_id)
     values (v_bay.id,'tier',v_t::text,v_t,p_actor,p_actor);
     c_tier := c_tier + 1;
    end if;
   end loop;
  end loop;
 end loop;
 return jsonb_build_object('warehouse_id', v_wh.id, 'path_code', v_wh.code,
  'created', jsonb_build_object('warehouse', c_wh, 'row', c_row, 'bay', c_bay, 'tier', c_tier));
end $$;

-- 刪除位置（含整個子樹）：子樹任一層仍有品項就拒絕；被其他資料參照時改為停用。
create function public.delete_storage_location_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.inventory_storage_locations; v_ids uuid[]; v_busy text; v_count integer;
begin
 perform public.inventory_storage_actor_v1(p_actor,'DELETE');
 select * into v_old from public.inventory_storage_locations where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此位置已被其他使用者更新或刪除，請重新載入。';
 end if;
 with recursive sub as (
  select l.id from public.inventory_storage_locations l where l.id = p_id
  union all
  select c.id from public.inventory_storage_locations c join sub on c.parent_id = sub.id
 ) select array_agg(sub.id) into v_ids from sub;
 perform 1 from public.inventory_storage_locations where id = any(v_ids) order by id for update;
 select string_agg(x.path_code||'（'||x.n||' 項）', '、' order by x.path_code) into v_busy
 from (select public.inventory_storage_path_code_v1(a.location_id) as path_code, count(*) as n
       from public.inventory_storage_assignments a where a.location_id = any(v_ids)
       group by a.location_id order by 1 limit 10) x;
 if v_busy is not null then raise exception '以下層仍有品項，請先移出或移到其他層：%', v_busy; end if;
 v_count := cardinality(v_ids);
 begin
  delete from public.inventory_storage_locations where id = any(v_ids);
 exception when foreign_key_violation then
  update public.inventory_storage_locations set is_active = false, updated_by_user_id = p_actor where id = p_id and is_active;
  return jsonb_build_object('deleted', 0, 'deactivated', true);
 end;
 return jsonb_build_object('deleted', v_count, 'deactivated', false);
end $$;

-- 設定層的規劃種類：replace（以清單取代）、add（加入）、remove（移除）。
create function public.set_storage_location_categories_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_locs uuid[]; v_cats uuid[]; v_mode text := coalesce(p_payload->>'mode','replace'); n_added integer := 0; n_removed integer := 0;
begin
 perform public.inventory_storage_actor_v1(p_actor,'UPDATE');
 if v_mode not in ('replace','add','remove') then raise exception '種類規劃操作不正確。'; end if;
 if jsonb_typeof(p_payload->'location_ids') is distinct from 'array' or jsonb_typeof(p_payload->'category_ids') is distinct from 'array' then
  raise exception '請選擇層與貨品種類。';
 end if;
 select coalesce(array_agg(distinct e.value::uuid),'{}') into v_locs from jsonb_array_elements_text(p_payload->'location_ids') e;
 select coalesce(array_agg(distinct e.value::uuid),'{}') into v_cats from jsonb_array_elements_text(p_payload->'category_ids') e;
 if cardinality(v_locs) not between 1 and 200 or cardinality(v_cats) > 30 or (v_mode <> 'replace' and cardinality(v_cats) = 0) then
  raise exception '請選擇 1–200 個層與最多 30 個貨品種類。';
 end if;
 perform 1 from public.inventory_storage_locations where id = any(v_locs) order by id for update;
 if (select count(*) from public.inventory_storage_locations where id = any(v_locs) and kind = 'tier') <> cardinality(v_locs) then
  raise exception '種類規劃只能設定在「層」，請重新載入。';
 end if;
 if v_mode <> 'remove' and exists (
  select 1 from unnest(v_cats) c
  where not exists (select 1 from public.product_categories p where p.id = c and p.is_active)
   and not exists (select 1 from public.inventory_storage_location_categories x where x.category_id = c and x.location_id = any(v_locs))) then
  raise exception '部分貨品種類不存在或已停用，請重新選擇。';
 end if;
 if v_mode = 'replace' then
  delete from public.inventory_storage_location_categories where location_id = any(v_locs) and category_id <> all(v_cats);
  get diagnostics n_removed = row_count;
 elsif v_mode = 'remove' then
  delete from public.inventory_storage_location_categories where location_id = any(v_locs) and category_id = any(v_cats);
  get diagnostics n_removed = row_count;
 end if;
 if v_mode <> 'remove' then
  insert into public.inventory_storage_location_categories(location_id, category_id, created_by_user_id)
  select l, c, p_actor from unnest(v_locs) l cross join unnest(v_cats) c join public.product_categories p on p.id = c and p.is_active
  on conflict do nothing;
  get diagnostics n_added = row_count;
 end if;
 return jsonb_build_object('added', n_added, 'removed', n_removed);
end $$;

-- 新增指定（多個品項放到一層）或修改（移架、設為主要、備註）。種類不符時需確認後才寫入。
create function public.save_storage_assignment_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_confirm boolean := coalesce((p_payload->>'confirm_category_mismatch')::boolean, false);
 v_set_primary boolean := coalesce((p_payload->>'is_primary')::boolean, false); v_note text := btrim(coalesce(p_payload->>'note',''));
 v_items uuid[]; v_item uuid; v_loc public.inventory_storage_locations; v_old public.inventory_storage_assignments;
 v_row public.inventory_storage_assignments; v_result jsonb := '[]'; v_path text; v_bad text; v_target uuid;
begin
 perform public.inventory_storage_actor_v1(p_actor, case when v_id is null then 'CREATE' else 'UPDATE' end);
 if char_length(v_note) > 200 then raise exception '備註最多 200 字。'; end if;
 if v_id is null then
  if jsonb_typeof(p_payload->'inventory_item_ids') is distinct from 'array' then raise exception '請選擇品項。'; end if;
  select coalesce(array_agg(distinct e.value::uuid),'{}') into v_items from jsonb_array_elements_text(p_payload->'inventory_item_ids') e;
  if cardinality(v_items) not between 1 and 20 then raise exception '每次可指定 1–20 個品項。'; end if;
  -- 鎖定順序與庫存異動相同：品項列（依 id）→ 位置 → 上架紀錄。
  perform 1 from public.inventory_items where id = any(v_items) order by id for no key update;
  if (select count(*) from public.inventory_items where id = any(v_items)) <> cardinality(v_items) then raise exception '部分品項已不存在，請重新載入。'; end if;
  select string_agg(item_name, '、' order by item_name) into v_bad from public.inventory_items where id = any(v_items) and inventory_status <> 'active';
  if v_bad is not null then raise exception '已停用的品項不能上架：%', v_bad; end if;
  select * into v_loc from public.inventory_storage_locations where id = nullif(p_payload->>'location_id','')::uuid for share;
  if v_loc.id is null or v_loc.kind <> 'tier' then raise exception '請選擇要放入的層。'; end if;
  if not public.inventory_storage_active_v1(v_loc.id) then raise exception '此位置已停用，不能放入品項。'; end if;
  v_path := public.inventory_storage_path_code_v1(v_loc.id);
  select string_agg(i.item_name, '、' order by i.item_name) into v_bad from public.inventory_storage_assignments a
  join public.inventory_items i on i.id = a.inventory_item_id where a.location_id = v_loc.id and a.inventory_item_id = any(v_items);
  if v_bad is not null then raise exception '以下品項已在 %：%', v_path, v_bad; end if;
  if not v_confirm then
   select string_agg(i.item_name||'（'||coalesce(c.name,'未分類')||'）', '、' order by i.item_name) into v_bad
   from public.inventory_items i left join public.product_categories c on c.id = i.category_id
   where i.id = any(v_items)
    and exists (select 1 from public.inventory_storage_location_categories x where x.location_id = v_loc.id)
    and not exists (select 1 from public.inventory_storage_location_categories x where x.location_id = v_loc.id and x.category_id = i.category_id);
   if v_bad is not null then raise exception '種類不符：% 不在 % 的規劃種類內，請確認後再放入。', v_bad, v_path; end if;
  end if;
  foreach v_item in array v_items loop
   if v_set_primary then
    update public.inventory_storage_assignments set is_primary = false, updated_by_user_id = p_actor where inventory_item_id = v_item and is_primary;
   end if;
   insert into public.inventory_storage_assignments(location_id, inventory_item_id, is_primary, note, created_by_user_id, updated_by_user_id)
   values (v_loc.id, v_item, v_set_primary or not exists (select 1 from public.inventory_storage_assignments where inventory_item_id = v_item and is_primary),
    v_note, p_actor, p_actor)
   returning * into v_row;
   v_result := v_result || jsonb_build_array(to_jsonb(v_row));
  end loop;
  return jsonb_build_object('assignments', v_result, 'path_code', v_path);
 end if;
 select * into v_old from public.inventory_storage_assignments where id = v_id;
 if v_old.id is null then raise exception '此上架紀錄已被其他使用者更新或刪除，請重新載入。'; end if;
 perform 1 from public.inventory_items where id = v_old.inventory_item_id for no key update;
 select * into v_old from public.inventory_storage_assignments where id = v_id for update;
 if v_old.id is null or v_old.row_version is distinct from nullif(p_payload->>'row_version','')::integer then
  raise exception '此上架紀錄已被其他使用者更新或刪除，請重新載入。';
 end if;
 v_target := coalesce(nullif(p_payload->>'location_id','')::uuid, v_old.location_id);
 if v_target <> v_old.location_id then
  select * into v_loc from public.inventory_storage_locations where id = v_target for share;
  if v_loc.id is null or v_loc.kind <> 'tier' then raise exception '請選擇要移到的層。'; end if;
  if not public.inventory_storage_active_v1(v_loc.id) then raise exception '目標位置已停用，不能放入品項。'; end if;
  v_path := public.inventory_storage_path_code_v1(v_loc.id);
  if exists (select 1 from public.inventory_storage_assignments where location_id = v_target and inventory_item_id = v_old.inventory_item_id) then
   raise exception '此品項已在 %。', v_path;
  end if;
  if not v_confirm then
   select i.item_name||'（'||coalesce(c.name,'未分類')||'）' into v_bad
   from public.inventory_items i left join public.product_categories c on c.id = i.category_id
   where i.id = v_old.inventory_item_id
    and exists (select 1 from public.inventory_storage_location_categories x where x.location_id = v_target)
    and not exists (select 1 from public.inventory_storage_location_categories x where x.location_id = v_target and x.category_id = i.category_id);
   if v_bad is not null then raise exception '種類不符：% 不在 % 的規劃種類內，請確認後再放入。', v_bad, v_path; end if;
  end if;
 end if;
 if v_set_primary and not v_old.is_primary then
  update public.inventory_storage_assignments set is_primary = false, updated_by_user_id = p_actor
  where inventory_item_id = v_old.inventory_item_id and is_primary;
 end if;
 update public.inventory_storage_assignments
 set location_id = v_target, is_primary = v_old.is_primary or v_set_primary,
  note = case when p_payload ? 'note' then v_note else note end, updated_by_user_id = p_actor
 where id = v_id returning * into v_row;
 return jsonb_build_object('assignments', jsonb_build_array(to_jsonb(v_row)), 'path_code', public.inventory_storage_path_code_v1(v_row.location_id));
end $$;

-- 從層上移除品項；移除的是主要位置時，自動以最早的其他位置遞補。
create function public.delete_storage_assignment_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.inventory_storage_assignments; v_next uuid;
begin
 perform public.inventory_storage_actor_v1(p_actor,'DELETE');
 select * into v_old from public.inventory_storage_assignments where id = p_id;
 if v_old.id is null then raise exception '此上架紀錄已被其他使用者更新或刪除，請重新載入。'; end if;
 perform 1 from public.inventory_items where id = v_old.inventory_item_id for no key update;
 select * into v_old from public.inventory_storage_assignments where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此上架紀錄已被其他使用者更新或刪除，請重新載入。';
 end if;
 delete from public.inventory_storage_assignments where id = p_id;
 if v_old.is_primary then
  select id into v_next from public.inventory_storage_assignments where inventory_item_id = v_old.inventory_item_id order by created_at, id limit 1;
  if v_next is not null then
   update public.inventory_storage_assignments set is_primary = true, updated_by_user_id = p_actor where id = v_next;
  end if;
 end if;
 return jsonb_build_object('deleted', 1, 'promoted_id', v_next);
end $$;

revoke all on function public.inventory_storage_paths_v1(), public.inventory_storage_path_code_v1(uuid), public.inventory_storage_active_v1(uuid),
 public.guard_inventory_storage_location_v1(), public.guard_inventory_storage_category_v1(), public.guard_inventory_storage_assignment_v1(),
 public.inventory_storage_read_allowed_v1(uuid), public.inventory_storage_actor_v1(uuid,text), public.inventory_storage_read_v1(uuid,jsonb),
 public.save_storage_location_v1(uuid,jsonb), public.generate_storage_layout_v1(uuid,jsonb), public.delete_storage_location_v1(uuid,uuid,integer),
 public.set_storage_location_categories_v1(uuid,jsonb), public.save_storage_assignment_v1(uuid,jsonb), public.delete_storage_assignment_v1(uuid,uuid,integer)
 from public, anon, authenticated;
grant execute on function public.inventory_storage_paths_v1(), public.inventory_storage_path_code_v1(uuid), public.inventory_storage_active_v1(uuid),
 public.inventory_storage_read_allowed_v1(uuid), public.inventory_storage_actor_v1(uuid,text), public.inventory_storage_read_v1(uuid,jsonb),
 public.save_storage_location_v1(uuid,jsonb), public.generate_storage_layout_v1(uuid,jsonb), public.delete_storage_location_v1(uuid,uuid,integer),
 public.set_storage_location_categories_v1(uuid,jsonb), public.save_storage_assignment_v1(uuid,jsonb), public.delete_storage_assignment_v1(uuid,uuid,integer)
 to service_role;

comment on table public.inventory_storage_locations is '倉儲位置（倉庫／排／組／層）。只記放在哪裡，不記各層數量；總庫存仍以既有庫存帳為準。';
comment on table public.inventory_storage_location_categories is '層的規劃種類（沿用 product_categories）。';
comment on table public.inventory_storage_assignments is '品項上架位置（沿用 inventory_items）；一品項可多位置，主要位置最多一個。';

notify pgrst,'reload schema';
commit;
