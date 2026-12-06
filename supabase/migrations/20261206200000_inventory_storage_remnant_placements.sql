begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 倉儲配置：案場餘料箱逐箱指定放置的層。
-- 餘料箱沿用既有案場餘料入庫明細（site_return_lines.is_remnant_box，每列散料一箱、各自記剩餘米數），不另建主檔；
-- 剩餘米數仍由既有 inventory_remnant_balance_v1 計算，本表只記「這一箱放在哪一層」。
-- 不修改既有資料表、庫存帳或任何既有函式；權限沿用 inventory 模組，稽核沿用 audit_internal.capture_form。
do $guard$ begin
 if to_regclass('public.inventory_storage_locations') is null
  or to_regclass('public.inventory_storage_location_categories') is null
  or to_regclass('public.site_return_lines') is null
  or to_regclass('public.site_return_documents') is null
  or to_regprocedure('public.inventory_storage_read_v1(uuid,jsonb)') is null
  or to_regprocedure('public.inventory_storage_actor_v1(uuid,text)') is null
  or to_regprocedure('public.inventory_storage_active_v1(uuid)') is null
  or to_regprocedure('public.inventory_storage_path_code_v1(uuid)') is null
  or to_regprocedure('public.inventory_remnant_balance_v1(uuid)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
  or to_regprocedure('public.increment_row_version()') is null
  or to_regprocedure('public.set_updated_at()') is null
  or not exists (select 1 from pg_catalog.pg_attribute where attrelid = 'public.site_return_lines'::regclass and attname = 'is_remnant_box' and not attisdropped)
 then raise exception 'Unexpected baseline: inventory storage remnant dependencies missing'; end if;
 if to_regclass('public.inventory_storage_remnant_placements') is not null then raise exception 'Inventory storage remnant placements already installed'; end if;
end $guard$;

-- 一個餘料箱只放一層。餘料入庫明細不會被刪除（修改時舊列保留），保險起見仍設 on delete cascade，避免擋住既有入庫單流程。
create table public.inventory_storage_remnant_placements (
 id uuid primary key default gen_random_uuid(),
 remnant_line_id uuid not null references public.site_return_lines(id) on delete cascade,
 location_id uuid not null references public.inventory_storage_locations(id),
 note text not null default '' check (char_length(note) <= 200),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web'),
 constraint inventory_storage_remnant_placements_line_key unique (remnant_line_id)
);
create index inventory_storage_remnant_placements_location_idx on public.inventory_storage_remnant_placements(location_id);
create index inventory_storage_remnant_placements_created_by_idx on public.inventory_storage_remnant_placements(created_by_user_id);
create index inventory_storage_remnant_placements_updated_by_idx on public.inventory_storage_remnant_placements(updated_by_user_id);

create function public.guard_inventory_storage_remnant_placement_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 new.note := btrim(coalesce(new.note,''));
 if tg_op = 'UPDATE' and new.remnant_line_id is distinct from old.remnant_line_id then
  raise exception '餘料箱位置紀錄的餘料箱不可變更。';
 end if;
 if tg_op = 'INSERT' and not exists (select 1 from public.site_return_lines where id = new.remnant_line_id and is_remnant_box) then
  raise exception '只有餘料箱可以指定位置。';
 end if;
 if tg_op = 'INSERT' or new.location_id is distinct from old.location_id then
  if not exists (select 1 from public.inventory_storage_locations where id = new.location_id and kind = 'tier') then
   raise exception '餘料箱只能指定到「層」。';
  end if;
  if not public.inventory_storage_active_v1(new.location_id) then raise exception '此位置已停用，不能放入餘料箱。'; end if;
 end if;
 return new;
end $$;
create trigger a_inventory_storage_remnant_placement_guard before insert or update on public.inventory_storage_remnant_placements
 for each row execute function public.guard_inventory_storage_remnant_placement_v1();
create trigger inventory_storage_remnant_placements_increment_row_version before update on public.inventory_storage_remnant_placements
 for each row execute function public.increment_row_version();
create trigger inventory_storage_remnant_placements_set_updated_at before update on public.inventory_storage_remnant_placements
 for each row execute function public.set_updated_at();
create trigger inventory_storage_remnant_placements_form_audit after insert or update or delete on public.inventory_storage_remnant_placements
 for each row execute function audit_internal.capture_form('id');

alter table public.inventory_storage_remnant_placements enable row level security;
revoke all on public.inventory_storage_remnant_placements from public, anon, authenticated;
grant select, insert, update, delete on public.inventory_storage_remnant_placements to service_role;

-- 讀取：沿用 inventory_storage_read_v1（權限、位置、種類、品項上架、歷程），再加上餘料箱與其放置位置。
-- 列出「仍有剩餘米數的有效餘料箱」與「已指定位置的餘料箱」（已用完或入庫單取消後仍列出，提醒移除位置）。
create function public.inventory_storage_read_v2(p_actor uuid, p_filters jsonb default '{}') returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare v_base jsonb := public.inventory_storage_read_v1(p_actor, p_filters); v_history uuid := nullif(coalesce(p_filters,'{}')->>'history_id','')::uuid;
begin
 if v_history is not null then
  return jsonb_build_object('history', coalesce((select jsonb_agg(h.row order by h.at desc) from (
   select x.row, x.at from (
    select e.value as row, (e.value->>'created_at')::timestamptz as at from jsonb_array_elements(coalesce(v_base->'history','[]')) e
    union all
    select jsonb_build_object('entity_type',a.entity_type,'action',a.action,'before_data',a.before_data,'after_data',a.after_data,
     'actor',coalesce(u.display_name,a.actor),'created_at',a.created_at,
     'remnant_label',(select coalesce(nullif(l.box_label,''), d.document_no||'／第'||l.line_no::text||'箱') from public.site_return_lines l
       join public.site_return_documents d on d.id = l.document_id
       where l.id = coalesce(a.after_data->>'remnant_line_id', a.before_data->>'remnant_line_id')::uuid),
     'inventory_item_id',(select l.inventory_item_id from public.site_return_lines l
       where l.id = coalesce(a.after_data->>'remnant_line_id', a.before_data->>'remnant_line_id')::uuid)), a.created_at
    from (
     select * from public.audit_logs l
     where l.event_kind = 'change' and l.entity_type = 'inventory_storage_remnant_placements'
      and (l.after_data->>'location_id' = v_history::text or l.before_data->>'location_id' = v_history::text)
     order by l.created_at desc, l.id desc limit 50
    ) a left join public.app_users u on u.id = a.actor_user_id
   ) x order by x.at desc limit 50
  ) h),'[]'));
 end if;
 return v_base || jsonb_build_object('remnants', coalesce((select jsonb_agg(jsonb_build_object(
   'id',l.id,'inventory_item_id',l.inventory_item_id,
   'label',coalesce(nullif(l.box_label,''), d.document_no||'／第'||l.line_no::text||'箱'),
   'document_id',d.id,'document_no',d.document_no,'return_date',d.return_date,'line_no',l.line_no,'status',d.status,
   'received_meters',l.quantity,'remaining_meters',b.remaining,
   'placement',case when s.id is null then null else jsonb_build_object('id',s.id,'location_id',s.location_id,'note',s.note,
     'row_version',s.row_version,'updated_at',s.updated_at,'updated_by_name',u.display_name) end)
   order by d.return_date, d.created_at, l.line_no, l.id)
  from public.site_return_lines l
  join public.site_return_documents d on d.id = l.document_id
  cross join lateral (select public.inventory_remnant_balance_v1(l.id) as remaining) b
  left join public.inventory_storage_remnant_placements s on s.remnant_line_id = l.id
  left join public.app_users u on u.id = s.updated_by_user_id
  where l.is_remnant_box and (s.id is not null or (d.status = 'active' and b.remaining > 0))),'[]'));
end $$;

-- 指定（新增）或修改（移架、備註）餘料箱的位置。種類不符時需確認後才寫入，與品項上架相同。
create function public.save_storage_remnant_placement_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_confirm boolean := coalesce((p_payload->>'confirm_category_mismatch')::boolean, false);
 v_note text := btrim(coalesce(p_payload->>'note','')); v_line public.site_return_lines; v_doc public.site_return_documents;
 v_old public.inventory_storage_remnant_placements; v_row public.inventory_storage_remnant_placements; v_loc public.inventory_storage_locations;
 v_target uuid; v_path text; v_bad text; v_label text;
begin
 perform public.inventory_storage_actor_v1(p_actor, case when v_id is null then 'CREATE' else 'UPDATE' end);
 if char_length(v_note) > 200 then raise exception '備註最多 200 字。'; end if;
 if v_id is null then
  select * into v_line from public.site_return_lines where id = nullif(p_payload->>'remnant_line_id','')::uuid;
  if v_line.id is null or not v_line.is_remnant_box then raise exception '請選擇餘料箱。'; end if;
  -- 鎖定順序與庫存異動相同：品項列 → 位置 → 位置紀錄。
  perform 1 from public.inventory_items where id = v_line.inventory_item_id for no key update;
  select * into v_doc from public.site_return_documents where id = v_line.document_id;
  v_label := coalesce(nullif(v_line.box_label,''), v_doc.document_no||'／第'||v_line.line_no::text||'箱');
  if v_doc.status is distinct from 'active' then raise exception '餘料箱 % 的入庫單已取消或刪除，不能指定位置。', v_label; end if;
  if public.inventory_remnant_balance_v1(v_line.id) <= 0 then raise exception '餘料箱 % 已用完，不能指定位置。', v_label; end if;
  select public.inventory_storage_path_code_v1(location_id) into v_path from public.inventory_storage_remnant_placements where remnant_line_id = v_line.id;
  if v_path is not null then raise exception '餘料箱 % 已放在 %，請改用移架。', v_label, v_path; end if;
  v_target := nullif(p_payload->>'location_id','')::uuid;
 else
  select * into v_old from public.inventory_storage_remnant_placements where id = v_id;
  if v_old.id is null then raise exception '此餘料箱位置已被其他使用者更新或移除，請重新載入。'; end if;
  select * into v_line from public.site_return_lines where id = v_old.remnant_line_id;
  perform 1 from public.inventory_items where id = v_line.inventory_item_id for no key update;
  select * into v_old from public.inventory_storage_remnant_placements where id = v_id for update;
  if v_old.id is null or v_old.row_version is distinct from nullif(p_payload->>'row_version','')::integer then
   raise exception '此餘料箱位置已被其他使用者更新或移除，請重新載入。';
  end if;
  v_target := coalesce(nullif(p_payload->>'location_id','')::uuid, v_old.location_id);
 end if;
 if v_old.id is null or v_target is distinct from v_old.location_id then
  select * into v_loc from public.inventory_storage_locations where id = v_target for share;
  if v_loc.id is null or v_loc.kind <> 'tier' then raise exception '請選擇要放入的層。'; end if;
  if not public.inventory_storage_active_v1(v_loc.id) then raise exception '此位置已停用，不能放入餘料箱。'; end if;
  v_path := public.inventory_storage_path_code_v1(v_loc.id);
  if not v_confirm then
   select i.item_name||'（'||coalesce(c.name,'未分類')||'）' into v_bad
   from public.inventory_items i left join public.product_categories c on c.id = i.category_id
   where i.id = v_line.inventory_item_id
    and exists (select 1 from public.inventory_storage_location_categories x where x.location_id = v_loc.id)
    and not exists (select 1 from public.inventory_storage_location_categories x where x.location_id = v_loc.id and x.category_id = i.category_id);
   if v_bad is not null then raise exception '種類不符：% 不在 % 的規劃種類內，請確認後再放入。', v_bad, v_path; end if;
  end if;
 end if;
 if v_old.id is null then
  insert into public.inventory_storage_remnant_placements(remnant_line_id, location_id, note, created_by_user_id, updated_by_user_id)
  values (v_line.id, v_target, v_note, p_actor, p_actor) returning * into v_row;
 else
  update public.inventory_storage_remnant_placements
  set location_id = v_target, note = case when p_payload ? 'note' then v_note else note end, updated_by_user_id = p_actor
  where id = v_id returning * into v_row;
 end if;
 return jsonb_build_object('placement', to_jsonb(v_row), 'path_code', public.inventory_storage_path_code_v1(v_row.location_id));
end $$;

-- 移除餘料箱的位置（餘料箱本身與剩餘米數不受影響）。
create function public.delete_storage_remnant_placement_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.inventory_storage_remnant_placements; v_item uuid;
begin
 perform public.inventory_storage_actor_v1(p_actor,'DELETE');
 select l.inventory_item_id into v_item from public.inventory_storage_remnant_placements s join public.site_return_lines l on l.id = s.remnant_line_id where s.id = p_id;
 if v_item is null then raise exception '此餘料箱位置已被其他使用者更新或移除，請重新載入。'; end if;
 perform 1 from public.inventory_items where id = v_item for no key update;
 select * into v_old from public.inventory_storage_remnant_placements where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此餘料箱位置已被其他使用者更新或移除，請重新載入。';
 end if;
 delete from public.inventory_storage_remnant_placements where id = p_id;
 return jsonb_build_object('deleted', 1);
end $$;

revoke all on function public.guard_inventory_storage_remnant_placement_v1(), public.inventory_storage_read_v2(uuid,jsonb),
 public.save_storage_remnant_placement_v1(uuid,jsonb), public.delete_storage_remnant_placement_v1(uuid,uuid,integer)
 from public, anon, authenticated;
grant execute on function public.inventory_storage_read_v2(uuid,jsonb), public.save_storage_remnant_placement_v1(uuid,jsonb),
 public.delete_storage_remnant_placement_v1(uuid,uuid,integer)
 to service_role;

comment on table public.inventory_storage_remnant_placements is '案場餘料箱（沿用 site_return_lines 的餘料箱）放置的層；一箱一個位置，剩餘米數仍以既有餘料箱帳為準。';

notify pgrst,'reload schema';
commit;
