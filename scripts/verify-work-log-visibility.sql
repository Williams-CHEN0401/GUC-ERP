-- 工作日誌查看權限與管理員隱藏的資料庫驗證：施工日誌比照一般日誌開放查看、修改權限不變、隱藏後只有管理員看得到、附件與結清事項、統計不變、稽核與 ACL。
-- 由 verify-work-log-attachment-review-db.mjs 在同一交易執行，結束一律 ROLLBACK；驗證用角色、帳號與隱藏設定都不會留下。
do $verify$
declare
 a uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); m uuid:=gen_random_uuid(); n uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();
 v_plan_log public.site_work_logs; v_log public.site_work_logs; v_event uuid; v_asset uuid; v_before jsonb; v_after jsonb; v_report jsonb; v_count integer; res jsonb; v_fn text; v_version integer;
begin
 insert into public.app_roles(code,name,project_scoped) values('zz_log_worker','查看驗證人員',false),('zz_log_none','查看驗證無權限',false),('zz_log_scoped','查看驗證限定專案',true);
 insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete)
  select r.code,p.module,p.can_view,p.can_create,p.can_update,p.can_delete from public.role_permissions p cross join (values('zz_log_worker'),('zz_log_scoped')) r(code) where p.role_code='operator';
 insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete) values('zz_log_none','customers',true,true,true,true);
 insert into auth.users(id,email) select i,'log-'||left(i::text,8)||'@verify.invalid' from unnest(array[a,w,m,n,s]) i;
 insert into public.app_users(id,auth_user_id,username,display_name,role,is_active) values
  (a,a,'zz-log-admin','查看驗證管理員','admin',true),(w,w,'zz-log-worker','查看驗證同事','zz_log_worker',true),(m,m,'zz-log-creator','查看驗證建立者','zz_log_worker',true),
  (n,n,'zz-log-none','查看驗證無權限','zz_log_none',true),(s,s,'zz-log-scoped','查看驗證限定專案','zz_log_scoped',true);
 perform public.erp_private_prepare_v1(w);
 select l.* into v_plan_log from public.site_work_logs l join public.construction_plans p on p.id=l.construction_plan_id and p.deleted_at is null join public.projects j on j.id=l.project_id and j.deleted_at is null
  where l.deleted_at is null and public.erp_private_json_visible_v1(to_jsonb(l)) and public.erp_private_json_visible_v1(to_jsonb(j)) order by l.created_at desc limit 1;
 select l.* into v_log from public.site_work_logs l join public.projects j on j.id=l.project_id and j.deleted_at is null
  where l.deleted_at is null and l.construction_plan_id is null and l.work_type='維修紀錄' and exists(select 1 from public.maintenance_events e where e.work_log_id=l.id and e.status='active')
  and public.erp_private_json_visible_v1(to_jsonb(l)) and public.erp_private_json_visible_v1(to_jsonb(j)) order by l.created_at desc limit 1;
 perform pg_temp.check(v_plan_log.id is not null and v_log.id is not null,'需要一筆施工日誌與一筆維修日誌');
 update public.site_work_logs set access_creator_user_id=m where id=v_log.id returning * into v_log;
 select id into v_event from public.maintenance_events where work_log_id=v_log.id and status='active' limit 1;
 update public.maintenance_events set pending_content='驗證待結清事項' where id=v_event;
 v_asset:=pg_temp.asset(v_log.id,'隱藏驗證.jpg','zz-log-creator');

 -- 1. 施工日誌：不是建立者、負責人或指派人員，只要有工作日誌查看權限就看得到；沒有權限或限定專案的角色照舊看不到。
 perform pg_temp.check(public.construction_log_visible_v1(w,v_plan_log),'一般人員可查看施工日誌');
 perform pg_temp.check(exists(select 1 from jsonb_array_elements(public.construction_scope_v1(w,v_plan_log.project_id)->'site_work_logs') x where x->>'id'=v_plan_log.id::text),'施工規劃的相關日誌列出此筆');
 perform public.assert_work_log_access_v1(w,v_plan_log.project_id,v_plan_log.id,'VIEW');
 perform pg_temp.check(not public.construction_log_visible_v1(n,v_plan_log),'沒有日誌權限');
 perform pg_temp.check(not public.construction_log_visible_v1(s,v_plan_log),'限定專案角色未授權此工作內容');
 perform pg_temp.expect_error(format('select public.assert_work_log_access_v1(%L,%L,%L,''UPDATE'')',w,v_plan_log.project_id,v_plan_log.id),'權限|只有');
 perform pg_temp.expect_error(format('select public.assert_work_log_access_v1(%L,%L,%L,''DELETE'')',w,v_plan_log.project_id,v_plan_log.id),'權限|只有');

 -- 2. 只有啟用中的管理員可以設定；不存在或空白的參數被拒。
 for v_fn in select format('select public.set_work_log_hidden_v1(%s,%L,true)',coalesce(quote_literal(u),'null'),v_log.id) from unnest(array[w,m,n,null::uuid]) u loop perform pg_temp.expect_error(v_fn,'只有管理員'); end loop;
 perform pg_temp.expect_error(format('select public.set_work_log_hidden_v1(%L,%L,true)',a,gen_random_uuid()),'^找不到');
 perform pg_temp.expect_error(format('select public.set_work_log_hidden_v1(%L,%L,null)',a,v_log.id),'重新整理');
 v_before:=public.erp_private_scope_v1(w); v_report:=public.work_content_report_v1(w,v_log.project_id);
 perform pg_temp.check(public.pending_maintenance_items_v1(w,v_log.project_id,v_log.log_date+1)::text like '%'||v_event||'%','隱藏前列出待結清事項');
 v_version:=(select row_version from public.site_work_logs where id=v_log.id);
 res:=public.set_work_log_hidden_v1(a,v_log.id,true); perform pg_temp.check((res->>'changed')::boolean and (res->>'hidden')::boolean,'隱藏');
 res:=public.set_work_log_hidden_v1(a,v_log.id,true); perform pg_temp.check(not (res->>'changed')::boolean,'重複隱藏不變');
 perform public.set_work_log_hidden_v1(a,v_plan_log.id,true);
 perform pg_temp.check((select row_version from public.site_work_logs where id=v_log.id)=v_version,'隱藏不改日誌版本');
 select count(*) into v_count from public.audit_logs where entity_type='hidden_work_logs' and entity_id=v_log.id;
 perform pg_temp.check(v_count=1,'只留下一筆稽核紀錄 '||v_count);

 -- 3. 隱藏後：其他人（包含建立者）看不到日誌、維修紀錄、附件與待結清事項，也不能修改；管理員照常。
 v_after:=public.erp_private_scope_v1(w);
 perform pg_temp.check(v_after->'hidden_ids' @> to_jsonb(array[v_log.id,v_event,v_asset,v_plan_log.id]),'隱藏範圍包含日誌、維修紀錄與附件');
 perform pg_temp.check(v_after#>'{filters,site_work_logs,id}' @> to_jsonb(array[v_log.id,v_plan_log.id]) and v_after#>'{filters,maintenance_events,id}' @> to_jsonb(array[v_event]) and v_after#>'{filters,site_work_log_workers,work_log_id}' @> to_jsonb(array[v_log.id]),'查詢條件');
 perform pg_temp.check(v_after->'blocked_ids'=v_before->'blocked_ids' and v_after->'configured'=v_before->'configured' and v_after->'hidden_logs'='[]'::jsonb,'私人資料範圍不變，也不透露隱藏清單');
 res:=public.erp_private_scope_v1(a);
 perform pg_temp.check(res->'hidden_ids'='[]'::jsonb and exists(select 1 from jsonb_array_elements(res->'hidden_logs') x where x->>'id'=v_log.id::text and x->>'hidden_by'='查看驗證管理員'),'管理員取得隱藏清單');
 perform pg_temp.check(not public.construction_log_visible_v1(w,v_plan_log) and not public.construction_log_visible_v1(v_plan_log.access_creator_user_id,v_plan_log)
  =not exists(select 1 from public.app_users where id=v_plan_log.access_creator_user_id and role='admin' and is_active) and public.construction_log_visible_v1(a,v_plan_log),'施工日誌只有管理員看得到');
 perform pg_temp.check(not exists(select 1 from jsonb_array_elements(public.construction_scope_v1(w,v_plan_log.project_id)->'site_work_logs') x where x->>'id'=v_plan_log.id::text),'施工規劃不再列出');
 for v_fn in select format('select public.assert_work_log_access_v1(%L,%L,%L,%L)',u,v_log.project_id,v_log.id,x) from unnest(array[w,m]) u cross join unnest(array['VIEW','UPDATE','DELETE']) x loop perform pg_temp.expect_error(v_fn,'已由管理員隱藏'); end loop;
 perform public.assert_work_log_access_v1(a,v_log.project_id,v_log.id,'UPDATE');
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',m,v_asset),'已由管理員隱藏');
 perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,1)',m,v_asset),'已由管理員隱藏');
 perform pg_temp.check(public.work_log_attachment_file_v1(a,v_asset)->>'id'=v_asset::text,'管理員可以檢視附件');
 perform pg_temp.check(public.pending_maintenance_items_v1(w,v_log.project_id,v_log.log_date+1)::text not like '%'||v_event||'%' and public.pending_maintenance_items_v1(a,v_log.project_id,v_log.log_date+1)::text like '%'||v_event||'%','待結清事項只給管理員');
 res:=public.work_content_report_v1(w,v_log.project_id);
 perform pg_temp.check((select jsonb_object_agg(key,value) from jsonb_each(res) where jsonb_typeof(value) in ('number','object'))=(select jsonb_object_agg(key,value) from jsonb_each(v_report) where jsonb_typeof(value) in ('number','object')),'統計數字不變');

 -- 4. 取消隱藏後恢復；日誌刪除後不再列在隱藏清單。
 perform public.set_work_log_hidden_v1(a,v_log.id,false);
 perform public.assert_work_log_access_v1(w,v_log.project_id,v_log.id,'VIEW');
 perform pg_temp.check(public.work_log_attachment_file_v1(w,v_asset)->>'id'=v_asset::text,'取消隱藏後同事可以檢視附件');
 perform pg_temp.check((select count(*) from public.audit_logs where entity_type='hidden_work_logs' and entity_id=v_log.id)=2,'取消隱藏也留下稽核紀錄');
 update public.site_work_logs set deleted_at=now() where id=v_plan_log.id;
 perform pg_temp.check(public.erp_private_scope_v1(a)->'hidden_logs' @> '[]' and not exists(select 1 from jsonb_array_elements(public.erp_private_scope_v1(a)->'hidden_logs') x where x->>'id'=v_plan_log.id::text),'已刪除的日誌不列入');

 -- 5. 只有 service_role 可以執行或讀寫。
 foreach v_fn in array array['public.work_log_hidden_from_v1(uuid,uuid)','public.erp_private_scope_v1(uuid)','public.erp_private_scope_without_hidden_logs_v1(uuid)','public.set_work_log_hidden_v1(uuid,uuid,boolean)','public.construction_log_visible_v1(uuid,public.site_work_logs)','public.construction_log_legacy_visible_v1(uuid,public.site_work_logs)','public.work_log_attachment_access_v1(uuid,uuid)','public.delete_work_log_attachment_v1(uuid,uuid,integer)'] loop
  perform pg_temp.check(has_function_privilege('service_role',v_fn,'execute') and not has_function_privilege('anon',v_fn,'execute') and not has_function_privilege('authenticated',v_fn,'execute'),'ACL '||v_fn);
 end loop;
 perform pg_temp.check((select relrowsecurity and pg_get_userbyid(relowner)='postgres' from pg_class where oid='public.hidden_work_logs'::regclass)
  and not has_table_privilege('anon','public.hidden_work_logs','select') and not has_table_privilege('authenticated','public.hidden_work_logs','select') and not has_table_privilege('service_role','public.hidden_work_logs','update'),'資料表權限');
 -- 以 Gateway 實際使用的角色再確認一次，避免只有管理帳號讀得到。
 perform public.set_work_log_hidden_v1(a,v_log.id,true);
 set local role service_role;
 perform pg_temp.check(public.erp_private_scope_v1(w)->'hidden_ids' @> to_jsonb(array[v_log.id]) and public.work_log_hidden_from_v1(w,v_log.id) and not public.work_log_hidden_from_v1(a,v_log.id),'service_role 取得相同結果');
 res:=public.set_work_log_hidden_v1(a,v_log.id,false);perform pg_temp.check((res->>'changed')::boolean,'service_role 可以設定');
 reset role;
 raise notice 'work log visibility checks passed';
end $verify$;
