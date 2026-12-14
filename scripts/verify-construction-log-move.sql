-- 修改工作日誌時改選另一個工作內容並指定該工作內容施工規劃的資料庫驗證（migration 20261214120000）。
-- 由 verify-construction-log-move-db.mjs 在單一交易內執行（先套用 migration），結束後 ROLLBACK，不留下任何資料。
-- 全部使用合成的角色、帳號、客戶、工作內容與日誌。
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
-- Same fields the work-log form sends (collectWorkLogWorkforce + constructionLogFields when a plan is chosen).
create function pg_temp.payload(p_log uuid, p_project uuid, p_plan uuid, p_item uuid, p_date date, p_completed text, p_pending text, p_worker uuid, p_sources jsonb default '[]')
returns jsonb language sql as $$
 select jsonb_build_object('request_id',gen_random_uuid(),'id',p_log,'row_version',(select row_version from public.site_work_logs where id=p_log),
  'construction_plan_id',p_plan,'construction_item_id',p_item,'construction_item_ids',case when p_item is null then '[]'::jsonb else jsonb_build_array(p_item) end,'equipment_progress','[]'::jsonb,
  'project_id',p_project,'customer_id',(select customer_id from public.projects where id=p_project),'department_id',(select department_id from public.projects where id=p_project),
  'project_name',(select name from public.projects where id=p_project),'log_date',p_date,'time_period','上午','work_type','工程施工','status','in_progress',
  'summary',concat_ws(E'\n',nullif(btrim(p_completed),''),nullif(btrim(p_pending),'')),'completed_content',p_completed,'pending_content',p_pending,
  'worker_user_ids',jsonb_build_array(p_worker),'maintenance_events','[]'::jsonb,'reporter_on_site',true,'subcontractor_count',0,
  'resolved_maintenance_items','[]'::jsonb,'resolved_pending_items',p_sources)
  -- Without a chosen plan the form sends an ordinary log save.
  - case when p_plan is null then array['construction_plan_id','construction_item_id','construction_item_ids','equipment_progress'] else array[]::text[] end;
$$;
create function pg_temp.save(p_actor uuid, p_payload jsonb) returns uuid language plpgsql as $$
begin return (public.save_work_log_workforce_v1(p_actor,p_payload)#>>'{work_log,id}')::uuid; end $$;

do $verify$
declare
 admin uuid:=gen_random_uuid(); editor uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); noproj uuid:=gen_random_uuid();
 c uuid:=gen_random_uuid(); p1 uuid:=gen_random_uuid(); p2 uuid:=gen_random_uuid(); p3 uuid:=gen_random_uuid();
 plan1 uuid:=gen_random_uuid(); plan2 uuid:=gen_random_uuid(); plan2b uuid:=gen_random_uuid(); plan3 uuid:=gen_random_uuid();
 i1 uuid:=gen_random_uuid(); i2 uuid:=gen_random_uuid(); i2b uuid:=gen_random_uuid(); i3 uuid:=gen_random_uuid();
 earlier uuid; moved uuid; linked uuid; others uuid; denied uuid; l public.site_work_logs; src public.site_work_logs;
 snapshot jsonb; audit_before bigint;
