-- 工具領用單資料庫驗證：權限（取貨模組、ERP 登入）、工具／貨車／領用單新增修改刪除、領用數量、歸還、停用與稽核。
-- 由 verify-tool-checkouts-db.mjs 在測試資料庫的單一交易內執行，結束後 ROLLBACK，不留下任何資料。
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
create function pg_temp.check(p_ok boolean, p_message text) returns void language plpgsql as $$
begin if p_ok is distinct from true then raise exception 'check failed: %', p_message; end if; end $$;

do $verify$
declare
 w uuid := gen_random_uuid(); r uuid := gen_random_uuid(); c uuid := gen_random_uuid(); n uuid := gen_random_uuid(); x uuid := gen_random_uuid();
 b1 uuid := gen_random_uuid(); b2 uuid := gen_random_uuid(); gone uuid := gen_random_uuid();
 today date := public.tool_checkout_today_v1(); res jsonb; v1 uuid; v2 uuid; t_drill uuid; t_meter uuid; t_spare uuid;
 d1 uuid := gen_random_uuid(); d2 uuid := gen_random_uuid(); d3 uuid := gen_random_uuid(); ver integer; cnt integer; doc_no text;
 audit_before bigint;
begin
 select count(*) into audit_before from public.audit_logs;
 insert into public.app_roles(code, name) values
  ('zz_tool_writer','工具驗證寫入'),('zz_tool_reader','工具驗證查看'),('zz_tool_creator','工具驗證新增'),('zz_tool_none','工具驗證無取貨'),('zz_tool_noweb','工具驗證無網站');
 insert into public.role_permissions(role_code, module, can_view, can_create, can_update, can_delete) values
  ('zz_tool_writer','pickups',true,true,true,true),('zz_tool_reader','pickups',true,false,false,false),
  ('zz_tool_creator','pickups',true,true,false,false),('zz_tool_none','inventory',true,true,true,true),
  ('zz_tool_noweb','pickups',true,true,true,true),('zz_tool_noweb','website_erp',false,false,false,false);
 insert into auth.users(id, email) select u, 'tool-' || left(u::text, 8) || '@verify.invalid' from unnest(array[w, r, c, n, x, b1, b2, gone]) u;
 insert into public.app_users(id, auth_user_id, username, display_name, role, can_work_on_site) values
  (w, w, 'zz-tool-writer', '工具驗證管理員', 'zz_tool_writer', false), (r, r, 'zz-tool-reader', '工具驗證查看者', 'zz_tool_reader', false),
  (c, c, 'zz-tool-creator', '工具驗證新增者', 'zz_tool_creator', false), (n, n, 'zz-tool-none', '工具驗證無取貨', 'zz_tool_none', false),
  (x, x, 'zz-tool-noweb', '工具驗證無網站', 'zz_tool_noweb', false),
  (b1, b1, 'zz-tool-b1', '工具驗證領用甲', 'zz_tool_reader', true), (b2, b2, 'zz-tool-b2', '工具驗證領用乙', 'zz_tool_reader', true),
  (gone, gone, 'zz-tool-gone', '工具驗證已停用', 'zz_tool_reader', true);
 update public.app_users set is_active = false where id = gone;

 -- 查看權限：取貨查看即可讀；無取貨權限或沒有 ERP 登入權限拒絕。
 res := public.tool_checkout_read_v1(w);
 perform pg_temp.check((res->'permissions') = '{"create":true,"update":true,"delete":true}'::jsonb, 'writer permissions');
 perform pg_temp.check(res->>'today' = today::text, 'today is Asia/Taipei date');
 perform pg_temp.check(exists (select 1 from jsonb_array_elements(res->'users') u where u->>'id' = b1::text and (u->>'can_work_on_site')::boolean), 'active borrower listed');
 perform pg_temp.check(not exists (select 1 from jsonb_array_elements(res->'users') u where u->>'id' = gone::text), 'inactive user hidden');
 res := public.tool_checkout_read_v1(r);
 perform pg_temp.check((res->'permissions') = '{"create":false,"update":false,"delete":false}'::jsonb, 'reader permissions');
 perform pg_temp.expect_error(format('select public.tool_checkout_read_v1(%L)', n), '沒有工具領用查看權限');
 perform pg_temp.expect_error(format('select public.tool_checkout_read_v1(%L)', x), '沒有工具領用查看權限');

 -- 貨車：車牌正規化、重複、權限、格式。
 res := public.save_company_vehicle_v1(w, '{"plate_no":" zz-9001 ","name":"驗證 1 號貨車","note":"後斗"}');
 v1 := (res->>'id')::uuid;
 perform pg_temp.check(res->>'plate_no' = 'ZZ-9001' and res->>'name' = '驗證 1 號貨車', 'vehicle normalized');
 v2 := (public.save_company_vehicle_v1(w, '{"plate_no":"ZZ-9002"}')->>'id')::uuid;
 perform pg_temp.check((select name is null from public.company_vehicles where id = v2), 'empty vehicle name stored as null');
 perform pg_temp.expect_error(format('select public.save_company_vehicle_v1(%L, %L)', w, '{"plate_no":"zz-9001"}'), '已建立');
 perform pg_temp.expect_error(format('select public.save_company_vehicle_v1(%L, %L)', r, '{"plate_no":"ZZ-9100"}'), '沒有工具領用新增權限');
 perform pg_temp.expect_error(format('select public.save_company_vehicle_v1(%L, %L)', x, '{"plate_no":"ZZ-9100"}'), '沒有工具領用新增權限');
 perform pg_temp.expect_error(format('select public.save_company_vehicle_v1(%L, %L)', w, '{"plate_no":"車-1"}'), '車牌限');

 -- 工具：自訂編號正規化、自動編號、重複編號、數量格式、權限。
 res := public.save_company_tool_v1(w, '{"tool_code":"zz-drill","name":"驗證電鑽","category":"電動工具","brand":"Makita","model":"DF333","serial_no":"SN-1","quantity":2,"note":"含電池"}');
 t_drill := (res->>'id')::uuid;
 perform pg_temp.check(res->>'tool_code' = 'ZZ-DRILL' and (res->>'quantity')::int = 2 and (res->>'is_active')::boolean, 'tool saved');
 res := public.save_company_tool_v1(c, '{"name":"驗證三用電表","quantity":1}');
 t_meter := (res->>'id')::uuid;
 perform pg_temp.check(res->>'tool_code' ~ '^T[0-9]{4,}$', 'auto tool code: ' || (res->>'tool_code'));
 perform pg_temp.check((res->>'created_by_user_id')::uuid = c, 'creator role can create tools');
 perform pg_temp.expect_error(format('select public.save_company_tool_v1(%L, %L)', w, '{"tool_code":"ZZ-DRILL","name":"重複","quantity":1}'), '已被使用');
 perform pg_temp.expect_error(format('select public.save_company_tool_v1(%L, %L)', w, '{"name":"零","quantity":0}'), '持有數量須為');
 perform pg_temp.expect_error(format('select public.save_company_tool_v1(%L, %L)', w, '{"name":"小數","quantity":1.5}'), '持有數量須為');
 perform pg_temp.expect_error(format('select public.save_company_tool_v1(%L, %L)', w, '{"name":"","quantity":1}'), '請填寫工具名稱');
 perform pg_temp.expect_error(format('select public.save_company_tool_v1(%L, %L)', c, jsonb_build_object('id',t_meter,'row_version',1,'name','改名','quantity',1)), '沒有工具領用修改權限');
 perform pg_temp.expect_error(format('select public.save_company_tool_v1(%L, %L)', n, '{"name":"無權限","quantity":1}'), '沒有工具領用新增權限');

 -- 新增領用單：兩位領用人、放 1 號貨車、電鑽 2 支與電表 1 台。
 res := public.save_tool_checkout_v1(w, 'create', jsonb_build_object('id',d1,'checkout_date',today,'vehicle_id',v1,'borrower_ids',jsonb_build_array(b1,b2,b1),
  'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',2,'note','含充電器'),jsonb_build_object('tool_id',t_meter,'quantity',1)),'note','驗證領用'));
 doc_no := res#>>'{document,document_no}';
 perform pg_temp.check(doc_no ~ ('^TC' || to_char(today,'YYMMDD') || '-[0-9]{3,}$') and not (res->>'duplicate')::boolean, 'document number ' || doc_no);
 perform pg_temp.check((select count(*) from public.tool_checkout_borrowers where document_id = d1) = 2, 'two distinct borrowers');
 perform pg_temp.check((select string_agg(note, ',' order by sort_order) from public.tool_checkout_lines where document_id = d1) = '含充電器,', 'line notes and order');
 res := public.tool_checkout_read_v1(r);
 perform pg_temp.check((select (t->>'out_quantity')::int from jsonb_array_elements(res->'tools') t where t->>'id' = t_drill::text) = 2, 'drill out 2');
 perform pg_temp.check((select d->>'vehicle_id' from jsonb_array_elements(res->'documents') d where d->>'id' = d1::text) = v1::text, 'document vehicle in read');
 perform pg_temp.check((select jsonb_array_length(d->'borrowers') from jsonb_array_elements(res->'documents') d where d->>'id' = d1::text) = 2, 'borrowers in read');

 -- 重送同一張新增單不重複建立；他人用相同識別碼被拒絕。
 res := public.save_tool_checkout_v1(w, 'create', jsonb_build_object('id',d1,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',1))));
 perform pg_temp.check((res->>'duplicate')::boolean and (select count(*) from public.tool_checkout_documents where id = d1) = 1, 'duplicate create returns existing');
 perform pg_temp.check((select count(*) from public.tool_checkout_lines where document_id = d1) = 2, 'duplicate create did not change lines');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', c, 'create', jsonb_build_object('id',d1,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',1)))), '識別碼重複');

 -- 數量不足、驗證規則。
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d2,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',1)))), '工具數量不足：驗證電鑽（可領 0，本單 1）');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d2,'checkout_date',today + 1,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1)))), '不可晚於今天');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d2,'checkout_date',today,'borrower_ids','[]'::jsonb,'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1)))), '領用人須選擇');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d2,'checkout_date',today,'borrower_ids',jsonb_build_array(gone),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1)))), '已停用或不存在');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d2,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1),jsonb_build_object('tool_id',t_meter,'quantity',1)))), '不可重複');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d2,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines','[]'::jsonb)), '1–100 項工具');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d2,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1,'returned_on',today - 1)))), '歸還日期須介於');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', r, 'create', jsonb_build_object('id',d2,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1)))), '沒有工具領用新增權限');
 perform pg_temp.check(not exists (select 1 from public.tool_checkout_documents where id = d2), 'rejected checkout left no document');

 -- 修改：版本過期拒絕；電鑽今天歸還，換一位領用人；版本與歸還登記人正確。
 select row_version into ver from public.tool_checkout_documents where id = d1;
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'update', jsonb_build_object('id',d1,'row_version',ver + 5,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',2)))), '已被其他使用者更新');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', c, 'update', jsonb_build_object('id',d1,'row_version',ver,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',2)))), '沒有工具領用修改權限');
 res := public.save_tool_checkout_v1(w, 'update', jsonb_build_object('id',d1,'row_version',ver,'checkout_date',today,'vehicle_id',v1,'borrower_ids',jsonb_build_array(b2),
  'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1),jsonb_build_object('tool_id',t_drill,'quantity',2,'returned_on',today,'note','含充電器')),'note','驗證領用'));
 perform pg_temp.check((res#>>'{document,row_version}')::int = ver + 1, 'row version incremented');
 perform pg_temp.check((select array_agg(user_id) from public.tool_checkout_borrowers where document_id = d1) = array[b2], 'borrowers replaced');
 perform pg_temp.check((select returned_on = today and returned_by_user_id = w from public.tool_checkout_lines where document_id = d1 and tool_id = t_drill), 'drill returned by writer');
 perform pg_temp.check((select string_agg(tool_id::text, ',' order by sort_order) from public.tool_checkout_lines where document_id = d1) = t_meter::text || ',' || t_drill::text, 'line order follows payload');

 -- 電鑽歸還後可再領；第二張單放 2 號貨車、不同日期。
 res := public.save_tool_checkout_v1(w, 'create', jsonb_build_object('id',d2,'checkout_date',today,'vehicle_id',v2,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',1))));
 perform pg_temp.check((select (t->>'out_quantity')::int from jsonb_array_elements(public.tool_checkout_read_v1(w)->'tools') t where t->>'id' = t_drill::text) = 1, 'drill out 1 after return and second checkout');

 -- 領用中的工具：持有數量不可少於領用中、不能停用、不能刪除；車上有工具的貨車不能停用或刪除。
 select row_version into ver from public.company_tools where id = t_drill;
 perform pg_temp.expect_error(format('select public.save_company_tool_v1(%L, %L)', w, jsonb_build_object('id',t_drill,'row_version',ver,'name','驗證電鑽','quantity',1,'is_active',false)), '歸還後才能停用');
 perform pg_temp.expect_error(format('select public.delete_company_tool_v1(%L, %L, %s)', w, t_drill, ver), '仍有領用中紀錄');
 res := public.save_company_tool_v1(w, jsonb_build_object('id',t_drill,'row_version',ver,'tool_code','','name','驗證電鑽','quantity',1));
 perform pg_temp.check(res->>'tool_code' = 'ZZ-DRILL' and (res->>'quantity')::int = 1, 'quantity reduced to out quantity, code kept');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d3,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',1)))), '工具數量不足');
 select row_version into ver from public.company_vehicles where id = v2;
 perform pg_temp.expect_error(format('select public.save_company_vehicle_v1(%L, %L)', w, jsonb_build_object('id',v2,'row_version',ver,'plate_no','ZZ-9002','is_active',false)), '歸還後才能停用');
 perform pg_temp.expect_error(format('select public.delete_company_vehicle_v1(%L, %L, %s)', w, v2, ver), '歸還後才能刪除');

 -- 整張歸還：只登記尚未歸還的明細；全部歸還後再按會被拒絕；日期不可早於領用日。
 select row_version into ver from public.tool_checkout_documents where id = d1;
 perform pg_temp.expect_error(format('select public.return_tool_checkout_v1(%L, %L, %s, %L)', w, d1, ver, today - 1), '歸還日期須介於');
 perform pg_temp.expect_error(format('select public.return_tool_checkout_v1(%L, %L, %s, %L)', c, d1, ver, today), '沒有工具領用修改權限');
 res := public.return_tool_checkout_v1(w, d1, ver, today);
 perform pg_temp.check((res->>'returned')::int = 1 and (res#>>'{document,row_version}')::int = ver + 1, 'return all marks the meter only');
 perform pg_temp.expect_error(format('select public.return_tool_checkout_v1(%L, %L, %s, %L)', w, d1, ver + 1, today), '都已歸還');

 -- 停用工具不能新領；已有紀錄的工具／貨車刪除改為停用；沒有紀錄的直接刪除。
 select row_version into ver from public.company_tools where id = t_meter;
 res := public.delete_company_tool_v1(w, t_meter, ver);
 perform pg_temp.check((res->>'deactivated')::boolean and (select not is_active from public.company_tools where id = t_meter), 'tool with history deactivated');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d3,'checkout_date',today,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1)))), '已停用的工具不能領用');
 t_spare := (public.save_company_tool_v1(w, '{"name":"驗證備用剝線鉗","quantity":3}')->>'id')::uuid;
 perform pg_temp.expect_error(format('select public.delete_company_tool_v1(%L, %L, %s)', c, t_spare, 1), '沒有工具領用刪除權限');
 res := public.delete_company_tool_v1(w, t_spare, 1);
 perform pg_temp.check((res->>'deleted')::int = 1 and not exists (select 1 from public.company_tools where id = t_spare), 'unused tool deleted');
 select row_version into ver from public.company_vehicles where id = v1;
 res := public.delete_company_vehicle_v1(w, v1, ver);
 perform pg_temp.check((res->>'deactivated')::boolean, 'vehicle with history deactivated');
 perform pg_temp.expect_error(format('select public.save_tool_checkout_v1(%L, %L, %L)', w, 'create', jsonb_build_object('id',d3,'checkout_date',today,'vehicle_id',v1,'borrower_ids',jsonb_build_array(b1),'lines',jsonb_build_array(jsonb_build_object('tool_id',t_drill,'quantity',1,'returned_on',today)))), '貨車已停用');

 -- 刪除整張領用單：明細與領用人一併刪除；停用的貨車仍保留在原單上可再儲存。
 select row_version into ver from public.tool_checkout_documents where id = d1;
 res := public.save_tool_checkout_v1(w, 'update', jsonb_build_object('id',d1,'row_version',ver,'checkout_date',today,'vehicle_id',v1,'borrower_ids',jsonb_build_array(b2),
  'lines',jsonb_build_array(jsonb_build_object('tool_id',t_meter,'quantity',1,'returned_on',today),jsonb_build_object('tool_id',t_drill,'quantity',2,'returned_on',today))));
 perform pg_temp.check((res#>>'{document,vehicle_id}')::uuid = v1, 'existing deactivated vehicle and tool kept on update');
 ver := (res#>>'{document,row_version}')::int;
 perform pg_temp.expect_error(format('select public.delete_tool_checkout_v1(%L, %L, %s)', c, d1, ver), '沒有工具領用刪除權限');
 res := public.delete_tool_checkout_v1(w, d1, ver);
 perform pg_temp.check(res->>'document_no' = doc_no and not exists (select 1 from public.tool_checkout_lines where document_id = d1)
  and not exists (select 1 from public.tool_checkout_borrowers where document_id = d1), 'document deleted with lines and borrowers');

 -- 稽核：每張表都有紀錄，操作者為帳號名稱。
 select count(distinct entity_type) into cnt from public.audit_logs
 where id > 0 and created_at >= now() - interval '1 hour' and entity_type in ('company_tools','company_vehicles','tool_checkout_documents','tool_checkout_borrowers','tool_checkout_lines')
  and actor in ('zz-tool-writer','zz-tool-creator');
 perform pg_temp.check(cnt = 5, 'audit covers all five tables: ' || cnt);
 perform pg_temp.check(exists (select 1 from public.audit_logs where entity_type = 'tool_checkout_documents' and action = 'delete' and record_label = doc_no), 'document delete audited with number');

 -- 權限邊界：anon／authenticated 不能直接讀寫表或執行函式。
 perform pg_temp.check(not has_table_privilege('authenticated','public.company_tools','select') and not has_table_privilege('anon','public.tool_checkout_lines','insert')
  and has_table_privilege('service_role','public.tool_checkout_documents','delete'), 'table grants');
 perform pg_temp.check(not has_function_privilege('authenticated','public.save_tool_checkout_v1(uuid,text,jsonb)','execute')
  and not has_function_privilege('anon','public.tool_checkout_read_v1(uuid)','execute')
  and has_function_privilege('service_role','public.delete_company_tool_v1(uuid,uuid,integer)','execute'), 'function grants');
 perform pg_temp.check((select bool_and(relrowsecurity) from pg_class where oid in ('public.company_tools'::regclass,'public.company_vehicles'::regclass,
  'public.tool_checkout_documents'::regclass,'public.tool_checkout_borrowers'::regclass,'public.tool_checkout_lines'::regclass)), 'RLS enabled');

 raise notice 'tool checkout checks passed (% audit rows written)', (select count(*) from public.audit_logs) - audit_before;
end $verify$;
