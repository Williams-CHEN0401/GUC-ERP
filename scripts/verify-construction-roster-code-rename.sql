-- 施工規劃清冊修改設備編號、同步只處理勾選設備：資料庫驗證。
-- 使用測試站資料庫中的土庫國小（3 個施工規劃；SPK-C-01 在清冊、子項目指派與工程圖定位中都有，CAM10～CAM15 已有施工紀錄）。
-- 由執行腳本包在交易內並 ROLLBACK。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  tuku uuid:='16e2fa0f-55bc-405f-9b24-7b4e33379a3a'; worker uuid; surveillance uuid; broadcast uuid; mapping jsonb;
  versions jsonb; result jsonb; failed boolean; message text; plans_with integer; marker_before jsonb;
begin
  select id into strict surveillance from public.contract_service_types where code='surveillance';
  select id into strict broadcast from public.contract_service_types where name='廣播系統';
  mapping:=jsonb_build_object('網路攝影機',surveillance,'廣播喇叭',broadcast);
  select count(*) into plans_with from public.construction_plans c where c.project_id=tuku and c.deleted_at is null and exists(select from jsonb_array_elements(c.drawing_points) e where e->>'code'='SPK-C-01');
  select a.drawing_markers->'SPK-C-01' into strict marker_before from public.site_assets a join public.construction_plans c on c.id=a.construction_plan_id where c.project_id=tuku and a.drawing_markers ? 'SPK-C-01';
  if plans_with<2 then raise exception 'fixture: SPK-C-01 should be in several plans'; end if;

  -- 1. 同步只處理勾選的設備（不分大小寫），未勾選的不出現在結果。
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',mapping,'codes',jsonb_build_array('spk-c-01','CAM20','NOPE99')));
  if (result#>>'{summary,total}')::int<>2 or (result#>>'{summary,insert}')::int<>2 then raise exception '1 codes filter %',result->'summary'; end if;
  failed:=false; begin perform public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'codes','CAM20')); exception when others then failed:=true; end;
  if not failed then raise exception '1 malformed codes accepted'; end if;
  -- 只寫入勾選的 2 台。
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',false,'mapping',mapping,'codes',jsonb_build_array('SPK-C-01','CAM20')));
  if (result#>>'{summary,insert}')::int<>2 or (select count(*) from public.site_devices where project_id=tuku and source='construction_roster')<>2 then raise exception '1 selected commit %',result->'summary'; end if;
  -- 名稱空白時以設備編號作為名稱。
  if not exists(select from public.site_devices where project_id=tuku and device_no='CAM20' and device_name='CAM20') then raise exception '1 code as name'; end if;

  -- 2. 修改編號：所有施工規劃、子項目指派、工程圖定位與案場設備一起更新。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  result:=public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','SPK-C-01','to','SPK-C-01A','versions',versions));
  if (result->>'plan_count')::int<>plans_with or (result->>'item_count')::int<1 or (result->>'drawing_count')::int<1 or (result->>'site_device_count')::int<>1 then raise exception '2 rename result %',result; end if;
  if exists(select from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.project_id=tuku and e->>'code'='SPK-C-01') then raise exception '2 old code remains in roster'; end if;
  if (select count(*) from public.construction_plans c where c.project_id=tuku and exists(select from jsonb_array_elements(c.drawing_points) e where e->>'code'='SPK-C-01A'))<>plans_with then raise exception '2 new code missing in roster'; end if;
  if exists(select from public.construction_plan_items i join public.construction_plans c on c.id=i.construction_plan_id where c.project_id=tuku and 'SPK-C-01'=any(i.equipment_codes))
    or not exists(select from public.construction_plan_items i join public.construction_plans c on c.id=i.construction_plan_id where c.project_id=tuku and 'SPK-C-01A'=any(i.equipment_codes)) then raise exception '2 item assignment not renamed'; end if;
  if exists(select from public.site_assets a join public.construction_plans c on c.id=a.construction_plan_id where c.project_id=tuku and a.drawing_markers ? 'SPK-C-01')
    or (select a.drawing_markers->'SPK-C-01A' from public.site_assets a join public.construction_plans c on c.id=a.construction_plan_id where c.project_id=tuku and a.drawing_markers ? 'SPK-C-01A') is distinct from marker_before
    then raise exception '2 drawing marker not moved'; end if;
  -- 其他欄位（名稱、類型、區域）保留。
  if (select count(*) from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.project_id=tuku and e->>'code'='SPK-C-01A' and e->>'type'='廣播喇叭')<>plans_with then raise exception '2 attributes lost'; end if;
  -- 案場設備編號跟著改，再次同步不重複建立。
  if not exists(select from public.site_devices where project_id=tuku and device_no='SPK-C-01A') then raise exception '2 site device not renamed'; end if;
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',mapping,'codes',jsonb_build_array('SPK-C-01A')));
  if (result#>>'{summary,unchanged}')::int<>1 then raise exception '2 resync would duplicate %',result->'summary'; end if;
  -- 只改大小寫也可以。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  perform public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','SPK-C-01A','to','spk-c-01a','versions',versions));

  -- 3. 拒絕：已有施工紀錄、新編號已存在、空白、版本過期、不能管理清冊的使用者。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  -- 第二階段起：已有施工紀錄的設備也可以修改編號（日誌保留原始編號，詳見 verify-device-identity.sql）。
  perform public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','CAM10','to','CAM10X','versions',versions));
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  failed:=false; begin perform public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','CAM20','to','cam21','versions',versions)); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%不能合併或覆蓋%' then raise exception '3 duplicate accepted: %',message; end if;
  failed:=false; begin perform public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','CAM20','to',' CAM20Z','versions',versions)); exception when others then failed:=true; end;
  if not failed then raise exception '3 padded code accepted'; end if;
  failed:=false; begin perform public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','CAM20','to','CAM20Z','versions',(select jsonb_object_agg(id::text,row_version-1) from public.construction_plans where project_id=tuku and deleted_at is null))); exception when others then failed:=true; end;
  if not failed then raise exception '3 stale versions accepted'; end if;
  worker:=(select u.id from public.app_users u where u.is_active and u.role<>'admin'
    and not exists(select from jsonb_array_elements(coalesce((select public.construction_scope_without_progress_v1(u.id,null)->'construction_plans'),'[]')) v
      where v->>'project_id'=tuku::text and (v->>'can_manage')::boolean) limit 1);
  if worker is not null then
    failed:=false; begin perform public.rename_construction_equipment_v1(worker,tuku,jsonb_build_object('from','CAM20','to','CAM20Z','versions',versions)); exception when others then failed:=true; end;
    if not failed then raise exception '3 unauthorized rename accepted'; end if;
  else raise notice '3 unauthorized case skipped: no non-manager user';
  end if;
  raise notice 'construction roster code rename checks passed';
end $verify$;