begin
 select count(*) into audit_before from public.audit_logs;
 insert into public.app_roles(code,name) values('zz_move_editor','日誌改歸驗證'),('zz_move_noproj','日誌改歸驗證無專案修改');
 insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete)
 select r,m,true,m not in ('projects','construction_plans','construction_logs_all'),
  case when m='projects' then r='zz_move_editor' when m in ('construction_plans','construction_logs_all') then false else true end,m in ('worklogs','construction_logs')
 from unnest(array['zz_move_editor','zz_move_noproj']) r cross join unnest(array['worklogs','projects','construction_plans','construction_items','construction_logs','construction_logs_all']) m;
 insert into auth.users(id) values(admin),(editor),(other),(noproj);
 insert into public.app_users(id,auth_user_id,username,display_name,role) values
  (admin,admin,'zz-move-admin','改歸驗證管理員','admin'),(editor,editor,'zz-move-editor','改歸驗證填寫人','zz_move_editor'),
  (other,other,'zz-move-other','改歸驗證他人','zz_move_editor'),(noproj,noproj,'zz-move-noproj','改歸驗證無專案修改','zz_move_noproj');
 insert into public.customers(id,name) values(c,'ZZ 日誌改歸驗證客戶');
 insert into public.projects(id,name,customer_id,project_type,construction_category,status) values
  (p1,'ZZ 原工作內容',c,'construction','tender','in_progress'),(p2,'ZZ 正確工作內容',c,'construction','tender','in_progress'),(p3,'ZZ 未指派工作內容',c,'construction','tender','in_progress');
 perform public.save_construction_plan_v1(admin,jsonb_build_object('id',x.id,'project_id',x.project,'construction_date','2026-12-01','content',x.title,'status','pending','planned_days',10,'notes','',
  'assignee_user_ids',x.assignees,'subcontractor_count',0,'items',jsonb_build_array(jsonb_build_object('id',x.item,'title','配管','start_day',1,'planned_days',3))),false)
 from (values(plan1,p1,i1,'原規劃',jsonb_build_array(editor,other,noproj)),(plan2,p2,i2,'正確規劃',jsonb_build_array(editor,other,noproj)),
  (plan2b,p2,i2b,'正確工作另一規劃',jsonb_build_array(editor)),(plan3,p3,i3,'未指派規劃',jsonb_build_array(other))) x(id,project,item,title,assignees);

 -- Earlier plan log of the correct work content with an open item; today's log was filed (without a plan) under the wrong one.
 earlier:=pg_temp.save(editor,pg_temp.payload(null,p2,plan2,i2,'2026-12-07','前次完成','接待區線路未放',editor));
 moved:=pg_temp.save(editor,pg_temp.payload(null,p1,null,null,'2026-12-11','今日完成','',editor));
 linked:=pg_temp.save(editor,pg_temp.payload(null,p1,plan1,i1,'2026-12-11','原規劃日誌','',editor));
 denied:=pg_temp.save(noproj,pg_temp.payload(null,p1,null,null,'2026-12-11','無專案修改權限日誌','',noproj));
 others:=pg_temp.save(other,pg_temp.payload(null,p1,null,null,'2026-12-10','他人未掛規劃日誌','',other));
 perform pg_temp.check((select bool_and(construction_plan_id is null) from public.site_work_logs where id in (moved,denied,others)),'logs filed without a plan');

 -- Rejections keep every log unchanged.
 select jsonb_object_agg(id,to_jsonb(x)) into snapshot from public.site_work_logs x where id in (moved,linked,denied,others,earlier);
 perform pg_temp.expect_error(format('select public.assert_construction_log_access_v1(%L,%L,%L,%L)',editor,plan2,moved,'VIEW'),'日誌與施工規劃必須屬於同一工作內容');
 perform pg_temp.expect_error(format('select public.assert_construction_log_access_v1(%L,%L,%L,%L)',editor,plan2,moved,'DELETE'),'日誌與施工規劃必須屬於同一工作內容');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',editor,pg_temp.payload(linked,p2,plan2,i2,'2026-12-11','原規劃日誌','',editor)),'日誌與施工規劃必須屬於同一工作內容');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',editor,pg_temp.payload(moved,p1,plan2,i2,'2026-12-11','今日完成','',editor)),'施工日誌需沿用規劃所屬工作內容');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',editor,pg_temp.payload(moved,p3,plan3,i3,'2026-12-11','今日完成','',editor)),'沒有指定此施工規劃的權限');
 perform pg_temp.expect_error(format('select pg_temp.save(%L,%L::jsonb)',noproj,pg_temp.payload(denied,p2,plan2,i2,'2026-12-11','無專案修改權限日誌','',noproj)),'沒有變更工作日誌歸屬的權限');
 perform pg_temp.check((select jsonb_object_agg(id,to_jsonb(x)) from public.site_work_logs x where id in (moved,linked,denied,others,earlier))=snapshot,'rejected saves leave the logs unchanged');
 raise notice 'PASS rejections: VIEW/DELETE, plan-linked log across work contents, mismatched work content and plan, unassigned destination, no project update permission';

 -- The reported case: pick the correct work content, its plan and the earlier pending item, then save.
 select * into src from public.site_work_logs where id=earlier;
 perform public.assert_construction_log_access_v1(editor,plan2,moved,'UPDATE');
 perform pg_temp.save(editor,pg_temp.payload(moved,p2,plan2,i2,'2026-12-11','今日完成'||E'\n'||'接待區線路未放(12-11已完成)','',editor,
  jsonb_build_array(jsonb_build_object('source_log_id',src.id,'row_version',src.row_version,'pending_text','接待區線路未放'))));
 select * into l from public.site_work_logs where id=moved;
 perform pg_temp.check(l.project_id=p2 and l.construction_plan_id=plan2 and l.construction_item_id=i2 and l.construction_item_ids=array[i2],'log re-filed and linked to the chosen plan and subitem');
 perform pg_temp.check(l.title='ZZ 正確工作內容' and l.work_type='工程施工' and l.log_date='2026-12-11' and l.access_creator_user_id=editor,'title follows the work content; date, type and author unchanged');
 -- Exactly what the form submitted, so the browser's read-back check matches.
 perform pg_temp.check(l.completed_content='今日完成'||E'\n'||'接待區線路未放(12-11已完成)' and l.summary=l.completed_content and l.pending_content='' and l.pending_sources<>'[]','earlier pending item resolved in this log');
 select * into src from public.site_work_logs where id=earlier;
 perform pg_temp.check(src.status='completed' and src.pending_content like '%接待區線路未放%' and src.pending_completions<>'[]','earlier log keeps the item and records its completion');
 perform pg_temp.check((select name from public.projects where id=p1)='ZZ 原工作內容' and (select name from public.projects where id=p2)='ZZ 正確工作內容','work content names unchanged');
 perform pg_temp.check((select count(*) from public.site_work_logs where project_id=p1 and deleted_at is null)=3,'other logs stay in the original work content');
 raise notice 'PASS move: log re-filed to the selected work content with its plan, subitem and earlier pending item';

 -- Saving again, changing plan within the new work content, and an admin re-filing another user's log still work.
 perform pg_temp.save(editor,pg_temp.payload(moved,p2,plan2,i2,'2026-12-11','今日完成'||E'\n'||'接待區線路未放(12-11已完成)','明日收尾',editor));
 perform pg_temp.check((select pending_content from public.site_work_logs where id=moved)='明日收尾','ordinary edit after the move');
 perform pg_temp.save(editor,pg_temp.payload(moved,p2,plan2b,i2b,'2026-12-11','今日完成'||E'\n'||'接待區線路未放(12-11已完成)','明日收尾',editor));
 perform pg_temp.check((select construction_plan_id from public.site_work_logs where id=moved)=plan2b,'plan change within the same work content');
 perform pg_temp.save(admin,pg_temp.payload(others,p2,plan2,i2,'2026-12-10','他人未掛規劃日誌','',other));
 select * into l from public.site_work_logs where id=others;
 perform pg_temp.check(l.project_id=p2 and l.construction_plan_id=plan2 and l.access_creator_user_id=other,'admin re-files another user''s log; author unchanged');
 -- Re-filing without choosing a plan is unchanged (ordinary move).
 perform pg_temp.save(editor,pg_temp.payload(denied,p2,null,null,'2026-12-11','無專案修改權限日誌','',noproj));
 select * into l from public.site_work_logs where id=denied;
 perform pg_temp.check(l.project_id=p2 and l.construction_plan_id is null,'ordinary move without a plan');
 raise notice 'PASS follow-up: edit after move, plan change in the same work content, admin, ordinary move';

 perform pg_temp.check(not has_function_privilege('anon','public.assert_construction_log_access_v1(uuid,uuid,uuid,text)','execute')
  and not has_function_privilege('authenticated','public.assert_construction_log_access_v1(uuid,uuid,uuid,text)','execute')
  and has_function_privilege('service_role','public.assert_construction_log_access_v1(uuid,uuid,uuid,text)','execute'),'function grants unchanged');
 perform pg_temp.check((select not prosecdef and proconfig=array['search_path=""'] from pg_proc where oid='public.assert_construction_log_access_v1(uuid,uuid,uuid,text)'::regprocedure),'function security unchanged');
 raise notice 'construction log move checks passed (% audit rows written)',(select count(*) from public.audit_logs)-audit_before;
end $verify$;
