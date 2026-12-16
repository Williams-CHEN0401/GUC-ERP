begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 施工規劃設備清冊刪除設備時，連同此主項目內該設備的施工紀錄一起刪除（原本擋下：「已有 N 筆設備施工紀錄，為保留施工歷程不能刪除」）。
-- 清冊儲存多一個選填欄位 delete_records（要連同施工紀錄刪除的設備編號），只能是這次從本清冊移除的設備。同一個交易內：
--   1. 刪除本主項目中這些設備的設備進度紀錄（construction_equipment_progress）；
--   2. 從本主項目的施工日誌（含已封存）移除這些設備的進度格；日誌本身、施工人員、其他設備的進度都保留；
--   3. 再更新清冊（既有規則「已有施工紀錄的設備編號必須保留」因紀錄已刪除而通過）。
-- 權限沿用清冊管理權限（can_manage）。被刪除的紀錄與修改過的日誌由既有稽核觸發器記錄；清冊的稽核紀錄另外寫入刪除的筆數。
-- 同一台設備在其他主項目的紀錄不受影響。批次建立、轉移、Excel 匯入等其他流程不帶這個欄位，規則不變。
do $guard$ begin
 if to_regclass('public.construction_equipment_progress') is null or to_regclass('public.site_work_logs') is null
  or to_regprocedure('public.guard_construction_equipment_progress_v1()') is null
  or to_regprocedure('public.save_construction_roster_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.construction_scope_v1(uuid,uuid)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
 then raise exception 'Unexpected baseline: roster delete dependencies missing'; end if;
end $guard$;

-- 設備進度紀錄仍不可修改或刪除；唯一例外是清冊刪除設備時（save_construction_roster_v1 在同一交易內設定 app.equipment_progress_delete），
-- 只允許刪除該主項目中指定設備的紀錄。施工規劃實體刪除時一併刪除（不變）。
CREATE OR REPLACE FUNCTION public.guard_construction_equipment_progress_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare allowed jsonb:=nullif(current_setting('app.equipment_progress_delete',true),'')::jsonb;
begin
 if tg_op='DELETE' then
  if allowed is not null and old.construction_plan_id::text=allowed->>'plan' and allowed->'codes' ? old.code then return old; end if;
  if exists(select from public.construction_plans where id=old.construction_plan_id) then raise exception '設備進度紀錄不可刪除。'; end if;
  return old;
 end if;
 if (to_jsonb(new)-'code'-'source_log_id') is distinct from (to_jsonb(old)-'code'-'source_log_id')
  or (new.source_log_id is distinct from old.source_log_id and new.source_log_id is not null)
  then raise exception '設備進度紀錄建立後只能隨設備編號修改同步更新編號。'; end if;
 return new;
end $function$;

-- 清冊儲存（取代前版）：新增選填 delete_records，其餘與前版相同。
CREATE OR REPLACE FUNCTION public.save_construction_roster_v1(p_actor_user_id uuid, p_plan_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  project_key uuid; selected public.construction_plans; sibling public.construction_plans;
  scope jsonb; permissions jsonb; points jsonb:=p_payload->'points'; renames jsonb; revised jsonb;
  previous_context text:=current_setting('app.plan_drawing_points',true); actor_name text; affected integer:=0;
  previous_delete text:=current_setting('app.equipment_progress_delete',true); removing text[]:='{}'; blocked text;
  v_log record; v_count integer; v_records integer:=0; v_logs integer:=0; v_cells integer:=0; deleted jsonb:='{}'::jsonb;
begin
  select project_id into strict project_key from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if not exists(select from jsonb_array_elements(scope) v where v->>'id'=p_plan_id::text and (v->>'can_manage')::boolean)
    then raise exception '沒有管理設備清冊的權限。'; end if;
  if jsonb_typeof(points) is distinct from 'array' or jsonb_array_length(points)>1000
    then raise exception '清冊格式錯誤或超過 1000 筆。'; end if;
  if p_payload ? 'delete_records' and p_payload->'delete_records' is distinct from 'null'::jsonb then
    if jsonb_typeof(p_payload->'delete_records') is distinct from 'array' or jsonb_array_length(p_payload->'delete_records')>1000
      or exists(select from jsonb_array_elements(p_payload->'delete_records') c where jsonb_typeof(c) is distinct from 'string')
      then raise exception '要連同施工紀錄刪除的設備格式錯誤。'; end if;
    removing:=array(select distinct c from jsonb_array_elements_text(p_payload->'delete_records') c);
  end if;
  perform 1 from public.projects where id=project_key for update;
  perform 1 from public.construction_plans where project_id=project_key and deleted_at is null order by id for update;
  select * into strict selected from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if selected.row_version is distinct from (p_payload->'versions'->>p_plan_id::text)::integer
    then raise exception '清冊已變更，請重新開啟後核對。'; end if;
  -- 連同施工紀錄刪除：只能是這次從本清冊移除的設備（仍在清冊或不在清冊的編號都拒絕）。
  select string_agg(c,'、') into blocked from unnest(removing) c
    where not exists(select from jsonb_array_elements(selected.drawing_points) o where o->>'code'=c)
      or exists(select from jsonb_array_elements(points) p where p->>'code'=c);
  if blocked is not null then raise exception '只能連同施工紀錄刪除這次從清冊移除的設備：%',left(blocked,300); end if;
  select coalesce(jsonb_object_agg(x.code,x.changes),'{}') into renames from (
    select p->>'code' code,(select jsonb_object_agg(k,p->k) from unnest(array['name','type','model','building','floor','note']) k
      where p ? k and p->k is distinct from oldp->k) changes
    from jsonb_array_elements(points) p left join jsonb_array_elements(selected.drawing_points) oldp on oldp->>'code'=p->>'code'
    where p->>'code' is not null) x where x.changes is not null;
  if exists(select from public.site_assets a cross join lateral jsonb_object_keys(a.drawing_markers) as k(code)
    where a.construction_plan_id=p_plan_id and a.upload_status='uploaded'
    and exists(select from jsonb_array_elements(selected.drawing_points) oldp where oldp->>'code'=k.code)
    and not exists(select from jsonb_array_elements(points) p where p->>'code'=k.code))
    then raise exception '請先移除工程圖上的定位，再刪除該設備。'; end if;
  select username into strict actor_name from public.app_users where id=p_actor_user_id and is_active;
  if cardinality(removing)>0 then
    perform set_config('app.actor',actor_name,true);
    perform set_config('app.equipment_progress_delete',jsonb_build_object('plan',p_plan_id,'codes',to_jsonb(removing))::text,true);
    delete from public.construction_equipment_progress r where r.construction_plan_id=p_plan_id and r.code=any(removing);
    get diagnostics v_records=row_count;
    perform set_config('app.equipment_progress_delete',coalesce(previous_delete,''),true);
    for v_log in select l.id,l.equipment_progress from public.site_work_logs l where l.construction_plan_id=p_plan_id
      and exists(select from jsonb_array_elements(coalesce(l.equipment_progress,'[]'::jsonb)) e where e->>'code'=any(removing)) order by l.id loop
      select count(*) into v_count from jsonb_array_elements(v_log.equipment_progress) e where e->>'code'=any(removing);
      update public.site_work_logs set equipment_progress=coalesce((select jsonb_agg(e order by ord)
          from jsonb_array_elements(v_log.equipment_progress) with ordinality t(e,ord) where not (e->>'code'=any(removing))),'[]'::jsonb)
        where id=v_log.id;
      v_logs:=v_logs+1; v_cells:=v_cells+v_count;
    end loop;
    deleted:=jsonb_build_object('deleted_progress',jsonb_build_object('codes',to_jsonb(removing),'record_count',v_records,'log_count',v_logs,'log_cell_count',v_cells));
  end if;
  for sibling in select * from public.construction_plans where project_id=project_key and deleted_at is null order by id loop
    if sibling.id=p_plan_id then revised:=points;
    else
      if not exists(select from jsonb_array_elements(sibling.drawing_points) p where renames ? (p->>'code')) then continue; end if;
      select jsonb_agg(case when renames ? (p->>'code') then p||(renames->(p->>'code')) else p end order by ord)
        into revised from jsonb_array_elements(sibling.drawing_points) with ordinality t(p,ord);
    end if;
    if revised=sibling.drawing_points then continue; end if;
    select v into permissions from jsonb_array_elements(scope) v where v->>'id'=sibling.id::text;
    if not coalesce((permissions->>'can_manage')::boolean,false) then raise exception '此變更需要相關施工規劃的管理權限。'; end if;
    if sibling.row_version is distinct from (p_payload->'versions'->>sibling.id::text)::integer then raise exception '相關規劃已變更，請重新開啟後核對。'; end if;
    perform set_config('app.plan_drawing_points',jsonb_build_object('id',sibling.id,'points',revised)::text,true);
    update public.construction_plans set drawing_points=revised,row_version=row_version+1,updated_at=now() where id=sibling.id;
    insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
      values ('construction_plans',sibling.id,'update',jsonb_build_object('drawing_points',sibling.drawing_points),
        jsonb_build_object('drawing_points',revised)||case when sibling.id=p_plan_id then deleted else '{}'::jsonb end,'web',actor_name);
    affected:=affected+1;
  end loop;
  perform set_config('app.plan_drawing_points',coalesce(previous_context,''),true);
  return jsonb_build_object('plan_count',affected,'deleted_record_count',v_records,'updated_log_count',v_logs,'deleted_log_cell_count',v_cells);
end $function$;

notify pgrst,'reload schema';
commit;
