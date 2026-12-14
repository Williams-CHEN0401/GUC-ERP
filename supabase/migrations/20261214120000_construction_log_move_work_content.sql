-- 修改工作日誌時從右側選單改選另一個工作內容，並指定該工作內容的施工規劃：
-- 尚未連結施工規劃的日誌原本會被「日誌與施工規劃必須屬於同一工作內容。」擋下而無法儲存。
-- 只改 assert_construction_log_access_v1：允許「尚未連結施工規劃」的日誌在改歸工作內容時一併連結所選規劃。
-- 不新增資料表、欄位、權限或角色，不改任何資料列。仍需：
--   * 專案修改權限且非限定專案角色（與一般日誌改歸相同，upsert_customer_project_work_log_v3 也會再檢查）；
--   * 目的規劃：指派施工人員、工作內容負責人或管理員（與同工作內容指定規劃相同）；
--   * 原日誌：一般日誌在原工作內容與所選工作內容的修改權限（assert_regular_work_log_access_v1）。
-- 已連結施工規劃的日誌仍只能在同一工作內容內改連規劃（畫面上也鎖定工作內容）。
-- 附件、取貨、未完成結清履歷等既有規則不變，由原本的儲存流程與觸發器檢查。
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $baseline$ begin
 if md5(replace(pg_get_functiondef('public.assert_construction_log_access_v1(uuid,uuid,uuid,text)'::regprocedure),chr(13),''))<>'ec1d939bd13d59fcd2ef2ae3957ef21f'
 then raise exception 'Unexpected construction log authorization baseline'; end if;
end $baseline$;

CREATE OR REPLACE FUNCTION public.assert_construction_log_access_v1(p_user_id uuid, p_plan_id uuid, p_log_id uuid, p_action text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_plan public.construction_plans; v_project public.projects; v_log public.site_work_logs; v_source_plan uuid; v_source_project uuid;
begin
 if not public.construction_permission_v1(p_user_id,'construction_plans','VIEW') or not public.construction_permission_v1(p_user_id,'construction_logs','VIEW') or not public.construction_permission_v1(p_user_id,'construction_logs',p_action) then raise exception '沒有工作日誌操作權限。'; end if;
 -- Acquire all involved plans in UUID order before their shared project.
 -- This prevents source-plan editors and cross-plan moves from reversing locks.
 if p_log_id is not null then
  select construction_plan_id,project_id into v_source_plan,v_source_project from public.site_work_logs where id=p_log_id;
  perform 1 from public.construction_plans where id=p_plan_id or id=v_source_plan order by id for update;
 end if;
 -- Serialize reassignment/deletion with log saves; removed workers cannot race a save.
 select * into v_plan from public.construction_plans where id=p_plan_id for update;
 if not found then raise exception '找不到施工規劃。'; end if;
 -- Re-filing a log to another work content locks both work contents in UUID order.
 if v_source_project is not null and v_source_project is distinct from v_plan.project_id then
  perform 1 from public.projects where id=v_source_project or id=v_plan.project_id order by id for update;
 end if;
 select * into v_project from public.projects where id=v_plan.project_id for update;
 perform public.erp_private_prepare_v1(p_user_id);
 perform public.erp_private_assert_v1(to_jsonb(v_project));
 if p_log_id is null then
  if p_action<>'CREATE' or v_plan.deleted_at is not null or v_plan.status='cancelled' or v_project.deleted_at is not null
   or v_project.project_type<>'construction' or coalesce(v_project.construction_category,'') not in ('small_purchase','tender')
   or not (exists(select 1 from public.construction_plan_assignees where construction_plan_id=p_plan_id and user_id=p_user_id) or public.construction_project_access_v1(p_user_id,v_project.id,true))
  then raise exception '只有指派施工人員、工作內容負責人或管理員可以新增此規劃日誌。'; end if;
 else
  select * into v_log from public.site_work_logs where id=p_log_id and deleted_at is null for update;
  if not found then raise exception '日誌與施工規劃必須屬於同一工作內容。'; end if;
  if v_log.construction_plan_id is distinct from v_source_plan then raise exception '日誌施工規劃已被其他使用者變更，請重新載入後再修改。'; end if;
  if v_log.project_id is distinct from v_project.id then
   -- Only an UPDATE that re-files a log without a plan to the selected work content's plan may cross work contents.
   if p_action<>'UPDATE' or v_log.construction_plan_id is not null then raise exception '日誌與施工規劃必須屬於同一工作內容。'; end if;
   if v_log.project_id is distinct from v_source_project then raise exception '日誌工作內容已被其他使用者變更，請重新載入後再修改。'; end if;
   if not public.has_app_permission_v1(p_user_id,'projects','UPDATE')
      or exists(select 1 from public.app_users u join public.app_roles r on r.code=u.role where u.id=p_user_id and r.project_scoped) then
    raise exception '沒有變更工作日誌歸屬的權限。' using errcode='42501';
   end if;
  end if;
  -- A relink is an UPDATE of an existing log, not permission to edit another
  -- person's log. Validate the destination and the existing source separately.
  if v_log.construction_plan_id is distinct from p_plan_id then
   if p_action<>'UPDATE' or v_plan.deleted_at is not null or v_plan.status='cancelled' or v_project.deleted_at is not null
    or v_project.project_type<>'construction' or coalesce(v_project.construction_category,'') not in ('small_purchase','tender')
    or not (exists(select 1 from public.construction_plan_assignees where construction_plan_id=p_plan_id and user_id=p_user_id)
      or public.construction_project_access_v1(p_user_id,v_project.id,true))
   then raise exception '沒有指定此施工規劃的權限。'; end if;
   perform public.erp_private_assert_v1(to_jsonb(v_log));
   if v_log.construction_plan_id is null then
    perform public.assert_regular_work_log_access_v1(p_user_id,v_project.id,p_log_id,'UPDATE');
   elsif not public.construction_log_action_v1(p_user_id,v_log,'UPDATE') then
    raise exception '沒有修改或刪除此施工日誌的權限。';
   end if;
   return;
  end if;
  perform public.erp_private_assert_v1(to_jsonb(v_log));
  if p_action='VIEW' then
   if not public.construction_log_visible_v1(p_user_id,v_log) then raise exception '沒有此施工日誌查看權限。'; end if;
  elsif not public.construction_log_action_v1(p_user_id,v_log,p_action) then
   raise exception '沒有修改或刪除此施工日誌的權限。';
  end if;
 end if;
end $function$;

notify pgrst,'reload schema';
commit;
