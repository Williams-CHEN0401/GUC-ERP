-- 施工規劃清冊同步到案場承攬系統：資料庫驗證。
-- 使用測試站資料庫中的土庫國小（監視廣播系統設備改善採購案，3 個施工規劃、78 台攝影機與 34 台廣播喇叭）
-- 與鳳山高中（強化校園安全設備採購，30 台監視攝影機，監控案場尚未建立）。由執行腳本包在交易內並 ROLLBACK。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  tuku uuid:='16e2fa0f-55bc-405f-9b24-7b4e33379a3a'; fengshan uuid:='ae4789ca-469e-495f-901e-a0f0e4bef90b';
  tuku_customer uuid; fengshan_customer uuid; surveillance uuid; broadcast uuid; access uuid; phone uuid;
  tuku_site uuid; broadcast_site uuid; fengshan_site uuid; worker uuid;
  mapping jsonb; result jsonb; failed boolean; message text; seeded uuid; deleted uuid; before_count integer; audit_before integer;
begin
  select customer_id into strict tuku_customer from public.projects where id=tuku;
  select customer_id into strict fengshan_customer from public.projects where id=fengshan;
  select id into strict surveillance from public.contract_service_types where code='surveillance';
  select id into strict broadcast from public.contract_service_types where name='廣播系統';
  select id into strict access from public.contract_service_types where equipment_import_template='access_control';
  select id into strict phone from public.contract_service_types where code='phone_system';
  select id into strict tuku_site from public.sites where customer_id=tuku_customer and contract_service_type_id=surveillance;
  if exists(select from public.sites where customer_id=fengshan_customer and contract_service_type_id=surveillance) then raise exception 'fixture: fengshan surveillance site already exists'; end if;
  if exists(select from public.site_devices where site_id=tuku_site) then raise exception 'fixture: tuku surveillance site is not empty'; end if;

  -- 1. 沒有指定承攬項目：全部略過，不寫入。112 台＝78 攝影機＋34 喇叭（3 個規劃同編號視為同一台）。
  result:=public.sync_construction_roster_site_v1(admin,tuku,'{"dry_run":true}');
  if (result#>>'{summary,total}')::int<>112 or (result#>>'{summary,skipped}')::int<>112 then raise exception '1 summary %',result->'summary'; end if;
  if jsonb_array_length(result->'types')<>2 then raise exception '1 types %',result->'types'; end if;
  if exists(select from jsonb_array_elements(result->'services') s where s->>'code'='phone_system') then raise exception '1 phone service offered'; end if;

  -- 2. 預覽：依類型指定承攬項目，全部新增；預覽不寫入。
  mapping:=jsonb_build_object('網路攝影機',surveillance,'廣播喇叭',broadcast);
  before_count:=(select count(*) from public.site_devices);
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',mapping));
  if (result#>>'{summary,insert}')::int<>112 then raise exception '2 summary %',result->'summary'; end if;
  if (select count(*) from public.site_devices)<>before_count or exists(select from public.sites where customer_id=tuku_customer and contract_service_type_id=broadcast)
    then raise exception '2 dry run wrote data'; end if;

  -- 3. 案場系統已有同編號（大小寫不同）且已填名稱與 IP：只補空白欄位，不覆寫。另有一筆已刪除的同編號設備：不重建。
  insert into public.site_devices(site_id,device_no,device_name,device_type,ip_address,status,source,updated_by)
    values(tuku_site,'cam10','自訂名稱','camera','10.9.9.10','installed','site_data','verify') returning id into seeded;
  insert into public.site_devices(site_id,device_no,device_name,device_type,status,source,updated_by,deleted_at)
    values(tuku_site,'CAM11','已刪除設備','camera','inactive','site_data','verify',now()) returning id into deleted;
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',mapping));
  if (result#>>'{summary,insert}')::int<>110 or (result#>>'{summary,fill}')::int<>1 or (result#>>'{summary,skipped}')::int<>1 then raise exception '3 summary %',result->'summary'; end if;
  -- 第二階段起：以編號比對到既有設備時一併建立識別碼關聯、編號大小寫依清冊、補設備類型。
  if (select r->'fields' from jsonb_array_elements(result->'rows') r where r->>'code'='CAM10')<>'["link", "device_no", "equipment_type", "device_model", "notes"]'::jsonb
    then raise exception '3 fill fields %',(select r from jsonb_array_elements(result->'rows') r where r->>'code'='CAM10'); end if;

  -- 4. 寫入：建立廣播系統案場；攝影機為 camera、廣播設備不分種類；狀態「已規劃」並記錄來源工作內容。
  audit_before:=(select count(*) from public.audit_logs where entity_type='site_devices');
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',false,'mapping',mapping));
  if not (result->>'committed')::boolean or (result#>>'{summary,insert}')::int<>110 or (result#>>'{summary,fill}')::int<>1 then raise exception '4 summary %',result->'summary'; end if;
  select id into strict broadcast_site from public.sites where customer_id=tuku_customer and contract_service_type_id=broadcast;
  if (select count(*) from public.site_devices where site_id=tuku_site and deleted_at is null and device_type='camera' and status in ('planned','installed'))<>77
    then raise exception '4 camera count %',(select count(*) from public.site_devices where site_id=tuku_site and deleted_at is null); end if;
  if (select count(*) from public.site_devices where site_id=broadcast_site and deleted_at is null and device_type is null and status='planned' and project_id=tuku and source='construction_roster')<>34
    then raise exception '4 broadcast count'; end if;
  if (select count(*) from public.audit_logs where entity_type='site_devices')-audit_before<111 then raise exception '4 audit rows missing'; end if;
  if not exists(select from public.equipment_registry r join public.site_devices d on d.id=r.source_id where r.source_table='site_devices' and d.site_id=broadcast_site and r.service_id=broadcast)
    then raise exception '4 equipment registry not synced'; end if;
  -- 已填內容保留、空白欄位補上；已刪除的同編號設備沒有被重建或恢復。
  if (select (device_name,ip_address,status,device_model) from public.site_devices where id=seeded) is distinct from ('自訂名稱'::text,'10.9.9.10'::text,'installed'::text,'K33'::text)
    then raise exception '4 seeded device overwritten %',(select to_jsonb(d) from public.site_devices d where id=seeded); end if;
  if (select deleted_at is null from public.site_devices where id=deleted) or exists(select from public.site_devices where site_id=tuku_site and device_no='CAM11' and id<>deleted)
    then raise exception '4 deleted device recreated'; end if;
  -- 沒有名稱的設備以設備編號作為名稱，建築物與區域寫入備註。
  if not exists(select from public.site_devices where site_id=tuku_site and device_no='CAM12' and device_name='CAM12' and notes like '%1F%')
    then raise exception '4 fallback name %',(select to_jsonb(d) from public.site_devices d where site_id=tuku_site and device_no='CAM12'); end if;

  -- 5. 重複同步不重複建立；案場系統修改過的內容不被覆寫。
  update public.site_devices set device_name='案場改名',notes='案場備註',updated_by='verify' where site_id=broadcast_site and device_no='SPK08';
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',false,'mapping',mapping));
  if (result#>>'{summary,insert}')::int<>0 or (result#>>'{summary,fill}')::int<>0 or (result#>>'{summary,unchanged}')::int<>111 then raise exception '5 summary %',result->'summary'; end if;
  if (select (device_name,notes) from public.site_devices where site_id=broadcast_site and device_no='SPK08') is distinct from ('案場改名'::text,'案場備註'::text) then raise exception '5 edits overwritten'; end if;

  -- 6. 案場尚未建立（鳳山高中監控）：自動建立承攬案場後新增 30 台。
  result:=public.sync_construction_roster_site_v1(admin,fengshan,jsonb_build_object('dry_run',false,'mapping',jsonb_build_object('監視攝影機',surveillance)));
  select id into strict fengshan_site from public.sites where customer_id=fengshan_customer and contract_service_type_id=surveillance;
  if (result#>>'{summary,insert}')::int<>30 or (select count(*) from public.site_devices where site_id=fengshan_site and device_type='camera' and device_model in ('K33','BC800Z'))<>30
    then raise exception '6 fengshan %',result->'summary'; end if;
  if not exists(select from public.site_devices where site_id=fengshan_site and device_no='CAM15' and device_name='信義樓女廁1F') then raise exception '6 name not kept'; end if;

  -- 7. 承攬項目須是此客戶啟用中、非電話系統的項目。
  failed:=false; begin perform public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',jsonb_build_object('網路攝影機',access))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%不屬於此客戶%' then raise exception '7 uncontracted service accepted: %',message; end if;
  failed:=false; begin perform public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',jsonb_build_object('網路攝影機',phone))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed then raise exception '7 phone service accepted'; end if;
  failed:=false; begin perform public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run','yes')); exception when others then failed:=true; end;
  if not failed then raise exception '7 malformed payload accepted'; end if;

  -- 8. 不能管理此案清冊的使用者不能同步（也不能預覽）。
  worker:=(select u.id from public.app_users u where u.is_active and u.role<>'admin'
    and not exists(select from jsonb_array_elements(coalesce((select public.construction_scope_without_progress_v1(u.id,null)->'construction_plans'),'[]')) v
      where v->>'project_id'=tuku::text and (v->>'can_manage')::boolean) limit 1);
  if worker is not null then
    failed:=false; begin perform public.sync_construction_roster_site_v1(worker,tuku,jsonb_build_object('dry_run',true,'mapping',mapping)); exception when others then failed:=true; end;
    if not failed then raise exception '8 unauthorized sync accepted'; end if;
  else raise notice '8 skipped: no non-manager user in this database';
  end if;
  raise notice 'construction roster site sync checks passed';
end $verify$;
