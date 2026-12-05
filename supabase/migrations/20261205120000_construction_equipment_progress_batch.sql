begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 設備施工進度批次更新：一次填報同一工程案場多個施工主項目的設備進度（例如 CAM15 同一天完成三個主項目的子項目）。
-- 設備進度仍只由施工日誌產生（最新日誌為準）：每個有變更的主項目各建立一篇「設備施工進度」日誌，
-- 全部在同一交易內完成，任一主項目失敗即全部不寫入。沿用既有日誌寫入函式的權限、格式與每格一次的檢查。
-- 來源：work_log（儲存工作日誌後填報，日期同該日誌）或 drawing（工程圖填報，日期由使用者選擇）。
create function public.save_construction_equipment_progress_v1(p_actor_user_id uuid,p_project_id uuid,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  project public.projects; source_log public.site_work_logs; plan public.construction_plans; visible jsonb;
  entry jsonb; changes jsonb; items jsonb; saved jsonb; results jsonb:='[]'; log_date date; source text:=p_payload->>'source';
  request_id uuid:=(p_payload->>'request_id')::uuid; total integer:=0; message text; detail text; origin text;
begin
  if request_id is null or source is null or source not in ('work_log','drawing') then raise exception '請重新開啟設備進度視窗。'; end if;
  if jsonb_typeof(p_payload->'plans') is distinct from 'array' or jsonb_array_length(p_payload->'plans') not between 1 and 50 then raise exception '沒有需要儲存的設備進度。'; end if;
  select * into project from public.projects where id=p_project_id;
  if not found then raise exception '找不到工程案場。'; end if;
  if source='work_log' then
    select * into source_log from public.site_work_logs where id=(p_payload->>'source_log_id')::uuid and deleted_at is null;
    if not found or source_log.project_id is distinct from p_project_id then raise exception '找不到來源工作日誌，請重新整理後再試。'; end if;
    log_date:=source_log.log_date;
    origin:='依 '||to_char(source_log.log_date,'YYYY-MM-DD')||' 工作日誌「'||left(coalesce(nullif(btrim(source_log.title),''),project.name),60)||'」填報';
  else
    log_date:=(p_payload->>'log_date')::date;
    if log_date is null or log_date>current_date+1 then raise exception '請選擇有效的施工日期。'; end if;
    origin:='於工程圖填報';
  end if;
  if exists(select from jsonb_array_elements(p_payload->'plans') p group by p->>'plan_id' having count(*)>1)
    or (select coalesce(sum(jsonb_array_length(p->'changes')),0) from jsonb_array_elements(p_payload->'plans') p where jsonb_typeof(p->'changes')='array')>2000
    then raise exception '設備進度資料格式或數量錯誤。'; end if;
  for entry in select value from jsonb_array_elements(p_payload->'plans') order by value->>'plan_id' loop
    changes:=entry->'changes';
    if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes)=0 then raise exception '設備進度資料格式錯誤。'; end if;
    select * into plan from public.construction_plans where id=(entry->>'plan_id')::uuid and project_id=p_project_id and deleted_at is null for update;
    if not found then raise exception '施工主項目已變更，請重新開啟設備進度視窗。'; end if;
    select value into visible from jsonb_array_elements(public.construction_scope_v1(p_actor_user_id,p_project_id)->'construction_plans') where value->>'id'=plan.id::text;
    if visible is null then raise exception '沒有此施工規劃的權限。'; end if;
    if not coalesce((visible->>'can_complete_items')::boolean,false) or not coalesce((visible->>'can_create_log')::boolean,false)
      then raise exception '沒有填報「%」設備施工進度的權限。',plan.content; end if;
    if exists(select from jsonb_array_elements(changes) c where jsonb_typeof(c) is distinct from 'object'
        or (c-'code'-'item'-'status'-'before')<>'{}'::jsonb or jsonb_typeof(c->'code') is distinct from 'string' or jsonb_typeof(c->'item') is distinct from 'string')
      then raise exception '設備進度資料格式錯誤。'; end if;
    -- 開啟視窗後他人已更新同一格：要求重新核對，避免覆蓋。
    if exists(select from jsonb_array_elements(changes) c where (c->>'before') is distinct from
        (select e->>'status' from jsonb_array_elements(visible->'equipment_state') e where (e->>'code',e->>'item')=(c->>'code',c->>'item')))
      then raise exception '「%」的設備進度已被更新，請重新開啟設備進度視窗核對。',plan.content; end if;
    select jsonb_agg(distinct c->'item') into items from jsonb_array_elements(changes) c;
    select string_agg((c->>'code')||' '||coalesce(i.title,'')||'：'||case c->>'status' when 'done' then '已完成' when 'working' then '施工中' when 'na' then '不適用' else '未開始' end,E'\n' order by c->>'code',i.sort_order)
      into detail from jsonb_array_elements(changes) c left join public.construction_plan_items i on i.id::text=c->>'item';
    message:=origin||'設備施工進度（'||plan.content||'），共 '||jsonb_array_length(changes)||' 格。';
    -- 工作內容須與已完成內容一致（同 Excel 匯入）：已完成內容為說明加逐格明細，上限 2000 字。
    detail:=message||E'\n'||coalesce(detail,'');
    detail:=case when char_length(detail)>1990 then left(detail,1988)||E'\n…' else detail end;
    saved:=public.save_construction_work_log_v1(p_actor_user_id,plan.id,jsonb_build_object(
      'request_id',md5(request_id::text||':'||plan.id::text)::uuid,
      'construction_plan_id',plan.id,'construction_item_ids',items,'construction_item_id',items->0,
      'equipment_progress',(select jsonb_agg(c-'before') from jsonb_array_elements(changes) c),
      'project_id',project.id,'project_name',project.name,'customer_id',project.customer_id,'department_id',project.department_id,
      'worker_user_ids',jsonb_build_array(p_actor_user_id),'log_date',log_date,'work_type','工程施工',
      'status','in_progress','time_period','','summary',btrim(detail),'completed_content',detail,'pending_content','','maintenance_events','[]'::jsonb));
    -- 選擇的日期早於既有進度時，新紀錄不會成為目前進度：拒絕並提示。
    select value into visible from jsonb_array_elements(public.construction_scope_v1(p_actor_user_id,p_project_id)->'construction_plans') where value->>'id'=plan.id::text;
    if exists(select from jsonb_array_elements(changes) c where not exists(select from jsonb_array_elements(visible->'equipment_state') e where e @> (c-'before')))
      then raise exception '「%」已有晚於 % 的設備進度，請重新核對或改用較晚日期填報。',plan.content,to_char(log_date,'YYYY-MM-DD'); end if;
    total:=total+jsonb_array_length(changes);
    results:=results||jsonb_build_object('plan_id',plan.id,'log_id',(saved#>>'{work_log,id}')::uuid,'cell_count',jsonb_array_length(changes));
  end loop;
  return jsonb_build_object('cell_count',total,'plan_count',jsonb_array_length(results),'log_date',log_date,'logs',results);
end $$;
revoke all on function public.save_construction_equipment_progress_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_construction_equipment_progress_v1(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
