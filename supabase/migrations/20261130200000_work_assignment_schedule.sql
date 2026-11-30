begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 工作指派（一般／取貨）可指定日期與時間，首頁行事曆以指派日期排入每位責任人。
-- 沿用既有欄位 assigned_date（原僅限客戶預約），新增 assigned_time（選填）；既有資料不變（舊指派仍以建立日期顯示）。
alter table public.work_assignments drop constraint work_assignments_assigned_date_check;
alter table public.work_assignments add constraint work_assignments_assigned_date_check check (
 assigned_date is null or assigned_date between date '0001-01-01' and date '9999-12-31');
alter table public.work_assignments add column assigned_time time without time zone;
alter table public.work_assignments add constraint work_assignments_assigned_time_check check (
 assigned_time is null or (assigned_date is not null and assignment_type in ('general','pickup')));
comment on column public.work_assignments.assigned_date is 'Business date: customer appointment assignment date, or general/pickup work assignment date; NULL displays created_at in Asia/Taipei.';
comment on column public.work_assignments.assigned_time is 'Optional start time (Asia/Taipei local) for general/pickup work assignments; requires assigned_date.';

-- 指派日期與時間的共用檢查：日期 YYYY-MM-DD、時間 HH:MM（00:00～23:59），時間須搭配日期。
create function public.work_assignment_schedule_v1(p_payload jsonb, out assigned_date date, out assigned_time time)
language plpgsql immutable set search_path='' as $$
declare v_date text:=nullif(btrim(coalesce(p_payload->>'assigned_date','')),''); v_time text:=nullif(btrim(coalesce(p_payload->>'assigned_time','')),'');
begin
 if v_date is not null and (v_date !~ '^\d{4}-\d{2}-\d{2}$' or not pg_input_is_valid(v_date,'date')) then raise exception '請填寫有效的指派日期。';end if;
 if v_time is not null and v_time !~ '^([01]\d|2[0-3]):[0-5]\d$' then raise exception '指派時間格式不正確（例如 09:30）。';end if;
 if v_time is not null and v_date is null then raise exception '指定時間時請一併選擇指派日期。';end if;
 assigned_date:=v_date::date;assigned_time:=v_time::time;
end $$;

