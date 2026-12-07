-- 設備進度紀錄（20261208100000）驗證：在已套用 migration 的同一交易內執行，結束由呼叫端 ROLLBACK。
-- 需要先建立 pg_temp.progress_state_before（migration 前以 construction_scope_v1 讀取的設備進度）。
do $verify$
declare
  v_actor uuid; v_plan public.construction_plans; v_other public.construction_plans; v_visible jsonb; v_item public.construction_plan_items;
  v_code text; v_code2 text; v_before text; v_status text; v_request uuid:=gen_random_uuid(); v_result jsonb; v_cell jsonb;
  v_logs bigint; v_workers bigint; v_records bigint; v_kpis jsonb; v_worked jsonb; v_count integer; v_msg text; v_log public.site_work_logs;
  v_today date:=(now() at time zone 'Asia/Taipei')::date; v_history jsonb; v_versions jsonb;
begin
  -- 0. 套用 migration 後，既有設備進度與 migration 前完全相同（已套用的資料庫以目前進度為基準）。
  select count(*) into v_count from (
    (select * from pg_temp.progress_state_before except
     select (p->>'id')::uuid,e->>'code',e->>'item',e->>'status',e->>'log_id' from jsonb_array_elements(public.construction_scope_v1((select actor from pg_temp.progress_state_actor),null)->'construction_plans') p
       cross join lateral jsonb_array_elements(p->'equipment_state') e)
    union all
    (select (p->>'id')::uuid,e->>'code',e->>'item',e->>'status',e->>'log_id' from jsonb_array_elements(public.construction_scope_v1((select actor from pg_temp.progress_state_actor),null)->'construction_plans') p
       cross join lateral jsonb_array_elements(p->'equipment_state') e
     except select * from pg_temp.progress_state_before)) d;
  if v_count<>0 then raise exception 'equipment_state changed after migration: % differences',v_count; end if;
  raise notice 'existing equipment state unchanged (% cells)',(select count(*) from pg_temp.progress_state_before);

  -- 1. 選一個可填報設備進度的主項目、子項目與尚無施工日誌紀錄的設備。
  select actor into v_actor from pg_temp.progress_state_actor;
  for v_plan in select c.* from public.construction_plans c join public.projects p on p.id=c.project_id
      where c.deleted_at is null and c.status<>'cancelled' and p.deleted_at is null and p.project_type='construction'
        and coalesce(p.construction_category,'') in ('small_purchase','tender') and jsonb_array_length(c.drawing_points)>1
        and exists(select from public.construction_plan_items i where i.construction_plan_id=c.id and i.deleted_at is null)
      order by jsonb_array_length(c.drawing_points) desc,c.id loop
    v_visible:=null;
    select value into v_visible from jsonb_array_elements(public.construction_scope_v1(v_actor,v_plan.project_id)->'construction_plans') where value->>'id'=v_plan.id::text;
    if coalesce((v_visible->>'can_complete_items')::boolean,false) and coalesce((v_visible->>'can_create_log')::boolean,false) and coalesce((v_visible->>'can_manage')::boolean,false) then
      select i.* into v_item from public.construction_plan_items i where i.construction_plan_id=v_plan.id and i.deleted_at is null
        and exists(select from jsonb_array_elements(v_plan.drawing_points) p where (i.equipment_codes is null or p->>'code'=any(i.equipment_codes))
          and not exists(select from public.site_work_logs l cross join lateral jsonb_array_elements(l.equipment_progress) e where l.construction_plan_id=v_plan.id and e->>'code'=p->>'code'))
        order by i.sort_order,i.id limit 1;
      exit when v_item.id is not null;
    end if;
  end loop;
  if v_item.id is null then raise exception 'no plan/item/device available for verification'; end if;
  select p->>'code' into v_code from jsonb_array_elements(v_plan.drawing_points) with ordinality t(p,ord)
    where (v_item.equipment_codes is null or p->>'code'=any(v_item.equipment_codes))
      and not exists(select from public.site_work_logs l cross join lateral jsonb_array_elements(l.equipment_progress) e where l.construction_plan_id=v_plan.id and e->>'code'=p->>'code')
    order by ord limit 1;
  select p->>'code' into v_code2 from jsonb_array_elements(v_plan.drawing_points) with ordinality t(p,ord)
    where (v_item.equipment_codes is null or p->>'code'=any(v_item.equipment_codes)) and p->>'code'<>v_code
      and not exists(select from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=p->>'code' and e->>'item'=v_item.id::text)
    order by ord limit 1;
  select e->>'status' into v_before from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=v_code and e->>'item'=v_item.id::text;
  v_status:=case when v_before='done' then 'working' else 'done' end;
  raise notice 'verifying plan "%" item "%" device % (% -> %)',v_plan.content,v_item.title,v_code,coalesce(v_before,'none'),v_status;

  -- 2. 工程圖填報：只建立設備進度紀錄，不新增工作日誌、施工人員，工作內容統計報表與已施工天數不變。
  select count(*) into v_logs from public.site_work_logs;
  select count(*) into v_workers from public.site_work_log_workers;
  -- 已轉換既有日誌的資料庫，本案可能已有設備進度紀錄：以儲存前的筆數為基準。
  select count(*) into v_records from public.construction_equipment_progress where project_id=v_plan.project_id;
  v_kpis:=public.work_content_report_v1(v_actor,v_plan.project_id,null,null,null,false)#>'{report,kpis}';
  v_worked:=jsonb_build_object('plan',v_visible->'worked_days','items',(select jsonb_agg(i->'worked_days' order by i->>'id') from jsonb_array_elements(v_visible->'items') i));
  v_result:=public.save_construction_equipment_progress_v1(v_actor,v_plan.project_id,jsonb_build_object('request_id',v_request,'source','drawing','log_date',v_today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status',v_status)
      ||case when v_before is null then '{}'::jsonb else jsonb_build_object('before',v_before) end)))));
  if (v_result->>'cell_count')::int<>1 or (v_result->>'plan_count')::int<>1 or (v_result->>'record_date')::date<>v_today then raise exception 'unexpected save result %',v_result; end if;
  if (select count(*) from public.site_work_logs)<>v_logs or (select count(*) from public.site_work_log_workers)<>v_workers then raise exception 'saving equipment progress created work logs or workers'; end if;
  if (public.work_content_report_v1(v_actor,v_plan.project_id,null,null,null,false)#>'{report,kpis}') is distinct from v_kpis then raise exception 'work content report changed after saving equipment progress'; end if;
  select count(*) into v_count from public.construction_equipment_progress r where r.request_id=v_request and r.code=v_code and r.item_id=v_item.id and r.status=v_status
    and r.previous_status is not distinct from v_before and r.source='drawing' and r.source_log_id is null and r.actor_user_id=v_actor and r.record_date=v_today;
  if v_count<>1 then raise exception 'equipment progress record not stored as expected'; end if;
  select value into v_visible from jsonb_array_elements(public.construction_scope_v1(v_actor,v_plan.project_id)->'construction_plans') where value->>'id'=v_plan.id::text;
  select e into v_cell from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=v_code and e->>'item'=v_item.id::text;
  if v_cell->>'status'<>v_status or v_cell->>'record_id' is null or (v_cell->>'record_date')::date<>v_today or v_cell ? 'log_id' then raise exception 'equipment state does not use the record: %',v_cell; end if;
  if jsonb_build_object('plan',v_visible->'worked_days','items',(select jsonb_agg(i->'worked_days' order by i->>'id') from jsonb_array_elements(v_visible->'items') i)) is distinct from v_worked
    then raise exception 'worked days changed after saving equipment progress'; end if;
  raise notice 'drawing save stored 1 record without work logs; report KPIs and worked days unchanged';

  -- 3. 同一 request 重送：回傳已儲存結果，不重複建立。
  v_result:=public.save_construction_equipment_progress_v1(v_actor,v_plan.project_id,jsonb_build_object('request_id',v_request,'source','drawing','log_date',v_today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status',v_status))))));
  if not coalesce((v_result->>'replayed')::boolean,false) or (select count(*) from public.construction_equipment_progress where request_id=v_request)<>1 then raise exception 'replay was not idempotent: %',v_result; end if;

  -- 4. 拒絕：過期的 before（他人已更新）、未來日期、早於目前進度的日期、無權限的使用者。
  begin
    perform public.save_construction_equipment_progress_v1(v_actor,v_plan.project_id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',v_today,
      'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na')
        ||case when v_before is null then '{}'::jsonb else jsonb_build_object('before',v_before) end)))));
    raise exception 'stale before was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%已被更新%' then raise; end if; end;
  begin
    perform public.save_construction_equipment_progress_v1(v_actor,v_plan.project_id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',v_today+1,
      'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na','before',v_status))))));
    raise exception 'future date was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%不可晚於今天%' then raise; end if; end;
  begin
    perform public.save_construction_equipment_progress_v1(v_actor,v_plan.project_id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',v_today-400,
      'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na','before',v_status))))));
    raise exception 'earlier date was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%已有晚於%' then raise; end if; end;
  begin
    perform public.save_construction_equipment_progress_v1(gen_random_uuid(),v_plan.project_id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',v_today,
      'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na','before',v_status))))));
    raise exception 'unknown user was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%權限%' then raise; end if; end;
  if (select count(*) from public.construction_equipment_progress where project_id=v_plan.project_id)<>v_records+1 then raise exception 'rejected saves left records'; end if;
  raise notice 'replay idempotent; stale, future, earlier-date and unauthorized saves rejected';

  -- 5. 工作日誌後填報：紀錄來源日誌與日期。
  if v_code2 is not null then
    select l.* into v_log from public.site_work_logs l where l.project_id=v_plan.project_id and l.deleted_at is null and l.log_date<=v_today order by l.log_date desc,l.created_at desc limit 1;
    if v_log.id is not null then
      v_result:=public.save_construction_equipment_progress_v1(v_actor,v_plan.project_id,jsonb_build_object('request_id',gen_random_uuid(),'source','work_log','source_log_id',v_log.id,
        'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code2,'item',v_item.id,'status','working'))))));
      if not exists(select from public.construction_equipment_progress r where r.code=v_code2 and r.source='work_log' and r.source_log_id=v_log.id and r.record_date=v_log.log_date)
        then raise exception 'work_log source record missing'; end if;
      if (select count(*) from public.site_work_logs)<>v_logs then raise exception 'work_log source created work logs'; end if;
      raise notice 'work-log follow-up save stored record linked to log % (%)',v_log.id,v_log.log_date;
    end if;
  end if;

  -- 6. 已有設備進度紀錄的設備：不可從清冊移除、不可從子項目移除、子項目不可刪除、不可轉移到其他主項目。
  begin
    perform set_config('app.plan_drawing_points',jsonb_build_object('id',v_plan.id,'points',
      (select jsonb_agg(p order by ord) from jsonb_array_elements(v_plan.drawing_points) with ordinality t(p,ord) where p->>'code'<>v_code))::text,true);
    update public.construction_plans set drawing_points=(select jsonb_agg(p order by ord) from jsonb_array_elements(drawing_points) with ordinality t(p,ord) where p->>'code'<>v_code) where id=v_plan.id;
    raise exception 'removing a device with progress records was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%已有施工紀錄的設備編號必須保留%' then raise; end if; end;
  perform set_config('app.plan_drawing_points','',true);
  select * into strict v_item from public.construction_plan_items where id=v_item.id;
  if v_item.equipment_codes is null then
    v_result:=public.assign_construction_item_equipment_v1(v_actor,v_item.id,jsonb_build_object('row_version',v_item.row_version,'codes','[]'::jsonb));
    if not (v_code=any(array(select jsonb_array_elements_text(v_result->'equipment_codes')))) then raise exception 'assignment did not keep the device with progress records'; end if;
    select * into strict v_item from public.construction_plan_items where id=v_item.id;
  end if;
  begin
    perform public.assign_construction_item_equipment_v1(v_actor,v_item.id,jsonb_build_object('row_version',v_item.row_version,
      'codes',to_jsonb(array(select c from unnest(v_item.equipment_codes) c where c<>v_code))));
    raise exception 'unassigning a device with progress records was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%已有施工紀錄的設備不能從此子項目移除%' then raise; end if; end;
  begin
    update public.construction_plan_items set deleted_at=now() where id=v_item.id;
    raise exception 'deleting a sub-item with progress records was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%須保留%' then raise; end if; end;
  select c.* into v_other from public.construction_plans c where c.project_id=v_plan.project_id and c.deleted_at is null and c.id<>v_plan.id order by c.id limit 1;
  if v_other.id is not null then
    begin
      perform public.transfer_construction_equipment_v1(v_actor,v_plan.project_id,jsonb_build_object('codes',jsonb_build_array(v_code),'from_plan_id',v_plan.id,'to_plan_id',v_other.id));
      raise exception 'transferring a device with progress records was accepted';
    exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%已有施工紀錄的設備不能轉移%' then raise; end if; end;
  end if;
  raise notice 'roster removal, unassignment, sub-item deletion and transfer blocked for devices with records (transfer checked: %)',v_other.id is not null;

  -- 7. 設備進度紀錄只能隨編號修改同步更新編號，不可修改其他欄位或刪除。
  begin
    update public.construction_equipment_progress set status='na' where request_id=v_request;
    raise exception 'record status update was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%只能隨設備編號修改同步更新編號%' then raise; end if; end;
  begin
    delete from public.construction_equipment_progress where request_id=v_request;
    raise exception 'record deletion was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%不可刪除%' then raise; end if; end;

  -- 8. 工程圖「設備進度紀錄」分頁：列出本次紀錄（含修改前後進度）與施工日誌填報的設備進度。
  v_history:=public.construction_equipment_progress_history_v1(v_actor,v_plan.project_id);
  if not exists(select from jsonb_array_elements(v_history->'entries') e where e->>'kind'='record' and e->>'id'=v_request::text and e->>'source'='drawing'
      and e->'changes' @> jsonb_build_array(jsonb_build_object('code',v_code,'item_id',v_item.id,'status',v_status,'before',v_before,'plan',v_plan.content,'item',v_item.title)))
    then raise exception 'history does not list the record: %',left(v_history::text,500); end if;
  if exists(select from public.site_work_logs l where l.project_id=v_plan.project_id and l.deleted_at is null and l.equipment_progress<>'[]'::jsonb and l.work_type='工程施工'
      and l.status in ('in_progress','completed') and l.log_date<=v_today)
    and not exists(select from jsonb_array_elements(v_history->'entries') e where e->>'kind'='log') then raise exception 'history does not list work-log equipment progress'; end if;
  if (v_history->>'total')::int<jsonb_array_length(v_history->'entries') then raise exception 'history total is inconsistent'; end if;
  raise notice 'history lists % entries (% records, % logs)',v_history->>'total',
    (select count(*) from jsonb_array_elements(v_history->'entries') e where e->>'kind'='record'),(select count(*) from jsonb_array_elements(v_history->'entries') e where e->>'kind'='log');

  -- 9. 修改設備編號：設備進度紀錄同步改用新編號，目前進度沿用。
  select jsonb_object_agg(id::text,row_version) into v_versions from public.construction_plans where project_id=v_plan.project_id and deleted_at is null;
  v_result:=public.rename_construction_equipment_v1(v_actor,v_plan.project_id,jsonb_build_object('from',v_code,'to',v_code||'-驗證','reason','設備進度紀錄驗證','versions',v_versions));
  if (v_result->>'record_count')::int<1 or exists(select from public.construction_equipment_progress where project_id=v_plan.project_id and code=v_code)
    then raise exception 'rename did not update progress records: %',v_result; end if;
  select value into v_visible from jsonb_array_elements(public.construction_scope_v1(v_actor,v_plan.project_id)->'construction_plans') where value->>'id'=v_plan.id::text;
  if not exists(select from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=v_code||'-驗證' and e->>'item'=v_item.id::text and e->>'status'=v_status and e ? 'record_id')
    then raise exception 'renamed device lost its progress'; end if;
  raise notice 'rename updated % progress record(s)',v_result->>'record_count';

  -- 10. 權限與結構：一般角色不可直接讀寫資料表或執行函式。
  if has_table_privilege('authenticated','public.construction_equipment_progress','select') or has_table_privilege('anon','public.construction_equipment_progress','select')
    or has_function_privilege('authenticated','public.construction_equipment_progress_history_v1(uuid,uuid)','execute')
    or has_function_privilege('anon','public.construction_progress_cells_v1(uuid)','execute')
    or not has_function_privilege('service_role','public.construction_equipment_progress_history_v1(uuid,uuid)','execute')
    or not (select relrowsecurity from pg_class where oid='public.construction_equipment_progress'::regclass)
    then raise exception 'unexpected privileges on equipment progress objects'; end if;
  raise notice 'construction equipment progress records checks passed';
end $verify$;
