-- Excel 匯入設備施工進度改存設備進度紀錄（20261208110000）驗證：在已套用 migration 的同一交易內執行，結束由呼叫端 ROLLBACK。
do $verify$
declare
  v_actor uuid; v_plan public.construction_plans; v_visible jsonb; v_item public.construction_plan_items; v_code text; v_code2 text;
  v_before text; v_before2 text; v_status text; v_request uuid:=gen_random_uuid(); v_result jsonb; v_cell jsonb; v_payload jsonb;
  v_logs bigint; v_workers bigint; v_records bigint; v_kpis jsonb; v_worked jsonb; v_msg text; v_history jsonb; v_name text;
  v_today date:=(now() at time zone 'Asia/Taipei')::date;
begin
  -- 0. 來源限制只多 excel；Excel 匯入函式不再呼叫工作日誌儲存；一般角色不可執行。
  if (select pg_get_constraintdef(oid) from pg_constraint where conrelid='public.construction_equipment_progress'::regclass and conname='construction_equipment_progress_source_check')
    is distinct from 'CHECK ((source = ANY (ARRAY[''drawing''::text, ''work_log''::text, ''excel''::text])))' then raise exception 'unexpected source constraint'; end if;
  if position('save_construction_work_log_v1' in pg_get_functiondef('public.import_construction_matrix_before_roster_v1(uuid,uuid,jsonb)'::regprocedure))>0
    then raise exception 'matrix import still calls the work log writer'; end if;
  if has_function_privilege('authenticated','public.import_construction_matrix_v1(uuid,uuid,jsonb)','execute') or has_function_privilege('anon','public.import_construction_matrix_v1(uuid,uuid,jsonb)','execute')
    or has_function_privilege('authenticated','public.import_construction_matrix_before_roster_v1(uuid,uuid,jsonb)','execute')
    or has_function_privilege('authenticated','public.save_construction_equipment_progress_v1(uuid,uuid,jsonb)','execute')
    or not has_function_privilege('service_role','public.import_construction_matrix_v1(uuid,uuid,jsonb)','execute')
    then raise exception 'unexpected privileges on matrix import functions'; end if;

  -- 1. 選一位有效管理員、可管理並可填報的主項目、子項目與兩台設備。
  select id into v_actor from public.app_users where is_active and role='admin' order by created_at,id limit 1;
  for v_plan in select c.* from public.construction_plans c join public.projects p on p.id=c.project_id
      where c.deleted_at is null and c.status<>'cancelled' and p.deleted_at is null and p.project_type='construction'
        and jsonb_array_length(c.drawing_points)>1 and exists(select from public.construction_plan_items i where i.construction_plan_id=c.id and i.deleted_at is null)
      order by jsonb_array_length(c.drawing_points) desc,c.id loop
    v_visible:=null;
    select value into v_visible from jsonb_array_elements(public.construction_scope_v1(v_actor,v_plan.project_id)->'construction_plans') where value->>'id'=v_plan.id::text;
    if coalesce((v_visible->>'can_complete_items')::boolean,false) and coalesce((v_visible->>'can_create_log')::boolean,false) and coalesce((v_visible->>'can_manage')::boolean,false) then
      select i.* into v_item from public.construction_plan_items i where i.construction_plan_id=v_plan.id and i.deleted_at is null
        and (select count(*) from jsonb_array_elements(v_plan.drawing_points) p where i.equipment_codes is null or p->>'code'=any(i.equipment_codes))>=2
        order by i.sort_order,i.id limit 1;
      exit when v_item.id is not null;
    end if;
  end loop;
  if v_item.id is null then raise exception 'no plan/item with two devices available for verification'; end if;
  select p->>'code' into v_code from jsonb_array_elements(v_plan.drawing_points) with ordinality t(p,ord)
    where v_item.equipment_codes is null or p->>'code'=any(v_item.equipment_codes) order by ord limit 1;
  -- 第二台優先選此子項目尚未填報的設備（before 為 null，與前端匯入未填報格子相同）。
  select p->>'code' into v_code2 from jsonb_array_elements(v_plan.drawing_points) with ordinality t(p,ord)
    where (v_item.equipment_codes is null or p->>'code'=any(v_item.equipment_codes)) and p->>'code'<>v_code
    order by exists(select from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=p->>'code' and e->>'item'=v_item.id::text),ord limit 1;
  select e->>'status' into v_before from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=v_code and e->>'item'=v_item.id::text;
  select e->>'status' into v_before2 from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=v_code2 and e->>'item'=v_item.id::text;
  v_status:=case when v_before='done' then 'working' else 'done' end;
  raise notice 'verifying plan "%" item "%" device % (% -> %)',v_plan.content,v_item.title,v_code,coalesce(v_before,'none'),v_status;

  -- 2. Excel 匯入一格進度：只新增一筆來源 excel 的設備進度紀錄，不新增工作日誌、施工人員；報表與已施工天數不變。
  select count(*) into v_logs from public.site_work_logs;
  select count(*) into v_workers from public.site_work_log_workers;
  select count(*) into v_records from public.construction_equipment_progress where project_id=v_plan.project_id;
  v_kpis:=public.work_content_report_v1(v_actor,v_plan.project_id,null,null,null,false)#>'{report,kpis}';
  v_worked:=jsonb_build_object('plan',v_visible->'worked_days','items',(select jsonb_agg(i->'worked_days' order by i->>'id') from jsonb_array_elements(v_visible->'items') i));
  -- 與前端相同：原本未填報的格子 before 為 null。
  v_payload:=jsonb_build_object('row_version',v_plan.row_version,'request_id',v_request,'log_date',v_today,'names','[]'::jsonb,
    'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status',v_status,'before',v_before)));
  v_result:=public.import_construction_matrix_v1(v_actor,v_plan.id,v_payload);
  if (v_result->>'cell_count')::int<>1 or (v_result->>'point_count')::int<>0 or v_result->>'log_id' is not null or (v_result->>'record_date')::date<>v_today
    or v_result->>'request_id'<>v_request::text then raise exception 'unexpected import result %',v_result; end if;
  if (select count(*) from public.site_work_logs)<>v_logs or (select count(*) from public.site_work_log_workers)<>v_workers then raise exception 'Excel import created work logs or workers'; end if;
  if (public.work_content_report_v1(v_actor,v_plan.project_id,null,null,null,false)#>'{report,kpis}') is distinct from v_kpis then raise exception 'work content report changed after Excel import'; end if;
  if (select count(*) from public.construction_equipment_progress r where r.request_id=v_request and r.code=v_code and r.item_id=v_item.id and r.status=v_status
      and r.previous_status is not distinct from v_before and r.source='excel' and r.source_log_id is null and r.actor_user_id=v_actor and r.record_date=v_today)<>1
    or (select count(*) from public.construction_equipment_progress where project_id=v_plan.project_id)<>v_records+1
    then raise exception 'Excel import record not stored as expected'; end if;
  select value into v_visible from jsonb_array_elements(public.construction_scope_v1(v_actor,v_plan.project_id)->'construction_plans') where value->>'id'=v_plan.id::text;
  select e into v_cell from jsonb_array_elements(v_visible->'equipment_state') e where e->>'code'=v_code and e->>'item'=v_item.id::text;
  if v_cell->>'status'<>v_status or v_cell->>'record_id' is null or (v_cell->>'record_date')::date<>v_today or v_cell ? 'log_id' then raise exception 'equipment state does not use the Excel record: %',v_cell; end if;
  if jsonb_build_object('plan',v_visible->'worked_days','items',(select jsonb_agg(i->'worked_days' order by i->>'id') from jsonb_array_elements(v_visible->'items') i)) is distinct from v_worked
    then raise exception 'worked days changed after Excel import'; end if;
  v_history:=public.construction_equipment_progress_history_v1(v_actor,v_plan.project_id);
  if not exists(select from jsonb_array_elements(v_history->'entries') e where e->>'kind'='record' and e->>'id'=v_request::text and e->>'source'='excel'
      and e->'changes' @> jsonb_build_array(jsonb_build_object('code',v_code,'item_id',v_item.id,'status',v_status,'before',v_before))) then raise exception 'history does not list the Excel import'; end if;
  raise notice 'Excel import stored 1 record (source excel) without work logs; report KPIs and worked days unchanged; history lists it';

  -- 3. 拒絕：重送同一份檔案（進度已變更）、未來日期、無權限的使用者、規劃版本已變更。皆不留下紀錄。
  begin
    perform public.import_construction_matrix_v1(v_actor,v_plan.id,v_payload);
    raise exception 'duplicate import was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%變更%' then raise; end if; end;
  begin
    perform public.import_construction_matrix_v1(v_actor,v_plan.id,v_payload||jsonb_build_object('request_id',gen_random_uuid(),'log_date',v_today+1,
      'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na','before',v_status))));
    raise exception 'future date was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%不可晚於今天%' then raise; end if; end;
  begin
    perform public.import_construction_matrix_v1(gen_random_uuid(),v_plan.id,v_payload||jsonb_build_object('request_id',gen_random_uuid(),
      'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na','before',v_status))));
    raise exception 'unknown user was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%權限%' then raise; end if; end;
  begin
    perform public.import_construction_matrix_v1(v_actor,v_plan.id,v_payload||jsonb_build_object('request_id',gen_random_uuid(),'row_version',v_plan.row_version-1,
      'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na','before',v_status))));
    raise exception 'stale plan version was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%規劃已變更%' then raise; end if; end;
  if (select count(*) from public.construction_equipment_progress where project_id=v_plan.project_id)<>v_records+1 or (select count(*) from public.site_work_logs)<>v_logs
    then raise exception 'rejected imports left records or logs'; end if;
  raise notice 'duplicate, future-date, unauthorized and stale-version imports rejected';

  -- 4. 同一檔案同時修改設備名稱與進度：清冊照常更新，進度存為紀錄，不建立日誌。
  select coalesce(p->>'name','') into v_name from jsonb_array_elements(v_plan.drawing_points) p where p->>'code'=v_code2;
  select * into strict v_plan from public.construction_plans where id=v_plan.id;
  v_request:=gen_random_uuid();
  v_result:=public.import_construction_matrix_v1(v_actor,v_plan.id,jsonb_build_object('row_version',v_plan.row_version,'request_id',v_request,'log_date',v_today,
    'names',jsonb_build_array(jsonb_build_object('code',v_code2,'name',v_name||'（匯入驗證）')),
    'changes',jsonb_build_array(jsonb_build_object('code',v_code2,'item',v_item.id,'status',case when v_before2='working' then 'done' else 'working' end,'before',v_before2))));
  if (v_result->>'cell_count')::int<>1 or (v_result->>'point_count')::int<>1 or v_result->>'log_id' is not null then raise exception 'unexpected combined import result %',v_result; end if;
  if (select p->>'name' from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) p where c.id=v_plan.id and p->>'code'=v_code2)<>v_name||'（匯入驗證）'
    then raise exception 'combined import did not rename the device'; end if;
  if not exists(select from public.construction_equipment_progress where request_id=v_request and code=v_code2 and source='excel') or (select count(*) from public.site_work_logs)<>v_logs
    then raise exception 'combined import did not store a record without logs'; end if;
  raise notice 'combined name and progress import renamed % and stored its progress as a record (before %)',v_code2,coalesce(v_before2,'null');

  -- 5. 名稱單獨匯入：不建立紀錄或日誌，log_id 為 null。
  select * into strict v_plan from public.construction_plans where id=v_plan.id;
  select count(*) into v_records from public.construction_equipment_progress where project_id=v_plan.project_id;
  v_result:=public.import_construction_matrix_v1(v_actor,v_plan.id,jsonb_build_object('row_version',v_plan.row_version,'request_id',gen_random_uuid(),'log_date',v_today,
    'names',jsonb_build_array(jsonb_build_object('code',v_code2,'name',v_name)),'changes','[]'::jsonb));
  if (v_result->>'point_count')::int<>1 or (v_result->>'cell_count')::int<>0 or v_result->>'log_id' is not null or v_result ? 'record_date' and v_result->>'record_date' is not null
    or (select count(*) from public.construction_equipment_progress where project_id=v_plan.project_id)<>v_records or (select count(*) from public.site_work_logs)<>v_logs
    then raise exception 'names-only import changed records or logs: %',v_result; end if;
  raise notice 'names-only import stored no records or logs';

  -- 6. 一般設備進度儲存仍拒絕未知來源。
  begin
    perform public.save_construction_equipment_progress_v1(v_actor,v_plan.project_id,jsonb_build_object('request_id',gen_random_uuid(),'source','import','log_date',v_today,
      'plans',jsonb_build_array(jsonb_build_object('plan_id',v_plan.id,'changes',jsonb_build_array(jsonb_build_object('code',v_code,'item',v_item.id,'status','na','before',v_status))))));
    raise exception 'unknown source was accepted';
  exception when others then get stacked diagnostics v_msg=message_text; if v_msg not like '%重新開啟設備進度視窗%' then raise; end if; end;
  raise notice 'matrix import progress records checks passed';
end $verify$;