-- 建立（可多人）：與原版相同，另寫入指派日期與時間（未提供時維持空白，相容舊版畫面）。
create or replace function public.create_work_assignments_v1(p_actor_user_id uuid, p_actor text, p_request_id uuid, p_payload jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
 v_users uuid[]; v_user uuid; v_project_id uuid; v_plan_id uuid; v_item_id uuid;
 v_plan public.construction_plans; v_item public.construction_plan_items;
 v_project public.projects; v_assignment public.work_assignments;
 v_mode text := coalesce(nullif(p_payload->>'project_mode',''),'existing');
 v_type text := p_payload->>'assignment_type';
 v_fingerprint text; v_existing jsonb; v_first boolean := true;
 v_schedule record;
begin
 if not (public.has_app_permission_v1(p_actor_user_id,'appointments','VIEW') and public.has_app_permission_v1(p_actor_user_id,'projects','VIEW') and public.has_app_permission_v1(p_actor_user_id,'projects','CREATE')) then
   raise exception '沒有建立工作指派的權限。';
 end if;
 perform public.erp_private_prepare_v1(p_actor_user_id);
 if p_request_id is null or jsonb_typeof(p_payload->'assignee_user_ids') is distinct from 'array' then
   raise exception '請選擇指派人員並重新開啟表單。';
 end if;
 if jsonb_array_length(p_payload->'assignee_user_ids') not between 1 and 30 then
   raise exception '每次請選擇 1 至 30 位指派人員。';
 end if;
 select array_agg(value::uuid order by value::uuid) into v_users from jsonb_array_elements_text(p_payload->'assignee_user_ids');
 if (select count(distinct u) from unnest(v_users) u) <> cardinality(v_users) then raise exception '指派人員不可重複。'; end if;
 v_fingerprint := md5((p_payload || jsonb_build_object('assignee_user_ids',to_jsonb(v_users)))::text);
 perform pg_advisory_xact_lock(hashtextextended(p_actor_user_id::text || ':' || p_request_id::text,0));
 select jsonb_agg(to_jsonb(a) order by a.assignee_user_id) into v_existing from public.work_assignments a
 where created_by_user_id=p_actor_user_id and assignment_request_id=p_request_id;
 if v_existing is not null then
   if exists(select 1 from public.work_assignments where created_by_user_id=p_actor_user_id and assignment_request_id=p_request_id and assignment_request_fingerprint is distinct from v_fingerprint) then
     raise exception '此表單已送出，請重新開啟表單建立不同指派。';
   end if;
   perform public.erp_private_assert_v1(v_existing);
   return jsonb_build_object('assignments',v_existing,'project_id',v_existing->0->>'project_id','replayed',true);
 end if;
 if v_mode not in ('existing','manual') or v_type is null or v_type not in ('general','pickup') then raise exception '工作指派資料不正確。'; end if;
 select * into v_schedule from public.work_assignment_schedule_v1(p_payload);
 if (select count(*) from public.app_users where id=any(v_users) and is_active) <> cardinality(v_users) then raise exception '請選擇啟用中的指派人員。'; end if;
 v_plan_id := nullif(p_payload->>'construction_plan_id','')::uuid;
 v_item_id := nullif(p_payload->>'construction_item_id','')::uuid;
 v_project_id := nullif(p_payload->>'project_id','')::uuid;
 if v_item_id is not null and v_plan_id is null then raise exception '請先選擇施工規劃。'; end if;
 if v_mode='manual' and (v_project_id is not null or v_plan_id is not null or v_item_id is not null) then raise exception '新工作尚無可關聯的施工規劃。'; end if;
 if v_plan_id is not null then
   select * into v_plan from public.construction_plans where id=v_plan_id for share;
   if not found or v_plan.project_id is distinct from v_project_id or v_plan.deleted_at is not null or v_plan.status not in ('pending','in_progress') then raise exception '施工規劃已變更或不屬於此工作，請重新選擇。'; end if;
   if not public.construction_project_access_v1(p_actor_user_id,v_project_id,false) then raise exception '沒有此工作施工規劃的存取權限。'; end if;
   if v_item_id is not null then
     select * into v_item from public.construction_plan_items where id=v_item_id and construction_plan_id=v_plan_id for share;
     if not found or v_item.deleted_at is not null or v_item.is_completed then raise exception '施工子項目已完成、刪除或不屬於此規劃，請重新選擇。'; end if;
   end if;
 end if;
 perform public.erp_private_assert_v1(p_payload);
 if v_mode='existing' then
   select * into v_project from public.projects where id=v_project_id for share;
   if not found or v_project.deleted_at is not null or v_project.status='completed' then raise exception '請選擇有效且尚未完成的工作內容。'; end if;
 end if;
 foreach v_user in array v_users loop
   if v_mode='manual' and v_first then
     select * into v_assignment from public.create_work_assignment_with_project_v1(
       p_payload->>'project_name',(p_payload->>'customer_id')::uuid,nullif(p_payload->>'department_id','')::uuid,
       p_payload->>'project_type',(p_payload->>'project_date')::date,v_user,v_type,p_payload->>'instructions',
       nullif(p_payload->>'inventory_item_id','')::uuid,nullif(p_payload->>'pickup_quantity','')::numeric,p_actor_user_id,p_actor);
     v_project_id := v_assignment.project_id;
     select * into v_project from public.projects where id=v_project_id;
     -- The established writer maintains the shared project-owner relations.
     perform public.upsert_erp_project_department_v1(
       p_id=>v_project_id,p_row_version=>v_project.row_version,p_name=>v_project.name,p_customer_id=>v_project.customer_id,
       p_project_type=>v_project.project_type,p_status=>v_project.status,p_description=>v_project.description,
       p_estimated_cost=>v_project.estimated_cost,p_note=>v_project.note,p_worker_user_ids=>v_users,p_actor=>p_actor,
       p_project_date=>v_project.project_date,p_construction_category=>v_project.construction_category,
       p_department_id=>v_project.department_id,p_construction_category_provided=>true);
   else
     select * into v_assignment from public.create_work_assignment_v1(v_project_id,v_user,v_type,p_payload->>'instructions',
       nullif(p_payload->>'inventory_item_id','')::uuid,nullif(p_payload->>'pickup_quantity','')::numeric,p_actor_user_id,p_actor);
   end if;
   update public.work_assignments set assignment_request_id=p_request_id,assignment_request_fingerprint=v_fingerprint,
     construction_plan_id=v_plan_id,construction_item_id=v_item_id,construction_plan_title=v_plan.content,construction_item_title=v_item.title,
     assigned_date=v_schedule.assigned_date,assigned_time=v_schedule.assigned_time
   where id=v_assignment.id;
   insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
   values('work_assignment',v_assignment.id,'update',jsonb_build_object('construction_plan_id',null,'construction_item_id',null,'assigned_date',null,'assigned_time',null),
     jsonb_build_object('assignment_request_id',p_request_id,'construction_plan_id',v_plan_id,'construction_item_id',v_item_id,
       'construction_plan_title',v_plan.content,'construction_item_title',v_item.title,'assigned_date',v_schedule.assigned_date,'assigned_time',v_schedule.assigned_time),'web',p_actor);
   v_first := false;
 end loop;
 select jsonb_agg(to_jsonb(a) order by a.assignee_user_id) into v_existing from public.work_assignments a
 where created_by_user_id=p_actor_user_id and assignment_request_id=p_request_id;
 return jsonb_build_object('assignments',v_existing,'project_id',v_project_id,'replayed',false);
end;
$function$;

-- 修改：與原版相同，另可修改指派日期與時間；未送這兩個欄位時保留原值（相容舊版畫面）。
create or replace function public.update_work_assignment_v1(p_actor_user_id uuid, p_actor text, p_id uuid, p_row_version integer, p_payload jsonb)
 returns work_assignments
 language plpgsql
 set search_path to ''
as $function$
declare prior public.work_assignments; result public.work_assignments; project public.projects;
 target uuid:=(p_payload->>'project_id')::uuid; assignee uuid:=(p_payload->>'assignee_user_id')::uuid;
 plan public.construction_plans; item public.construction_plan_items;
 plan_id uuid:=nullif(p_payload->>'construction_plan_id','')::uuid; item_id uuid:=nullif(p_payload->>'construction_item_id','')::uuid;
 v_schedule record; v_date date; v_time time;
begin
 if not public.has_app_permission_v1(p_actor_user_id,'appointments','VIEW') or not public.has_app_permission_v1(p_actor_user_id,'projects','VIEW') or not public.has_app_permission_v1(p_actor_user_id,'projects','UPDATE') then raise exception '沒有修改工作指派的權限。';end if;
 perform public.erp_private_prepare_v1(p_actor_user_id);
 select * into prior from public.work_assignments where id=p_id for update;
 if not found or prior.assignment_type not in ('general','pickup') then raise exception '找不到此工作指派。';end if;
 perform public.erp_private_assert_v1(to_jsonb(prior));perform public.erp_private_assert_v1(p_payload);
 if prior.row_version is distinct from p_row_version then raise exception '工作指派已被更新，請重新整理。';end if;
 if prior.status not in ('pending','in_progress') then raise exception '已完成或已取消的指派保留歷史，請新增另一筆指派。';end if;
 if exists(select 1 from public.pickup_records where work_assignment_id=p_id) then raise exception '此指派已有取貨紀錄，不可改寫。';end if;
 select * into project from public.projects where id=target for share;
 if not found or project.deleted_at is not null or project.status='completed' then raise exception '請選擇有效且尚未完成的工作內容。';end if;
 if not public.construction_project_access_v1(p_actor_user_id,prior.project_id,false) or not public.construction_project_access_v1(p_actor_user_id,target,false) then raise exception '沒有此工作內容存取權限。';end if;
 if not exists(select 1 from public.app_users where id=assignee and is_active) then raise exception '請選擇啟用中的責任人。';end if;
 if p_payload->>'status' is null or p_payload->>'status' not in ('pending','in_progress') then raise exception '請選擇待處理或處理中；由責任人回報完成。';end if;
 if coalesce(length(btrim(p_payload->>'instructions')),0) not between 1 and 2000 then raise exception '工作說明須為 1 至 2000 個字。';end if;
 if prior.assignment_request_id is not null and exists(select 1 from public.work_assignments where id<>p_id and created_by_user_id=prior.created_by_user_id and assignment_request_id=prior.assignment_request_id and assignee_user_id=assignee) then raise exception '此人已在同次指派中，請取消重複指派或另建新指派。';end if;
 if item_id is not null and plan_id is null then raise exception '請先選擇施工規劃。';end if;
 if plan_id is not null then
  select * into plan from public.construction_plans where id=plan_id and project_id=target for share;
  if not found or plan.deleted_at is not null or plan.status not in ('pending','in_progress') then raise exception '施工規劃已變更或不屬於此工作。';end if;
  if item_id is not null then
   select * into item from public.construction_plan_items where id=item_id and construction_plan_id=plan_id for share;
   if not found or item.deleted_at is not null or item.is_completed then raise exception '施工子項目已完成或不屬於此規劃。';end if;
  end if;
 end if;
 select * into v_schedule from public.work_assignment_schedule_v1(p_payload);
 v_date:=case when p_payload ? 'assigned_date' then v_schedule.assigned_date else prior.assigned_date end;
 v_time:=case when p_payload ? 'assigned_time' then v_schedule.assigned_time when p_payload ? 'assigned_date' and v_date is null then null else prior.assigned_time end;
 if v_time is not null and v_date is null then raise exception '指定時間時請一併選擇指派日期。';end if;
 update public.work_assignments set project_id=target,assignee_user_id=assignee,instructions=btrim(p_payload->>'instructions'),status=p_payload->>'status',
 construction_plan_id=plan_id,construction_item_id=item_id,construction_plan_title=plan.content,construction_item_title=item.title,
 assigned_date=v_date,assigned_time=v_time,
 row_version=row_version+1,updated_at=now(),updated_by=p_actor where id=p_id returning * into result;
 insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor) values('work_assignment',p_id,'update',to_jsonb(prior),to_jsonb(result),'web',p_actor);
 return result;
end $function$;

revoke all on function public.work_assignment_schedule_v1(jsonb) from public,anon,authenticated;
grant execute on function public.work_assignment_schedule_v1(jsonb) to service_role;
notify pgrst,'reload schema';
commit;
