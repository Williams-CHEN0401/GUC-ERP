begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 倉儲配置平面圖：每個倉庫一張可自行設計的平面圖（地板寬深、格線），圖上擺放貨架（對應既有的「排」）、走道與區域標示，
-- 圖塊可移動、旋轉、調整大小；貨架種類由使用者自訂名稱與顏色。
-- 位置（倉庫／排／組／層）、規劃種類、品項上架與餘料箱仍沿用既有資料表與函式；本 migration 只新增資料表與函式，不修改既有物件。
do $guard$ begin
 if to_regprocedure('public.inventory_storage_read_v2(uuid,jsonb)') is null
  or to_regprocedure('public.inventory_storage_actor_v1(uuid,text)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
  or to_regprocedure('public.increment_row_version()') is null
  or to_regprocedure('public.set_updated_at()') is null
  or to_regclass('public.inventory_storage_locations') is null
  or to_regclass('public.app_users') is null
 then raise exception 'Unexpected baseline: inventory storage floor plan dependencies missing'; end if;
 if to_regclass('public.inventory_storage_floor_plans') is not null then raise exception 'Inventory storage floor plans already installed'; end if;
end $guard$;

-- 貨架種類：使用者自訂名稱與顏色（例如重型貨架、輕型層架、線材架），平面圖上的貨架以顏色區分。
create table public.inventory_storage_shelf_types (
 id uuid primary key default gen_random_uuid(),
 name text not null check (char_length(name) between 1 and 40),
 color text not null check (color ~ '^#[0-9a-f]{6}$'),
 sort_order integer not null default 0 check (sort_order between 0 and 100000),
 is_active boolean not null default true,
 note text not null default '' check (char_length(note) <= 200),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web')
);
create unique index inventory_storage_shelf_types_name_uidx on public.inventory_storage_shelf_types (lower(name));
create index inventory_storage_shelf_types_created_by_idx on public.inventory_storage_shelf_types(created_by_user_id);
create index inventory_storage_shelf_types_updated_by_idx on public.inventory_storage_shelf_types(updated_by_user_id);

-- 平面圖：每個倉庫一張，尺寸以公分記（1–500 公尺），格線供拖曳對齊。
create table public.inventory_storage_floor_plans (
 warehouse_id uuid primary key references public.inventory_storage_locations(id) on delete cascade,
 width_cm integer not null check (width_cm between 100 and 50000),
 depth_cm integer not null check (depth_cm between 100 and 50000),
 grid_cm integer not null default 50 check (grid_cm in (10,25,50,100)),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web')
);
create index inventory_storage_floor_plans_created_by_idx on public.inventory_storage_floor_plans(created_by_user_id);
create index inventory_storage_floor_plans_updated_by_idx on public.inventory_storage_floor_plans(updated_by_user_id);

-- 圖塊：貨架（一排一個，排內的組沿長邊等分）、走道、區域標示。座標為圖塊中心，旋轉以中心為準（每 15 度）。
-- 排或倉庫刪除時圖塊一併移除；使用中的貨架種類不能刪除（可改為停用）。
create table public.inventory_storage_floor_blocks (
 id uuid primary key default gen_random_uuid(),
 warehouse_id uuid not null references public.inventory_storage_floor_plans(warehouse_id) on delete cascade,
 kind text not null check (kind in ('shelf','aisle','zone')),
 location_id uuid references public.inventory_storage_locations(id) on delete cascade,
 shelf_type_id uuid references public.inventory_storage_shelf_types(id) on delete restrict,
 label text not null default '' check (char_length(label) <= 40),
 x_cm integer not null check (x_cm between 0 and 50000),
 y_cm integer not null check (y_cm between 0 and 50000),
 width_cm integer not null check (width_cm between 10 and 50000),
 depth_cm integer not null check (depth_cm between 10 and 50000),
 rotation integer not null default 0 check (rotation between 0 and 345 and rotation % 15 = 0),
 sort_order integer not null default 0 check (sort_order between 0 and 100000),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web'),
 constraint inventory_storage_floor_blocks_shelf_check check ((kind = 'shelf') = (location_id is not null) and (kind = 'shelf' or shelf_type_id is null)),
 -- 一排只擺一次；延遲到交易結束檢查，同一次儲存內交換兩個貨架對應的排也可以。
 constraint inventory_storage_floor_blocks_location_key unique (location_id) deferrable initially deferred
);
create index inventory_storage_floor_blocks_warehouse_idx on public.inventory_storage_floor_blocks(warehouse_id);
create index inventory_storage_floor_blocks_shelf_type_idx on public.inventory_storage_floor_blocks(shelf_type_id);
create index inventory_storage_floor_blocks_created_by_idx on public.inventory_storage_floor_blocks(created_by_user_id);
create index inventory_storage_floor_blocks_updated_by_idx on public.inventory_storage_floor_blocks(updated_by_user_id);

create function public.guard_inventory_storage_floor_plan_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op = 'UPDATE' and new.warehouse_id is distinct from old.warehouse_id then raise exception '平面圖所屬倉庫不可變更。'; end if;
 if not exists (select 1 from public.inventory_storage_locations where id = new.warehouse_id and kind = 'warehouse') then
  raise exception '平面圖只能建立在「倉庫」。';
 end if;
 return new;
end $$;
create trigger a_inventory_storage_floor_plan_guard before insert or update on public.inventory_storage_floor_plans
 for each row execute function public.guard_inventory_storage_floor_plan_v1();

create function public.guard_inventory_storage_floor_block_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 new.label := btrim(coalesce(new.label,''));
 if tg_op = 'UPDATE' and new.warehouse_id is distinct from old.warehouse_id then raise exception '圖塊所屬倉庫不可變更。'; end if;
 if new.location_id is not null and not exists (
  select 1 from public.inventory_storage_locations where id = new.location_id and kind = 'row' and parent_id = new.warehouse_id) then
  raise exception '貨架須對應此倉庫的「排」。';
 end if;
 return new;
end $$;
create trigger a_inventory_storage_floor_block_guard before insert or update on public.inventory_storage_floor_blocks
 for each row execute function public.guard_inventory_storage_floor_block_v1();

create trigger inventory_storage_shelf_types_increment_row_version before update on public.inventory_storage_shelf_types
 for each row execute function public.increment_row_version();
create trigger inventory_storage_shelf_types_set_updated_at before update on public.inventory_storage_shelf_types
 for each row execute function public.set_updated_at();
create trigger inventory_storage_floor_plans_increment_row_version before update on public.inventory_storage_floor_plans
 for each row execute function public.increment_row_version();
create trigger inventory_storage_floor_plans_set_updated_at before update on public.inventory_storage_floor_plans
 for each row execute function public.set_updated_at();
create trigger inventory_storage_floor_blocks_increment_row_version before update on public.inventory_storage_floor_blocks
 for each row execute function public.increment_row_version();
create trigger inventory_storage_floor_blocks_set_updated_at before update on public.inventory_storage_floor_blocks
 for each row execute function public.set_updated_at();
create trigger inventory_storage_shelf_types_form_audit after insert or update or delete on public.inventory_storage_shelf_types
 for each row execute function audit_internal.capture_form('id');
create trigger inventory_storage_floor_plans_form_audit after insert or update or delete on public.inventory_storage_floor_plans
 for each row execute function audit_internal.capture_form('warehouse_id');
create trigger inventory_storage_floor_blocks_form_audit after insert or update or delete on public.inventory_storage_floor_blocks
 for each row execute function audit_internal.capture_form('id');

alter table public.inventory_storage_shelf_types enable row level security;
alter table public.inventory_storage_floor_plans enable row level security;
alter table public.inventory_storage_floor_blocks enable row level security;
revoke all on public.inventory_storage_shelf_types, public.inventory_storage_floor_plans, public.inventory_storage_floor_blocks from public, anon, authenticated;
grant select, insert, update, delete on public.inventory_storage_shelf_types, public.inventory_storage_floor_plans, public.inventory_storage_floor_blocks to service_role;

-- 讀取：沿用 inventory_storage_read_v2（權限、位置、種類、上架、餘料箱、歷程），再加上貨架種類與各倉庫的平面圖。
create function public.inventory_storage_read_v3(p_actor uuid, p_filters jsonb default '{}') returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare v_base jsonb := public.inventory_storage_read_v2(p_actor, p_filters);
begin
 if nullif(coalesce(p_filters,'{}')->>'history_id','') is not null then return v_base; end if;
 return v_base || jsonb_build_object(
  'shelf_types', coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'color',t.color,'sort_order',t.sort_order,
    'is_active',t.is_active,'note',t.note,'row_version',t.row_version) order by t.sort_order, t.name, t.id)
   from public.inventory_storage_shelf_types t),'[]'),
  'floor_plans', coalesce((select jsonb_agg(jsonb_build_object('warehouse_id',p.warehouse_id,'width_cm',p.width_cm,'depth_cm',p.depth_cm,
    'grid_cm',p.grid_cm,'row_version',p.row_version,'updated_at',p.updated_at,'updated_by_name',u.display_name,
    'blocks',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'kind',b.kind,'location_id',b.location_id,'shelf_type_id',b.shelf_type_id,
      'label',b.label,'x_cm',b.x_cm,'y_cm',b.y_cm,'width_cm',b.width_cm,'depth_cm',b.depth_cm,'rotation',b.rotation) order by b.sort_order, b.id)
     from public.inventory_storage_floor_blocks b where b.warehouse_id = p.warehouse_id),'[]')) order by p.warehouse_id)
   from public.inventory_storage_floor_plans p left join public.app_users u on u.id = p.updated_by_user_id),'[]'));
