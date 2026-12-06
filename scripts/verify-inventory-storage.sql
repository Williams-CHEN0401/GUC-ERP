-- 倉儲配置第一階段資料庫驗證：快速建立、權限、規劃種類、指定／移架／主要位置、停用、刪除規則、稽核、ACL 與庫存帳不變。
-- 由 verify-inventory-storage-db.mjs 在隔離測試庫同一交易執行，結束一律 ROLLBACK；驗證用角色、帳號與位置都不會留下。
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

do $verify$
declare
 w uuid := gen_random_uuid(); r uuid := gen_random_uuid(); p uuid := gen_random_uuid(); x uuid := gen_random_uuid();
 cat_a uuid; cat_b uuid; item1 uuid; item2 uuid; item3 uuid; item4 uuid;
 res jsonb; wh uuid; t111 uuid; t112 uuid; t113 uuid; t121 uuid; bay11 uuid; row_b uuid; tb11 uuid;
 a_item1 jsonb; a_item1_b jsonb; a_item3 jsonb; a_item2 jsonb; n integer; stale integer; ledger_before text; ledger_after text;
 layout constant jsonb := '{"warehouse_code":"zz1","row_codes":["a","b","c"],"bays_per_row":3,"tiers_per_bay":3}';
begin
 -- 驗證用角色與帳號（交易結束即回復）。
 insert into public.app_roles(code, name) values
  ('zz_storage_writer','倉儲驗證寫入'),('zz_storage_reader','倉儲驗證查看'),('zz_storage_picker','倉儲驗證取貨'),('zz_storage_noweb','倉儲驗證無網站');
 insert into public.role_permissions(role_code, module, can_view, can_create, can_update, can_delete) values
  ('zz_storage_writer','inventory',true,true,true,true),('zz_storage_reader','inventory',true,false,false,false),
  ('zz_storage_picker','pickups',true,true,false,false),('zz_storage_noweb','inventory',true,true,true,true),('zz_storage_noweb','website_erp',false,false,false,false);
 insert into auth.users(id, email) select u, 'storage-' || left(u::text, 8) || '@verify.invalid' from unnest(array[w, r, p, x]) u;
 insert into public.app_users(id, auth_user_id, username, display_name, role) values
  (w, w, 'zz-storage-writer', '倉儲驗證寫入員', 'zz_storage_writer'), (r, r, 'zz-storage-reader', '倉儲驗證查看員', 'zz_storage_reader'),
  (p, p, 'zz-storage-picker', '倉儲驗證取貨員', 'zz_storage_picker'), (x, x, 'zz-storage-noweb', '倉儲驗證無網站', 'zz_storage_noweb');

 -- 兩個各有至少兩個啟用品項的種類。
 select i.category_id into strict cat_a from public.inventory_items i join public.product_categories c on c.id = i.category_id and c.is_active
  where i.inventory_status = 'active' group by i.category_id having count(*) >= 2 order by count(*) desc, i.category_id limit 1;
 select i.category_id into strict cat_b from public.inventory_items i join public.product_categories c on c.id = i.category_id and c.is_active
  where i.inventory_status = 'active' and i.category_id <> cat_a group by i.category_id having count(*) >= 2 order by count(*) desc, i.category_id limit 1;
 select id into strict item1 from public.inventory_items where category_id = cat_a and inventory_status = 'active' order by inventory_code, id limit 1;
 select id into strict item3 from public.inventory_items where category_id = cat_a and inventory_status = 'active' order by inventory_code, id offset 1 limit 1;
 select id into strict item2 from public.inventory_items where category_id = cat_b and inventory_status = 'active' order by inventory_code, id limit 1;
 select id into strict item4 from public.inventory_items where category_id = cat_b and inventory_status = 'active' order by inventory_code, id offset 1 limit 1;
 select md5(coalesce((select string_agg(to_jsonb(i)::text, '' order by i.id) from public.inventory_items i), '')
  || (select count(*) from public.pickup_records) || '/' || (select count(*) from public.stock_receipts) || '/' || (select count(*) from public.stock_adjustments))
  into ledger_before;

 -- 1. 快速建立：1 倉庫、3 排、9 組、27 層；重複執行不新增；補建只建立缺少的節點。
 res := public.generate_storage_layout_v1(w, layout);
 perform pg_temp.check(res->'created' = '{"warehouse":1,"row":3,"bay":9,"tier":27}'::jsonb, 'first layout counts ' || res::text);
 wh := (res->>'warehouse_id')::uuid;
 res := public.generate_storage_layout_v1(w, layout);
 perform pg_temp.check(res->'created' = '{"warehouse":0,"row":0,"bay":0,"tier":0}'::jsonb, 'layout is idempotent ' || res::text);
 res := public.generate_storage_layout_v1(w, '{"warehouse_code":"ZZ1","row_codes":["A","D"],"bays_per_row":4,"tiers_per_bay":3}');
 perform pg_temp.check(res->'created' = '{"warehouse":0,"row":1,"bay":5,"tier":15}'::jsonb, 'layout fills only missing nodes ' || res::text);
 perform pg_temp.check((select name from public.inventory_storage_locations where id = wh) = 'ZZ1 倉庫', 'default warehouse name');
 t111 := pg_temp.loc('ZZ1-A-1-1'); t112 := pg_temp.loc('ZZ1-A-1-2'); t113 := pg_temp.loc('ZZ1-A-1-3'); t121 := pg_temp.loc('ZZ1-A-2-1');
 bay11 := pg_temp.loc('ZZ1-A-1'); row_b := pg_temp.loc('ZZ1-B'); tb11 := pg_temp.loc('ZZ1-B-1-1');
 perform pg_temp.check(t111 is not null and tb11 is not null and pg_temp.loc('ZZ1-D-4-3') is not null, 'path codes resolve');
 perform pg_temp.expect_error(format('select public.generate_storage_layout_v1(%L, %L)', w, '{"warehouse_code":"ZZ2","row_codes":["A","a"],"bays_per_row":1,"tiers_per_bay":1}'), '不重複');
 perform pg_temp.expect_error(format('select public.generate_storage_layout_v1(%L, %L)', w, '{"warehouse_code":"ZZ2","row_codes":["A"],"bays_per_row":21,"tiers_per_bay":1}'), '每排組數');

 -- 2. 權限：查看者、取貨人員、ERP 網站被拒的帳號都不能寫；取貨人員可唯讀查看但不能看歷程。
 foreach n in array array[1, 2, 3] loop
  perform pg_temp.expect_error(format('select public.generate_storage_layout_v1(%L, %L)', (array[r, p, x])[n], '{"warehouse_code":"ZZ9","row_codes":["A"],"bays_per_row":1,"tiers_per_bay":1}'), '沒有倉儲配置新增權限');
  perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', (array[r, p, x])[n], jsonb_build_object('location_id', t111, 'inventory_item_ids', jsonb_build_array(item1))), '沒有倉儲配置新增權限');
  perform pg_temp.expect_error(format('select public.delete_storage_location_v1(%L, %L, 1)', (array[r, p, x])[n], t111), '沒有倉儲配置刪除權限');
 end loop;
 res := public.inventory_storage_read_v1(p, '{}');
 perform pg_temp.check(res->'permissions' = '{"manage":false,"create":false,"update":false,"delete":false}'::jsonb, 'picker is read-only ' || (res->'permissions')::text);
 perform pg_temp.check(jsonb_array_length(res->'locations') >= 55, 'picker sees the layout');
 perform pg_temp.expect_error(format('select public.inventory_storage_read_v1(%L, %L)', p, jsonb_build_object('history_id', t111)), '歷程查看權限');
 perform pg_temp.expect_error(format('select public.inventory_storage_read_v1(%L, %L)', x, '{}'), '沒有倉儲配置查看權限');
 res := public.inventory_storage_read_v1(r, '{}');
 perform pg_temp.check(res->'permissions' = '{"manage":true,"create":false,"update":false,"delete":false}'::jsonb, 'reader permissions');

 -- 3. 結構規則：層級與上層不可變更、上層種類必須正確、同一層級代碼不可重複。
 perform pg_temp.expect_error(format('select public.save_storage_location_v1(%L, %L)', w, jsonb_build_object('id', t111, 'row_version', 1, 'kind', 'bay')), '不可變更');
 perform pg_temp.expect_error(format('select public.save_storage_location_v1(%L, %L)', w, jsonb_build_object('kind', 'row', 'parent_id', bay11, 'code', 'Q')), '位置層級不正確');
 perform pg_temp.expect_error(format('select public.save_storage_location_v1(%L, %L)', w, jsonb_build_object('kind', 'tier', 'parent_id', bay11, 'code', '2')), '同一層級已有代碼');
 res := public.save_storage_location_v1(w, jsonb_build_object('kind', 'tier', 'parent_id', bay11, 'code', '4', 'name', '頂層'));
 perform pg_temp.check(res->>'path_code' = 'ZZ1-A-1-4' and (res->>'sort_order')::int = 4, 'new tier appended ' || res::text);
 perform public.delete_storage_location_v1(w, (res->>'id')::uuid, (res->>'row_version')::int);

 -- 4. 規劃種類：只能設在層；replace 可清空。
 res := public.set_storage_location_categories_v1(w, jsonb_build_object('location_ids', jsonb_build_array(t111, t112, t113), 'category_ids', jsonb_build_array(cat_a)));
 perform pg_temp.check((res->>'added')::int = 3, 'categories added ' || res::text);
 perform pg_temp.expect_error(format('select public.set_storage_location_categories_v1(%L, %L)', w, jsonb_build_object('location_ids', jsonb_build_array(bay11), 'category_ids', jsonb_build_array(cat_a))), '只能設定在「層」');
 res := public.set_storage_location_categories_v1(w, jsonb_build_object('location_ids', jsonb_build_array(t113), 'category_ids', '[]'::jsonb));
 perform pg_temp.check((res->>'removed')::int = 1, 'replace with empty list clears the plan');

 -- 5. 指定：第一個位置自動為主要；種類不符需確認；不可重複；可多處，主要位置唯一。
 res := public.save_storage_assignment_v1(w, jsonb_build_object('location_id', t111, 'inventory_item_ids', jsonb_build_array(item1, item3, item1)));
 perform pg_temp.check(jsonb_array_length(res->'assignments') = 2 and res->>'path_code' = 'ZZ1-A-1-1', 'two items assigned ' || res::text);
 perform pg_temp.check((select bool_and(is_primary) from public.inventory_storage_assignments where location_id = t111), 'first locations become primary');
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', w, jsonb_build_object('location_id', t111, 'inventory_item_ids', jsonb_build_array(item2))), '^種類不符：');
 res := public.save_storage_assignment_v1(w, jsonb_build_object('location_id', t111, 'inventory_item_ids', jsonb_build_array(item2), 'confirm_category_mismatch', true));
 a_item2 := res->'assignments'->0;
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', w, jsonb_build_object('location_id', t111, 'inventory_item_ids', jsonb_build_array(item1))), '以下品項已在 ZZ1-A-1-1');
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', w, jsonb_build_object('location_id', bay11, 'inventory_item_ids', jsonb_build_array(item1))), '請選擇要放入的層');
 res := public.save_storage_assignment_v1(w, jsonb_build_object('location_id', t121, 'inventory_item_ids', jsonb_build_array(item1), 'note', '補貨區'));
 a_item1_b := res->'assignments'->0;
 perform pg_temp.check((a_item1_b->>'is_primary')::boolean = false and a_item1_b->>'note' = '補貨區', 'second location is not primary');
 res := public.save_storage_assignment_v1(w, jsonb_build_object('id', a_item1_b->>'id', 'row_version', (a_item1_b->>'row_version')::int, 'is_primary', true));
 perform pg_temp.check((select count(*) from public.inventory_storage_assignments where inventory_item_id = item1 and is_primary) = 1
  and (select location_id from public.inventory_storage_assignments where inventory_item_id = item1 and is_primary) = t121, 'primary moved to ZZ1-A-2-1');
 stale := (a_item1_b->>'row_version')::int;
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', w, jsonb_build_object('id', a_item1_b->>'id', 'row_version', stale, 'note', 'x')), '其他使用者');
 select to_jsonb(a) into a_item3 from public.inventory_storage_assignments a where a.inventory_item_id = item3;
 res := public.save_storage_assignment_v1(w, jsonb_build_object('id', a_item3->>'id', 'row_version', (a_item3->>'row_version')::int, 'location_id', t113));
 perform pg_temp.check(res->>'path_code' = 'ZZ1-A-1-3', 'move to unplanned tier');
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', w, jsonb_build_object('id', a_item2->>'id', 'row_version', (a_item2->>'row_version')::int, 'location_id', t112)), '^種類不符：');
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', r, jsonb_build_object('id', a_item2->>'id', 'row_version', (a_item2->>'row_version')::int, 'note', 'x')), '沒有倉儲配置修改權限');

 -- 6. 停用：子層一併視為停用，不能放入；快速建立不補建停用的排；重新啟用恢復。
 res := public.save_storage_location_v1(w, jsonb_build_object('id', row_b, 'row_version', (select row_version from public.inventory_storage_locations where id = row_b), 'is_active', false));
 perform pg_temp.check((res->>'is_active')::boolean = false, 'row deactivated');
 perform pg_temp.check(not public.inventory_storage_active_v1(tb11), 'child tier inherits inactive state');
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', w, jsonb_build_object('location_id', tb11, 'inventory_item_ids', jsonb_build_array(item4))), '已停用');
 res := public.generate_storage_layout_v1(w, '{"warehouse_code":"ZZ1","row_codes":["B"],"bays_per_row":5,"tiers_per_bay":3}');
 perform pg_temp.check(res->'created' = '{"warehouse":0,"row":0,"bay":0,"tier":0}'::jsonb, 'inactive row is not filled ' || res::text);
 perform public.save_storage_location_v1(w, jsonb_build_object('id', row_b, 'row_version', (select row_version from public.inventory_storage_locations where id = row_b), 'is_active', true));
 perform pg_temp.check(public.inventory_storage_active_v1(tb11), 'reactivated');

 -- 7. 刪除：子樹仍有品項就拒絕並列出層；移除主要位置時遞補；清空後整組刪除，規劃種類一併刪除。
 perform pg_temp.expect_error(format('select public.delete_storage_location_v1(%L, %L, %s)', w, bay11, (select row_version from public.inventory_storage_locations where id = bay11)), '以下層仍有品項.*ZZ1-A-1-1（2 項）.*ZZ1-A-1-3（1 項）');
 select to_jsonb(a) into a_item1 from public.inventory_storage_assignments a where a.inventory_item_id = item1 and a.is_primary;
 res := public.delete_storage_assignment_v1(w, (a_item1->>'id')::uuid, (a_item1->>'row_version')::int);
 perform pg_temp.check((res->>'promoted_id')::uuid = (select id from public.inventory_storage_assignments where inventory_item_id = item1 and location_id = t111), 'primary promoted ' || res::text);
 perform pg_temp.check((select is_primary from public.inventory_storage_assignments where inventory_item_id = item1), 'remaining location is primary');
 perform public.delete_storage_assignment_v1(w, a.id, a.row_version) from public.inventory_storage_assignments a where a.location_id in (t111, t113);
 res := public.delete_storage_location_v1(w, bay11, (select row_version from public.inventory_storage_locations where id = bay11));
 perform pg_temp.check(res = '{"deleted":4,"deactivated":false}'::jsonb, 'bay and three tiers deleted ' || res::text);
 perform pg_temp.check(not exists (select 1 from public.inventory_storage_location_categories where location_id in (t111, t112, t113)), 'tier plans cascade');

 -- 8. 停用的品項不能新增指定（已指定的保留）。
 perform pg_temp.check(public.save_storage_assignment_v1(w, jsonb_build_object('location_id', t121, 'inventory_item_ids', jsonb_build_array(item4))) ? 'assignments', 'item4 assigned');
 select md5(coalesce((select string_agg(to_jsonb(i)::text, '' order by i.id) from public.inventory_items i), '')
  || (select count(*) from public.pickup_records) || '/' || (select count(*) from public.stock_receipts) || '/' || (select count(*) from public.stock_adjustments))
  into ledger_after;
 perform pg_temp.check(ledger_before = ledger_after, 'inventory items and stock ledgers unchanged by storage operations');
 update public.inventory_items set inventory_status = 'inactive' where id = item3;
 perform pg_temp.expect_error(format('select public.save_storage_assignment_v1(%L, %L)', w, jsonb_build_object('location_id', t121, 'inventory_item_ids', jsonb_build_array(item3))), '已停用的品項不能上架');
 perform pg_temp.check(exists (select 1 from public.inventory_storage_assignments where inventory_item_id = item4), 'existing assignments kept');

 -- 9. 稽核與歷程：寫入都有 audit_logs，操作者為驗證帳號；歷程可依層讀取。
 select count(*) into n from public.audit_logs where entity_type in ('inventory_storage_locations','inventory_storage_location_categories','inventory_storage_assignments')
  and created_at >= now() and actor = 'zz-storage-writer';
 perform pg_temp.check(n >= 60, 'audit rows recorded: ' || n);
 res := public.inventory_storage_read_v1(r, jsonb_build_object('history_id', t121));
 perform pg_temp.check(jsonb_array_length(res->'history') >= 4, 'tier history ' || jsonb_array_length(res->'history'));

 -- 10. ACL：只有 service_role（gateway）可存取；RLS 開啟。
 perform pg_temp.check(not has_table_privilege('authenticated', 'public.inventory_storage_locations', 'SELECT')
  and not has_table_privilege('anon', 'public.inventory_storage_assignments', 'SELECT')
  and has_table_privilege('service_role', 'public.inventory_storage_assignments', 'INSERT'), 'table privileges');
 perform pg_temp.check(not has_function_privilege('anon', 'public.save_storage_assignment_v1(uuid,jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.inventory_storage_read_v1(uuid,jsonb)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.generate_storage_layout_v1(uuid,jsonb)', 'EXECUTE'), 'function privileges');
 perform pg_temp.check((select bool_and(relrowsecurity) from pg_class where oid in ('public.inventory_storage_locations'::regclass,
  'public.inventory_storage_location_categories'::regclass, 'public.inventory_storage_assignments'::regclass)), 'row level security enabled');

 raise notice 'inventory storage checks passed';
end $verify$;
