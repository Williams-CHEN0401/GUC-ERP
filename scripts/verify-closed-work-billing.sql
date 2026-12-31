-- 工作內容結案連動報價單請款的資料庫驗證：自動轉換、合併報價、重新開啟、一鍵確認、追蹤清單、權限、私人資料與稽核。
-- 由 verify-closed-work-billing-db.mjs 在隔離測試庫同一交易執行，結束一律 ROLLBACK；驗證用帳號、工作內容與報價單都不會留下。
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
-- 正式環境每個請求是獨立交易；同一交易模擬多個請求時先清除上一個操作者。
create function pg_temp.fresh() returns void language sql as $$ select set_config('app.private_actor','',true),set_config('app.private_scope','',true); $$;
create function pg_temp.work(p_name text, p_customer uuid, p_type text default 'construction') returns uuid language plpgsql as $$
begin
 perform pg_temp.fresh();
 return (public.upsert_erp_project_department_v1(null,null,p_name,p_customer,p_type,'in_progress',null,null,null,'{}'::uuid[],'zz-bill-operator',date '2026-12-01',null,null,true)#>>'{project,id}')::uuid;
end $$;
-- 走 ERP「修改工作內容」儲存的同一個函式。
create function pg_temp.set_status(p_work uuid, p_status text, p_actor text default 'zz-bill-operator') returns void language plpgsql as $$
declare p public.projects;
begin
 perform pg_temp.fresh();
 select * into p from public.projects where id=p_work;
 perform public.upsert_erp_project_department_v1(p.id,p.row_version,p.name,p.customer_id,p.project_type,p_status,p.description,p.estimated_cost,p.note,'{}'::uuid[],p_actor,p.project_date,p.construction_category,p.department_id,true);
end $$;
create function pg_temp.quote(p_admin uuid, p_customer uuid, p_works uuid[], p_confirm boolean default true) returns uuid language plpgsql as $$
declare v jsonb; v_id uuid;
begin
 perform pg_temp.fresh();
 v:=public.create_quotation_with_department_v2(p_admin,gen_random_uuid(),jsonb_build_object('customer_id',p_customer,'department_id',null,'project_id',p_works[1],'work_content_id',p_works[1],'work_content_ids',to_jsonb(p_works),
  'owner_user_id',p_admin,'contact_id',null,'quote_date','2026-12-02','valid_until','2027-01-02','discount_twd',0,'tax_rate_basis_points',500,'note',null,
  'items',jsonb_build_array(jsonb_build_object('line_number',1,'description','驗證品項','specification',null,'quantity_milli',1000,'unit','式','unit_price_twd',1000,'note',null))));
 v_id:=(v#>>'{quotation,id}')::uuid;
 if p_confirm then perform public.update_quotation_status_v1(p_admin,v_id,(v#>>'{quotation,row_version}')::integer,'confirmed',null); end if;
 return v_id;
end $$;
create function pg_temp.state(p_quote uuid) returns text language sql as $$ select quote_status||'/'||billing_status from public.quotations where id=p_quote; $$;
create function pg_temp.ver(p_quote uuid) returns integer language sql as $$ select row_version from public.quotations where id=p_quote; $$;
create function pg_temp.stage(p_admin uuid, p_quote uuid) returns jsonb language plpgsql as $$
begin perform pg_temp.fresh(); return (select x from jsonb_array_elements(public.quotation_closing_tracking_v1(p_admin)->'quotations') x where x->>'quotation_id'=p_quote::text); end $$;

do $verify$
declare
 a uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); v uuid:=gen_random_uuid(); c uuid; c2 uuid;
 w1 uuid; w2 uuid; w3 uuid; w4 uuid; w5 uuid; w6 uuid; q1 uuid; q2 uuid; q3 uuid; q4 uuid; q5 uuid; q6 uuid;
 h public.quotation_billing_history; res jsonb; v_count integer; v_before jsonb; v_log uuid; v_today date:=(now() at time zone 'Asia/Taipei')::date;
begin
 insert into public.app_roles(code,name) values('zz_bill_reader','請款驗證唯讀'),('zz_bill_only','請款驗證只能請款');
 insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete) values
  ('zz_bill_reader','website_accounting',true,true,false,false),('zz_bill_reader','quotations',true,false,false,false),('zz_bill_reader','quotation_billing',false,false,false,false),
  ('zz_bill_only','website_accounting',true,true,false,false),('zz_bill_only','quotations',true,false,false,false),('zz_bill_only','quotation_billing',true,false,true,false);
 insert into auth.users(id,email) select i,'bill-'||left(i::text,8)||'@verify.invalid' from unnest(array[a,o,r,v]) i;
 insert into public.app_users(id,auth_user_id,username,display_name,role,is_active) values
  (a,a,'zz-bill-admin','請款驗證會計','admin',true),(o,o,'zz-bill-operator','請款驗證工務','operator',true),(r,r,'zz-bill-reader','請款驗證唯讀','zz_bill_reader',true),(v,v,'zz-bill-only','請款驗證請款','zz_bill_only',true);
 perform pg_temp.check(not public.website_access_v1(o,'accounting'),'結案人員沒有會計系統權限');
 select id into c from public.customers where deleted_at is null order by created_at desc limit 1;
 select id into c2 from public.customers where deleted_at is null and id<>c order by created_at desc limit 1;

 -- 1. 已客戶確認：工務在 ERP 結案，報價單自動轉為請款中，歷程與稽核記錄結案的人；工務沒有會計權限也能完成。
 w1:=pg_temp.work('結案請款驗證一',c); q1:=pg_temp.quote(a,c,array[w1]);
 perform pg_temp.check(pg_temp.state(q1)='confirmed/unbilled' and pg_temp.stage(a,q1) is null,'未結案不列入追蹤');
 perform pg_temp.set_status(w1,'completed');
 perform pg_temp.check(pg_temp.state(q1)='confirmed/in_progress','結案自動轉請款中 '||pg_temp.state(q1));
 select * into h from public.quotation_billing_history where quotation_id=q1 order by id desc limit 1;
 perform pg_temp.check(h.from_status='unbilled' and h.to_status='in_progress' and h.changed_by_user_id=o and h.triggered_by_project_id=w1 and h.note like '%已結案%','請款歷程記錄結案人員');
 select count(*) into v_count from public.quotation_audit_log where quotation_id=q1 and action='billing_status' and actor_user_id=o and after_data->>'billing_status'='in_progress' and after_data->>'triggered_by_project_id'=w1::text;
 perform pg_temp.check(v_count=1,'稽核一筆');
 res:=pg_temp.stage(a,q1);
 perform pg_temp.check(res->>'stage'='invoice' and (res->>'closed_on')::date=v_today and (res->>'waiting_days')::integer=0 and (res->>'open_count')::integer=0,'追蹤：請款中待開發票');
 -- 已結案再儲存一次不重複轉換。
 perform pg_temp.set_status(w1,'completed');
 select count(*) into v_count from public.quotation_billing_history where quotation_id=q1 and to_status='in_progress'; perform pg_temp.check(v_count=1,'重存不重複');

 -- 2. 重新開啟：自動轉入的退回客戶確認；再結案又轉請款中。
 perform pg_temp.set_status(w1,'in_progress');
 perform pg_temp.check(pg_temp.state(q1)='confirmed/unbilled' and pg_temp.stage(a,q1) is null,'重新開啟自動退回');
 select * into h from public.quotation_billing_history where quotation_id=q1 order by id desc limit 1;
 perform pg_temp.check(h.to_status='unbilled' and h.triggered_by_project_id=w1 and h.note like '%重新開啟%','退回歷程');
 perform pg_temp.set_status(w1,'completed'); perform pg_temp.check(pg_temp.state(q1)='confirmed/in_progress','再次結案');
 -- 已登錄發票：重新開啟不退回，追蹤顯示仍有工作未結案。
 perform pg_temp.fresh(); perform public.update_quotation_invoice_v1(a,q1,pg_temp.ver(q1),date '2026-12-20','ZZ00000001',null);
 res:=pg_temp.stage(a,q1); perform pg_temp.check(res->>'stage'='collect' and (res->>'since')::date=date '2026-12-20','追蹤：已開發票待收款');
 perform pg_temp.set_status(w1,'in_progress'); res:=pg_temp.stage(a,q1);
 perform pg_temp.check(pg_temp.state(q1)='confirmed/in_progress' and res->>'stage'='collect' and (res->>'open_count')::integer=1 and res->'closed_on'='null'::jsonb,'已開發票不退回');
 -- 收款完成後離開追蹤清單。
 perform pg_temp.set_status(w1,'completed'); perform pg_temp.fresh();
 perform public.update_quotation_billing_status_v1(a,q1,pg_temp.ver(q1),'completed',null);
 perform pg_temp.check(pg_temp.stage(a,q1) is null and pg_temp.state(q1)='confirmed/completed','收款完成');
 perform pg_temp.set_status(w1,'in_progress'); perform pg_temp.check(pg_temp.state(q1)='confirmed/completed','收款完成後重新開啟不變');

 -- 3. 會計手動轉請款中：重新開啟不會被自動退回。
 w2:=pg_temp.work('結案請款驗證二',c); q2:=pg_temp.quote(a,c,array[w2]); perform pg_temp.fresh();
 perform public.update_quotation_billing_status_v1(a,q2,pg_temp.ver(q2),'in_progress','提前請款');
 perform pg_temp.set_status(w2,'completed'); perform pg_temp.set_status(w2,'in_progress');
 perform pg_temp.check(pg_temp.state(q2)='confirmed/in_progress','手動請款不退回');
 -- 自動轉入後會計手動退回再手動請款：以最後一次人工操作為準。
 w3:=pg_temp.work('結案請款驗證三',c); q3:=pg_temp.quote(a,c,array[w3]); perform pg_temp.set_status(w3,'completed'); perform pg_temp.fresh();
 perform public.update_quotation_billing_status_v1(a,q3,pg_temp.ver(q3),'unbilled','客戶要求延後');
 perform pg_temp.check(pg_temp.stage(a,q3)->>'stage'='bill','手動退回後列為待請款'); perform pg_temp.fresh();
 perform public.update_quotation_billing_status_v1(a,q3,pg_temp.ver(q3),'in_progress',null); perform pg_temp.set_status(w3,'in_progress');
 perform pg_temp.check(pg_temp.state(q3)='confirmed/in_progress','人工請款後不自動退回');

 -- 4. 未按客戶確認：結案不改狀態，列為待客戶確認；同一工作的另一張已確認報價照常轉換。
 w4:=pg_temp.work('結案請款驗證四',c); q4:=pg_temp.quote(a,c,array[w4],false); q5:=pg_temp.quote(a,c,array[w4]);
 perform pg_temp.set_status(w4,'completed');
 perform pg_temp.check(pg_temp.state(q4)='completed/unbilled' and pg_temp.state(q5)='confirmed/in_progress','未確認的不動');
 perform pg_temp.check(pg_temp.stage(a,q4)->>'stage'='confirm','追蹤：待客戶確認');
 -- 一鍵確認：缺少任一權限或版本過期都不成立，也不會只完成一半。
 perform pg_temp.fresh();
 perform pg_temp.expect_error(format('select public.confirm_and_bill_quotation_v1(%L,%L,%s)',o,q4,pg_temp.ver(q4)),'權限');
 perform pg_temp.expect_error(format('select public.confirm_and_bill_quotation_v1(%L,%L,%s)',v,q4,pg_temp.ver(q4)),'權限');
 perform pg_temp.expect_error(format('select public.confirm_and_bill_quotation_v1(null,%L,%s)',q4,pg_temp.ver(q4)),'權限');
 perform pg_temp.expect_error(format('select public.confirm_and_bill_quotation_v1(%L,%L,%s)',a,q4,pg_temp.ver(q4)-1),'其他使用者');
 perform pg_temp.check(pg_temp.state(q4)='completed/unbilled','失敗時維持原狀');
 res:=public.confirm_and_bill_quotation_v1(a,q4,pg_temp.ver(q4));
 perform pg_temp.check(res#>>'{quotation,quote_status}'='confirmed' and res#>>'{quotation,billing_status}'='in_progress' and res#>>'{billing_history,0,to_status}'='in_progress' and res#>>'{quote_status_history,0,to_status}'='confirmed','一鍵確認並請款');
 perform pg_temp.expect_error(format('select public.confirm_and_bill_quotation_v1(%L,%L,%s)',a,q4,pg_temp.ver(q4)),'報價完成');
 perform pg_temp.set_status(w4,'in_progress'); perform pg_temp.check(pg_temp.state(q4)='confirmed/in_progress' and pg_temp.state(q5)='confirmed/unbilled','重新開啟只退回自動轉入的');

 -- 5. 合併報價：全部工作結案才轉換；任一個重新開啟就退回。
 w5:=pg_temp.work('結案請款驗證五',c); w6:=pg_temp.work('結案請款驗證六',c); q6:=pg_temp.quote(a,c,array[w5,w6]);
 perform pg_temp.set_status(w6,'completed'); res:=pg_temp.stage(a,q6);
 perform pg_temp.check(pg_temp.state(q6)='confirmed/unbilled' and res->>'stage'='partial' and (res->>'open_count')::integer=1 and (res->>'work_count')::integer=2 and res->'closed_on'='null'::jsonb,'部分結案');
 perform pg_temp.set_status(w5,'completed'); perform pg_temp.check(pg_temp.state(q6)='confirmed/in_progress','全部結案');
 perform pg_temp.set_status(w6,'in_progress'); perform pg_temp.check(pg_temp.state(q6)='confirmed/unbilled','其中一個重新開啟');

 -- 6. 從工作日誌結案（另一個入口）也會轉換；已封存、已作廢的報價單不動。
 w1:=pg_temp.work('結案請款驗證七',c); q1:=pg_temp.quote(a,c,array[w1]); q2:=pg_temp.quote(a,c,array[w1]); q3:=pg_temp.quote(a,c,array[w1]);
 perform public.void_quotation_v1(a,q2,pg_temp.ver(q2),'驗證作廢'); update public.quotations set archived_at=now(),archived_by_user_id=a,archive_reason='驗證' where id=q3;
 select id into v_log from public.site_work_logs where deleted_at is null and construction_plan_id is null and project_id is not null and public.erp_private_json_visible_v1(to_jsonb(site_work_logs)) order by created_at desc limit 1;
 update public.site_work_logs set project_id=w1 where id=v_log; perform pg_temp.fresh();
 perform public.close_work_content_from_log_v1(w1,(select row_version from public.projects where id=w1),v_log,o,'zz-bill-operator');
 perform pg_temp.check(pg_temp.state(q1)='confirmed/in_progress' and pg_temp.state(q2)='voided/unbilled' and pg_temp.state(q3)='confirmed/unbilled','日誌結案');
 perform pg_temp.check(pg_temp.stage(a,q2) is null and pg_temp.stage(a,q3) is null,'作廢與封存不列入');

 -- 7. 報價單無法轉換（合併的工作已轉保固）時，結案照常完成，報價單仍列在追蹤。
 w2:=pg_temp.work('結案請款驗證八',c); q2:=pg_temp.quote(a,c,array[w2]);
 insert into public.quotation_warranty_work(project_id,transferred_by_user_id,work_snapshot) values(w2,a,'{}');
 perform pg_temp.set_status(w2,'completed');
 perform pg_temp.check((select status from public.projects where id=w2)='completed' and pg_temp.state(q2)='confirmed/unbilled' and pg_temp.stage(a,q2)->>'stage'='bill','不擋結案');

 -- 8. 沒有報價單：已結案的可報價工作才列出；移至保固或從未報價清單刪除後不再列出。
 w3:=pg_temp.work('結案請款驗證九',c,'repair'); perform pg_temp.fresh();
 perform pg_temp.check(not public.quotation_closing_tracking_v1(a)->'unquoted_works' @> jsonb_build_array(jsonb_build_object('project_id',w3)),'進行中不列');
 perform pg_temp.set_status(w3,'completed'); perform pg_temp.fresh();
 perform pg_temp.check(public.quotation_closing_tracking_v1(a)->'unquoted_works' @> jsonb_build_array(jsonb_build_object('project_id',w3,'closed_on',v_today,'waiting_days',0)),'已結案沒有報價單');
 insert into public.quotation_warranty_work(project_id,transferred_by_user_id,work_snapshot) values(w3,a,'{}');
 perform pg_temp.check(not public.quotation_closing_tracking_v1(a)->'unquoted_works' @> jsonb_build_array(jsonb_build_object('project_id',w3)),'保固不列');

 -- 9. 查看權限：沒有會計系統或請款進度權限都讀不到。
 perform pg_temp.fresh(); perform pg_temp.expect_error(format('select public.quotation_closing_tracking_v1(%L)',o),'權限');
 perform pg_temp.fresh(); perform pg_temp.expect_error(format('select public.quotation_closing_tracking_v1(%L)',r),'權限');
 perform pg_temp.fresh(); perform pg_temp.expect_error('select public.quotation_closing_tracking_v1(null)','權限');
 perform pg_temp.fresh(); perform pg_temp.check(jsonb_typeof(public.quotation_closing_tracking_v1(v)->'quotations')='array','只有請款權限可查看');

 -- 10. 私人資料：其他人看不到的報價單與工作內容不會出現在追蹤清單。
 perform set_config('app.private_actor',v::text,true);
 perform set_config('app.private_scope',jsonb_set(jsonb_set(public.erp_private_scope_v1(v),'{configured}','true'),'{blocked_ids}',jsonb_build_array(q1::text))::text,true);
 res:=public.quotation_closing_tracking_v1(v);
 perform pg_temp.check(position(q1::text in res::text)=0 and position(q4::text in res::text)>0,'私人報價單不列出');

 -- 11. 一般修改（改名、改日期）與刪除不影響請款狀態。
 perform pg_temp.fresh(); v_before:=(select to_jsonb(q) from public.quotations q where id=q4);
 update public.projects set description='只改說明',updated_by='zz-bill-operator' where id=w4;
 perform pg_temp.check(v_before=(select to_jsonb(q) from public.quotations q where id=q4),'一般修改不動報價單');

 -- 12. 執行權限只給服務端。
 perform pg_temp.check(not has_function_privilege('anon','public.quotation_closing_tracking_v1(uuid)','execute') and not has_function_privilege('authenticated','public.confirm_and_bill_quotation_v1(uuid,uuid,integer)','execute')
  and not has_function_privilege('authenticated','public.sync_closed_work_billing_v1()','execute') and has_function_privilege('service_role','public.quotation_closing_tracking_v1(uuid)','execute') and has_function_privilege('service_role','public.confirm_and_bill_quotation_v1(uuid,uuid,integer)','execute'),'ACL');
 raise notice 'closed work billing checks passed';
end $verify$;
