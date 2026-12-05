-- 設備施工進度批次更新資料庫驗證：跨主項目一次儲存、他人已更新、全有或全無、較早日期、權限與格式。
-- 在含土庫國小（監視廣播系統設備改善採購案）資料的隔離資料庫，於同一交易執行後一律 ROLLBACK。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  project public.projects; install public.construction_plans; pipe public.construction_plans;
  install_item public.construction_plan_items; pipe_item public.construction_plan_items; other_item public.construction_plan_items;
  versions jsonb; result jsonb; saved jsonb; failed boolean; message text; source_log uuid; outsider uuid; scope jsonb;
  today date:=(now() at time zone 'Asia/Taipei')::date; log_count integer;
begin
  select * into strict project from public.projects p where p.name like '%監視廣播系統設備改善採購案%' and p.deleted_at is null
    and exists(select from public.construction_plans c where c.project_id=p.id and c.content='設備安裝' and c.deleted_at is null)
    and exists(select from public.construction_plans c where c.project_id=p.id and c.content='配管作業' and c.deleted_at is null);
  select * into strict install from public.construction_plans where project_id=project.id and content='設備安裝' and deleted_at is null;
  select * into strict pipe from public.construction_plans where project_id=project.id and content='配管作業' and deleted_at is null;
  select * into strict install_item from public.construction_plan_items where construction_plan_id=install.id and deleted_at is null order by sort_order,id limit 1;
  select * into strict pipe_item from public.construction_plan_items where construction_plan_id=pipe.id and deleted_at is null order by sort_order,id limit 1;
  select * into strict other_item from public.construction_plan_items where construction_plan_id=install.id and deleted_at is null and id<>install_item.id order by sort_order,id limit 1;

  -- 準備：同一台設備 PBT01 同時在「設備安裝」與「配管作業」，各指派到第一個子項目（如 CAM15 跨多個主項目）。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=project.id and deleted_at is null;
  perform public.batch_construction_roster_v1(admin,project.id,jsonb_build_object('versions',versions,'plans',jsonb_build_array(install.id),
    'assign_item_id',install_item.id,'points','[{"code":"PBT01","location":"1F"}]'::jsonb));
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=project.id and deleted_at is null;
  perform public.batch_construction_roster_v1(admin,project.id,jsonb_build_object('versions',versions,'plans',jsonb_build_array(pipe.id),
    'assign_item_id',pipe_item.id,'points','[{"code":"PBT01","location":"1F"}]'::jsonb));
  -- 使用者今天的工作日誌（未填設備進度，與新流程相同）。
  saved:=public.save_construction_work_log_v1(admin,install.id,jsonb_build_object('request_id',gen_random_uuid(),'construction_plan_id',install.id,
    'construction_item_ids',jsonb_build_array(install_item.id),'construction_item_id',install_item.id,'equipment_progress','[]'::jsonb,
    'project_id',project.id,'project_name',project.name,'customer_id',project.customer_id,'department_id',project.department_id,
    'worker_user_ids',jsonb_build_array(admin),'log_date',today,'work_type','工程施工','status','in_progress',
    'time_period','','summary','批次進度驗證來源日誌','completed_content','批次進度驗證來源日誌','pending_content','','maintenance_events','[]'::jsonb));
  source_log:=(saved#>>'{work_log,id}')::uuid;
  select count(*) into log_count from public.site_work_logs where project_id=project.id and deleted_at is null;

  -- 1. 儲存日誌後一次填報兩個主項目：各新增一篇設備施工進度日誌（日期同來源日誌、填報人為目前人員），進度成為目前進度。
  result:=public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','work_log','source_log_id',source_log,
    'plans',jsonb_build_array(
      jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','done'))),
      jsonb_build_object('plan_id',pipe.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',pipe_item.id,'status','working'))))));
  if (result->>'cell_count')::int<>2 or (result->>'plan_count')::int<>2 or (result->>'log_date')::date<>today then raise exception 'batch result %',result; end if;
  if (select count(*) from public.site_work_logs where project_id=project.id and deleted_at is null)<>log_count+2 then raise exception 'expected two progress logs'; end if;
  if (select count(*) from public.site_work_logs l join jsonb_array_elements(result->'logs') r on l.id=(r->>'log_id')::uuid
      where l.log_date=today and l.work_type='工程施工' and l.construction_plan_id=(r->>'plan_id')::uuid and l.summary like '依 % 工作日誌「%」填報設備施工進度%'
        and exists(select from public.site_work_log_workers w where w.work_log_id=l.id and w.user_id=admin))<>2 then raise exception 'progress logs not recorded as expected'; end if;
  scope:=public.construction_scope_v1(admin,project.id);
  if not exists(select from jsonb_array_elements(scope->'construction_plans') p cross join jsonb_array_elements(p->'equipment_state') e
      where p->>'id'=install.id::text and e @> jsonb_build_object('code','PBT01','item',install_item.id,'status','done')) then raise exception 'install progress not current'; end if;
  if not exists(select from jsonb_array_elements(scope->'construction_plans') p cross join jsonb_array_elements(p->'equipment_state') e
      where p->>'id'=pipe.id::text and e @> jsonb_build_object('code','PBT01','item',pipe_item.id,'status','working')) then raise exception 'pipe progress not current'; end if;
  -- 來源日誌本身不寫入設備進度。
  if (select jsonb_array_length(equipment_progress) from public.site_work_logs where id=source_log)<>0 then raise exception 'source log changed'; end if;
  select count(*) into log_count from public.site_work_logs where project_id=project.id and deleted_at is null;

  -- 2. 開啟視窗後他人已更新（before 不符或未帶 before）：拒絕。
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na','before','working'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%已被更新%' then raise exception 'stale before accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%已被更新%' then raise exception 'missing before accepted: %',message; end if;

  -- 3. 全有或全無：第二個主項目失敗時，第一個主項目也不寫入。
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today,
    'plans',jsonb_build_array(
      jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na','before','done'))),
      jsonb_build_object('plan_id',pipe.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',pipe_item.id,'status','done','before','pending'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed then raise exception 'partial batch accepted'; end if;
  if (select count(*) from public.site_work_logs where project_id=project.id and deleted_at is null)<>log_count then raise exception 'failed batch left logs'; end if;

  -- 4. 工程圖選擇的日期早於既有進度：新紀錄不會成為目前進度，拒絕。
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today-30,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na','before','done'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%較晚日期%' then raise exception 'earlier date accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today+5,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na','before','done'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%有效的施工日期%' then raise exception 'future date accepted: %',message; end if;

  -- 5. 沒有填報與完成子項目權限的人員：拒絕。
  outsider:=(select u.id from public.app_users u where u.is_active and u.role<>'admin'
    and not exists(select from jsonb_array_elements(public.construction_scope_v1(u.id,project.id)->'construction_plans') v
      where v->>'id'=install.id::text and (v->>'can_create_log')::boolean and (v->>'can_complete_items')::boolean) limit 1);
  if outsider is null then raise exception 'no outsider fixture'; end if;
  failed:=false; begin perform public.save_construction_equipment_progress_v1(outsider,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na','before','done'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%權限%' then raise exception 'outsider accepted: %',message; end if;

  -- 6. 子項目未指派此設備、來源日誌屬於其他案、格式錯誤：拒絕。
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',other_item.id,'status','done'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed then raise exception 'unassigned item accepted'; end if;
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','work_log',
    'source_log_id',(select id from public.site_work_logs where project_id<>project.id and deleted_at is null limit 1),
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na','before','done'))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%來源工作日誌%' then raise exception 'foreign source log accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',install.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',install_item.id,'status','na','before','done','extra',1))))));
    exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%格式%' then raise exception 'unknown field accepted: %',message; end if;
  if (select count(*) from public.site_work_logs where project_id=project.id and deleted_at is null)<>log_count then raise exception 'rejected requests left logs'; end if;

  -- 7. 工程圖填報成功：日期由使用者選擇，日誌摘要標示「於工程圖填報」。
  -- 同一驗證交易內 now() 相同；將先前日誌的建立時間提前，模擬實際上分屬不同交易的先後填報。
  update public.site_work_logs set created_at=created_at-interval '1 minute' where project_id=project.id and log_date=today;
  result:=public.save_construction_equipment_progress_v1(admin,project.id,jsonb_build_object('request_id',gen_random_uuid(),'source','drawing','log_date',today,
    'plans',jsonb_build_array(jsonb_build_object('plan_id',pipe.id,'changes',jsonb_build_array(jsonb_build_object('code','PBT01','item',pipe_item.id,'status','done','before','working'))))));
  if (result->>'plan_count')::int<>1 or (select summary from public.site_work_logs where id=(result#>>'{logs,0,log_id}')::uuid) not like '於工程圖填報設備施工進度（配管作業）%' then raise exception 'drawing result %',result; end if;
  if not exists(select from jsonb_array_elements(public.construction_scope_v1(admin,project.id)->'construction_plans') p cross join jsonb_array_elements(p->'equipment_state') e
      where p->>'id'=pipe.id::text and e @> jsonb_build_object('code','PBT01','item',pipe_item.id,'status','done')) then raise exception 'drawing progress not current'; end if;

  -- 8. 權限：只有 service_role 可直接呼叫。
  if has_function_privilege('authenticated','public.save_construction_equipment_progress_v1(uuid,uuid,jsonb)','execute')
    or has_function_privilege('anon','public.save_construction_equipment_progress_v1(uuid,uuid,jsonb)','execute')
    or not has_function_privilege('service_role','public.save_construction_equipment_progress_v1(uuid,uuid,jsonb)','execute') then raise exception 'function grants'; end if;
  raise notice 'construction equipment progress batch checks passed';
end $verify$;
