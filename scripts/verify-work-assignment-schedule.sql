-- 工作指派日期時間：資料庫驗證（測試站正式資料快照，由執行腳本 ROLLBACK）。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  workers uuid[]; project uuid; result jsonb; row public.work_assignments; failed boolean; message text; cal jsonb; legacy jsonb;
begin
  -- 兩位可看首頁行事曆的啟用中非管理員（責任人），一個尚未完成的工作內容。
  select array_agg(id) into workers from (select u.id from public.app_users u where u.is_active and u.role<>'admin' and public.has_app_permission_v1(u.id,'dashboard','VIEW')
    and (public.has_app_permission_v1(u.id,'projects','VIEW') or public.has_app_permission_v1(u.id,'worklogs','VIEW')) order by u.username limit 2) s;
  select id into project from public.projects p where p.deleted_at is null and p.status<>'completed' and public.construction_project_access_v1(admin,p.id,false) order by p.created_at desc limit 1;
  if cardinality(workers)<>2 or project is null then raise exception '0 fixture % %',workers,project; end if;

  -- 1. 建立（兩人）：指派日期與時間寫入每一筆。
  result:=public.create_work_assignments_v1(admin,'williams',gen_random_uuid(),jsonb_build_object('project_mode','existing','project_id',project,'assignee_user_ids',to_jsonb(workers),
    'assignment_type','general','instructions','驗證：指派日期時間','assigned_date','2026-12-03','assigned_time','09:30'));
  if jsonb_array_length(result->'assignments')<>2 or exists(select from jsonb_array_elements(result->'assignments') a where a->>'assigned_date'<>'2026-12-03' or a->>'assigned_time'<>'09:30:00') then raise exception '1 create %',result; end if;
  -- 2. 每位責任人首頁行事曆在 12/3 看得到自己的指派（含時間），且日期來源為「指派日期」。
  for i in 1..2 loop
    cal:=public.dashboard_calendar_v1(workers[i],'2026-12-01','2026-12-31');
    if not exists(select from jsonb_array_elements(cal->'records') r where r->>'assignee_user_id'=workers[i]::text and r->>'instructions'='驗證：指派日期時間'
      and r->>'calendar_date'='2026-12-03' and r->>'assigned_time'='09:30:00' and r->>'date_source'='指派日期') then raise exception '2 calendar for worker %: %',i,cal; end if;
  end loop;
  -- 3. 修改：改時間；舊版畫面未送日期時間時保留原值；清除時間。
  select * into row from public.work_assignments where id=(result->'assignments'->0->>'id')::uuid;
  row:=public.update_work_assignment_v1(admin,'williams',row.id,row.row_version,jsonb_build_object('project_id',row.project_id,'assignee_user_id',row.assignee_user_id,'instructions',row.instructions,'status','pending','assigned_date','2026-12-04','assigned_time','14:00'));
  if row.assigned_date<>'2026-12-04' or row.assigned_time<>'14:00' then raise exception '3 update %',to_jsonb(row); end if;
  row:=public.update_work_assignment_v1(admin,'williams',row.id,row.row_version,jsonb_build_object('project_id',row.project_id,'assignee_user_id',row.assignee_user_id,'instructions','舊版畫面修改','status','in_progress'));
  if row.assigned_date<>'2026-12-04' or row.assigned_time<>'14:00' then raise exception '3 legacy update dropped schedule %',to_jsonb(row); end if;
  row:=public.update_work_assignment_v1(admin,'williams',row.id,row.row_version,jsonb_build_object('project_id',row.project_id,'assignee_user_id',row.assignee_user_id,'instructions',row.instructions,'status','pending','assigned_date','2026-12-05','assigned_time',null));
  if row.assigned_date<>'2026-12-05' or row.assigned_time is not null then raise exception '3 clear time %',to_jsonb(row); end if;
  -- 4. 格式錯誤被拒：時間格式、無日期只有時間、日期格式。
  for legacy in select * from jsonb_array_elements('[{"assigned_date":"2026-12-03","assigned_time":"25:00"},{"assigned_time":"09:00"},{"assigned_date":"2026-13-40"}]'::jsonb) loop
    failed:=false; begin perform public.create_work_assignments_v1(admin,'williams',gen_random_uuid(),jsonb_build_object('project_mode','existing','project_id',project,'assignee_user_ids',jsonb_build_array(workers[1]),
      'assignment_type','general','instructions','驗證：錯誤格式')||legacy); exception when others then failed:=true; message:=sqlerrm; end;
    if not failed or message !~ '(指派日期|指派時間)' then raise exception '4 invalid schedule accepted % : %',legacy,message; end if;
  end loop;
  -- 5. 舊版畫面建立（未送日期時間）：維持空白，行事曆以建立日期顯示。
  result:=public.create_work_assignments_v1(admin,'williams',gen_random_uuid(),jsonb_build_object('project_mode','existing','project_id',project,'assignee_user_ids',jsonb_build_array(workers[1]),
    'assignment_type','general','instructions','驗證：舊版建立'));
  if result->'assignments'->0->>'assigned_date' is not null or result->'assignments'->0->>'assigned_time' is not null then raise exception '5 legacy create %',result; end if;
  cal:=public.dashboard_calendar_v1(workers[1],(now() at time zone 'Asia/Taipei')::date,(now() at time zone 'Asia/Taipei')::date);
  if not exists(select from jsonb_array_elements(cal->'records') r where r->>'instructions'='驗證：舊版建立' and r->>'date_source'='建立日期') then raise exception '5 legacy calendar %',cal; end if;
  -- 6. 客戶預約不可有時間欄位（資料表限制）；指派時間須搭配日期。
  failed:=false; begin update public.work_assignments set assigned_time='10:00' where id=(select id from public.work_assignments where assignment_type='appointment' limit 1); exception when check_violation then failed:=true; end;
  if not failed and exists(select from public.work_assignments where assignment_type='appointment') then raise exception '6 appointment time accepted'; end if;
  failed:=false; begin update public.work_assignments set assigned_date=null,assigned_time='10:00' where id=row.id; exception when check_violation then failed:=true; end;
  if not failed then raise exception '6 time without date accepted'; end if;
  -- 7. 不能看別人指派的一般使用者：行事曆只看到自己的。
  cal:=public.dashboard_calendar_v1(workers[2],'2026-12-01','2026-12-31');
  if not public.has_app_permission_v1(workers[2],'projects','CREATE') and not public.has_app_permission_v1(workers[2],'projects','UPDATE') and not public.has_app_permission_v1(workers[2],'projects','DELETE')
    and exists(select from jsonb_array_elements(cal->'records') r where r->>'assignment_type' in ('general','pickup') and r->>'assignee_user_id'<>workers[2]::text) then raise exception '7 worker sees others %',cal; end if;
  raise notice 'work assignment schedule checks passed';
end $verify$;
