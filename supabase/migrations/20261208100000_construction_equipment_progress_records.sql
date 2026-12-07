begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 設備進度紀錄與工作日誌分開：在工程圖（設備註解「修改進度」、工具列「更新本圖設備進度」）或儲存工作日誌後的
-- 「是否勾選已完成的設備？」填報設備進度時，不再另建「設備施工進度」工作日誌，改存為設備進度紀錄
-- （每格一列，同一次儲存共用 request_id），在工程圖視窗的「設備進度紀錄」分頁查看。
-- 原因：每次更新都新增日誌且把填報人列為施工人員，造成日誌過多，工作內容統計報表的施工人數、施工天數與
-- 主項目已施工天數被高估。設備進度紀錄只影響設備進度，不計入施工人數、施工天數或日誌。
-- 設備目前進度：施工日誌填報的設備進度與設備進度紀錄合併，依施工日期、建立時間取最新一筆（規則與原本相同）。
-- 原本以「施工日誌的設備進度」判斷的規則（保留已有施工紀錄的設備與子項目、不可轉移、編號修改同步）一併納入設備進度紀錄。
-- 權限沿用原本的檢查（可新增該主項目的施工日誌、可完成子項目），不新增權限。既有日誌與資料不變更。
do $guard$ begin
 if to_regclass('public.site_work_logs') is null or to_regclass('public.construction_plans') is null
  or to_regclass('public.construction_plan_items') is null or to_regclass('public.projects') is null or to_regclass('public.app_users') is null
  or to_regprocedure('public.save_construction_equipment_progress_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.construction_scope_v1(uuid,uuid)') is null
  or to_regprocedure('public.construction_scope_without_progress_v1(uuid,uuid)') is null
  or to_regprocedure('public.assert_construction_log_access_v1(uuid,uuid,uuid,text)') is null
  or to_regprocedure('public.construction_log_visible_v1(uuid,public.site_work_logs)') is null
  or to_regprocedure('public.apply_plan_drawing_points_v1()') is null
  or to_regprocedure('public.assign_construction_item_equipment_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.batch_construction_roster_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.transfer_construction_equipment_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.rename_construction_equipment_v1(uuid,uuid,jsonb)') is null
  or to_regprocedure('public.keep_used_construction_item_v1()') is null
  or to_regprocedure('public.erp_private_json_visible_v1(jsonb)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
 then raise exception 'Unexpected baseline: construction equipment progress dependencies missing'; end if;
 if to_regclass('public.construction_equipment_progress') is not null then raise exception 'Construction equipment progress records already installed'; end if;
end $guard$;

-- 設備進度紀錄：每格一列。施工日期（record_date）決定先後，同日以建立時間判斷。
-- 設備編號隨「修改設備編號」同步更新；其他欄位建立後不可修改，紀錄不可刪除（施工規劃實體刪除時一併刪除）。
create table public.construction_equipment_progress (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null,
 project_id uuid not null references public.projects(id) on delete cascade,
 construction_plan_id uuid not null references public.construction_plans(id) on delete cascade,
 item_id uuid not null references public.construction_plan_items(id) on delete cascade,
 code text not null check (char_length(code) between 1 and 80 and code=btrim(code) and code !~ '[[:cntrl:]]'),
 status text not null check (status in ('pending','working','done','na')),
 previous_status text check (previous_status in ('pending','working','done','na')),
 record_date date not null,
 source text not null check (source in ('drawing','work_log')),
 source_log_id uuid references public.site_work_logs(id) on delete set null,
 actor_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 constraint construction_equipment_progress_cell_key unique (request_id,construction_plan_id,item_id,code),
 constraint construction_equipment_progress_source_log check (source='work_log' or source_log_id is null)
);
create index construction_equipment_progress_latest_idx on public.construction_equipment_progress(construction_plan_id,code,item_id,record_date desc,created_at desc);
create index construction_equipment_progress_project_idx on public.construction_equipment_progress(project_id,created_at desc);
create index construction_equipment_progress_item_idx on public.construction_equipment_progress(item_id);
create index construction_equipment_progress_actor_idx on public.construction_equipment_progress(actor_user_id);
create index construction_equipment_progress_source_log_idx on public.construction_equipment_progress(source_log_id) where source_log_id is not null;

create function public.guard_construction_equipment_progress_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='DELETE' then
  if exists(select from public.construction_plans where id=old.construction_plan_id) then raise exception '設備進度紀錄不可刪除。'; end if;
  return old;
 end if;
 if (to_jsonb(new)-'code'-'source_log_id') is distinct from (to_jsonb(old)-'code'-'source_log_id')
  or (new.source_log_id is distinct from old.source_log_id and new.source_log_id is not null)
  then raise exception '設備進度紀錄建立後只能隨設備編號修改同步更新編號。'; end if;
 return new;
end $$;
create trigger a_construction_equipment_progress_guard before update or delete on public.construction_equipment_progress
 for each row execute function public.guard_construction_equipment_progress_v1();
-- 新增的紀錄本身即為歷程；修改（設備編號同步）與刪除沿用既有稽核。
create trigger construction_equipment_progress_form_audit after update or delete on public.construction_equipment_progress
 for each row execute function audit_internal.capture_form('id');

alter table public.construction_equipment_progress enable row level security;
revoke all on public.construction_equipment_progress from public, anon, authenticated;
grant select, insert, update, delete on public.construction_equipment_progress to service_role;

-- 主項目曾填報過的設備進度格（含已封存日誌與設備進度紀錄），供「保留已有施工紀錄的設備」等規則判斷。
create function public.construction_progress_cells_v1(p_plan_id uuid) returns setof jsonb
language sql stable security invoker set search_path='' as $$
 select e from public.site_work_logs l cross join lateral jsonb_array_elements(l.equipment_progress) e where l.construction_plan_id=p_plan_id
 union all
 select jsonb_build_object('code',r.code,'item',r.item_id::text,'status',r.status) from public.construction_equipment_progress r where r.construction_plan_id=p_plan_id
$$;
revoke all on function public.construction_progress_cells_v1(uuid) from public, anon, authenticated;
grant execute on function public.construction_progress_cells_v1(uuid) to service_role;

-- 設備目前進度：施工日誌與設備進度紀錄合併後取最新一筆。日誌的格子附 log_id／log_date（可查看日誌時），
-- 設備進度紀錄的格子附 record_id／record_date。其餘欄位與原本相同。
CREATE OR REPLACE FUNCTION public.construction_scope_v1(p_actor_user_id uuid, p_project_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare data jsonb; plans jsonb; today date:=(now() at time zone 'Asia/Taipei')::date;
begin
 data:=public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id);
 -- Aggregate only already-authorized plans and non-private rows. Raw worker
 -- notes continue to use the original ownership filter in the base projection.
 with authorized as (select value p from jsonb_array_elements(data->'construction_plans')),
 logs as (
  select l.* from public.site_work_logs l join authorized a on l.construction_plan_id=(a.p->>'id')::uuid
  where l.deleted_at is null and l.work_type='工程施工' and l.status in ('in_progress','completed') and l.log_date<=today and public.erp_private_json_visible_v1(to_jsonb(l))
 ), enriched as (
 select p,coalesce((select jsonb_agg(log_day order by log_day) from (select distinct l.log_date as log_day from logs l where l.construction_plan_id=(p->>'id')::uuid) d),'[]') dates,
  coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object(
   'worked_days',(select count(distinct l.log_date) from logs l where i.id=any(coalesce(l.construction_item_ids,array[l.construction_item_id]))),
   'log_dates',coalesce((select jsonb_agg(log_day order by log_day) from (select distinct l.log_date as log_day from logs l where i.id=any(coalesce(l.construction_item_ids,array[l.construction_item_id]))) d),'[]')) order by i.sort_order,i.id)
   from public.construction_plan_items i where i.construction_plan_id=(p->>'id')::uuid and i.deleted_at is null),'[]') items
 from authorized
 ), measured as (
 select *,jsonb_array_length(dates) days,jsonb_array_length(items) total,
 (select count(*)::int from jsonb_array_elements(items) i where (i->>'is_completed')::boolean) done,
 (select coalesce(jsonb_agg(jsonb_build_object('id',i->>'id','title',i->>'title')),'[]') from jsonb_array_elements(items) i where not (i->>'is_completed')::boolean and (i->>'worked_days')::int=0) unstarted
 from enriched), calculated as (select *,public.construction_completion_totals_v1(items,(p->>'planned_days')::integer,p->>'status') completion from measured)
 select coalesce(jsonb_agg(p||jsonb_build_object(

        'equipment_state',coalesce((select jsonb_agg(latest.cell) from (
          select distinct on (cells.cell_code,cells.cell_item) cells.cell from (
            select e->>'code' as cell_code,e->>'item' as cell_item,l.log_date as cell_date,l.created_at as cell_created,l.id as cell_id,
              e || case when public.construction_log_visible_v1(p_actor_user_id,l)
                then jsonb_build_object('log_id',l.id,'log_date',l.log_date) else '{}'::jsonb end as cell
            from logs l cross join lateral jsonb_array_elements(l.equipment_progress) e
            where l.construction_plan_id=(p->>'id')::uuid
            union all
            select r.code,r.item_id::text,r.record_date,r.created_at,r.id,
              jsonb_build_object('code',r.code,'item',r.item_id::text,'status',r.status,'record_id',r.id,'record_date',r.record_date)
            from public.construction_equipment_progress r
            where r.construction_plan_id=(p->>'id')::uuid and r.record_date<=today
          ) cells order by cells.cell_code,cells.cell_item,cells.cell_date desc,cells.cell_created desc,cells.cell_id desc
        ) latest),'[]'::jsonb),'items',items,'worked_days',days,'completed_days',completion->'completed_days','work_dates',dates,'item_count',total,'completed_item_count',done,
 'completion_percent',completion->'completion_percent',
 'progress_percent',completion->'completion_percent',
 'remaining_days',case when (p->>'planned_days')::integer>0 then greatest((p->>'planned_days')::integer-days,0) end,
 'contract_start_date',(select contract_start_date from public.projects where id=(p->>'project_id')::uuid),
 'contract_end_date',(select contract_end_date from public.projects where id=(p->>'project_id')::uuid),
 'contract_remaining_days',(select contract_end_date-today from public.projects where id=(p->>'project_id')::uuid),
 'contract_completed_on',(select completed_on from public.projects where id=(p->>'project_id')::uuid),
 'contract_overdue',(select coalesce(project.contract_end_date<today
   and ((project.status<>'completed' and not exists(select 1 from public.construction_plan_items i join public.construction_plans c on c.id=i.construction_plan_id where c.project_id=project.id and c.deleted_at is null and c.status<>'cancelled' and i.deleted_at is null and public.erp_private_json_visible_v1(to_jsonb(c))))
    or exists(select 1 from public.construction_plan_items i join public.construction_plans c on c.id=i.construction_plan_id where c.project_id=project.id and c.deleted_at is null and c.status<>'cancelled' and i.deleted_at is null and not i.is_completed and public.erp_private_json_visible_v1(to_jsonb(c)))),false) from public.projects project where project.id=(p->>'project_id')::uuid),
 'overrun_days',case when p->>'planned_days' is not null then greatest(days-(p->>'planned_days')::int,0) end,
 'warning_after_days',(p->>'warning_work_days')::integer,
 'progress_alert',alert->'progress_alert','progress_gap',alert->'progress_gap',
 'unstarted_items',unstarted,
 'needs_attention',alert->'progress_alert',
 'can_complete_items',public.construction_item_access_v1(p_actor_user_id,(p->>'id')::uuid)
 ) order by p->>'construction_date',p->>'created_at',p->>'id'),'[]') into plans from calculated cross join lateral(select public.construction_progress_alert_v1(days,total,done,(p->>'warning_work_days')::integer,(p->>'warning_min_progress')::numeric,p->>'status') alert) a;
 return jsonb_set(data,'{construction_plans}',plans);
