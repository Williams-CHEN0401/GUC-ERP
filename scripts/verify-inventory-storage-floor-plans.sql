-- 倉儲配置平面圖資料庫驗證：權限、貨架種類、平面圖建立／更新／版本衝突、地板範圍、排的對應、停用種類、刪除排與倉庫的連動、讀取、稽核與 ACL。
-- 由 verify-inventory-storage-floor-plans-db.mjs 在隔離測試庫同一交易執行，結束一律 ROLLBACK；驗證用角色、帳號、位置、種類與平面圖都不會留下。
create function pg_temp.expect_error(p_sql text, p_pattern text) returns void language plpgsql as $$
begin
 begin
  execute p_sql;
 exception when others then
  if sqlerrm !~ p_pattern then raise exception 'expected error /%/ but got: %', p_pattern, sqlerrm; end if;
  return;
 end;
 raise exception 'expected error /%/ but statement succeeded: %', p_pattern, left(p_sql, 200);
end $$;
create function pg_temp.loc(p_path text) returns uuid language sql as $$
 select p.id from public.inventory_storage_paths_v1() p where p.path_code = p_path
$$;
create function pg_temp.check(p_ok boolean, p_message text) returns void language plpgsql as $$
begin if p_ok is distinct from true then raise exception 'check failed: %', p_message; end if; end $$;
create function pg_temp.shelf(p_row uuid, p_x integer, p_y integer, p_rotation integer default 0, p_type uuid default null, p_id uuid default null) returns jsonb language sql as $$
 select jsonb_strip_nulls(jsonb_build_object('id', p_id, 'kind', 'shelf', 'location_id', p_row, 'shelf_type_id', p_type, 'x_cm', p_x, 'y_cm', p_y, 'width_cm', 300, 'depth_cm', 60, 'rotation', p_rotation))
$$;

do $verify$
declare
 w uuid := gen_random_uuid(); u uuid := gen_random_uuid(); r uuid := gen_random_uuid(); p uuid := gen_random_uuid();
 res jsonb; wh uuid; wh2 uuid; row_a uuid; row_b uuid; row_c uuid; row_x uuid; heavy uuid; cable uuid; b_a uuid; b_b uuid; plan jsonb; n integer;
