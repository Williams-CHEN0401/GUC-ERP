-- 既有自動產生設備進度日誌轉換（20261208100100）驗證：在同一交易內執行，結束由呼叫端 ROLLBACK。
-- 需要先建立 pg_temp.convert_state_before、pg_temp.convert_logs_before、pg_temp.convert_report_before（轉換前）。
do $verify$
declare v_count integer; v_actor uuid; v_project record; v_after jsonb; v_before jsonb; v_today date:=(now() at time zone 'Asia/Taipei')::date;
begin
  select actor into v_actor from pg_temp.progress_state_actor;
  -- 1. 目前設備進度（設備、子項目、進度）完全不變。
  select count(*) into v_count from (
    (select plan_id,code,item,status from pg_temp.convert_state_before except
     select (p->>'id')::uuid,e->>'code',e->>'item',e->>'status' from jsonb_array_elements(public.construction_scope_v1(v_actor,null)->'construction_plans') p
       cross join lateral jsonb_array_elements(p->'equipment_state') e)
    union all
    (select (p->>'id')::uuid,e->>'code',e->>'item',e->>'status' from jsonb_array_elements(public.construction_scope_v1(v_actor,null)->'construction_plans') p
       cross join lateral jsonb_array_elements(p->'equipment_state') e
     except select plan_id,code,item,status from pg_temp.convert_state_before)) d;
  if v_count<>0 then raise exception 'equipment state changed by the conversion: % differences',v_count; end if;
  raise notice 'equipment state unchanged after conversion (% cells)',(select count(*) from pg_temp.convert_state_before);

  -- 2. 只封存符合條件的自動產生日誌；被修改過的日誌與其他日誌不變。
  select count(*) into v_count from pg_temp.convert_logs_before b join public.site_work_logs l on l.id=b.id
    where b.deleted_at is null and l.deleted_at is not null;
  raise notice 'archived % generated progress log(s)',v_count;
  if exists(select from pg_temp.convert_logs_before b join public.site_work_logs l on l.id=b.id
      where b.deleted_at is null and l.deleted_at is not null
        and not (l.summary ~ '^(於工程圖填報|依 \d{4}-\d{2}-\d{2} 工作日誌「.*」填報)設備施工進度（' and b.updated_at=b.created_at
          and coalesce(l.subcontractor_count,0)=0 and l.delete_reason like '系統自動產生的設備進度日誌%'))
    then raise exception 'a non-generated or edited log was archived'; end if;
  if exists(select from pg_temp.convert_logs_before b join public.site_work_logs l on l.id=b.id
      where (b.deleted_at is not null or b.updated_at<>b.created_at or not (l.summary ~ '^(於工程圖填報|依 \d{4}-\d{2}-\d{2} 工作日誌「.*」填報)設備施工進度（'))
        and (to_jsonb(l)-'updated_at'-'row_version') is distinct from (b.row-'updated_at'-'row_version'))
    then raise exception 'edited or ordinary logs were modified'; end if;
  if (select count(*) from public.site_work_logs)<>(select count(*) from pg_temp.convert_logs_before) then raise exception 'log rows were added or removed'; end if;

  -- 3. 每格一筆紀錄，修改前進度依先後推得；同一次儲存共用 request_id。
  select count(*) into v_count from public.construction_equipment_progress;
  if v_count<>(select coalesce(sum(jsonb_array_length(l.equipment_progress)),0) from public.site_work_logs l join pg_temp.convert_logs_before b on b.id=l.id where b.deleted_at is null and l.deleted_at is not null)
    then raise exception 'record count does not match archived log cells'; end if;
  raise notice 'created % progress record(s) in % save(s); % linked to a source work log',v_count,(select count(distinct request_id) from public.construction_equipment_progress),
    (select count(*) from public.construction_equipment_progress where source_log_id is not null);

  -- 4. 工作內容統計報表：施工人數、人次與施工天數只剩實際工作日誌；列出轉換前後供核對。
  for v_project in select distinct r.project_id from public.construction_equipment_progress r loop
    v_before:=(select report from pg_temp.convert_report_before where project_id=v_project.project_id);
    v_after:=public.work_content_report_v1(v_actor,v_project.project_id,null,null,null,false)#>'{report}';
    raise notice 'project %: constructionDays % -> %, workerDays % -> %, workers % -> %',v_project.project_id,
      v_before#>>'{kpis,constructionDays}',v_after#>>'{kpis,constructionDays}',v_before#>>'{kpis,workerDays}',v_after#>>'{kpis,workerDays}',
      (select string_agg(w->>'name'||' '||(w->>'constructionDays')||'天','、' order by w->>'name') from jsonb_array_elements(v_before->'workerStats') w),
      (select string_agg(w->>'name'||' '||(w->>'constructionDays')||'天','、' order by w->>'name') from jsonb_array_elements(v_after->'workerStats') w);
    if (v_after#>>'{kpis,workerDays}')::int>(v_before#>>'{kpis,workerDays}')::int then raise exception 'worker days increased'; end if;
    v_after:=public.construction_equipment_progress_history_v1(v_actor,v_project.project_id);
    raise notice 'history: % entries (% from drawing, % after work log, % work logs)',v_after->>'total',
      (select count(*) from jsonb_array_elements(v_after->'entries') e where e->>'source'='drawing'),
      (select count(*) from jsonb_array_elements(v_after->'entries') e where e->>'source'='work_log'),
      (select count(*) from jsonb_array_elements(v_after->'entries') e where e->>'source'='log');
  end loop;
  raise notice 'generated equipment progress log conversion checks passed';
end $verify$;