end $$;

-- 儲存整張平面圖：地板尺寸＋全部圖塊（帶 id 的更新、沒有 id 的新增、未送出的移除）。
-- 以平面圖的 row_version 防止覆蓋他人的修改；每個圖塊旋轉後的外框都必須在地板範圍內。
create function public.save_storage_floor_plan_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_wh uuid := nullif(p_payload->>'warehouse_id','')::uuid; v_version integer := nullif(p_payload->>'row_version','')::integer;
 v_blocks jsonb := p_payload->'blocks'; v_loc public.inventory_storage_locations; v_old public.inventory_storage_floor_plans;
 v_plan public.inventory_storage_floor_plans; v_width integer; v_depth integer; v_grid integer;
 v_b jsonb; v_ord integer; v_id uuid; v_kind text; v_loc_id uuid; v_type uuid; v_label text;
 v_x integer; v_y integer; v_w integer; v_d integer; v_r integer; v_hx numeric; v_hy numeric; v_name text;
 v_keep uuid[]; v_seen uuid[] := '{}'; n_ins integer := 0; n_upd integer := 0; n_del integer := 0;
begin
 perform public.inventory_storage_actor_v1(p_actor, case when v_version is null then 'CREATE' else 'UPDATE' end);
 select * into v_loc from public.inventory_storage_locations where id = v_wh for share;
 if v_loc.id is null or v_loc.kind <> 'warehouse' then raise exception '找不到倉庫，請重新載入。'; end if;
 if jsonb_typeof(p_payload->'width_cm') is distinct from 'number' or jsonb_typeof(p_payload->'depth_cm') is distinct from 'number' then
  raise exception '請填寫地板的寬與深。';
 end if;
 v_width := (p_payload->>'width_cm')::integer; v_depth := (p_payload->>'depth_cm')::integer;
 v_grid := coalesce(nullif(p_payload->>'grid_cm','')::integer, 50);
 if v_width not between 100 and 50000 or v_depth not between 100 and 50000 then raise exception '地板寬、深須為 1–500 公尺。'; end if;
 if v_grid not in (10,25,50,100) then raise exception '格線須為 10、25、50 或 100 公分。'; end if;
 if jsonb_typeof(v_blocks) is distinct from 'array' then raise exception '圖塊格式不正確。'; end if;
 if jsonb_array_length(v_blocks) > 500 then raise exception '平面圖最多 500 個圖塊。'; end if;
 select * into v_old from public.inventory_storage_floor_plans where warehouse_id = v_wh for update;
 if v_version is null then
  if v_old.warehouse_id is not null then raise exception '此倉庫的平面圖已被其他使用者建立，請重新載入。'; end if;
  insert into public.inventory_storage_floor_plans(warehouse_id,width_cm,depth_cm,grid_cm,created_by_user_id,updated_by_user_id)
  values (v_wh, v_width, v_depth, v_grid, p_actor, p_actor) returning * into v_plan;
 else
  if v_old.warehouse_id is null or v_old.row_version is distinct from v_version then
   raise exception '此平面圖已被其他使用者更新，請重新載入。';
  end if;
  -- 每次儲存都更新平面圖本身（版本加一），只改圖塊時也能偵測同時編輯。
  update public.inventory_storage_floor_plans set width_cm = v_width, depth_cm = v_depth, grid_cm = v_grid, updated_by_user_id = p_actor
  where warehouse_id = v_wh returning * into v_plan;
 end if;
 -- 先移除這次沒有送出的圖塊。
 select coalesce(array_agg(nullif(e->>'id','')::uuid),'{}') into v_keep from jsonb_array_elements(v_blocks) e where nullif(e->>'id','') is not null;
 delete from public.inventory_storage_floor_blocks where warehouse_id = v_wh and id <> all(v_keep);
 get diagnostics n_del = row_count;
 for v_b, v_ord in select e.value, e.ord from jsonb_array_elements(v_blocks) with ordinality e(value, ord) loop
  if jsonb_typeof(v_b) is distinct from 'object' then raise exception '圖塊格式不正確。'; end if;
  v_kind := v_b->>'kind';
  if v_kind is null or v_kind not in ('shelf','aisle','zone') then raise exception '圖塊種類不正確。'; end if;
  if jsonb_typeof(v_b->'x_cm') is distinct from 'number' or jsonb_typeof(v_b->'y_cm') is distinct from 'number'
   or jsonb_typeof(v_b->'width_cm') is distinct from 'number' or jsonb_typeof(v_b->'depth_cm') is distinct from 'number'
   or jsonb_typeof(v_b->'rotation') is distinct from 'number' then
   raise exception '圖塊位置、尺寸與旋轉須為數字。';
  end if;
  v_x := (v_b->>'x_cm')::integer; v_y := (v_b->>'y_cm')::integer; v_w := (v_b->>'width_cm')::integer; v_d := (v_b->>'depth_cm')::integer; v_r := (v_b->>'rotation')::integer;
  if v_w not between 10 and 50000 or v_d not between 10 and 50000 then raise exception '圖塊長、寬須為 10 公分到 500 公尺。'; end if;
  if v_r not between 0 and 345 or v_r % 15 <> 0 then raise exception '旋轉角度須為 0–345 度，每 15 度一格。'; end if;
  v_label := btrim(coalesce(v_b->>'label',''));
  if char_length(v_label) > 40 then raise exception '圖塊標籤最多 40 字。'; end if;
  if v_kind = 'shelf' then
   v_loc_id := nullif(v_b->>'location_id','')::uuid;
   select code into v_name from public.inventory_storage_locations where id = v_loc_id and kind = 'row' and parent_id = v_wh;
   if v_name is null then raise exception '貨架須對應此倉庫的排，請重新載入。'; end if;
   if v_loc_id = any(v_seen) then raise exception '排「%」在平面圖上重複，每一排只能擺一個貨架。', v_name; end if;
   v_seen := v_seen || v_loc_id; v_name := v_name || ' 排';
   v_type := nullif(v_b->>'shelf_type_id','')::uuid;
   if v_type is not null and not exists (select 1 from public.inventory_storage_shelf_types where id = v_type and (is_active
     or exists (select 1 from public.inventory_storage_floor_blocks x where x.warehouse_id = v_wh and x.location_id = v_loc_id and x.shelf_type_id = v_type))) then
    raise exception '貨架種類不存在或已停用，請重新選擇（%）。', v_name;
   end if;
  else
   if nullif(v_b->>'location_id','') is not null or nullif(v_b->>'shelf_type_id','') is not null then raise exception '走道與區域標示不能指定排或貨架種類。'; end if;
   v_loc_id := null; v_type := null; v_name := coalesce(nullif(v_label,''), case v_kind when 'aisle' then '走道' else '區域標示' end);
  end if;
  v_hx := (abs(v_w * cos(radians(v_r))) + abs(v_d * sin(radians(v_r)))) / 2;
  v_hy := (abs(v_w * sin(radians(v_r))) + abs(v_d * cos(radians(v_r)))) / 2;
  if v_x - v_hx < -1 or v_x + v_hx > v_width + 1 or v_y - v_hy < -1 or v_y + v_hy > v_depth + 1 then
   raise exception '「%」超出地板範圍，請移回地板內或加大地板。', v_name;
  end if;
  v_id := nullif(v_b->>'id','')::uuid;
  if v_id is not null then
   if not exists (select 1 from public.inventory_storage_floor_blocks where id = v_id and warehouse_id = v_wh) then
    raise exception '部分圖塊已被其他使用者移除，請重新載入。';
   end if;
   update public.inventory_storage_floor_blocks
   set kind = v_kind, location_id = v_loc_id, shelf_type_id = v_type, label = v_label, x_cm = v_x, y_cm = v_y,
    width_cm = v_w, depth_cm = v_d, rotation = v_r, sort_order = least(v_ord, 100000), updated_by_user_id = p_actor
   where id = v_id and (kind, location_id, shelf_type_id, label, x_cm, y_cm, width_cm, depth_cm, rotation, sort_order)
    is distinct from (v_kind, v_loc_id, v_type, v_label, v_x, v_y, v_w, v_d, v_r, least(v_ord, 100000)::integer);
   if found then n_upd := n_upd + 1; end if;
  else
   insert into public.inventory_storage_floor_blocks(warehouse_id,kind,location_id,shelf_type_id,label,x_cm,y_cm,width_cm,depth_cm,rotation,sort_order,created_by_user_id,updated_by_user_id)
   values (v_wh, v_kind, v_loc_id, v_type, v_label, v_x, v_y, v_w, v_d, v_r, least(v_ord, 100000), p_actor, p_actor);
   n_ins := n_ins + 1;
  end if;
 end loop;
 return jsonb_build_object('warehouse_id', v_wh, 'row_version', v_plan.row_version, 'inserted', n_ins, 'updated', n_upd, 'deleted', n_del);