begin
 insert into public.app_roles(code, name) values ('zz_floor_writer','平面圖驗證寫入'),('zz_floor_updater','平面圖驗證修改'),('zz_floor_reader','平面圖驗證查看'),('zz_floor_picker','平面圖驗證取貨');
 insert into public.role_permissions(role_code, module, can_view, can_create, can_update, can_delete) values
  ('zz_floor_writer','inventory',true,true,true,true),('zz_floor_updater','inventory',true,false,true,false),
  ('zz_floor_reader','inventory',true,false,false,false),('zz_floor_picker','pickups',true,true,false,false);
 insert into auth.users(id, email) select x, 'floor-' || left(x::text, 8) || '@verify.invalid' from unnest(array[w, u, r, p]) x;
 insert into public.app_users(id, auth_user_id, username, display_name, role) values
  (w, w, 'zz-floor-writer', '平面圖驗證寫入員', 'zz_floor_writer'), (u, u, 'zz-floor-updater', '平面圖驗證修改員', 'zz_floor_updater'),
  (r, r, 'zz-floor-reader', '平面圖驗證查看員', 'zz_floor_reader'), (p, p, 'zz-floor-picker', '平面圖驗證取貨員', 'zz_floor_picker');

 res := public.generate_storage_layout_v1(w, '{"warehouse_code":"ZZF","row_codes":["A","B","C"],"bays_per_row":3,"tiers_per_bay":2}');
 res := public.generate_storage_layout_v1(w, '{"warehouse_code":"ZZG","row_codes":["X"],"bays_per_row":1,"tiers_per_bay":1}');
 wh := pg_temp.loc('ZZF'); wh2 := pg_temp.loc('ZZG'); row_a := pg_temp.loc('ZZF-A'); row_b := pg_temp.loc('ZZF-B'); row_c := pg_temp.loc('ZZF-C'); row_x := pg_temp.loc('ZZG-X');
 perform pg_temp.check(wh is not null and row_a is not null and row_c is not null and row_x is not null, 'verification warehouses created');

 -- 1. 權限：查看者與取貨人員不能寫；只有修改權限的人不能建立第一張平面圖、不能新增或刪除種類。
 perform pg_temp.expect_error(format('select public.save_storage_shelf_type_v1(%L, %L)', r, '{"name":"ZZ重型","color":"#3274b9"}'), '沒有倉儲配置新增權限');
 perform pg_temp.expect_error(format('select public.save_storage_shelf_type_v1(%L, %L)', p, '{"name":"ZZ重型","color":"#3274b9"}'), '沒有倉儲配置新增權限');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', u, jsonb_build_object('warehouse_id', wh, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', '[]'::jsonb)), '沒有倉儲配置新增權限');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', r, jsonb_build_object('warehouse_id', wh, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', '[]'::jsonb)), '沒有倉儲配置新增權限');

 -- 2. 貨架種類：名稱不分大小寫不可重複、顏色須為 #rrggbb（大寫轉小寫）。
 res := public.save_storage_shelf_type_v1(w, '{"name":" ZZ重型貨架 ","color":"#3274B9","note":"承重 500 公斤"}'); heavy := (res->>'id')::uuid;
 perform pg_temp.check(res->>'name' = 'ZZ重型貨架' and res->>'color' = '#3274b9' and (res->>'row_version')::int = 1, 'shelf type created ' || res::text);
 res := public.save_storage_shelf_type_v1(w, '{"name":"ZZ線材架","color":"#b7791f"}'); cable := (res->>'id')::uuid;
 perform pg_temp.expect_error(format('select public.save_storage_shelf_type_v1(%L, %L)', w, '{"name":"zz重型貨架","color":"#000000"}'), '已有名稱為「zz重型貨架」的貨架種類');
 perform pg_temp.expect_error(format('select public.save_storage_shelf_type_v1(%L, %L)', w, '{"name":"ZZ紅","color":"red"}'), '請選擇顏色');
 perform pg_temp.expect_error(format('select public.save_storage_shelf_type_v1(%L, %L)', w, jsonb_build_object('id', cable, 'row_version', 9, 'name', 'ZZ')), '已被其他使用者更新');

 -- 3. 建立平面圖：貨架對應此倉庫的排，走道與區域標示可加標籤。
 res := public.save_storage_floor_plan_v1(w, jsonb_build_object('warehouse_id', wh, 'width_cm', 2000, 'depth_cm', 1200, 'grid_cm', 50, 'blocks', jsonb_build_array(
  pg_temp.shelf(row_a, 250, 130, 0, heavy), pg_temp.shelf(row_b, 250, 340, 0, cable),
  jsonb_build_object('kind', 'aisle', 'label', ' 主走道 ', 'x_cm', 1000, 'y_cm', 235, 'width_cm', 2000, 'depth_cm', 150, 'rotation', 0),
  jsonb_build_object('kind', 'zone', 'label', '出入口', 'x_cm', 1900, 'y_cm', 1100, 'width_cm', 200, 'depth_cm', 200, 'rotation', 0))));
 perform pg_temp.check((res->>'inserted')::int = 4 and (res->>'row_version')::int = 1, 'plan created ' || res::text);
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', '[]'::jsonb)), '已被其他使用者建立');
 select e into plan from jsonb_array_elements(public.inventory_storage_read_v3(r, '{}')->'floor_plans') e where e->>'warehouse_id' = wh::text;
 perform pg_temp.check(jsonb_array_length(plan->'blocks') = 4 and plan->>'updated_by_name' = '平面圖驗證寫入員', 'reader sees the plan ' || coalesce(plan::text, 'null'));
 perform pg_temp.check(exists (select 1 from jsonb_array_elements(plan->'blocks') b where b->>'kind' = 'aisle' and b->>'label' = '主走道'), 'labels are trimmed');
 res := public.inventory_storage_read_v3(p, '{}');
 perform pg_temp.check(res ? 'shelf_types' and res ? 'remnants' and res ? 'locations' and (res->'permissions'->>'create')::boolean is false, 'pickup users read v3 without write permissions');
 select (b->>'id')::uuid into b_a from jsonb_array_elements(plan->'blocks') b where b->>'location_id' = row_a::text;
 select (b->>'id')::uuid into b_b from jsonb_array_elements(plan->'blocks') b where b->>'location_id' = row_b::text;

 -- 4. 規則：版本衝突、超出地板（以旋轉後外框計）、同一排重複、別倉庫的排、旋轉角度、走道帶排、不是倉庫。
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 7, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', '[]'::jsonb)), '此平面圖已被其他使用者更新');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', jsonb_build_array(pg_temp.shelf(row_c, 1990, 600)))), '「C 排」超出地板範圍');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', jsonb_build_array(pg_temp.shelf(row_c, 20, 600, 90)))), '「C 排」超出地板範圍');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', jsonb_build_array(pg_temp.shelf(row_c, 300, 600), pg_temp.shelf(row_c, 900, 600)))), '排「C」在平面圖上重複');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', jsonb_build_array(pg_temp.shelf(row_x, 300, 600)))), '貨架須對應此倉庫的排');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', jsonb_build_array(pg_temp.shelf(row_c, 300, 600, 10)))), '旋轉角度須為');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', jsonb_build_array(
  jsonb_build_object('kind', 'aisle', 'location_id', row_c, 'x_cm', 300, 'y_cm', 600, 'width_cm', 300, 'depth_cm', 150, 'rotation', 0)))), '走道與區域標示不能指定排');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', row_a, 'width_cm', 2000, 'depth_cm', 1200, 'blocks', '[]'::jsonb)), '找不到倉庫');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', w, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 99, 'depth_cm', 1200, 'blocks', '[]'::jsonb)), '地板寬、深須為');
 perform pg_temp.expect_error(format('insert into public.inventory_storage_floor_blocks(warehouse_id, kind, location_id, x_cm, y_cm, width_cm, depth_cm, created_by_user_id, updated_by_user_id) values (%L, ''shelf'', %L, 100, 100, 100, 60, %L, %L)', wh, row_x, w, w), '貨架須對應此倉庫的「排」');

 -- 5. 只有修改權限的人可以更新：旋轉 A 排、移除區域標示、新增 C 排；交換兩個貨架對應的排也可以（唯一條件延到交易結束檢查）。
 res := public.save_storage_floor_plan_v1(u, jsonb_build_object('warehouse_id', wh, 'row_version', 1, 'width_cm', 2400, 'depth_cm', 1200, 'grid_cm', 25, 'blocks', jsonb_build_array(
  pg_temp.shelf(row_a, 130, 300, 90, heavy, b_a), pg_temp.shelf(row_b, 250, 340, 0, cable, b_b), pg_temp.shelf(row_c, 700, 700, 45))));
 perform pg_temp.check((res->>'inserted')::int = 1 and (res->>'updated')::int = 1 and (res->>'deleted')::int = 2 and (res->>'row_version')::int = 2, 'plan updated ' || res::text);
 res := public.save_storage_floor_plan_v1(u, jsonb_build_object('warehouse_id', wh, 'row_version', 2, 'width_cm', 2400, 'depth_cm', 1200, 'grid_cm', 25, 'blocks', jsonb_build_array(
  pg_temp.shelf(row_b, 130, 300, 90, heavy, b_a), pg_temp.shelf(row_a, 250, 340, 0, cable, b_b))));
 perform pg_temp.check((res->>'updated')::int = 2 and (res->>'row_version')::int = 3, 'rows swapped between saved shelves ' || res::text);
 perform pg_temp.check((select location_id from public.inventory_storage_floor_blocks where id = b_a) = row_b, 'swap stored');

 -- 6. 停用與刪除種類：使用中不能刪除；停用後已使用的貨架可保留，新的貨架不能再選。
 perform pg_temp.expect_error(format('select public.delete_storage_shelf_type_v1(%L, %L, 1)', w, cable), '仍有 1 個貨架使用「ZZ線材架」');
 perform pg_temp.expect_error(format('select public.delete_storage_shelf_type_v1(%L, %L, 1)', u, cable), '沒有倉儲配置刪除權限');
 res := public.save_storage_shelf_type_v1(u, jsonb_build_object('id', cable, 'row_version', 1, 'is_active', false));
 perform pg_temp.check(not (res->>'is_active')::boolean and res->>'name' = 'ZZ線材架' and (res->>'row_version')::int = 2, 'type deactivated keeps its name ' || res::text);
 res := public.save_storage_floor_plan_v1(u, jsonb_build_object('warehouse_id', wh, 'row_version', 3, 'width_cm', 2400, 'depth_cm', 1200, 'grid_cm', 25, 'blocks', jsonb_build_array(
  pg_temp.shelf(row_b, 130, 300, 90, heavy, b_a), pg_temp.shelf(row_a, 250, 340, 0, cable, b_b))));
 perform pg_temp.check((res->>'row_version')::int = 4, 'a shelf keeps its inactive type');
 perform pg_temp.expect_error(format('select public.save_storage_floor_plan_v1(%L, %L)', u, jsonb_build_object('warehouse_id', wh, 'row_version', 4, 'width_cm', 2400, 'depth_cm', 1200, 'blocks', jsonb_build_array(
  pg_temp.shelf(row_b, 130, 300, 90, heavy, b_a), pg_temp.shelf(row_a, 250, 340, 0, cable, b_b), pg_temp.shelf(row_c, 900, 900, 0, cable)))), '貨架種類不存在或已停用');

 -- 7. 刪除排：該排的貨架從平面圖移除；刪除倉庫：整張平面圖一起移除。種類不再使用後可以刪除。
 res := public.delete_storage_location_v1(w, row_a, (select row_version from public.inventory_storage_locations where id = row_a));
 perform pg_temp.check(not exists (select 1 from public.inventory_storage_floor_blocks where id = b_b), 'deleting a row removes its shelf block');
 res := public.delete_storage_shelf_type_v1(w, cable, 2);
 perform pg_temp.check(not exists (select 1 from public.inventory_storage_shelf_types where id = cable), 'unused type deleted');
 res := public.delete_storage_location_v1(w, wh, (select row_version from public.inventory_storage_locations where id = wh));
 perform pg_temp.check(not exists (select 1 from public.inventory_storage_floor_plans where warehouse_id = wh) and not exists (select 1 from public.inventory_storage_floor_blocks where warehouse_id = wh), 'deleting a warehouse removes its plan');

 -- 8. 稽核、ACL、RLS。
 select count(*) into n from public.audit_logs where entity_type in ('inventory_storage_shelf_types','inventory_storage_floor_plans','inventory_storage_floor_blocks') and created_at >= now() and actor in ('zz-floor-writer','zz-floor-updater');
 perform pg_temp.check(n >= 15, 'audit rows recorded: ' || n);
 perform pg_temp.check(not has_table_privilege('authenticated', 'public.inventory_storage_floor_blocks', 'SELECT')
  and not has_table_privilege('anon', 'public.inventory_storage_shelf_types', 'SELECT')
  and has_table_privilege('service_role', 'public.inventory_storage_floor_plans', 'INSERT'), 'table privileges');
 perform pg_temp.check(not has_function_privilege('anon', 'public.save_storage_floor_plan_v1(uuid,jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.inventory_storage_read_v3(uuid,jsonb)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.delete_storage_shelf_type_v1(uuid,uuid,integer)', 'EXECUTE'), 'function privileges');
 perform pg_temp.check((select bool_and(relrowsecurity) from pg_class where oid in ('public.inventory_storage_shelf_types'::regclass, 'public.inventory_storage_floor_plans'::regclass, 'public.inventory_storage_floor_blocks'::regclass)), 'row level security enabled');

 raise notice 'inventory storage floor plan checks passed';
end $verify$;
