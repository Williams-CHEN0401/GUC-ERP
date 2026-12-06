-- 倉儲配置餘料箱位置資料庫驗證：權限、指定／移架／備註／移除、已用完的餘料箱、種類不符、停用層、讀取與歷程、稽核、ACL 與庫存帳不變。
-- 由 verify-inventory-storage-remnants-db.mjs 在隔離測試庫同一交易執行，結束一律 ROLLBACK；驗證用角色、帳號、位置與位置紀錄都不會留下。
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
 w uuid := gen_random_uuid(); r uuid := gen_random_uuid(); p uuid := gen_random_uuid();
 res jsonb; t1 uuid; t2 uuid; t3 uuid; box1 uuid; box2 uuid; box3 uuid; used uuid; plain uuid; item1 uuid; cat_other uuid;
 pl1 jsonb; pl2 jsonb; n integer; ledger_before text; ledger_after text; entry jsonb;
begin
 insert into public.app_roles(code, name) values ('zz_remnant_writer','餘料箱驗證寫入'),('zz_remnant_reader','餘料箱驗證查看'),('zz_remnant_picker','餘料箱驗證取貨');
 insert into public.role_permissions(role_code, module, can_view, can_create, can_update, can_delete) values
  ('zz_remnant_writer','inventory',true,true,true,true),('zz_remnant_reader','inventory',true,false,false,false),('zz_remnant_picker','pickups',true,true,false,false);
 insert into auth.users(id, email) select u, 'remnant-' || left(u::text, 8) || '@verify.invalid' from unnest(array[w, r, p]) u;
 insert into public.app_users(id, auth_user_id, username, display_name, role) values
  (w, w, 'zz-remnant-writer', '餘料箱驗證寫入員', 'zz_remnant_writer'), (r, r, 'zz-remnant-reader', '餘料箱驗證查看員', 'zz_remnant_reader'),
  (p, p, 'zz-remnant-picker', '餘料箱驗證取貨員', 'zz_remnant_picker');

 -- 既有資料中三個仍有剩餘米數的有效餘料箱；已用完的餘料箱與非餘料箱的入庫明細（有的話）。
 select l.id into box1 from public.site_return_lines l join public.site_return_documents d on d.id = l.document_id
  where l.is_remnant_box and d.status = 'active' and public.inventory_remnant_balance_v1(l.id) > 0 order by l.id limit 1;
 select l.id into box2 from public.site_return_lines l join public.site_return_documents d on d.id = l.document_id
  where l.is_remnant_box and d.status = 'active' and public.inventory_remnant_balance_v1(l.id) > 0 order by l.id offset 1 limit 1;
 select l.id into box3 from public.site_return_lines l join public.site_return_documents d on d.id = l.document_id
  where l.is_remnant_box and d.status = 'active' and public.inventory_remnant_balance_v1(l.id) > 0 order by l.id offset 2 limit 1;
 perform pg_temp.check(box1 is not null and box2 is not null and box3 is not null, 'need three remnant boxes with metres left');
 select l.id into used from public.site_return_lines l where l.is_remnant_box and public.inventory_remnant_balance_v1(l.id) <= 0 order by l.id limit 1;
 select l.id into plain from public.site_return_lines l where not l.is_remnant_box order by l.id limit 1;
 select inventory_item_id into item1 from public.site_return_lines where id = box2;
 select id into strict cat_other from public.product_categories where is_active and id <> (select category_id from public.inventory_items where id = item1) order by id limit 1;
 select md5(coalesce((select string_agg(to_jsonb(l)::text, '' order by l.id) from public.site_return_lines l), '')
  || coalesce((select string_agg(to_jsonb(i)::text, '' order by i.id) from public.inventory_items i), '')
  || (select count(*) from public.pickup_records) || '/' || (select count(*) from public.stock_adjustments) || '/' || (select count(*) from public.stock_receipts))
  into ledger_before;

 res := public.generate_storage_layout_v1(w, '{"warehouse_code":"ZZR","row_codes":["A"],"bays_per_row":1,"tiers_per_bay":3}');
 t1 := pg_temp.loc('ZZR-A-1-1'); t2 := pg_temp.loc('ZZR-A-1-2'); t3 := pg_temp.loc('ZZR-A-1-3');
 perform pg_temp.check(t1 is not null and t2 is not null and t3 is not null, 'verification tiers created');

 -- 1. 權限：只有 inventory 新增／修改／刪除權限可寫；查看者與取貨人員只能讀。
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', r, jsonb_build_object('remnant_line_id', box1, 'location_id', t1)), '沒有倉儲配置新增權限');
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', p, jsonb_build_object('remnant_line_id', box1, 'location_id', t1)), '沒有倉儲配置新增權限');

 -- 2. 指定：一箱一個位置；重複指定、非餘料箱、找不到的明細都拒絕。
 res := public.save_storage_remnant_placement_v1(w, jsonb_build_object('remnant_line_id', box1, 'location_id', t1, 'note', '  靠牆  '));
 pl1 := res->'placement';
 perform pg_temp.check(res->>'path_code' = 'ZZR-A-1-1' and pl1->>'note' = '靠牆' and (pl1->>'row_version')::int = 1, 'first placement ' || res::text);
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('remnant_line_id', box1, 'location_id', t2)), '已放在 ZZR-A-1-1，請改用移架');
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('remnant_line_id', gen_random_uuid(), 'location_id', t2)), '請選擇餘料箱');
 if plain is not null then
  perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('remnant_line_id', plain, 'location_id', t2)), '請選擇餘料箱');
 end if;
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('remnant_line_id', box3, 'location_id', pg_temp.loc('ZZR-A-1'))), '請選擇要放入的層');
 if used is not null then
  perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('remnant_line_id', used, 'location_id', t2)), '已用完');
 end if;

 -- 3. 種類不符：層有規劃種類且不含此品項種類時，需確認後才放入。
 perform public.set_storage_location_categories_v1(w, jsonb_build_object('mode','replace','location_ids',jsonb_build_array(t2),'category_ids',jsonb_build_array(cat_other)));
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('remnant_line_id', box2, 'location_id', t2)), '^種類不符：');
 res := public.save_storage_remnant_placement_v1(w, jsonb_build_object('remnant_line_id', box2, 'location_id', t2, 'confirm_category_mismatch', true));
 pl2 := res->'placement';
 perform pg_temp.check(pl2->>'location_id' = t2::text, 'confirmed mismatch placement');

 -- 4. 移架與備註：版本不符拒絕；移到停用的層拒絕；成功時版本遞增。
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('id', pl1->>'id', 'row_version', 9, 'location_id', t3)), '已被其他使用者更新或移除');
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', r, jsonb_build_object('id', pl1->>'id', 'row_version', 1, 'location_id', t3)), '沒有倉儲配置修改權限');
 res := public.save_storage_remnant_placement_v1(w, jsonb_build_object('id', pl1->>'id', 'row_version', 1, 'location_id', t3));
 pl1 := res->'placement';
 perform pg_temp.check(pl1->>'location_id' = t3::text and (pl1->>'row_version')::int = 2 and pl1->>'note' = '靠牆', 'moved keeps the note ' || res::text);
 res := public.save_storage_remnant_placement_v1(w, jsonb_build_object('id', pl1->>'id', 'row_version', 2, 'note', '上層'));
 pl1 := res->'placement';
 perform pg_temp.check(pl1->>'location_id' = t3::text and pl1->>'note' = '上層', 'note updated');
 update public.inventory_storage_locations set is_active = false where id = t1;
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('id', pl1->>'id', 'row_version', pl1->>'row_version', 'location_id', t1)), '已停用');
 perform pg_temp.expect_error(format('select public.save_storage_remnant_placement_v1(%L, %L)', w, jsonb_build_object('remnant_line_id', box3, 'location_id', t1)), '已停用');
 update public.inventory_storage_locations set is_active = true where id = t1;
 perform pg_temp.expect_error('update public.inventory_storage_remnant_placements set remnant_line_id = ''' || box3 || ''' where id = ''' || (pl1->>'id') || '''', '不可變更');

 -- 5. 讀取：查看者與取貨人員都看得到餘料箱與位置；未指定且仍有米數的餘料箱也列出（placement 為 null），已用完且未指定的不列出。
 foreach n in array array[1, 2] loop
  res := public.inventory_storage_read_v2((array[r, p])[n], '{}');
  perform pg_temp.check(res ? 'locations' and res ? 'assignments' and res ? 'permissions', 'v2 keeps the v1 fields');
  select e into entry from jsonb_array_elements(res->'remnants') e where e->>'id' = box1::text;
  perform pg_temp.check(entry->'placement'->>'location_id' = t3::text and entry->'placement'->>'note' = '上層' and (entry->>'remaining_meters')::numeric > 0
   and entry->>'label' <> '' and entry->>'document_no' <> '', 'box1 listed with placement ' || coalesce(entry::text, 'null'));
  select e into entry from jsonb_array_elements(res->'remnants') e where e->>'id' = box3::text;
  perform pg_temp.check(entry is not null and entry->'placement' = 'null'::jsonb, 'unplaced box listed without placement');
  if used is not null then
   perform pg_temp.check(not exists (select 1 from jsonb_array_elements(res->'remnants') e where e->>'id' = used::text), 'used-up unplaced box not listed');
  end if;
 end loop;
 perform pg_temp.check((public.inventory_storage_read_v2(p, '{}')->'permissions'->>'create')::boolean is false, 'picker cannot create');
 perform pg_temp.expect_error(format('select public.inventory_storage_read_v2(%L, %L)', p, jsonb_build_object('history_id', t3)), '歷程查看權限');

 -- 6. 歷程：層的歷程同時列出品項上架與餘料箱位置，並附上餘料箱名稱。
 res := public.inventory_storage_read_v2(r, jsonb_build_object('history_id', t3));
 perform pg_temp.check(exists (select 1 from jsonb_array_elements(res->'history') e where e->>'entity_type' = 'inventory_storage_remnant_placements'
  and e->>'remnant_label' <> '' and (e->>'inventory_item_id')::uuid is not null), 'remnant history ' || res::text);
 perform pg_temp.check(exists (select 1 from jsonb_array_elements(res->'history') e where e->>'entity_type' = 'inventory_storage_locations'), 'location history kept');

 -- 7. 有餘料箱的層不能被刪除（沿用既有刪除規則：改為停用）。
 res := public.delete_storage_location_v1(w, t3, (select row_version from public.inventory_storage_locations where id = t3));
 perform pg_temp.check((res->>'deactivated')::boolean and exists (select 1 from public.inventory_storage_locations where id = t3), 'tier with a box is deactivated, not deleted ' || res::text);
 update public.inventory_storage_locations set is_active = true where id = t3;

 -- 8. 移除：版本不符與沒有刪除權限都拒絕；移除後餘料箱回到未指定。
 perform pg_temp.expect_error(format('select public.delete_storage_remnant_placement_v1(%L, %L, 99)', w, pl2->>'id'), '已被其他使用者更新或移除');
 perform pg_temp.expect_error(format('select public.delete_storage_remnant_placement_v1(%L, %L, 1)', r, pl2->>'id'), '沒有倉儲配置刪除權限');
 res := public.delete_storage_remnant_placement_v1(w, (pl2->>'id')::uuid, 1);
 perform pg_temp.check((res->>'deleted')::int = 1 and not exists (select 1 from public.inventory_storage_remnant_placements where remnant_line_id = box2), 'placement removed');

 -- 9. 庫存帳、品項與入庫明細都沒有被修改。
 select md5(coalesce((select string_agg(to_jsonb(l)::text, '' order by l.id) from public.site_return_lines l), '')
  || coalesce((select string_agg(to_jsonb(i)::text, '' order by i.id) from public.inventory_items i), '')
  || (select count(*) from public.pickup_records) || '/' || (select count(*) from public.stock_adjustments) || '/' || (select count(*) from public.stock_receipts))
  into ledger_after;
 perform pg_temp.check(ledger_before = ledger_after, 'remnant lines, items and stock ledgers unchanged by placements');

 -- 10. 稽核、ACL、RLS 與外鍵。
 select count(*) into n from public.audit_logs where entity_type = 'inventory_storage_remnant_placements' and created_at >= now() and actor = 'zz-remnant-writer';
 perform pg_temp.check(n >= 5, 'audit rows recorded: ' || n);
 perform pg_temp.check(not has_table_privilege('authenticated', 'public.inventory_storage_remnant_placements', 'SELECT')
  and not has_table_privilege('anon', 'public.inventory_storage_remnant_placements', 'SELECT')
  and has_table_privilege('service_role', 'public.inventory_storage_remnant_placements', 'INSERT'), 'table privileges');
 perform pg_temp.check(not has_function_privilege('anon', 'public.save_storage_remnant_placement_v1(uuid,jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.inventory_storage_read_v2(uuid,jsonb)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.delete_storage_remnant_placement_v1(uuid,uuid,integer)', 'EXECUTE'), 'function privileges');
 perform pg_temp.check((select relrowsecurity from pg_class where oid = 'public.inventory_storage_remnant_placements'::regclass), 'row level security enabled');
 perform pg_temp.check((select confdeltype from pg_constraint where conrelid = 'public.inventory_storage_remnant_placements'::regclass and confrelid = 'public.site_return_lines'::regclass) = 'c',
  'remnant line FK cascades so existing return flows are never blocked');

 raise notice 'inventory storage remnant checks passed';
end $verify$;
