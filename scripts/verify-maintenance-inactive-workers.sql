-- 有已停用帳號的工作日誌可修改內容的資料庫驗證（migration 20261215120000）。
-- 由 verify-maintenance-inactive-workers-db.mjs 在單一交易內執行（先套用 migration），結束後 ROLLBACK，不留下任何資料。
-- 全部使用合成的角色、帳號、客戶、承攬內容、工作內容與日誌。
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
create function pg_temp.event_workers(p_event uuid) returns jsonb language sql as $$
 select coalesce(jsonb_agg(user_id order by user_id),'[]'::jsonb) from public.maintenance_event_workers where event_id=p_event;
$$;
create function pg_temp.log_workers(p_log uuid) returns jsonb language sql as $$
 select coalesce(jsonb_agg(user_id order by user_id),'[]'::jsonb) from public.site_work_log_workers where work_log_id=p_log;
$$;
-- One maintenance event card as the repair work-log form sends it (collectMaintenanceEvents): existing cards
-- carry their stored handlers, new cards send none and inherit the log's workers.
create function pg_temp.event(p_id uuid, p_service uuid, p_type text, p_text text, p_workers jsonb) returns jsonb language sql as $$
 select jsonb_build_object('client_key',gen_random_uuid(),'pending_content','','id',p_id,'row_version',(select row_version from public.maintenance_events where id=p_id),
  'event_type',p_type,'service_id',p_service,'occurred_at','2026-12-10','description',p_text,'result',p_text,'cause',p_text,'handling_process','',
  'inventory_category_id',null,'inventory_item_id',null,'equipment_ids','[]'::jsonb,'worker_user_ids',p_workers);
$$;
-- Same fields the work-log form sends for a 維修紀錄 log (collectWorkLogWorkforce; repair logs have no completed/pending sections).
create function pg_temp.payload(p_log uuid, p_project uuid, p_summary text, p_workers jsonb, p_events jsonb) returns jsonb language sql as $$
 select jsonb_build_object('request_id',gen_random_uuid(),'id',p_log,'row_version',(select row_version from public.site_work_logs where id=p_log),
  'project_id',p_project,'customer_id',(select customer_id from public.projects where id=p_project),'department_id',(select department_id from public.projects where id=p_project),
  'project_name',(select name from public.projects where id=p_project),'log_date','2026-12-10','time_period','上午','work_type','維修紀錄','status','completed',
  'summary',p_summary,'completed_content',null,'pending_content',null,'worker_user_ids',p_workers,'maintenance_events',p_events,
  'reporter_on_site',true,'subcontractor_count',0,'resolved_maintenance_items','[]'::jsonb,'resolved_pending_items','[]'::jsonb);
$$;
create function pg_temp.save(p_actor uuid, p_payload jsonb) returns uuid language plpgsql as $$
begin return (public.save_work_log_workforce_v1(p_actor,p_payload)#>>'{work_log,id}')::uuid; end $$;

do $verify$
declare
 admin uuid:=gen_random_uuid(); active uuid:=gen_random_uuid(); retired uuid:=gen_random_uuid(); stopped uuid:=gen_random_uuid(); never uuid:=gen_random_uuid();
 c uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); svc uuid:=gen_random_uuid();
 log1 uuid; e1 uuid; e2 uuid; e3 uuid; l public.site_work_logs; snapshot jsonb; audit_before bigint; retire jsonb; all3 jsonb;
