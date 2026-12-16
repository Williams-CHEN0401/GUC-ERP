-- 同次多人工作指派整批修改的資料庫驗證（migration 20261216100000）。
-- 由 verify-work-assignment-group-edit-db.mjs 在單一交易內執行（先套用 migration），結束後 ROLLBACK，不留下任何資料。
-- 全部使用合成的角色、帳號、客戶、工作內容與指派。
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
-- Members as the management page sends them: every unfinished member of the request with its current version.
create function pg_temp.members(p_request uuid) returns jsonb language sql as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'row_version',row_version) order by assignee_user_id),'[]'::jsonb)
 from public.work_assignments where assignment_request_id=p_request and status in ('pending','in_progress');
$$;
create function pg_temp.group_payload(p_members jsonb, p_project uuid, p_text text, p_date text, p_time text, p_status text default null) returns jsonb language sql as $$
 select jsonb_build_object('assignments',p_members,'project_id',p_project,'instructions',p_text,'status',p_status,
  'construction_plan_id',null,'construction_item_id',null,'assigned_date',p_date,'assigned_time',p_time);
$$;
create function pg_temp.rows(p_request uuid) returns jsonb language sql as $$
 select coalesce(jsonb_agg(to_jsonb(w) order by w.id),'[]'::jsonb) from public.work_assignments w where assignment_request_id=p_request;
$$;

do $verify$
declare
 admin uuid:=gen_random_uuid(); viewer uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); d uuid:=gen_random_uuid();
 cust uuid:=gen_random_uuid(); p1 uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid();
 g1 uuid:=gen_random_uuid(); g2 uuid:=gen_random_uuid(); g3 uuid:=gen_random_uuid(); single uuid:=gen_random_uuid();
 r jsonb; snapshot jsonb; other jsonb; audit_before bigint; done public.work_assignments; m jsonb; last_id uuid;