exception when unique_violation then
 raise exception '同一排只能在平面圖上擺一個貨架，請重新載入。';
end $$;

-- 新增或修改貨架種類（名稱不可重複；顏色為 #rrggbb）。
create function public.save_storage_shelf_type_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_old public.inventory_storage_shelf_types; v_row public.inventory_storage_shelf_types;
 v_name text; v_color text; v_note text; v_sort integer;
begin
 perform public.inventory_storage_actor_v1(p_actor, case when v_id is null then 'CREATE' else 'UPDATE' end);
 if v_id is not null then
  select * into v_old from public.inventory_storage_shelf_types where id = v_id for update;
  if v_old.id is null or v_old.row_version is distinct from nullif(p_payload->>'row_version','')::integer then
   raise exception '此貨架種類已被其他使用者更新或刪除，請重新載入。';
  end if;
 end if;
 v_name := case when v_id is not null and not p_payload ? 'name' then v_old.name else btrim(coalesce(p_payload->>'name','')) end;
 v_color := case when v_id is not null and not p_payload ? 'color' then v_old.color else lower(btrim(coalesce(p_payload->>'color',''))) end;
 v_note := case when v_id is not null and not p_payload ? 'note' then v_old.note else btrim(coalesce(p_payload->>'note','')) end;
 if char_length(v_name) not between 1 and 40 then raise exception '請填寫貨架種類名稱（最多 40 字）。'; end if;
 if v_color !~ '^#[0-9a-f]{6}$' then raise exception '請選擇顏色。'; end if;
 if char_length(v_note) > 200 then raise exception '備註最多 200 字。'; end if;
 if nullif(p_payload->>'sort_order','') is not null then
  v_sort := (p_payload->>'sort_order')::integer;
  if v_sort not between 0 and 100000 then raise exception '排序須為 0–100000 的整數。'; end if;
 end if;
 if p_payload ? 'is_active' and jsonb_typeof(p_payload->'is_active') <> 'boolean' then raise exception '啟用狀態格式不正確。'; end if;
 if v_id is null then
  if v_sort is null then select coalesce(max(sort_order)+1,1) into v_sort from public.inventory_storage_shelf_types; end if;
  insert into public.inventory_storage_shelf_types(name,color,sort_order,note,created_by_user_id,updated_by_user_id)
  values (v_name, v_color, least(v_sort,100000), v_note, p_actor, p_actor) returning * into v_row;
 else
  update public.inventory_storage_shelf_types
  set name = v_name, color = v_color, note = v_note, sort_order = coalesce(v_sort, v_old.sort_order),
   is_active = coalesce((p_payload->>'is_active')::boolean, v_old.is_active), updated_by_user_id = p_actor
  where id = v_id returning * into v_row;
 end if;
 return to_jsonb(v_row);
