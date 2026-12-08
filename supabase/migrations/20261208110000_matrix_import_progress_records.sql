begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 施工規劃「Excel 匯入設備施工進度表」的進度變更改存設備進度紀錄（來源「Excel 匯入」），不再建立工作日誌，
-- 與工程圖、儲存工作日誌後的設備進度填報一致（20261208100000）：不計入工作內容統計報表的施工人數、施工天數或日誌，
-- 在工程圖視窗的「設備進度紀錄」分頁查看。設備名稱與清冊的匯入不變。
-- 權限、版本與每格檢查沿用設備進度儲存（save_construction_equipment_progress_v1）：可新增該主項目的施工日誌、可完成子項目，
-- 匯入前的進度須與目前相同，施工日期不可晚於今天，也不可早於既有的最新進度。
-- 正式站沒有 Excel 匯入產生的日誌，不轉換任何既有資料。
do $guard$ begin
 if to_regclass('public.construction_equipment_progress') is null
  or to_regprocedure('public.save_construction_equipment_progress_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.import_construction_matrix_before_roster_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.import_construction_matrix_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.construction_scope_v1(uuid,uuid)') is null
  or to_regprocedure('public.assert_construction_log_access_v1(uuid,uuid,uuid,text)') is null
 then raise exception 'Unexpected baseline: matrix import progress dependencies missing'; end if;
 if (select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.construction_equipment_progress'::regclass and conname='construction_equipment_progress_source_check')
   is distinct from 'CHECK ((source = ANY (ARRAY[''drawing''::text, ''work_log''::text])))'
 then raise exception 'Unexpected baseline: equipment progress source constraint differs'; end if;
 if position('save_construction_work_log_v1' in pg_get_functiondef('public.import_construction_matrix_before_roster_v1(uuid,uuid,jsonb)'::regprocedure))=0
 then raise exception 'Unexpected baseline: matrix import no longer creates work logs'; end if;
end $guard$;

-- 設備進度紀錄的來源新增 excel（Excel 匯入），其餘不變。
alter table public.construction_equipment_progress drop constraint construction_equipment_progress_source_check,
 add constraint construction_equipment_progress_source_check check (source in ('drawing','work_log','excel'));

-- 設備進度批次更新：與 20261208100000 相同，只多接受 excel 來源（日期由使用者選擇，規則同工程圖填報）。
-- excel 來源只由 Excel 匯入函式呼叫；Gateway 的設備進度儲存操作仍只接受 work_log／drawing。
CREATE OR REPLACE FUNCTION public.save_construction_equipment_progress_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_project public.projects; v_source_log public.site_work_logs; v_plan public.construction_plans; v_visible jsonb; v_scope jsonb;
  v_entry jsonb; v_changes jsonb; v_results jsonb:='[]'; v_date date; v_source text:=p_payload->>'source';
  v_request uuid; v_total integer:=0; v_today date:=(now() at time zone 'Asia/Taipei')::date; v_blocked text;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or v_source is null or v_source not in ('work_log','drawing','excel')
    or not pg_input_is_valid(coalesce(p_payload->>'request_id',''),'uuid') then raise exception '請重新開啟設備進度視窗。'; end if;
  v_request:=(p_payload->>'request_id')::uuid;
  if jsonb_typeof(p_payload->'plans') is distinct from 'array' or jsonb_array_length(p_payload->'plans') not between 1 and 50 then raise exception '沒有需要儲存的設備進度。'; end if;
  if exists(select from jsonb_array_elements(p_payload->'plans') p where jsonb_typeof(p) is distinct from 'object' or not pg_input_is_valid(coalesce(p->>'plan_id',''),'uuid'))
    or exists(select from jsonb_array_elements(p_payload->'plans') p group by p->>'plan_id' having count(*)>1)
    or (select coalesce(sum(jsonb_array_length(p->'changes')),0) from jsonb_array_elements(p_payload->'plans') p where jsonb_typeof(p->'changes')='array')>2000
    then raise exception '設備進度資料格式或數量錯誤。'; end if;
  select * into v_project from public.projects where id=p_project_id;
  if not found then raise exception '找不到工程案場。'; end if;
  -- 同一次儲存重送（例如網路中斷後重試）：已儲存時直接回傳，不重複建立。
  if exists(select from public.construction_equipment_progress r where r.request_id=v_request) then
    if exists(select from public.construction_equipment_progress r where r.request_id=v_request and (r.project_id<>p_project_id or r.actor_user_id<>p_actor_user_id))
      then raise exception '請重新開啟設備進度視窗。'; end if;
    return (select jsonb_build_object('cell_count',count(*),'plan_count',count(distinct r.construction_plan_id),'record_date',min(r.record_date),'log_date',min(r.record_date),'request_id',v_request,'replayed',true)
      from public.construction_equipment_progress r where r.request_id=v_request);
  end if;
  if v_source='work_log' then
    if not pg_input_is_valid(coalesce(p_payload->>'source_log_id',''),'uuid') then raise exception '找不到來源工作日誌，請重新整理後再試。'; end if;
    select * into v_source_log from public.site_work_logs where id=(p_payload->>'source_log_id')::uuid and deleted_at is null;
    if not found or v_source_log.project_id is distinct from p_project_id then raise exception '找不到來源工作日誌，請重新整理後再試。'; end if;
    v_date:=v_source_log.log_date;
  else
    if not pg_input_is_valid(coalesce(p_payload->>'log_date',''),'date') then raise exception '請選擇有效的施工日期。'; end if;
    v_date:=(p_payload->>'log_date')::date;
    if v_date>v_today then raise exception '施工日期不可晚於今天。'; end if;
  end if;
  -- 先依主項目識別碼順序鎖定並檢查權限（與新增施工日誌相同：指派施工人員、工作內容負責人或管理員），再核對目前進度。
  for v_entry in select value from jsonb_array_elements(p_payload->'plans') order by value->>'plan_id' loop
    select * into v_plan from public.construction_plans where id=(v_entry->>'plan_id')::uuid and project_id=p_project_id and deleted_at is null for update;
    if not found then raise exception '施工主項目已變更，請重新開啟設備進度視窗。'; end if;
    perform public.assert_construction_log_access_v1(p_actor_user_id,v_plan.id,null,'CREATE');
  end loop;
  v_scope:=coalesce(public.construction_scope_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  for v_entry in select value from jsonb_array_elements(p_payload->'plans') order by value->>'plan_id' loop
    v_changes:=v_entry->'changes';
    if jsonb_typeof(v_changes) is distinct from 'array' or jsonb_array_length(v_changes)=0 then raise exception '設備進度資料格式錯誤。'; end if;
    select * into strict v_plan from public.construction_plans where id=(v_entry->>'plan_id')::uuid;
    v_visible:=null;
    select value into v_visible from jsonb_array_elements(v_scope) where value->>'id'=v_plan.id::text;
    if v_visible is null then raise exception '沒有此施工規劃的權限。'; end if;
    if not coalesce((v_visible->>'can_complete_items')::boolean,false) or not coalesce((v_visible->>'can_create_log')::boolean,false)
      then raise exception '沒有填報「%」設備施工進度的權限。',v_plan.content; end if;
    if exists(select from jsonb_array_elements(v_changes) c where jsonb_typeof(c) is distinct from 'object'
        or (c-'code'-'item'-'status'-'before')<>'{}'::jsonb or jsonb_typeof(c->'code') is distinct from 'string' or jsonb_typeof(c->'item') is distinct from 'string'
        or coalesce(c->>'status','') not in ('pending','working','done','na')
        or (c ? 'before' and coalesce(c->>'before','') not in ('pending','working','done','na')))
      then raise exception '設備進度資料格式錯誤。'; end if;
    if exists(select from jsonb_array_elements(v_changes) c where
        not exists(select from jsonb_array_elements(v_plan.drawing_points) p where p->>'code'=c->>'code')
        or not exists(select from public.construction_plan_items i where i.id::text=c->>'item' and i.construction_plan_id=v_plan.id and i.deleted_at is null))
      or exists(select from jsonb_array_elements(v_changes) c group by c->>'code',c->>'item' having count(*)>1)
      then raise exception '「%」的設備或子項目已變更，請重新開啟設備進度視窗；每格只能填報一次。',v_plan.content; end if;
    -- 子項目已指派設備時，只能填報指派的設備（與施工日誌相同）。
    select string_agg(distinct c->>'code','、') into v_blocked from jsonb_array_elements(v_changes) c
      join public.construction_plan_items i on i.id::text=c->>'item' and i.construction_plan_id=v_plan.id
      where i.equipment_codes is not null and not (c->>'code'=any(i.equipment_codes));
    if v_blocked is not null then raise exception '設備未指派至所選子項目：%。請先在施工規劃清冊指派。',v_blocked; end if;
    -- 開啟視窗後他人已更新同一格：要求重新核對，避免覆蓋。
    if exists(select from jsonb_array_elements(v_changes) c where (c->>'before') is distinct from
        (select e->>'status' from jsonb_array_elements(v_visible->'equipment_state') e where (e->>'code',e->>'item')=(c->>'code',c->>'item')))
      then raise exception '「%」的設備進度已被更新，請重新開啟設備進度視窗核對。',v_plan.content; end if;
    insert into public.construction_equipment_progress(request_id,project_id,construction_plan_id,item_id,code,status,previous_status,record_date,source,source_log_id,actor_user_id)
      select v_request,p_project_id,v_plan.id,(c->>'item')::uuid,c->>'code',c->>'status',c->>'before',v_date,v_source,v_source_log.id,p_actor_user_id
      from jsonb_array_elements(v_changes) c;
    v_total:=v_total+jsonb_array_length(v_changes);
    v_results:=v_results||jsonb_build_object('plan_id',v_plan.id,'cell_count',jsonb_array_length(v_changes));
  end loop;
  -- 選擇的日期早於既有進度時，新紀錄不會成為目前進度：拒絕並提示。
  v_scope:=coalesce(public.construction_scope_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  for v_entry in select value from jsonb_array_elements(p_payload->'plans') order by value->>'plan_id' loop
    v_visible:=null;
    select value into v_visible from jsonb_array_elements(v_scope) where value->>'id'=v_entry->>'plan_id';
    if exists(select from jsonb_array_elements(v_entry->'changes') c where not exists(select from jsonb_array_elements(v_visible->'equipment_state') e where e @> (c-'before')))
      then raise exception '「%」已有晚於 % 的設備進度，請重新核對或改用較晚日期填報。',(select content from public.construction_plans where id=(v_entry->>'plan_id')::uuid),to_char(v_date,'YYYY-MM-DD'); end if;
  end loop;
  return jsonb_build_object('cell_count',v_total,'plan_count',jsonb_array_length(v_results),'record_date',v_date,'log_date',v_date,'request_id',v_request,'plans',v_results);
end $function$;

-- Excel 匯入：設備名稱與清冊同原本；進度變更改由設備進度儲存寫入設備進度紀錄（來源 excel），不建立工作日誌。
-- 原本未填報（before 為 null）的格子不帶 before，與工程圖填報相同。回傳沿用 point_count／cell_count，log_id 一律為 null。
CREATE OR REPLACE FUNCTION public.import_construction_matrix_before_roster_v1(p_actor_user_id uuid, p_plan_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  plan public.construction_plans; visible jsonb;
  names jsonb:=p_payload->'names'; changes jsonb:=p_payload->'changes'; points jsonb;
  saved jsonb; previous_context text;
begin
  select * into strict plan from public.construction_plans where id=p_plan_id and deleted_at is null for update;
  select value into visible from jsonb_array_elements(public.construction_scope_v1(p_actor_user_id,plan.project_id)->'construction_plans') where value->>'id'=p_plan_id::text;
  if visible is null then raise exception '沒有此施工規劃的權限。'; end if;
  if plan.row_version is distinct from (p_payload->>'row_version')::integer then raise exception '規劃已變更，請重新匯出核對。'; end if;
  if jsonb_typeof(names) is distinct from 'array' or jsonb_typeof(changes) is distinct from 'array'
      or jsonb_array_length(names)>1000 or jsonb_array_length(changes)>2000 then raise exception '匯入資料格式或數量錯誤。'; end if;
  if jsonb_array_length(names)>0 then
    if not coalesce((visible->>'can_manage')::boolean,false) then raise exception '沒有管理設備清冊的權限。'; end if;
    if exists(select from jsonb_array_elements(names) n where jsonb_typeof(n->'name') is distinct from 'string' or jsonb_typeof(n->'code') is distinct from 'string')
      or exists(select from jsonb_array_elements(names) n group by lower(n->>'code') having count(*)>1) then raise exception '設備編號或名稱錯誤。'; end if;
    select coalesce(jsonb_agg(case when n is null then p else p||jsonb_build_object('name',n->'name') end order by ord),'[]')
      into points from jsonb_array_elements(plan.drawing_points) with ordinality orig(p,ord)
      left join jsonb_array_elements(names) n on n->>'code'=p->>'code';
    select points||coalesce(jsonb_agg(jsonb_build_object('code',n->'code','name',n->'name','location','') order by ord),'[]') into points
      from jsonb_array_elements(names) with ordinality incoming(n,ord) where not exists(select from jsonb_array_elements(plan.drawing_points) p where p->>'code'=n->>'code');
    previous_context:=current_setting('app.plan_drawing_points',true);
    perform set_config('app.plan_drawing_points',jsonb_build_object('id',plan.id,'points',points)::text,true);
    update public.construction_plans set drawing_points=points,row_version=row_version+1,updated_at=now() where id=plan.id;
    perform set_config('app.plan_drawing_points',coalesce(previous_context,''),true);
  end if;
  if jsonb_array_length(changes)>0 then
    if not coalesce((visible->>'can_complete_items')::boolean,false) or not coalesce((visible->>'can_create_log')::boolean,false) then raise exception '沒有填報施工進度的權限。'; end if;
    if exists(select from jsonb_array_elements(changes) c where jsonb_typeof(c) is distinct from 'object' or (c->>'before') is distinct from
      (select e->>'status' from jsonb_array_elements(visible->'equipment_state') e where (e->>'code',e->>'item')=(c->>'code',c->>'item'))) then raise exception '進度已變更，請重新核對匯入資料。'; end if;
    saved:=public.save_construction_equipment_progress_v1(p_actor_user_id,plan.project_id,jsonb_build_object('request_id',p_payload->'request_id','source','excel','log_date',p_payload->'log_date',
      'plans',jsonb_build_array(jsonb_build_object('plan_id',plan.id,'changes',
        (select jsonb_agg(case when jsonb_typeof(c->'before')='null' then c-'before' else c end order by ord) from jsonb_array_elements(changes) with ordinality t(c,ord))))));
  end if;
  return jsonb_build_object('point_count',jsonb_array_length(names),'cell_count',jsonb_array_length(changes),'log_id',null,
    'record_date',saved->'record_date','request_id',saved->'request_id');
end $function$;

notify pgrst,'reload schema';
commit;