begin
 select count(*) into audit_before from public.audit_logs;
 insert into public.app_roles(code,name) values('zz_group_viewer','整批指派驗證唯讀'),('zz_group_worker','整批指派驗證人員');
 insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete)
 select role_code,module,true,false,false,false from unnest(array['zz_group_viewer','zz_group_worker']) role_code cross join unnest(array['appointments','projects']) module;
 insert into auth.users(id) values(admin),(viewer),(a),(b),(c),(d);
 insert into public.app_users(id,auth_user_id,username,display_name,role) values
  (admin,admin,'zz-group-admin','整批指派驗證管理員','admin'),(viewer,viewer,'zz-group-viewer','整批指派驗證唯讀','zz_group_viewer'),
  (a,a,'zz-group-a','整批指派甲','zz_group_worker'),(b,b,'zz-group-b','整批指派乙','zz_group_worker'),(c,c,'zz-group-c','整批指派丙','zz_group_worker'),(d,d,'zz-group-d','整批指派丁','zz_group_worker');
 insert into public.customers(id,name) values(cust,'ZZ 整批指派驗證國小');
 insert into public.projects(id,name,customer_id,project_type,status) values(p1,'ZZ 監控主機查修',cust,'repair','in_progress'),(p2,'ZZ 網路線整理',cust,'repair','in_progress');
 -- Three people assigned in one request on 12/15; another request and a single assignment stay separate.
 perform public.create_work_assignments_v1(p_actor_user_id=>admin,p_actor=>'zz-group-admin',p_request_id=>g1,p_payload=>jsonb_build_object('project_mode','existing','project_id',p1,
  'assignee_user_ids',jsonb_build_array(a,b,c),'assignment_type','general','instructions','監控主機查修','assigned_date','2026-12-15'));
 perform public.create_work_assignments_v1(p_actor_user_id=>admin,p_actor=>'zz-group-admin',p_request_id=>g2,p_payload=>jsonb_build_object('project_mode','existing','project_id',p1,
  'assignee_user_ids',jsonb_build_array(a,b),'assignment_type','general','instructions','另一次指派','assigned_date','2026-12-15'));
 perform public.create_work_assignments_v1(p_actor_user_id=>admin,p_actor=>'zz-group-admin',p_request_id=>single,p_payload=>jsonb_build_object('project_mode','existing','project_id',p1,
  'assignee_user_ids',jsonb_build_array(d),'assignment_type','general','instructions','單人指派','assigned_date','2026-12-15'));
 perform pg_temp.check((select count(*) from public.work_assignments where assignment_request_id=g1)=3,'three members created');
 other:=pg_temp.rows(g2)||pg_temp.rows(single);

 -- The reported case: move the whole request to 12/16 in one operation.
 r:=public.update_work_assignment_group_v1(admin,'zz-group-admin',pg_temp.group_payload(pg_temp.members(g1),p1,'監控主機查修（改期）','2026-12-16','09:30'));
 perform pg_temp.check((r->>'count')::int=3,'three members updated');
 perform pg_temp.check((select bool_and(assigned_date='2026-12-16' and assigned_time='09:30' and instructions='監控主機查修（改期）' and status='pending' and row_version=2) from public.work_assignments where assignment_request_id=g1),'date, time and instructions changed for everyone');
 perform pg_temp.check((select array_agg(assignee_user_id order by assignee_user_id) from public.work_assignments where assignment_request_id=g1)=(select array_agg(x order by x) from unnest(array[a,b,c]) x),'assignees unchanged');
 perform pg_temp.check((select count(distinct entity_id) from public.audit_logs where entity_type='work_assignment' and action='update' and after_data->>'instructions'='監控主機查修（改期）' and before_data->>'assigned_date'='2026-12-15' and entity_id in (select id from public.work_assignments where assignment_request_id=g1))=3,'each member has its own audit row with before/after');
 perform pg_temp.check(pg_temp.rows(g2)||pg_temp.rows(single)=other,'other requests unchanged');
 raise notice 'PASS group edit: date, time and instructions changed for all three people in one operation';

 -- Mixed statuses are kept unless one status is chosen; moving to another work content applies to everyone.
 select * into done from public.work_assignments where assignment_request_id=g1 and assignee_user_id=b;
 perform public.update_work_assignment_v1(admin,'zz-group-admin',done.id,done.row_version,jsonb_build_object('project_id',p1,'assignee_user_id',b,'instructions',done.instructions,'status','in_progress','assigned_date','2026-12-16','assigned_time','09:30'));
 perform public.update_work_assignment_group_v1(admin,'zz-group-admin',pg_temp.group_payload(pg_temp.members(g1),p2,'網路線整理','2026-12-17',null));
 perform pg_temp.check((select jsonb_object_agg(assignee_user_id,status) from public.work_assignments where assignment_request_id=g1)=jsonb_build_object(a,'pending',b,'in_progress',c,'pending'),'each status kept');
 perform pg_temp.check((select bool_and(project_id=p2 and assigned_date='2026-12-17' and assigned_time is null) from public.work_assignments where assignment_request_id=g1),'work content and date moved together');
 perform public.update_work_assignment_group_v1(admin,'zz-group-admin',pg_temp.group_payload(pg_temp.members(g1),p2,'網路線整理','2026-12-17',null,'in_progress'));
 perform pg_temp.check((select bool_and(status='in_progress') from public.work_assignments where assignment_request_id=g1),'chosen status applied to everyone');
 raise notice 'PASS statuses: kept per person by default, or set for everyone; work content moved together';

 -- A finished member keeps its history; the remaining unfinished members are still edited together.
 select * into done from public.work_assignments where assignment_request_id=g1 and assignee_user_id=c;
 perform public.complete_work_assignment_v1(p_id=>done.id,p_row_version=>done.row_version,p_actor_user_id=>c,p_actor=>'zz-group-c');
 select * into done from public.work_assignments where id=done.id;
 perform pg_temp.check(jsonb_array_length(pg_temp.members(g1))=2,'two unfinished members left');
 snapshot:=pg_temp.rows(g1);
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(pg_temp.members(g1)||jsonb_build_array(jsonb_build_object('id',done.id,'row_version',done.row_version)),p2,'含已完成人員','2026-12-18',null)),'同次指派的人員或狀態已變更');
 -- Rejections below leave every member unchanged.
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(pg_temp.members(g1)->0||'[]'::jsonb,p2,'只有一人','2026-12-18',null)),'2 至 30 位');
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(jsonb_build_array(pg_temp.members(g1)->0,pg_temp.members(g1)->0),p2,'重複','2026-12-18',null)),'重複');
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(jsonb_build_array(pg_temp.members(g1)->0,pg_temp.members(g2)->0),p2,'跨兩次指派','2026-12-18',null)),'不屬於同一次工作指派');
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(pg_temp.members(g1),p2,'完成狀態','2026-12-18',null,'completed')),'待處理或處理中');
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',viewer,'zz-group-viewer',
  pg_temp.group_payload(pg_temp.members(g1),p2,'沒有修改權限','2026-12-18',null)),'沒有修改工作指派的權限');
 -- A stale version on the last member rolls back the members already updated earlier in the same call.
 m:=pg_temp.members(g1);select max((x->>'id')::uuid::text)::uuid into last_id from jsonb_array_elements(m) x;
 select jsonb_agg(case when (x->>'id')::uuid=last_id then jsonb_set(x,'{row_version}',to_jsonb((x->>'row_version')::int-1)) else x end) into m from jsonb_array_elements(m) x;
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(m,p2,'版本過期','2026-12-18',null)),'工作指派已被更新');
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(pg_temp.members(g1),gen_random_uuid(),'不存在的工作','2026-12-18',null)),'請選擇有效且尚未完成的工作內容');
 perform pg_temp.check(pg_temp.rows(g1)=snapshot,'rejected group edits leave every member unchanged');
 -- Leaving out an unfinished member (stale page) is rejected too.
 perform public.create_work_assignments_v1(p_actor_user_id=>admin,p_actor=>'zz-group-admin',p_request_id=>g3,p_payload=>jsonb_build_object('project_mode','existing','project_id',p1,
  'assignee_user_ids',jsonb_build_array(a,b,c),'assignment_type','general','instructions','三人指派','assigned_date','2026-12-15'));
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(jsonb_build_array(pg_temp.members(g3)->0,pg_temp.members(g3)->1),p1,'少一人','2026-12-18',null)),'同次指派的人員或狀態已變更');
 -- A deactivated person is named so the admin can cancel that one first.
 update public.app_users set is_active=false where id=b;
 perform pg_temp.expect_error(format('select public.update_work_assignment_group_v1(%L,%L,%L::jsonb)',admin,'zz-group-admin',
  pg_temp.group_payload(pg_temp.members(g3),p1,'含停用帳號','2026-12-18',null)),'「整批指派乙」的帳號已停用');
 update public.app_users set is_active=true where id=b;
 perform pg_temp.check(pg_temp.rows(g1)=snapshot and (select bool_and(instructions='三人指派' and row_version=1) from public.work_assignments where assignment_request_id=g3),'rejections changed nothing');
 perform public.update_work_assignment_group_v1(admin,'zz-group-admin',pg_temp.group_payload(pg_temp.members(g1),p2,'剩餘兩人改期','2026-12-18',null));
 perform pg_temp.check((select to_jsonb(w) from public.work_assignments w where id=done.id)=to_jsonb(done),'completed member keeps its history');
 perform pg_temp.check((select count(*) from public.work_assignments where assignment_request_id=g1 and instructions='剩餘兩人改期' and assigned_date='2026-12-18')=2,'remaining members edited together');
 raise notice 'PASS rejections: finished/missing/duplicate/other-request members, completed status, no permission, stale version rolls back all, deactivated account named';

 perform pg_temp.check(not has_function_privilege('anon','public.update_work_assignment_group_v1(uuid,text,jsonb)','execute')
  and not has_function_privilege('authenticated','public.update_work_assignment_group_v1(uuid,text,jsonb)','execute')
  and has_function_privilege('service_role','public.update_work_assignment_group_v1(uuid,text,jsonb)','execute'),'function grants');
 perform pg_temp.check((select not prosecdef and proconfig=array['search_path=""'] from pg_proc where oid='public.update_work_assignment_group_v1(uuid,text,jsonb)'::regprocedure),'function security');
 raise notice 'work assignment group edit checks passed (% audit rows written)',(select count(*) from public.audit_logs)-audit_before;
end $verify$;