exception when unique_violation then
 raise exception '已有名稱為「%」的貨架種類。', v_name;
end $$;

-- 刪除貨架種類：仍有貨架使用時拒絕（可改為停用）。
create function public.delete_storage_shelf_type_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.inventory_storage_shelf_types; v_used integer;
begin
 perform public.inventory_storage_actor_v1(p_actor,'DELETE');
 select * into v_old from public.inventory_storage_shelf_types where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此貨架種類已被其他使用者更新或刪除，請重新載入。';
 end if;
 select count(*) into v_used from public.inventory_storage_floor_blocks where shelf_type_id = p_id;
 if v_used > 0 then raise exception '仍有 % 個貨架使用「%」，請先改為其他種類，或改為停用。', v_used, v_old.name; end if;
 delete from public.inventory_storage_shelf_types where id = p_id;
 return jsonb_build_object('deleted', 1);
end $$;

revoke all on function public.guard_inventory_storage_floor_plan_v1(), public.guard_inventory_storage_floor_block_v1(),
 public.inventory_storage_read_v3(uuid,jsonb), public.save_storage_floor_plan_v1(uuid,jsonb),
 public.save_storage_shelf_type_v1(uuid,jsonb), public.delete_storage_shelf_type_v1(uuid,uuid,integer)
 from public, anon, authenticated;
grant execute on function public.inventory_storage_read_v3(uuid,jsonb), public.save_storage_floor_plan_v1(uuid,jsonb),
 public.save_storage_shelf_type_v1(uuid,jsonb), public.delete_storage_shelf_type_v1(uuid,uuid,integer)
 to service_role;

comment on table public.inventory_storage_shelf_types is '貨架種類（使用者自訂名稱與顏色），平面圖上的貨架以顏色區分。';
comment on table public.inventory_storage_floor_plans is '倉庫平面圖（地板尺寸與格線，每個倉庫一張）。';
comment on table public.inventory_storage_floor_blocks is '平面圖圖塊：貨架（對應排）、走道、區域標示；座標為中心點（公分），可旋轉。';

notify pgrst,'reload schema';
commit;