end $function$;

-- 設備進度批次更新：改存設備進度紀錄，不再建立工作日誌。權限、版本核對與每格檢查與原本相同，
-- 全部在同一交易內完成，任一主項目失敗即全部不寫入。同一 request_id 重送時回傳已儲存的結果。
-- 來源：work_log（儲存工作日誌後填報，日期同該日誌，並記錄來源日誌）或 drawing（工程圖填報，日期由使用者選擇，不可晚於今天）。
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
  if jsonb_typeof(p_payload) is distinct from 'object' or v_source is null or v_source not in ('work_log','drawing')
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

-- 以下規則原本只看施工日誌的設備進度，改為一併納入設備進度紀錄（construction_progress_cells_v1），其餘不變。
CREATE OR REPLACE FUNCTION public.apply_plan_drawing_points_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare context jsonb:=nullif(current_setting('app.plan_drawing_points',true),'')::jsonb;
  points jsonb:=context->'points'; renaming text:=nullif(current_setting('app.equipment_rename',true),'');
begin
  if context->>'id' is distinct from new.id::text or points is null then return new; end if;
  if jsonb_typeof(points)<>'array' or jsonb_array_length(points)>1000 then raise exception '每筆施工規劃最多 1000 個設備編號。'; end if;
  if exists(select 1 from jsonb_array_elements(points) p where jsonb_typeof(p->'code') is distinct from 'string'
      or length(btrim(p->>'code')) not between 1 and 80 or p->>'code'<>btrim(p->>'code')
      or jsonb_typeof(p->'location') is distinct from 'string' or length(p->>'location')>160
      or (p->>'code') ~ '[[:cntrl:]]' or (p->>'location') ~ '[[:cntrl:]]'
      or (p ? 'id' and (jsonb_typeof(p->'id') is distinct from 'string' or not pg_input_is_valid(p->>'id','uuid')))
      or (p ? 'name' and
        (jsonb_typeof(p->'name') is distinct from 'string' or length(p->>'name')>160 or (p->>'name') ~ '[[:cntrl:]]'))
      or exists(select from jsonb_each(p-'code'-'location'-'id') f where f.key not in ('name','type','model','building','floor','note')
        or jsonb_typeof(f.value) is distinct from 'string'
        or length(f.value#>>'{}')>case when f.key='note' then 500 when f.key='floor' then 40 else 160 end
        or (f.value#>>'{}') ~ '[[:cntrl:]]'))
    or exists(select 1 from jsonb_array_elements(points) p group by lower(p->>'code') having count(*)>1)
    then raise exception '設備編號格式錯誤或重複。'; end if;
  if tg_op='UPDATE' and old.drawing_points is distinct from points and exists(
    select 1 from public.construction_progress_cells_v1(new.id) e
    where not exists(select from jsonb_array_elements(points) p where p->>'code'=e->>'code')
  ) then raise exception '已有施工紀錄的設備編號必須保留。'; end if;
  if tg_op='UPDATE' then
    select coalesce(jsonb_agg(point||coalesce((select jsonb_object_agg(k,old_point->k) from unnest(array['id','name','type','model','building','floor','note']) k
      where not point ? k and old_point ? k),'{}'::jsonb) order by ord),'[]')
    into points from jsonb_array_elements(points) with ordinality as p(point,ord)
    left join jsonb_array_elements(old.drawing_points) as prev(old_point) on old_point->>'code'=point->>'code';
  end if;
  -- 新設備取得識別碼：同案其他施工規劃已有同編號設備時沿用，否則新產生。
  select coalesce(jsonb_agg(case when point ? 'id' then point else point||jsonb_build_object('id',coalesce(
      (select s->>'id' from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) s
        where c.project_id=new.project_id and c.id<>new.id and lower(s->>'code')=lower(point->>'code') and s ? 'id' limit 1),
      gen_random_uuid()::text)) end order by ord),'[]')
  into points from jsonb_array_elements(points) with ordinality as p(point,ord);
  if exists(select 1 from jsonb_array_elements(points) p group by p->>'id' having count(*)>1) then raise exception '設備識別碼重複，請重新開啟清冊。'; end if;
  if exists(select 1 from jsonb_array_elements(points) p join public.construction_plans c on c.project_id=new.project_id and c.id<>new.id
      cross join lateral jsonb_array_elements(c.drawing_points) s
      where s->>'id'=p->>'id' and lower(s->>'code')<>lower(p->>'code') and p->>'id' is distinct from renaming)
    then raise exception '同一台設備在各施工規劃的編號不一致，請重新開啟清冊後再儲存。'; end if;
  new.drawing_points:=points;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.assign_construction_item_equipment_v1(p_actor_user_id uuid, p_item_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare item public.construction_plan_items; plan public.construction_plans; visible jsonb; codes text[]; blocked text; actor text;
begin
  select * into item from public.construction_plan_items where id=p_item_id and deleted_at is null;
  if not found then raise exception '找不到施工子項目。'; end if;
  select * into strict plan from public.construction_plans where id=item.construction_plan_id and deleted_at is null;
  perform 1 from public.projects where id=plan.project_id for update;
  select * into strict plan from public.construction_plans where id=item.construction_plan_id for update;
  select * into strict item from public.construction_plan_items where id=p_item_id for update;
  if item.deleted_at is not null then raise exception '找不到施工子項目。'; end if;
  select value into visible from jsonb_array_elements(public.construction_scope_v1(p_actor_user_id,plan.project_id)->'construction_plans') where value->>'id'=plan.id::text;
  if not coalesce((visible->>'can_manage')::boolean,false) then raise exception '沒有管理設備清冊的權限。'; end if;
  if item.row_version is distinct from (p_payload->>'row_version')::integer then raise exception '子項目已變更，請重新開啟後再指派。'; end if;
  if p_payload->'codes' is null or p_payload->'codes'='null'::jsonb then codes:=null;
  else
    if jsonb_typeof(p_payload->'codes')<>'array' or jsonb_array_length(p_payload->'codes')>1000
      or exists(select from jsonb_array_elements(p_payload->'codes') c where jsonb_typeof(c)<>'string')
      or exists(select from jsonb_array_elements_text(p_payload->'codes') c group by lower(c) having count(*)>1)
      then raise exception '指派的設備編號格式錯誤或重複。'; end if;
    select string_agg(c,'、') into blocked from jsonb_array_elements_text(p_payload->'codes') c
      where not exists(select from jsonb_array_elements(plan.drawing_points) p where p->>'code'=c);
    if blocked is not null then raise exception '設備不在本施工規劃清冊內：%',blocked; end if;
    codes:=array(select jsonb_array_elements_text(p_payload->'codes'));
    -- 由「適用全部」改為指定設備時，自動保留已有施工紀錄（含已封存日誌與設備進度紀錄）的設備，避免歷史進度失去對應。
    if item.equipment_codes is null then
      codes:=codes||array(select distinct e->>'code' from public.construction_progress_cells_v1(plan.id) e
        where e->>'item'=item.id::text and not (e->>'code'=any(codes))
          and exists(select from jsonb_array_elements(plan.drawing_points) p where p->>'code'=e->>'code'));
    end if;
  end if;
  select string_agg(distinct e->>'code','、') into blocked from public.construction_progress_cells_v1(plan.id) e
    where e->>'item'=item.id::text and codes is not null and not (e->>'code'=any(codes));
  if blocked is not null then raise exception '已有施工紀錄的設備不能從此子項目移除：%',blocked; end if;
  if item.equipment_codes is not distinct from codes then return to_jsonb(item); end if;
  select username into strict actor from public.app_users where id=p_actor_user_id and is_active;
  insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
    values('construction_plan_items',item.id,'update',jsonb_build_object('equipment_codes',to_jsonb(item.equipment_codes)),jsonb_build_object('equipment_codes',to_jsonb(codes)),'web',actor);
  update public.construction_plan_items set equipment_codes=codes,row_version=row_version+1,updated_at=now() where id=item.id returning * into item;
  return to_jsonb(item);
end $function$;

CREATE OR REPLACE FUNCTION public.batch_construction_roster_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare plan_key uuid; target public.construction_plans; versions jsonb; duplicate text; plan_count integer:=0;
  incoming jsonb:=p_payload->'points'; item public.construction_plan_items; assigned jsonb;
begin
  if jsonb_typeof(p_payload->'plans') is distinct from 'array' or jsonb_array_length(p_payload->'plans') not between 1 and 50
    then raise exception '請選擇要加入的施工規劃。'; end if;
  if jsonb_typeof(incoming) is distinct from 'array' or jsonb_array_length(incoming) not between 1 and 1000
    then raise exception '每次可建立 1 至 1000 筆設備。'; end if;
  if exists(select from jsonb_array_elements(incoming) n group by lower(n->>'code') having count(*)>1)
    then raise exception '批次設備編號重複。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  for plan_key in select distinct (value#>>'{}')::uuid from jsonb_array_elements(p_payload->'plans') loop
    select * into target from public.construction_plans where id=plan_key and project_id=p_project_id and deleted_at is null for update;
    if not found then raise exception '施工規劃不屬於此案或已刪除。'; end if;
    if target.row_version is distinct from (p_payload->'versions'->>plan_key::text)::integer
      then raise exception '「%」已變更，請重新開啟後再建立。',target.content; end if;
    select string_agg(o->>'code','、') into duplicate from jsonb_array_elements(target.drawing_points) o
      where exists(select from jsonb_array_elements(incoming) n where lower(n->>'code')=lower(o->>'code'));
    if duplicate is not null then raise exception '「%」已有相同設備編號：%',target.content,left(duplicate,300); end if;
  end loop;
  for plan_key in select distinct (value#>>'{}')::uuid from jsonb_array_elements(p_payload->'plans') loop
    select * into strict target from public.construction_plans where id=plan_key;
    select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=p_project_id and deleted_at is null;
    perform public.save_construction_roster_v1(p_actor_user_id,plan_key,jsonb_build_object('points',target.drawing_points||incoming,'versions',versions));
    plan_count:=plan_count+1;
  end loop;
  if p_payload ? 'assign_item_id' and nullif(p_payload->>'assign_item_id','') is not null then
    select * into item from public.construction_plan_items where id=(p_payload->>'assign_item_id')::uuid and deleted_at is null;
    if not found or not exists(select from jsonb_array_elements_text(p_payload->'plans') p where p=item.construction_plan_id::text)
      then raise exception '指派的子項目須屬於所選施工規劃。'; end if;
    -- 由「適用全部」改為指定設備時，保留已有施工紀錄（含設備進度紀錄）的設備，避免歷史進度失去對應。
    assigned:=to_jsonb(coalesce(item.equipment_codes,array(select distinct e->>'code' from public.construction_progress_cells_v1(item.construction_plan_id) e
      where e->>'item'=item.id::text)))
      ||(select jsonb_agg(n->'code') from jsonb_array_elements(incoming) n);
    perform public.assign_construction_item_equipment_v1(p_actor_user_id,item.id,jsonb_build_object('row_version',item.row_version,'codes',assigned));
  end if;
  return jsonb_build_object('plan_count',plan_count,'point_count',jsonb_array_length(incoming));
end $function$;

CREATE OR REPLACE FUNCTION public.transfer_construction_equipment_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare source public.construction_plans; target public.construction_plans; item public.construction_plan_items; other public.construction_plan_items;
  codes text[]; blocked text; moving jsonb; versions jsonb; scope jsonb; base text[]; item_key uuid:=nullif(p_payload->>'to_item_id','')::uuid;
begin
  if jsonb_typeof(p_payload->'codes') is distinct from 'array' or jsonb_array_length(p_payload->'codes') not between 1 and 1000
    or exists(select from jsonb_array_elements(p_payload->'codes') c where jsonb_typeof(c)<>'string')
    or exists(select from jsonb_array_elements_text(p_payload->'codes') c group by lower(c) having count(*)>1)
    then raise exception '請選擇要轉移的設備（1 至 1000 台，不可重複）。'; end if;
  codes:=array(select jsonb_array_elements_text(p_payload->'codes'));
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  perform 1 from public.construction_plans where project_id=p_project_id and deleted_at is null order by id for update;
  select * into source from public.construction_plans where id=nullif(p_payload->>'from_plan_id','')::uuid and project_id=p_project_id and deleted_at is null;
  select * into target from public.construction_plans where id=nullif(p_payload->>'to_plan_id','')::uuid and project_id=p_project_id and deleted_at is null;
  if source.id is null or target.id is null then raise exception '施工主項目不屬於此案或已刪除。'; end if;
  scope:=public.construction_scope_v1(p_actor_user_id,p_project_id)->'construction_plans';
  if exists(select from unnest(array[source.id,target.id]) k where not exists(select from jsonb_array_elements(scope) v where v->>'id'=k::text and (v->>'can_manage')::boolean))
    then raise exception '轉移需要來源與目標施工主項目的清冊管理權限。'; end if;
  select string_agg(c,'、') into blocked from unnest(codes) c where not exists(select from jsonb_array_elements(source.drawing_points) p where p->>'code'=c);
  if blocked is not null then raise exception '設備不在「%」清冊內：%',source.content,left(blocked,300); end if;
  if item_key is not null then
    select * into item from public.construction_plan_items where id=item_key and construction_plan_id=target.id and deleted_at is null;
    if not found then raise exception '目標子項目須屬於目標施工主項目。'; end if;
  end if;

  if source.id<>target.id then
    select string_agg(distinct e->>'code','、') into blocked from public.construction_progress_cells_v1(source.id) e
      where e->>'code'=any(codes);
    if blocked is not null then raise exception '已有施工紀錄的設備不能轉移到其他主項目：%',left(blocked,300); end if;
    select string_agg(distinct k,'、') into blocked from public.site_assets a cross join lateral jsonb_object_keys(a.drawing_markers) k
      where a.construction_plan_id=source.id and a.upload_status='uploaded' and k=any(codes);
    if blocked is not null then raise exception '請先移除「%」工程圖上的定位，再轉移：%',source.content,left(blocked,300); end if;
    select string_agg(o->>'code','、') into blocked from jsonb_array_elements(target.drawing_points) o
      where exists(select from unnest(codes) c where lower(c)=lower(o->>'code') and c<>o->>'code');
    if blocked is not null then raise exception '「%」已有大小寫不同的相同編號：%',target.content,left(blocked,300); end if;
    select coalesce(jsonb_agg(p order by ord),'[]') into moving from jsonb_array_elements(source.drawing_points) with ordinality t(p,ord)
      where p->>'code'=any(codes) and not exists(select from jsonb_array_elements(target.drawing_points) o where o->>'code'=p->>'code');
    if jsonb_array_length(target.drawing_points)+jsonb_array_length(moving)>1000 then raise exception '「%」超過 1000 台設備。',target.content; end if;
    select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=p_project_id and deleted_at is null;
    perform public.save_construction_roster_v1(p_actor_user_id,target.id,jsonb_build_object('points',target.drawing_points||moving,'versions',versions));
    select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=p_project_id and deleted_at is null;
    select * into strict source from public.construction_plans where id=source.id;
    perform public.save_construction_roster_v1(p_actor_user_id,source.id,jsonb_build_object('versions',versions,'points',
      coalesce((select jsonb_agg(p order by ord) from jsonb_array_elements(source.drawing_points) with ordinality t(p,ord) where not (p->>'code'=any(codes))),'[]')));
  else
    if item_key is null then raise exception '同一主項目內轉移，請選擇目標子項目。'; end if;
    -- 從本規劃其他子項目移出（已有施工紀錄者由指派函式拒絕），再加入目標子項目。
    for other in select * from public.construction_plan_items where construction_plan_id=source.id and deleted_at is null and id<>item_key
      and equipment_codes is not null and equipment_codes && codes order by sort_order,id loop
      perform public.assign_construction_item_equipment_v1(p_actor_user_id,other.id,jsonb_build_object('row_version',other.row_version,
        'codes',to_jsonb(array(select c from unnest(other.equipment_codes) with ordinality u(c,o) where not (c=any(codes)) order by o))));
    end loop;
  end if;

  if item_key is not null then
    select * into strict item from public.construction_plan_items where id=item_key;
    base:=coalesce(item.equipment_codes,array(select distinct e->>'code' from public.construction_progress_cells_v1(target.id) e
      where e->>'item'=item.id::text));
    perform public.assign_construction_item_equipment_v1(p_actor_user_id,item.id,jsonb_build_object('row_version',item.row_version,
      'codes',to_jsonb(base||array(select c from unnest(codes) c where not (c=any(base))))));
  end if;
  return jsonb_build_object('moved',cardinality(codes),'from_plan_id',source.id,'to_plan_id',target.id,'to_item_id',item_key);
end $function$;

-- 修改設備編號：施工日誌設備進度之外，設備進度紀錄的編號一併更新（回傳 record_count）。
CREATE OR REPLACE FUNCTION public.rename_construction_equipment_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_from text:=p_payload->>'from'; v_to text:=p_payload->>'to'; v_reason text:=nullif(btrim(coalesce(p_payload->>'reason','')),'');
  v_scope jsonb; v_actor text; v_plan public.construction_plans; v_revised jsonb; v_equipment text; v_log record;
  v_previous_points text:=current_setting('app.plan_drawing_points',true); v_previous_drawing text:=current_setting('app.construction_drawing_plan_id',true);
  v_previous_rename text:=current_setting('app.equipment_rename',true);
  v_plans integer:=0; v_items integer:=0; v_drawings integer:=0; v_logs integer:=0; v_devices integer:=0; v_count integer; v_device record; v_records integer:=0;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'from') is distinct from 'string' or jsonb_typeof(p_payload->'to') is distinct from 'string'
    or jsonb_typeof(p_payload->'versions') is distinct from 'object' or (p_payload ? 'reason' and jsonb_typeof(p_payload->'reason') not in ('string','null'))
    then raise exception '請重新核對要修改的設備編號。'; end if;
  if v_to<>btrim(v_to) or char_length(v_to) not between 1 and 80 or v_to ~ '[[:cntrl:]]' then raise exception '新設備編號須為 1 至 80 字，且前後不可有空白。'; end if;
  if v_to=v_from then raise exception '新設備編號與原編號相同。'; end if;
  if char_length(coalesce(v_reason,''))>500 or coalesce(v_reason,'') ~ '[[:cntrl:]]' then raise exception '異動原因最多 500 字。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  perform 1 from public.construction_plans where project_id=p_project_id and deleted_at is null order by id for update;
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  select e->>'id' into v_equipment from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.project_id=p_project_id and c.deleted_at is null and e->>'code'=v_from limit 1;
  if v_equipment is null then raise exception '找不到設備編號 %。',v_from; end if;
  -- 新編號已屬於其他設備時阻止（不合併、不覆蓋）；只改大小寫可以。
  if exists(select from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.project_id=p_project_id and c.deleted_at is null and lower(e->>'code')=lower(v_to) and e->>'id' is distinct from v_equipment)
    then raise exception '設備編號 % 已屬於此案其他設備，不能合併或覆蓋。',v_to; end if;
  for v_plan in select * from public.construction_plans c where c.project_id=p_project_id and c.deleted_at is null
    and exists(select from jsonb_array_elements(c.drawing_points) e where e->>'id'=v_equipment) order by c.id loop
    if not exists(select from jsonb_array_elements(v_scope) v where v->>'id'=v_plan.id::text and (v->>'can_manage')::boolean)
      then raise exception '「%」沒有清冊管理權限，不能修改此設備編號。',v_plan.content; end if;
    if v_plan.row_version is distinct from (p_payload->'versions'->>v_plan.id::text)::integer then raise exception '清冊已變更，請重新開啟後再修改。'; end if;
  end loop;
  -- 已同步到案場承攬系統的設備（以識別碼關聯，舊資料以本案＋原編號）：新編號在該案場不可重複，且需要案場設備修改權限。
  for v_device in select d.id,d.site_id,t.code service_code from public.site_devices d join public.sites s on s.id=d.site_id
    left join public.contract_service_types t on t.id=s.contract_service_type_id
    where d.deleted_at is null and (d.construction_equipment_id=v_equipment::uuid or (d.construction_equipment_id is null and d.project_id=p_project_id and lower(btrim(d.device_no))=lower(v_from))) loop
    if not public.has_app_permission_v1(p_actor_user_id,case when v_device.service_code='surveillance' then 'monitoring' else 'equipment' end,'UPDATE')
      then raise exception '此設備已同步到案場承攬系統，需要案場設備修改權限才能修改編號。'; end if;
    if exists(select from public.site_devices x where x.site_id=v_device.site_id and x.id<>v_device.id and lower(btrim(x.device_no))=lower(v_to))
      then raise exception '案場承攬系統已有設備編號 %，請先在案場系統處理。',v_to; end if;
  end loop;

  -- 先更新施工日誌設備進度、設備進度紀錄、子項目指派與工程圖，再更新清冊；清冊的移除同步觸發器因此不會移除改名的設備。
  for v_log in select l.id,l.equipment_progress from public.site_work_logs l join public.construction_plans c on c.id=l.construction_plan_id
    where c.project_id=p_project_id and exists(select from jsonb_array_elements(coalesce(l.equipment_progress,'[]'::jsonb)) e where e->>'code'=v_from) loop
    perform set_config('app.actor',v_actor,true);
    update public.site_work_logs set equipment_progress=(select jsonb_agg(case when e->>'code'=v_from
        then jsonb_set(e,'{code}',to_jsonb(v_to)) else e end order by ord)
      from jsonb_array_elements(v_log.equipment_progress) with ordinality t(e,ord)) where id=v_log.id;
    v_logs:=v_logs+1;
  end loop;
  perform set_config('app.actor',v_actor,true);
  update public.construction_equipment_progress r set code=v_to where r.project_id=p_project_id and r.code=v_from;
  get diagnostics v_records=row_count;
  update public.construction_plan_items i set equipment_codes=array_replace(i.equipment_codes,v_from,v_to),row_version=row_version+1,updated_at=now()
  where i.deleted_at is null and v_from=any(i.equipment_codes) and i.construction_plan_id in (select id from public.construction_plans where project_id=p_project_id and deleted_at is null);
  get diagnostics v_items=row_count;
  for v_plan in select * from public.construction_plans c where c.project_id=p_project_id and c.deleted_at is null order by c.id loop
    perform set_config('app.construction_drawing_plan_id',v_plan.id::text,true);
    update public.site_assets a set
      drawing_codes=case when a.drawing_codes is null then null else array_replace(a.drawing_codes,v_from,v_to) end,
      drawing_markers=case when a.drawing_markers ? v_from then (a.drawing_markers-v_from)||jsonb_build_object(v_to,a.drawing_markers->v_from) else a.drawing_markers end
    where a.construction_plan_id=v_plan.id and (v_from=any(coalesce(a.drawing_codes,'{}')) or coalesce(a.drawing_markers,'{}'::jsonb) ? v_from);
    get diagnostics v_count=row_count;v_drawings:=v_drawings+v_count;
  end loop;
  perform set_config('app.construction_drawing_plan_id',coalesce(v_previous_drawing,''),true);
  perform set_config('app.equipment_rename',v_equipment,true);
  for v_plan in select * from public.construction_plans c where c.project_id=p_project_id and c.deleted_at is null
    and exists(select from jsonb_array_elements(c.drawing_points) e where e->>'id'=v_equipment) order by c.id loop
    select jsonb_agg(case when p->>'id'=v_equipment then jsonb_set(p,'{code}',to_jsonb(v_to)) else p end order by ord) into v_revised
      from jsonb_array_elements(v_plan.drawing_points) with ordinality t(p,ord);
    perform set_config('app.plan_drawing_points',jsonb_build_object('id',v_plan.id,'points',v_revised)::text,true);
    update public.construction_plans set drawing_points=v_revised,row_version=row_version+1,updated_at=now() where id=v_plan.id;
    insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
      values ('construction_plans',v_plan.id,'update',jsonb_build_object('drawing_points',v_plan.drawing_points),jsonb_build_object('drawing_points',v_revised,'renamed_equipment',jsonb_build_object('id',v_equipment,'from',v_from,'to',v_to,'reason',v_reason)),'web',v_actor);
    v_plans:=v_plans+1;
  end loop;
  perform set_config('app.plan_drawing_points',coalesce(v_previous_points,''),true);
  perform set_config('app.equipment_rename',coalesce(v_previous_rename,''),true);
  update public.site_devices d set device_no=v_to,construction_equipment_id=coalesce(d.construction_equipment_id,v_equipment::uuid),updated_by=v_actor
  where d.deleted_at is null and (d.construction_equipment_id=v_equipment::uuid or (d.construction_equipment_id is null and d.project_id=p_project_id and lower(btrim(d.device_no))=lower(v_from)));
  get diagnostics v_devices=row_count;
  insert into public.construction_equipment_code_changes(project_id,equipment_id,old_code,new_code,reason,actor_user_id,plan_count,item_count,drawing_count,log_count,site_device_count,site_sync_status)
  values(p_project_id,v_equipment::uuid,v_from,v_to,v_reason,p_actor_user_id,v_plans,v_items,v_drawings,v_logs,v_devices,case when v_devices>0 then 'synced' else 'not_synced' end);
  return jsonb_build_object('equipment_id',v_equipment,'from',v_from,'to',v_to,'plan_count',v_plans,'item_count',v_items,'drawing_count',v_drawings,'log_count',v_logs,'record_count',v_records,'site_device_count',v_devices);
end $function$;

-- 已有日誌或設備進度紀錄的子項目須保留。
CREATE OR REPLACE FUNCTION public.keep_used_construction_item_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if exists(select from public.site_work_logs l where l.construction_plan_id=new.construction_plan_id and new.id=any(l.construction_item_ids))
    or exists(select from public.construction_equipment_progress r where r.item_id=new.id)
    then raise exception '已有日誌或設備進度紀錄的子項目須保留。'; end if;
  return new;
end $function$;

-- 工程圖「設備進度紀錄」分頁：此案可查看的主項目中，設備進度紀錄（同一次儲存為一筆）與施工日誌填報的設備進度（每篇日誌一筆），
-- 依建立時間由新到舊，最多 500 筆。日誌的填報人、標題與連結只在可查看該日誌時提供。
create function public.construction_equipment_progress_history_v1(p_actor_user_id uuid,p_project_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_plans uuid[]; v_today date:=(now() at time zone 'Asia/Taipei')::date;
begin
  v_plans:=array(select (value->>'id')::uuid from jsonb_array_elements(coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb)));
  return (with entries as (
    select g.request_id::text as entry_key,g.saved_at as entry_at,jsonb_build_object('kind','record','id',g.request_id,'source',g.source,'date',g.record_date,'created_at',g.saved_at,
      'actor',g.actor,'cell_count',g.cells,
      'source_log',case when g.source_log_id is not null then (select jsonb_build_object('id',sl.id,'date',sl.log_date,'can_open',v.visible)
          ||case when v.visible then jsonb_build_object('title',sl.title) else '{}'::jsonb end
        from public.site_work_logs sl cross join lateral (select public.construction_log_visible_v1(p_actor_user_id,sl) visible) v
        where sl.id=g.source_log_id and sl.deleted_at is null) end,
      'changes',g.changes) as entry
    from (select r.request_id,min(r.source) as source,min(r.record_date) as record_date,max(r.created_at) as saved_at,count(*) as cells,
        (array_agg(r.source_log_id) filter (where r.source_log_id is not null))[1] as source_log_id,
        max(coalesce(nullif(u.display_name,''),u.username)) as actor,
        jsonb_agg(jsonb_build_object('plan_id',r.construction_plan_id,'plan',c.content,'item_id',r.item_id,'item',i.title,'code',r.code,'status',r.status,'before',r.previous_status)
          order by r.code,c.construction_date,c.id,i.sort_order,i.id) as changes
      from public.construction_equipment_progress r join public.construction_plans c on c.id=r.construction_plan_id
      join public.construction_plan_items i on i.id=r.item_id left join public.app_users u on u.id=r.actor_user_id
      where r.project_id=p_project_id and r.construction_plan_id=any(v_plans)
      group by r.request_id) g
    union all
    select l.id::text,l.created_at,jsonb_build_object('kind','log','id',l.id,'source','log','date',l.log_date,'created_at',l.created_at,
      'cell_count',jsonb_array_length(l.equipment_progress),
      'actor',case when v.visible then (select coalesce(nullif(u.display_name,''),u.username) from public.app_users u where u.id=l.reporter_user_id) end,
      'log',jsonb_build_object('id',l.id,'can_open',v.visible)||case when v.visible then jsonb_build_object('title',l.title) else '{}'::jsonb end,
      'changes',coalesce((select jsonb_agg(jsonb_build_object('plan_id',c.id,'plan',c.content,'item_id',i.id,'item',i.title,'code',e->>'code','status',e->>'status')
          order by e->>'code',i.sort_order,i.id)
        from jsonb_array_elements(l.equipment_progress) e join public.construction_plans c on c.id=l.construction_plan_id
        left join public.construction_plan_items i on i.id::text=e->>'item'),'[]'::jsonb))
    from public.site_work_logs l cross join lateral (select public.construction_log_visible_v1(p_actor_user_id,l) visible) v
    where l.construction_plan_id=any(v_plans) and l.deleted_at is null and l.work_type='工程施工' and l.status in ('in_progress','completed')
      and l.log_date<=v_today and l.equipment_progress<>'[]'::jsonb and public.erp_private_json_visible_v1(to_jsonb(l))
  ) select jsonb_build_object('total',(select count(*) from entries),
      'entries',coalesce((select jsonb_agg(x.entry order by x.entry_at desc,x.entry_key desc) from (select * from entries order by entry_at desc,entry_key desc limit 500) x),'[]'::jsonb)));
end $$;
revoke all on function public.construction_equipment_progress_history_v1(uuid,uuid) from public, anon, authenticated;
grant execute on function public.construction_equipment_progress_history_v1(uuid,uuid) to service_role;
revoke all on function public.guard_construction_equipment_progress_v1() from public, anon, authenticated;

notify pgrst,'reload schema';
commit;