begin
 select count(*) into audit_before from public.audit_logs;
 insert into public.app_roles(code,name) values('zz_inactive_worker','停用帳號日誌驗證人員');
 insert into auth.users(id) values(admin),(active),(retired),(stopped),(never);
 insert into public.app_users(id,auth_user_id,username,display_name,role) values
  (admin,admin,'zz-inactive-admin','停用日誌驗證管理員','admin'),(active,active,'zz-inactive-active','停用日誌驗證在職','zz_inactive_worker'),
  (retired,retired,'zz-inactive-retired','停用日誌驗證已刪除','zz_inactive_worker'),(stopped,stopped,'zz-inactive-stopped','停用日誌驗證已停用','zz_inactive_worker'),
  (never,never,'zz-inactive-never','停用日誌驗證未參與','zz_inactive_worker');
 insert into public.customers(id,name) values(c,'ZZ 停用帳號日誌驗證客戶');
 insert into public.contract_service_types(id,code,name) values(svc,'zz_inactive_cctv','ZZ 監視器驗證');
 insert into public.customer_contract_services(customer_id,service_type_id) values(c,svc);
 insert into public.projects(id,name,customer_id,project_type,status) values(p,'ZZ 廠區監視器維修',c,'repair','in_progress');
 all3:=jsonb_build_array(active,retired,stopped);

 -- A repair log written while everyone was active: the first event inherits the log's workers, the second names one handler.
 log1:=pg_temp.save(admin,pg_temp.payload(null,p,'更換攝影機並測試錄影',all3,jsonb_build_array(
  pg_temp.event(null,svc,'REPLACEMENT','更換攝影機','[]'),pg_temp.event(null,svc,'EQUIPMENT_TEST','測試錄影',jsonb_build_array(retired)))));
 select id into e1 from public.maintenance_events where work_log_id=log1 and event_type='REPLACEMENT';
 select id into e2 from public.maintenance_events where work_log_id=log1 and event_type='EQUIPMENT_TEST';
 perform pg_temp.check(pg_temp.event_workers(e1)=(select jsonb_agg(x order by x) from jsonb_array_elements(all3) x) and pg_temp.event_workers(e2)=jsonb_build_array(retired),'handlers recorded');
 -- Later the accounts are deleted (retired: kept because referenced) or deactivated.
 retire:=public.retire_app_user_v1(admin,retired);
 perform pg_temp.check((retire->>'retired')::boolean,'referenced account retired, not deleted');
 update public.app_users set is_active=false where id in (stopped,never);
 perform pg_temp.check((select count(*) from public.app_users where id in (retired,stopped,never) and not is_active)=3,'three inactive accounts');

 -- Rejections: inactive accounts can never be newly chosen. Every rejection leaves the log unchanged.
 select jsonb_build_object('log',to_jsonb(x),'workers',pg_temp.log_workers(log1),'e1',pg_temp.event_workers(e1),'e2',pg_temp.event_workers(e2),
  'events',(select jsonb_agg(to_jsonb(e) order by e.id) from public.maintenance_events e where e.work_log_id=log1)) into snapshot from public.site_work_logs x where id=log1;
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',admin,pg_temp.payload(null,p,'新日誌',jsonb_build_array(active,retired),
  jsonb_build_array(pg_temp.event(null,svc,'REPAIR','新維修','[]')))),'部分施工人員不存在或已停用');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',admin,pg_temp.payload(null,p,'新日誌',jsonb_build_array(active),
  jsonb_build_array(pg_temp.event(null,svc,'REPAIR','新維修',jsonb_build_array(retired))))),'部分維修處理人員不存在或已停用');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影',all3||jsonb_build_array(never),jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換攝影機',pg_temp.event_workers(e1)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',pg_temp.event_workers(e2))))),'部分施工人員不存在或已停用');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影',all3,jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換攝影機',pg_temp.event_workers(e1)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',jsonb_build_array(retired,never))))),'部分維修處理人員不存在或已停用');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影',all3,jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換攝影機',pg_temp.event_workers(e1)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',pg_temp.event_workers(e2)),
  pg_temp.event(null,svc,'REPAIR','新增維修',jsonb_build_array(never))))),'部分維修處理人員不存在或已停用');
 perform pg_temp.check((select jsonb_build_object('log',to_jsonb(x),'workers',pg_temp.log_workers(log1),'e1',pg_temp.event_workers(e1),'e2',pg_temp.event_workers(e2),
  'events',(select jsonb_agg(to_jsonb(e) order by e.id) from public.maintenance_events e where e.work_log_id=log1)) from public.site_work_logs x where id=log1)=snapshot,'rejected saves leave the log unchanged');
 raise notice 'PASS rejections: inactive account on a new log, as a new handler, added to the log, added to an event, or on a new event';

 -- The reported case: edit the content of a log whose workers and handlers include deactivated accounts.
 perform pg_temp.save(admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影（補充說明）',all3,jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換宿舍攝影機',pg_temp.event_workers(e1)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',pg_temp.event_workers(e2)))));
 select * into l from public.site_work_logs where id=log1;
 perform pg_temp.check(l.summary='更換攝影機並測試錄影（補充說明）' and l.row_version=(snapshot#>>'{log,row_version}')::int+1,'log content saved');
 perform pg_temp.check((select description from public.maintenance_events where id=e1)='更換宿舍攝影機','event content saved');
 perform pg_temp.check(pg_temp.log_workers(log1)=snapshot->'workers' and pg_temp.event_workers(e1)=snapshot->'e1' and pg_temp.event_workers(e2)=snapshot->'e2','workers and handlers kept as they were');
 perform pg_temp.check((select count(*) from public.app_users where id in (retired,stopped) and not is_active)=2,'accounts stay inactive');
 raise notice 'PASS edit: log and event content saved, deactivated workers and handlers kept';

 -- A new event card on the existing log inherits the log's workers, including the deactivated ones already on it.
 perform pg_temp.save(admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影（補充說明）',all3,jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換宿舍攝影機',pg_temp.event_workers(e1)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',pg_temp.event_workers(e2)),
  pg_temp.event(null,svc,'REPAIR','調整鏡頭角度','[]'))));
 select id into e3 from public.maintenance_events where work_log_id=log1 and event_type='REPAIR';
 perform pg_temp.check(pg_temp.event_workers(e3)=pg_temp.log_workers(log1),'new event inherits the existing workers');
 raise notice 'PASS new event on the existing log inherits its workers';

 -- Removing a deactivated account works; once removed it cannot be added back.
 perform pg_temp.save(admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影（補充說明）',jsonb_build_array(active,stopped),jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換宿舍攝影機',jsonb_build_array(active,stopped)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',jsonb_build_array(active)),
  pg_temp.event(e3,svc,'REPAIR','調整鏡頭角度',jsonb_build_array(active)))));
 perform pg_temp.check(pg_temp.log_workers(log1)=(select jsonb_agg(x order by x) from unnest(array[active,stopped]) x) and pg_temp.event_workers(e2)=jsonb_build_array(active),'deactivated account removed');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影（補充說明）',jsonb_build_array(active,stopped,retired),jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換宿舍攝影機',pg_temp.event_workers(e1)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',pg_temp.event_workers(e2)),
  pg_temp.event(e3,svc,'REPAIR','調整鏡頭角度',pg_temp.event_workers(e3))))),'部分施工人員不存在或已停用');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',admin,pg_temp.payload(log1,p,'更換攝影機並測試錄影（補充說明）',jsonb_build_array(active,stopped),jsonb_build_array(
  pg_temp.event(e1,svc,'REPLACEMENT','更換宿舍攝影機',pg_temp.event_workers(e1)),pg_temp.event(e2,svc,'EQUIPMENT_TEST','測試錄影',jsonb_build_array(active,retired)),
  pg_temp.event(e3,svc,'REPAIR','調整鏡頭角度',pg_temp.event_workers(e3))))),'部分維修處理人員不存在或已停用');
 raise notice 'PASS removal: deactivated account can be removed and cannot be re-added';

 perform pg_temp.check(not has_function_privilege('anon','public.upsert_customer_project_work_log_with_maintenance_v1(uuid,integer,uuid,uuid,text,date,text,text,text,text,uuid[],uuid,jsonb,text)','execute')
  and not has_function_privilege('authenticated','public.upsert_customer_project_work_log_with_maintenance_v1(uuid,integer,uuid,uuid,text,date,text,text,text,text,uuid[],uuid,jsonb,text)','execute')
  and has_function_privilege('service_role','public.upsert_customer_project_work_log_with_maintenance_v1(uuid,integer,uuid,uuid,text,date,text,text,text,text,uuid[],uuid,jsonb,text)','execute'),'function grants unchanged');
 perform pg_temp.check((select prosecdef and proconfig=array['search_path=""'] and pg_get_userbyid(proowner)='postgres' from pg_proc
  where oid='public.upsert_customer_project_work_log_with_maintenance_v1(uuid,integer,uuid,uuid,text,date,text,text,text,text,uuid[],uuid,jsonb,text)'::regprocedure),'function security unchanged');
 raise notice 'maintenance inactive worker checks passed (% audit rows written)',(select count(*) from public.audit_logs)-audit_before;
end $verify$;
