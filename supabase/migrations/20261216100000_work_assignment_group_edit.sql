-- 同次多人工作指派整批修改：建立時一次指派多位人員（同一 assignment_request_id）後，可一次修改所有尚未完成人員的
-- 共同內容（工作內容、施工規劃／子項目、工作說明、指派日期與時間、狀態），不必逐一修改每位人員的指派。
-- 新增 update_work_assignment_group_v1：在同一交易內依指派編號順序鎖定，逐筆呼叫既有 update_work_assignment_v1，
-- 沿用其權限、私有資料、工作內容、施工規劃、版本與稽核檢查；任何一筆失敗整批回復。
-- 各人的責任人不變；已完成或已取消的人員保留歷史不修改；人員增減仍用個別的修改或刪除／取消指派。
-- 不新增資料表或欄位、不改既有函式與資料；只授權 service_role 執行（與 update_work_assignment_v1 相同）。
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $baseline$ begin
 if md5(replace(pg_get_functiondef('public.update_work_assignment_v1(uuid,text,uuid,integer,jsonb)'::regprocedure),chr(13),''))<>'3064ab06cf345734a124738a97806796'
 then raise exception 'Unexpected work assignment update baseline'; end if;
 if to_regprocedure('public.update_work_assignment_group_v1(uuid,text,jsonb)') is not null
 then raise exception 'update_work_assignment_group_v1 already exists'; end if;
end $baseline$;

create function public.update_work_assignment_group_v1(p_actor_user_id uuid, p_actor text, p_payload jsonb)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare
 v_items jsonb:=p_payload->'assignments';
 v_status text:=nullif(p_payload->>'status','');
 v_ids uuid[]; v_first public.work_assignments; v_row public.work_assignments; v_result public.work_assignments;
 v_shared jsonb; v_name text; v_results jsonb:='[]'::jsonb; v_item record;
begin
 if not public.has_app_permission_v1(p_actor_user_id,'appointments','VIEW') or not public.has_app_permission_v1(p_actor_user_id,'projects','VIEW') or not public.has_app_permission_v1(p_actor_user_id,'projects','UPDATE') then raise exception '沒有修改工作指派的權限。';end if;
 if v_items is null or jsonb_typeof(v_items)<>'array' or jsonb_array_length(v_items) not between 2 and 30 then raise exception '整批修改需包含同次指派的 2 至 30 位人員。';end if;
 if exists(select 1 from jsonb_array_elements(v_items) e where jsonb_typeof(e)<>'object'
   or coalesce(e->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or coalesce(e->>'row_version','') !~ '^[1-9][0-9]{0,8}$') then
  raise exception '工作指派資料或版本不正確。';
 end if;
 select array_agg(distinct (e->>'id')::uuid order by (e->>'id')::uuid) into v_ids from jsonb_array_elements(v_items) e;
 if cardinality(v_ids)<>jsonb_array_length(v_items) then raise exception '整批修改的指派重複。';end if;
 if v_status is not null and v_status not in ('pending','in_progress') then raise exception '請選擇待處理或處理中；由責任人回報完成。';end if;
 -- Lock every member in one order so concurrent edits of the same request cannot deadlock.
 perform 1 from public.work_assignments where id=any(v_ids) order by id for update;
 select * into v_first from public.work_assignments where id=v_ids[1];
 if (select count(*) from public.work_assignments where id=any(v_ids))<>cardinality(v_ids)
   or v_first.assignment_request_id is null
   or exists(select 1 from public.work_assignments where id=any(v_ids)
     and (assignment_request_id is distinct from v_first.assignment_request_id or created_by_user_id is distinct from v_first.created_by_user_id or assignment_type not in ('general','pickup'))) then
  raise exception '所選人員不屬於同一次工作指派，請重新整理。';
 end if;
 -- Every unfinished member of the request, and only those, so a stale page cannot silently skip someone.
 if exists(select 1 from public.work_assignments where id=any(v_ids) and status not in ('pending','in_progress'))
   or exists(select 1 from public.work_assignments where assignment_request_id=v_first.assignment_request_id and created_by_user_id=v_first.created_by_user_id
     and status in ('pending','in_progress') and not id=any(v_ids)) then
  raise exception '同次指派的人員或狀態已變更，請重新整理後再修改。';
 end if;
 select coalesce(nullif(btrim(u.display_name),''),u.username) into v_name from public.work_assignments w join public.app_users u on u.id=w.assignee_user_id
  where w.id=any(v_ids) and not u.is_active order by w.id limit 1;
 if v_name is not null then raise exception '「%」的帳號已停用，請先刪除／取消此人的指派後再整批修改。',v_name;end if;
 select coalesce(nullif(btrim(u.display_name),''),u.username) into v_name from public.work_assignments w join public.app_users u on u.id=w.assignee_user_id
  where w.id=any(v_ids) and exists(select 1 from public.pickup_records r where r.work_assignment_id=w.id) order by w.id limit 1;
 if v_name is not null then raise exception '「%」的指派已有取貨紀錄，不可改寫；請個別修改其他人員。',v_name;end if;
 v_shared:=p_payload-'assignments'-'status'-'assignee_user_id'-'assignee_user_ids'-'id'-'row_version';
 for v_item in select (e->>'id')::uuid id,(e->>'row_version')::integer row_version from jsonb_array_elements(v_items) e order by (e->>'id')::uuid loop
  select * into v_row from public.work_assignments where id=v_item.id;
  v_result:=public.update_work_assignment_v1(p_actor_user_id,p_actor,v_item.id,v_item.row_version,
   v_shared||jsonb_build_object('assignee_user_id',v_row.assignee_user_id,'status',coalesce(v_status,v_row.status)));
  v_results:=v_results||jsonb_build_array(to_jsonb(v_result));
 end loop;
 return jsonb_build_object('assignments',v_results,'count',jsonb_array_length(v_results));
end $function$;

revoke all on function public.update_work_assignment_group_v1(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.update_work_assignment_group_v1(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
