begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 案場承攬系統「設備清冊補齊」：案場設備加上建築物、樓層、設置區域，可逐筆、批次或以 Excel 填寫，並由 ERP 施工規劃清冊同步帶入。
-- 設備主資料仍是 site_devices；欄位名稱與電話分機（phone_extensions）相同。不新增資料表，也不改變權限模型。
-- 1. 新欄位可留白，既有設備不受影響；樓層一律存成半形大寫（例如 2f、２Ｆ 都存成 2F），避免篩選時分成不同樓層。
-- 2. 監控設備：單筆與批次修改可填這三個欄位。批次只改這三個欄位時，不要求品牌、型號、狀態先補齊。
-- 3. 監控以外的承攬內容：新增批次修改與批次刪除（每次 1～200 台，整批成功或整批取消）。
--    刪除與監控相同：保留資料列並標記刪除，清除加密帳密；維修紀錄、匯入紀錄與 ERP 同步判斷都仍可對應。
-- 4. 已刪除設備的編號可以再次使用（新增設備時只檢查未刪除的設備）。
-- 5. Excel 匯入與範本可使用這三個欄位；已儲存的設備範本在最後加上缺少的欄位，讓下載範本、匯入與匯出的格式一致。
-- 6. ERP 清冊同步：建築物、樓層、設置區域各自寫入欄位（只補空白），不再寫進備註；已同步設備的備註不變。
-- 7. 監控設備的單筆與批次修改接受資料表允許的六種狀態（原本只接受啟用、停用、維護中，已規劃的設備一編輯就會變成啟用，批次修改則整批失敗）。

alter table public.site_devices
  add column building_name text constraint site_devices_building_name_check check(char_length(building_name)<=160),
  add column floor text constraint site_devices_floor_check check(char_length(floor)<=40),
  add column installation_location text constraint site_devices_installation_location_check check(char_length(installation_location)<=160);
comment on column public.site_devices.building_name is '建築物。';
comment on column public.site_devices.floor is '樓層（半形大寫，例如 2F、B1）。';
comment on column public.site_devices.installation_location is '設置區域。';

-- 建築物、樓層、設置區域的共用整理與檢查：只回傳有送出的欄位，空白為 null。
create function public.site_device_location_v1(p_values jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare v_key text; v_label text; v_limit integer; v_text text; v_result jsonb:='{}';
begin
  for v_key,v_label,v_limit in select * from (values ('building_name','建築物',160),('floor','樓層',40),('installation_location','設置區域',160)) f(k,l,n) loop
    if not coalesce(p_values,'{}'::jsonb) ? v_key then continue; end if;
    if jsonb_typeof(p_values->v_key) not in ('string','null') then raise exception '%格式不正確。',v_label; end if;
    v_text:=btrim(regexp_replace(coalesce(p_values->>v_key,''),'\s+',' ','g'));
    if v_key='floor' then v_text:=upper(normalize(v_text,NFKC)); end if;
    if char_length(v_text)>v_limit or v_text ~ '[[:cntrl:]]' then raise exception '%最多 % 字，且不可含控制字元。',v_label,v_limit; end if;
    v_result:=v_result||jsonb_build_object(v_key,nullif(v_text,''));
  end loop;
  return v_result;
end $$;
revoke all on function public.site_device_location_v1(jsonb) from public,anon,authenticated;
grant execute on function public.site_device_location_v1(jsonb) to service_role;

-- 樓層排序值（PostgREST 計算欄位，只用於排序，不另存欄位）：地下樓層最低，其後依樓層數字，頂樓最高；無法辨識的排在頂樓之後，未填為 null。
create function public.floor_order(p_device public.site_devices) returns integer
language sql immutable security invoker set search_path='' as $$
  select case
    when nullif(btrim(p_device.floor),'') is null then null
    when p_device.floor ~ '^(RF|R[0-9]+F?|屋頂|頂樓)' then 1000
    when p_device.floor ~ '^(B|地下)[0-9]{1,2}' then -(substring(p_device.floor from '^(?:B|地下)([0-9]{1,2})')::integer)
    when p_device.floor ~ '^地下' then -1
    when p_device.floor ~ '^[0-9]{1,3}(F|樓|層|$)' then substring(p_device.floor from '^([0-9]{1,3})')::integer
    when p_device.floor ~ '^[一二三四五六七八九十](F|樓|層|$)' then strpos('一二三四五六七八九十',left(p_device.floor,1))
    else 1001 end;
$$;
revoke all on function public.floor_order(public.site_devices) from public,anon,authenticated;
grant execute on function public.floor_order(public.site_devices) to service_role;

-- 私人資料範圍的設備檢視表：欄位清單固定，新欄位加在最後。
create or replace view public.erp_private_site_devices with (security_invoker=true) as
 select id,site_id,project_id,inventory_item_id,floor_id,location_id,device_no,device_name,serial_number,ip_address,installed_on,warranty_end_on,
  status,notes,source,updated_by,row_version,created_at,updated_at,device_type,network_cable_no,cabinet,device_brand,device_model,details,manual_url,
  credential_configured,created_by,deleted_at,http_port,supports_audio,resolution_width,resolution_height,fps,building_name,floor,installation_location
 from public.site_devices r where public.erp_private_json_visible_v1(to_jsonb(r.*));

-- 已刪除設備的編號可以再次使用。
create or replace function public.site_devices_legacy_unique_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
declare check_number boolean; check_ip boolean;
begin
 check_number:=tg_op='INSERT';check_ip:=tg_op='INSERT';
 if tg_op='UPDATE' then
  check_number:=new.site_id is distinct from old.site_id or new.device_no is distinct from old.device_no;
  check_ip:=new.site_id is distinct from old.site_id or new.ip_address is distinct from old.ip_address or new.deleted_at is distinct from old.deleted_at;
 end if;
 if not check_number and not check_ip then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('site-device-values:'||new.site_id,0));
 if tg_op='INSERT' and new.spreadsheet_import_id is not null then
  if not exists(select 1 from public.site_spreadsheet_imports where id=new.spreadsheet_import_id and site_id=new.site_id and kind='devices') then raise exception '設備匯入批次範圍不正確。'; end if;
  return new;
 end if;
 if check_number and exists(select 1 from public.site_devices d where d.site_id=new.site_id and d.id<>new.id and d.deleted_at is null and d.device_no=new.device_no)
 then raise unique_violation using message='此設備編號已存在。'; end if;
 if check_ip and new.deleted_at is null and nullif(btrim(new.ip_address),'') is not null and exists(select 1 from public.site_devices d
  where d.site_id=new.site_id and d.id<>new.id and d.deleted_at is null and nullif(btrim(d.ip_address),'') is not null and d.ip_address::inet=new.ip_address::inet)
 then raise unique_violation using message='此 IP 位址已被其他有效設備使用。'; end if;
 return new;
end $$;

-- 監控設備：實際寫入的函式只放寬狀態檢查，其餘內容不變；找不到原本的檢查時中止，不覆寫未知版本。
do $do$
declare v_definition text:=pg_get_functiondef('public.upsert_monitoring_device_v2(uuid,integer,uuid,text,text,text,text,text,text,text,text,integer,boolean,integer,integer,integer,text,text,jsonb,text)'::regprocedure);
  v_from text:=$$p_status not in ('active', 'inactive', 'maintenance')$$; v_to text:=$$p_status not in ('planned', 'installed', 'tested', 'active', 'inactive', 'maintenance')$$;
begin
  if char_length(v_definition)-char_length(replace(v_definition,v_from,''))<>char_length(v_from) then raise exception 'upsert_monitoring_device_v2 baseline changed; review before replacing'; end if;
  execute replace(v_definition,v_from,v_to);
end $do$;

-- 監控設備：單筆修改。
CREATE OR REPLACE FUNCTION public.save_monitoring_device_v4(p_id uuid, p_row_version integer, p_customer_id uuid, p_values jsonb, p_credential jsonb, p_actor_user_id uuid)
 RETURNS site_devices
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_user public.app_users; v_old public.site_devices; v_service uuid; v_result public.site_devices; v_location jsonb;
begin
  select * into v_user from public.app_users where id=p_actor_user_id and is_active and public.has_app_permission_v1(p_actor_user_id,'site','VIEW') and public.has_app_permission_v1(p_actor_user_id,'monitoring',case when p_id is null then 'CREATE' else 'UPDATE' end);
  if not found or (p_credential is not null and not public.has_app_permission_v1(p_actor_user_id,'credentials','UPDATE')) then raise exception '您沒有執行設備修改的權限。'; end if;
  if p_values is null or jsonb_typeof(p_values)<>'object' or exists(select 1 from jsonb_object_keys(p_values) k where k not in ('device_name','ip_address','device_type','network_cable_no','cabinet','device_brand','device_model','details','http_port','supports_audio','manual_url','status','building_name','floor','installation_location')) then raise exception '設備修改欄位不正確。'; end if;
  v_location:=public.site_device_location_v1(p_values);
  if nullif(btrim(p_values->>'device_name'),'') is null or nullif(btrim(p_values->>'device_brand'),'') is null or nullif(btrim(p_values->>'device_model'),'') is null
    or coalesce(p_values->>'device_type','') not in ('camera','monitoring_host','hub') or coalesce(p_values->>'status','') not in ('planned','installed','tested','active','inactive','maintenance') then raise exception '設備名稱、類型、品牌、型號與狀態必須填寫。'; end if;
  select t.id into v_service from public.contract_service_types t join public.customer_contract_services c on c.service_type_id=t.id
    where c.customer_id=p_customer_id and c.is_active and t.is_active and t.code='surveillance' for share of c,t;
  if v_service is null then raise exception '此客戶沒有有效的監控承攬關聯。'; end if;
  if p_id is not null then
    select d.* into v_old from public.site_devices d join public.sites s on s.id=d.site_id
      where d.id=p_id and d.deleted_at is null and s.customer_id=p_customer_id and s.contract_service_type_id=v_service and s.status<>'closed' for update of d;
    if not found or p_row_version is null or v_old.row_version<>p_row_version then raise exception '設備已被其他使用者更新，或不屬於目前客戶，請重新載入。'; end if;
  end if;
  v_result:=public.upsert_monitoring_device_v3(p_id,p_row_version,p_customer_id,
    p_values->>'device_name',p_values->>'ip_address',p_values->>'device_type',p_values->>'network_cable_no',p_values->>'cabinet',p_values->>'device_brand',p_values->>'device_model',p_values->>'details',
    nullif(p_values->>'http_port','')::integer,nullif(p_values->>'supports_audio','')::boolean,
    v_old.resolution_width,v_old.resolution_height,v_old.fps,p_values->>'manual_url',p_values->>'status',p_credential,v_user.username);
  -- 建築物、樓層、設置區域：只處理有送出的欄位；沒有變動時不另外更新。
  if v_location<>'{}'::jsonb and to_jsonb(v_result)||v_location is distinct from to_jsonb(v_result) then
    update public.site_devices d set
      building_name=case when v_location ? 'building_name' then v_location->>'building_name' else d.building_name end,
      floor=case when v_location ? 'floor' then v_location->>'floor' else d.floor end,
      installation_location=case when v_location ? 'installation_location' then v_location->>'installation_location' else d.installation_location end,
      updated_by=v_user.username
    where d.id=v_result.id returning d.* into v_result;
  end if;
  return v_result;
end $function$;

-- 監控設備：批次修改。
CREATE OR REPLACE FUNCTION public.batch_update_monitoring_devices_v1(p_customer_id uuid, p_rows jsonb, p_patch jsonb, p_actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_row jsonb; v_old public.site_devices; v_values jsonb; v_saved public.site_devices; v_count integer:=0; v_ids uuid[]; v_location jsonb; v_only_location boolean; v_actor text;
begin
  if not exists(select 1 from public.app_users where id=p_actor_user_id and is_active and public.has_app_permission_v1(p_actor_user_id,'site','VIEW') and public.has_app_permission_v1(p_actor_user_id,'monitoring','UPDATE')) then raise exception '您沒有執行設備批次修改的權限。'; end if;
  if p_rows is null or jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows) not between 1 and 200 then raise exception '每次請選擇 1 至 200 筆設備。'; end if;
  if p_patch is null or jsonb_typeof(p_patch)<>'object' or p_patch='{}'::jsonb or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('device_type','device_brand','device_model','network_cable_no','cabinet','http_port','supports_audio','status','manual_url','details','building_name','floor','installation_location')) then raise exception '請選擇有效的批次修改欄位。'; end if;
  v_location:=public.site_device_location_v1(p_patch);
  v_only_location:=(p_patch-'building_name'-'floor'-'installation_location')='{}'::jsonb;
  select username into v_actor from public.app_users where id=p_actor_user_id;
  select array_agg((value->>'id')::uuid) into v_ids from jsonb_array_elements(p_rows);
  if array_position(v_ids,null) is not null or cardinality(v_ids)<>(select count(distinct x) from unnest(v_ids) x) then raise exception '設備清單含重複或無效編號。'; end if;
  -- Stable lock order; any validation or version failure rolls back the entire call.
  for v_row in select value from jsonb_array_elements(p_rows) order by value->>'id' loop
    select d.* into v_old from public.site_devices d join public.sites s on s.id=d.site_id
      where d.id=(v_row->>'id')::uuid and d.deleted_at is null and s.customer_id=p_customer_id for update of d;
    if not found then raise exception '找不到所選客戶的設備。'; end if;
    if v_only_location then
      -- 只補建築物、樓層、設置區域：不要求品牌、型號、狀態等其他欄位先補齊（匯入或 ERP 同步的設備可能尚未填寫）。
      if not exists(select from public.sites s join public.contract_service_types t on t.id=s.contract_service_type_id and t.code='surveillance' and t.is_active
        join public.customer_contract_services c on c.customer_id=s.customer_id and c.service_type_id=t.id and c.is_active
        where s.id=v_old.site_id and s.status<>'closed') then raise exception '此客戶沒有有效的監控承攬關聯。'; end if;
      if v_old.row_version is distinct from (v_row->>'row_version')::integer then raise exception '設備已被其他使用者更新，或不屬於目前客戶，請重新載入。'; end if;
      update public.site_devices d set
        building_name=case when v_location ? 'building_name' then v_location->>'building_name' else d.building_name end,
        floor=case when v_location ? 'floor' then v_location->>'floor' else d.floor end,
        installation_location=case when v_location ? 'installation_location' then v_location->>'installation_location' else d.installation_location end,
        updated_by=v_actor
      where d.id=v_old.id;
      v_count:=v_count+1;
      continue;
    end if;
    v_values:=jsonb_build_object('device_name',v_old.device_name,'ip_address',v_old.ip_address,'device_type',v_old.device_type,
      'device_brand',v_old.device_brand,'device_model',v_old.device_model,'network_cable_no',v_old.network_cable_no,'cabinet',v_old.cabinet,
      'http_port',v_old.http_port,'supports_audio',v_old.supports_audio,'status',v_old.status,'manual_url',v_old.manual_url,'details',v_old.details)||p_patch;
    v_saved:=public.save_monitoring_device_v4(v_old.id,(v_row->>'row_version')::integer,p_customer_id,v_values,null,p_actor_user_id);
    v_count:=v_count+1;
  end loop;
  return jsonb_build_object('updated',v_count);
end $function$;

-- 監控設備：此客戶的篩選選項加上建築物與樓層。
create or replace function public.monitoring_customer_filters_v1(p_customer_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
 'types',coalesce(jsonb_agg(distinct d.device_type order by d.device_type) filter(where d.device_type is not null),'[]'),
 'brands',coalesce(jsonb_agg(distinct d.device_brand order by d.device_brand) filter(where nullif(btrim(d.device_brand),'') is not null),'[]'),
 'models',coalesce(jsonb_agg(distinct d.device_model order by d.device_model) filter(where nullif(btrim(d.device_model),'') is not null),'[]'),
 'cabinets',coalesce(jsonb_agg(distinct d.cabinet order by d.cabinet) filter(where nullif(btrim(d.cabinet),'') is not null),'[]'),
 'network_cables',coalesce(jsonb_agg(distinct d.network_cable_no order by d.network_cable_no) filter(where nullif(btrim(d.network_cable_no),'') is not null),'[]'),
 'buildings',coalesce(jsonb_agg(distinct d.building_name order by d.building_name) filter(where nullif(btrim(d.building_name),'') is not null),'[]'),
 'floors',coalesce(jsonb_agg(distinct d.floor order by d.floor) filter(where nullif(btrim(d.floor),'') is not null),'[]'))
 from public.site_devices d join public.sites s on s.id=d.site_id
 join public.contract_service_types t on t.id=s.contract_service_type_id and t.code='surveillance' and t.is_active
 join public.customer_contract_services c on c.customer_id=s.customer_id and c.service_type_id=t.id and c.is_active
 where s.customer_id=p_customer_id and s.status<>'closed' and d.deleted_at is null and d.device_type is not null;
$$;
create or replace function public.private_read_monitoring_customer_filters_v1(p_customer_id uuid)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
 'types',coalesce(jsonb_agg(distinct d.device_type order by d.device_type) filter(where d.device_type is not null),'[]'),
 'brands',coalesce(jsonb_agg(distinct d.device_brand order by d.device_brand) filter(where nullif(btrim(d.device_brand),'') is not null),'[]'),
 'models',coalesce(jsonb_agg(distinct d.device_model order by d.device_model) filter(where nullif(btrim(d.device_model),'') is not null),'[]'),
 'cabinets',coalesce(jsonb_agg(distinct d.cabinet order by d.cabinet) filter(where nullif(btrim(d.cabinet),'') is not null),'[]'),
 'network_cables',coalesce(jsonb_agg(distinct d.network_cable_no order by d.network_cable_no) filter(where nullif(btrim(d.network_cable_no),'') is not null),'[]'),
 'buildings',coalesce(jsonb_agg(distinct d.building_name order by d.building_name) filter(where nullif(btrim(d.building_name),'') is not null),'[]'),
 'floors',coalesce(jsonb_agg(distinct d.floor order by d.floor) filter(where nullif(btrim(d.floor),'') is not null),'[]'))
 from public.erp_private_site_devices d join public.erp_private_sites s on s.id=d.site_id
 join public.contract_service_types t on t.id=s.contract_service_type_id and t.code='surveillance' and t.is_active
 join public.customer_contract_services c on c.customer_id=s.customer_id and c.service_type_id=t.id and c.is_active
 where s.customer_id=p_customer_id and s.status<>'closed' and d.deleted_at is null and d.device_type is not null;
$$;

-- 監控以外承攬內容的批次作業：共用的權限、範圍與設備清單檢查，回傳案場編號。
create function public.site_device_batch_scope_v1(p_customer_id uuid,p_service_id uuid,p_rows jsonb,p_actor_user_id uuid,p_action text) returns uuid
language plpgsql security invoker set search_path='' as $$
declare v_access jsonb;
begin
  if p_action is null or p_action not in ('UPDATE','DELETE') then raise exception '批次作業不正確。'; end if;
  -- 登入、案場查看權限、客戶私有範圍與有效承攬的檢查，與案場圖面相同。
  v_access:=public.site_drawing_access_v1(p_actor_user_id,p_customer_id,p_service_id);
  if v_access->>'module'<>'equipment' then raise exception '監控設備請使用監控設備的批次作業。'; end if;
  if not (v_access->>case when p_action='DELETE' then 'can_delete' else 'can_update' end)::boolean then
    raise exception '%',case when p_action='DELETE' then '沒有刪除此承攬設備的權限。' else '沒有修改此承攬設備的權限。' end;
  end if;
  if not exists(select from public.sites where id=(v_access->>'site_id')::uuid and status<>'closed') then raise exception '此承攬案場不存在或已結案。'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 then raise exception '每次請選擇 1 至 200 台設備。'; end if;
  if exists(select from jsonb_array_elements(p_rows) r where jsonb_typeof(r) is distinct from 'object' or not pg_input_is_valid(coalesce(r->>'id',''),'uuid')
    or coalesce(r->>'row_version','') !~ '^[1-9][0-9]{0,8}$') then raise exception '設備清單含無效的編號或版本。'; end if;
  if (select count(distinct (r->>'id')::uuid) from jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows) then raise exception '設備清單不可重複。'; end if;
  return (v_access->>'site_id')::uuid;
end $$;
revoke all on function public.site_device_batch_scope_v1(uuid,uuid,jsonb,uuid,text) from public,anon,authenticated;
grant execute on function public.site_device_batch_scope_v1(uuid,uuid,jsonb,uuid,text) to service_role;

create function public.batch_update_site_devices_v1(p_customer_id uuid,p_service_id uuid,p_rows jsonb,p_patch jsonb,p_actor_user_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_site uuid; v_actor text; v_patch jsonb; v_key text; v_label text; v_limit integer; v_row jsonb; v_old public.site_devices; v_new public.site_devices; v_updated integer:=0; v_unchanged integer:=0;
begin
  v_site:=public.site_device_batch_scope_v1(p_customer_id,p_service_id,p_rows,p_actor_user_id,'UPDATE');
  select username into v_actor from public.app_users where id=p_actor_user_id;
  if jsonb_typeof(p_patch) is distinct from 'object' or p_patch='{}'::jsonb or exists(select from jsonb_object_keys(p_patch) k where k not in
    ('equipment_type','device_brand','device_model','network_cable_no','cabinet','status','installed_on','warranty_end_on','notes','building_name','floor','installation_location'))
  then raise exception '請選擇有效的批次修改欄位。'; end if;
  v_patch:=public.site_device_location_v1(p_patch);
  for v_key,v_label,v_limit in select * from (values ('equipment_type','設備類型',160),('device_brand','品牌',120),('device_model','型號',160),('network_cable_no','網路線號',120),('cabinet','機櫃',160),('notes','備註',4000)) f(k,l,n) loop
    if not p_patch ? v_key then continue; end if;
    if jsonb_typeof(p_patch->v_key) not in ('string','null') or char_length(btrim(coalesce(p_patch->>v_key,'')))>v_limit then raise exception '%格式不正確，最多 % 字。',v_label,v_limit; end if;
    v_patch:=v_patch||jsonb_build_object(v_key,nullif(btrim(p_patch->>v_key),''));
  end loop;
  for v_key,v_label in select * from (values ('installed_on','安裝日期'),('warranty_end_on','保固到期日')) f(k,l) loop
    if not p_patch ? v_key then continue; end if;
    if jsonb_typeof(p_patch->v_key) not in ('string','null') or (coalesce(p_patch->>v_key,'')<>'' and (p_patch->>v_key !~ '^\d{4}-\d{2}-\d{2}$' or not pg_input_is_valid(p_patch->>v_key,'date'))) then raise exception '%格式不正確。',v_label; end if;
    v_patch:=v_patch||jsonb_build_object(v_key,nullif(p_patch->>v_key,''));
  end loop;
  if p_patch ? 'status' then
    if coalesce(p_patch->>'status','') not in ('planned','installed','tested','active','inactive','maintenance') then raise exception '設備狀態不正確。'; end if;
    v_patch:=v_patch||jsonb_build_object('status',p_patch->>'status');
  end if;
  perform set_config('app.actor',v_actor,true);
  -- 固定的鎖定順序；任何一台驗證或版本不符，整批取消。
  for v_row in select r from jsonb_array_elements(p_rows) r order by r->>'id' loop
    select d.* into v_old from public.site_devices d where d.id=(v_row->>'id')::uuid and d.site_id=v_site and d.deleted_at is null for update;
    if not found then raise exception '找不到所選的設備，可能已被刪除，請重新載入。'; end if;
    perform public.erp_private_assert_v1(to_jsonb(v_old));
    if v_old.row_version<>(v_row->>'row_version')::integer then raise exception '設備「%」已被其他使用者更新，請重新載入後再修改。',v_old.device_no; end if;
    v_new:=jsonb_populate_record(v_old,v_patch);
    if v_new is not distinct from v_old then v_unchanged:=v_unchanged+1; continue; end if;
    update public.site_devices set equipment_type=v_new.equipment_type,device_brand=v_new.device_brand,device_model=v_new.device_model,network_cable_no=v_new.network_cable_no,cabinet=v_new.cabinet,
      status=v_new.status,installed_on=v_new.installed_on,warranty_end_on=v_new.warranty_end_on,notes=v_new.notes,
      building_name=v_new.building_name,floor=v_new.floor,installation_location=v_new.installation_location,updated_by=v_actor where id=v_old.id;
    v_updated:=v_updated+1;
  end loop;
  return jsonb_build_object('updated',v_updated,'unchanged',v_unchanged);
end $$;
revoke all on function public.batch_update_site_devices_v1(uuid,uuid,jsonb,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.batch_update_site_devices_v1(uuid,uuid,jsonb,jsonb,uuid) to service_role;

create function public.batch_delete_site_devices_v1(p_customer_id uuid,p_service_id uuid,p_rows jsonb,p_actor_user_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_site uuid; v_actor text; v_row jsonb; v_old public.site_devices; v_deleted integer:=0;
begin
  v_site:=public.site_device_batch_scope_v1(p_customer_id,p_service_id,p_rows,p_actor_user_id,'DELETE');
  select username into v_actor from public.app_users where id=p_actor_user_id;
  perform set_config('app.actor',v_actor,true);
  for v_row in select r from jsonb_array_elements(p_rows) r order by r->>'id' loop
    select d.* into v_old from public.site_devices d where d.id=(v_row->>'id')::uuid and d.site_id=v_site and d.deleted_at is null for update;
    if not found then raise exception '找不到所選的設備，可能已被刪除，請重新載入。'; end if;
    perform public.erp_private_assert_v1(to_jsonb(v_old));
    if v_old.row_version<>(v_row->>'row_version')::integer then raise exception '設備「%」已被其他使用者更新，請重新載入後再刪除。',v_old.device_no; end if;
    delete from public.site_device_credentials where device_id=v_old.id;
    update public.site_devices set deleted_at=now(),credential_configured=false,updated_by=v_actor where id=v_old.id;
    v_deleted:=v_deleted+1;
  end loop;
  return jsonb_build_object('deleted',v_deleted);
end $$;
revoke all on function public.batch_delete_site_devices_v1(uuid,uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.batch_delete_site_devices_v1(uuid,uuid,jsonb,uuid) to service_role;

-- Excel 範本：可對應的欄位加上建築物、樓層、設置區域。
create or replace function public.site_spreadsheet_columns_valid_v1(p_kind text,p_columns jsonb) returns boolean
language plpgsql immutable security invoker set search_path='' as $$
declare col jsonb; keys text[]:='{}'; known text[]; k text; label text;
begin
 if p_kind not in ('devices','history') or p_kind is null or jsonb_typeof(p_columns) is distinct from 'array' then return false; end if;
 if jsonb_array_length(p_columns) not between 1 and 50 then return false; end if;
 known:=case when p_kind='history' then array['occurred_at','event_type','description','cause','result','worker_names_text','notes']
  else array['device_no','device_name','device_type','device_brand','device_model','ip_address','http_port','access_station_no','network_cable_no','cabinet','status','details','notes','manual_url','serial_number','installed_on','warranty_end_on','supports_audio','resolution_width','resolution_height','fps','building_name','floor','installation_location','login_username','login_password'] end;
 for col in select value from jsonb_array_elements(p_columns) loop
  k:=col->>'key';label:=col->>'label';
  if jsonb_typeof(col) is distinct from 'object' or jsonb_typeof(col->'key') is distinct from 'string' or jsonb_typeof(col->'label') is distinct from 'string'
   or char_length(k) not between 1 and 127 or char_length(btrim(label)) not between 1 and 120 or (k||label)~'[[:cntrl:]]' or k=any(keys) then return false; end if;
  if k not in ('login_username','login_password') and (regexp_replace(lower(normalize(label,NFKC)),'[[:space:]_/／（）()-]','','g') in ('帳號','登入帳號','使用者帳號','登入密碼','username','loginusername','loginpassword','password') or label ~* 'password|passwd|密碼|帳密|secret|token|api.?key') then return false; end if;
  if not k=any(known) and not (left(k,7)='custom:' and public.site_spreadsheet_custom_name_valid_v1(substr(k,8)) and public.site_spreadsheet_custom_name_valid_v1(label)) then return false; end if;
  keys:=array_append(keys,k);
 end loop;
 return true;
end $$;

-- 已儲存的設備範本加上缺少的欄位（加在最後，原有欄位與順序不變；已有同名欄位或超過 50 欄時不加）。
do $$
declare v_old public.site_spreadsheet_templates; v_new public.site_spreadsheet_templates; v_add jsonb;
begin
  for v_old in select * from public.site_spreadsheet_templates where kind='devices' order by id for update loop
    select coalesce(jsonb_agg(jsonb_build_object('key',c.k,'label',c.l) order by c.o),'[]'::jsonb) into v_add
    from (values (1,'building_name','建築物'),(2,'floor','樓層'),(3,'installation_location','設置區域')) c(o,k,l)
    where not exists(select from jsonb_array_elements(v_old.columns) x where x->>'key'=c.k or btrim(x->>'label')=c.l);
    continue when jsonb_array_length(v_add)=0 or jsonb_array_length(v_old.columns)+jsonb_array_length(v_add)>50;
    update public.site_spreadsheet_templates set columns=v_old.columns||v_add,row_version=row_version+1,updated_at=now() where id=v_old.id returning * into v_new;
    insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
    values('site_spreadsheet_templates',v_new.id,'update',to_jsonb(v_old),to_jsonb(v_new),'migration','site-device-location');
  end loop;
end $$;

-- Excel 匯入：建築物、樓層、設置區域，以及監控以外承攬內容的設備類型文字（equipment_type）。其餘比對與覆寫規則不變。
create or replace function public.import_site_spreadsheet_v1(
 p_customer_id uuid,p_service_id uuid,p_kind text,p_source_id uuid,p_file_name text,p_sheet_name text,p_file_hash text,p_request_id uuid,p_rows jsonb,p_actor_user_id uuid
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_actor text; v_service public.contract_service_types; v_site_id uuid; v_equipment public.equipment_registry;
 v_receipt public.site_spreadsheet_imports; v_import_id uuid; v_row jsonb; v_credential jsonb; v_device_id uuid; v_event_id uuid;
 v_count integer:=0; v_key text; v_limit integer; v_text text; v_port integer; v_type text; v_status text; v_date date;
 v_match_key text; v_by_no boolean; v_keys jsonb:='{}'; v_matches integer; v_match public.site_devices; v_new public.site_devices;
 v_can_update boolean:=false; v_ip text; v_fields jsonb; v_inserted integer:=0; v_updated integer:=0; v_unchanged integer:=0; v_location jsonb;
begin
 if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') then raise exception '沒有案場資料權限。'; end if;
 perform public.erp_private_prepare_v1(p_actor_user_id);
 perform public.erp_private_assert_v1(jsonb_build_object('customer_id',p_customer_id));
 select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
 select * into v_service from public.contract_service_types where id=p_service_id and is_active and code<>'phone_system';
 if v_actor is null or v_service.id is null or not exists(select 1 from public.customer_contract_services c join public.customers u on u.id=c.customer_id
  where c.customer_id=p_customer_id and c.service_type_id=p_service_id and c.is_active and u.deleted_at is null)
 then raise exception '找不到可用的非電話客戶承攬資料。'; end if;
 if not public.has_app_permission_v1(p_actor_user_id,case when v_service.code='surveillance' then 'monitoring' else 'equipment' end,'VIEW')
 or not public.has_app_permission_v1(p_actor_user_id,case when p_kind='history' then 'history' when v_service.code='surveillance' then 'monitoring_import' else 'equipment' end,'CREATE')
 or (p_kind='history' and not public.has_app_permission_v1(p_actor_user_id,'history','VIEW')) then raise exception '沒有此承攬項目的 Excel 匯入權限。'; end if;
 if p_kind is null or p_kind not in ('devices','history') or p_request_id is null
 or coalesce(length(btrim(p_file_name)),0) not between 1 and 255 or coalesce(length(btrim(p_sheet_name)),0) not between 1 and 120
 or p_file_hash is null or p_file_hash !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_rows) is distinct from 'array'
 then raise exception 'Excel 匯入資料不完整。'; end if;
 if jsonb_array_length(p_rows) not between 1 and 1000 or octet_length(p_rows::text)>8388608 then raise exception '每次須匯入 1 至 1,000 筆，資料總量不可超過 8 MB。'; end if;
 if p_kind='devices' and p_source_id is not null then raise exception '新增設備不可指定覆寫來源。'; end if;
 if p_kind='history' then
  select r.* into v_equipment from public.equipment_registry r join public.site_devices d on d.id=r.source_id join public.sites s on s.id=d.site_id
   where r.source_table='site_devices' and r.source_id=p_source_id and r.customer_id=p_customer_id and r.service_id=p_service_id
   and s.customer_id=p_customer_id and s.contract_service_type_id=p_service_id and d.deleted_at is null and r.status<>'retired' for share of d;
  if v_equipment.id is null then raise exception '找不到所選客戶承攬的有效設備。'; end if;
  perform public.erp_private_assert_v1(to_jsonb(v_equipment));
  v_site_id:=v_equipment.site_id;
 end if;
 -- The same confirmation is idempotent; a fresh request can import the same file.
 perform pg_advisory_xact_lock(hashtextextended('site-spreadsheet:'||p_request_id,0));
 select * into v_receipt from public.site_spreadsheet_imports where request_id=p_request_id;
 if found then
  if v_receipt.actor_user_id<>p_actor_user_id or v_receipt.customer_id<>p_customer_id or v_receipt.service_id<>p_service_id
   or v_receipt.kind<>p_kind or v_receipt.source_id is distinct from p_source_id or v_receipt.file_hash<>p_file_hash or v_receipt.sheet_name<>p_sheet_name
  then raise exception '送出識別碼已使用，請重新預覽。'; end if;
  return jsonb_build_object('import_id',v_receipt.id,'inserted',v_receipt.inserted_count,'updated',v_receipt.updated_count,'replayed',true);
 end if;
 if p_kind='devices' then
  perform public.ensure_customer_contract_site_v1(p_customer_id,p_service_id,v_actor);
  select id into strict v_site_id from public.sites where customer_id=p_customer_id and contract_service_type_id=p_service_id and status<>'closed';
  v_can_update:=public.has_app_permission_v1(p_actor_user_id,case when v_service.code='surveillance' then 'monitoring' else 'equipment' end,'UPDATE');
  -- 與 site_devices_legacy_unique_v1 相同的鎖：比對與寫入期間，同案場的設備名稱、編號與 IP 不會被其他寫入改變。
  perform pg_advisory_xact_lock(hashtextextended('site-device-values:'||v_site_id,0));
 end if;
 insert into public.site_spreadsheet_imports(request_id,customer_id,service_id,site_id,kind,source_id,actor_user_id,file_name,sheet_name,file_hash,inserted_count)
 values(p_request_id,p_customer_id,p_service_id,v_site_id,p_kind,p_source_id,p_actor_user_id,p_file_name,p_sheet_name,p_file_hash,0) returning id into v_import_id;
 perform set_config('app.actor',v_actor,true);
 for v_row in select value from jsonb_array_elements(p_rows) loop
  if jsonb_typeof(v_row) is distinct from 'object' or coalesce(v_row->>'source_row','') !~ '^[0-9]+$' or (v_row->>'source_row')::numeric not between 2 and 1048576
  then raise exception 'Excel 資料列格式不正確。'; end if;
  if not public.site_spreadsheet_fields_valid_v1(coalesce(v_row->'spreadsheet_fields','{}')) then raise exception 'Excel 自訂欄位格式不正確或包含帳密保留名稱。'; end if;
  if p_kind='devices' then
   foreach v_key in array array['device_type','status','ip_address','manual_url','installed_on','warranty_end_on'] loop
    if v_row ? v_key and jsonb_typeof(v_row->v_key) not in ('string','null') then raise exception 'Excel 欄位 % 格式不正確。',v_key; end if;
   end loop;
   for v_key,v_limit in select * from (values ('device_no',120),('device_name',160),('device_brand',120),('device_model',160),('network_cable_no',120),('cabinet',160),('details',4000),('notes',4000),('access_station_no',80),('serial_number',160),('equipment_type',160)) fields(k,n) loop
    if v_row ? v_key and jsonb_typeof(v_row->v_key) not in ('string','null') or char_length(coalesce(v_row->>v_key,''))>v_limit then raise exception 'Excel 欄位 % 格式或長度不正確。',v_key; end if;
   end loop;
   v_location:=public.site_device_location_v1(v_row);
   v_type:=nullif(btrim(v_row->>'device_type'),'');
   if v_type is not null and v_type not in ('monitoring_host','camera','hub') then raise exception '設備種類格式不正確。'; end if;
   v_status:=nullif(v_row->>'status','');
   if v_status is not null and v_status not in ('planned','installed','tested','active','inactive','maintenance') then raise exception '設備狀態格式不正確。'; end if;
   v_text:=nullif(btrim(v_row->>'ip_address'),'');
   if v_text is not null and (not pg_input_is_valid(v_text,'inet') or v_text like '%/%') then raise exception 'IP 格式不正確。'; end if;
   for v_key,v_limit in select * from (values ('http_port',65535),('resolution_width',16384),('resolution_height',16384),('fps',240)) fields(k,n) loop
    v_text:=nullif(v_row->>v_key,'');
    if v_text is not null and (v_text !~ '^[0-9]+$' or v_text::numeric not between 1 and v_limit) then raise exception 'Excel 數值欄位 % 超出範圍。',v_key; end if;
   end loop;
   if coalesce(jsonb_typeof(v_row->'supports_audio'),'null') not in ('null','boolean') then raise exception '音訊欄位格式不正確。'; end if;
   for v_key in select unnest(array['installed_on','warranty_end_on']) loop
    if nullif(v_row->>v_key,'') is not null and ((v_row->>v_key) !~ '^\d{4}-\d{2}-\d{2}$' or not pg_input_is_valid(v_row->>v_key,'date')) then raise exception 'Excel 日期格式不正確。'; end if;
   end loop;
   v_text:=nullif(v_row->>'manual_url','');
   if v_text is not null and (char_length(v_text)>1000 or v_text !~* '^https?://') then raise exception '說明網址格式不正確。'; end if;
   v_credential:=nullif(v_row->'credential','null'::jsonb);
   if v_credential is not null then
    if not public.has_app_permission_v1(p_actor_user_id,'credentials','UPDATE') then raise exception '沒有設備帳密修改權限。'; end if;
    if jsonb_typeof(v_credential) is distinct from 'object' or coalesce(v_credential->>'key_version','')<>'v1' or coalesce(v_credential->>'masked_username','')=''
     or octet_length(decode(coalesce(v_credential->>'username_iv',''),'base64'))<>12 or octet_length(decode(coalesce(v_credential->>'password_iv',''),'base64'))<>12
     or octet_length(decode(coalesce(v_credential->>'username_authentication_tag',''),'base64'))<>16 or octet_length(decode(coalesce(v_credential->>'password_authentication_tag',''),'base64'))<>16
     or not (v_credential ? 'username_ciphertext' and v_credential ? 'password_ciphertext')
    then raise exception '設備帳密加密資料不完整。'; end if;
   end if;
   -- 找同案場未刪除、設備編號（未填編號時用設備名稱）相同的設備。
   v_by_no:=public.site_device_import_key_v1(v_row->>'device_no') is not null;
   v_match_key:=coalesce(public.site_device_import_key_v1(v_row->>'device_no'),public.site_device_import_key_v1(v_row->>'device_name'));
   v_match:=null;
   if v_match_key is not null then
    if v_keys ? ((case when v_by_no then 'no:' else 'name:' end)||v_match_key) then
     raise exception '第 % 列與第 % 列的%相同，同一份檔案請勿重複。',v_row->>'source_row',v_keys->>((case when v_by_no then 'no:' else 'name:' end)||v_match_key),case when v_by_no then '設備編號' else '設備名稱' end;
    end if;
    v_keys:=v_keys||jsonb_build_object((case when v_by_no then 'no:' else 'name:' end)||v_match_key,v_row->>'source_row');
    select count(*) into v_matches from public.site_devices d
     where d.site_id=v_site_id and d.deleted_at is null
     and public.site_device_import_key_v1(case when v_by_no then d.device_no else d.device_name end)=v_match_key;
    if v_matches>1 then
     raise exception '第 % 列：案場已有 % 台相同%的設備「%」，請先刪除重複的設備再匯入。',v_row->>'source_row',v_matches,case when v_by_no then '設備編號' else '設備名稱' end,case when v_by_no then btrim(v_row->>'device_no') else btrim(v_row->>'device_name') end;
    end if;
    if v_matches=1 then
     select d.* into v_match from public.site_devices d
      where d.site_id=v_site_id and d.deleted_at is null
      and public.site_device_import_key_v1(case when v_by_no then d.device_no else d.device_name end)=v_match_key
      for update of d;
    end if;
   end if;
   if v_match.id is not null then
    if not v_can_update then raise exception '第 % 列：沒有設備修改權限，無法更新既有設備「%」。',v_row->>'source_row',coalesce(nullif(v_match.device_name,''),v_match.device_no); end if;
    v_ip:=case when nullif(btrim(v_row->>'ip_address'),'') is not null then host((v_row->>'ip_address')::inet) end;
    if v_ip is not null and v_ip is distinct from v_match.ip_address and exists(select 1 from public.site_devices d
     where d.site_id=v_site_id and d.id<>v_match.id and d.deleted_at is null and nullif(btrim(d.ip_address),'') is not null and d.ip_address::inet=v_ip::inet)
    then raise exception '第 % 列：IP 位址 % 已被其他有效設備使用。',v_row->>'source_row',v_ip; end if;
    select coalesce(jsonb_object_agg(f.key,f.value),'{}') into v_fields from jsonb_each(coalesce(v_row->'spreadsheet_fields','{}')) f where coalesce(f.value#>>'{}','')<>'';
    v_new:=v_match;
    -- 比對用的欄位保留原值（設備編號不會被匯入改寫）；以編號比對到時，有填的設備名稱會更新。
    v_new.device_name:=case when v_by_no then coalesce(nullif(btrim(v_row->>'device_name'),''),v_match.device_name) else v_match.device_name end;
    v_new.device_type:=coalesce(v_type,v_match.device_type);
    v_new.equipment_type:=coalesce(nullif(btrim(v_row->>'equipment_type'),''),v_match.equipment_type);
    v_new.building_name:=coalesce(v_location->>'building_name',v_match.building_name);
    v_new.floor:=coalesce(v_location->>'floor',v_match.floor);
    v_new.installation_location:=coalesce(v_location->>'installation_location',v_match.installation_location);
    v_new.device_brand:=coalesce(nullif(v_row->>'device_brand',''),v_match.device_brand);
    v_new.device_model:=coalesce(nullif(v_row->>'device_model',''),v_match.device_model);
    v_new.ip_address:=coalesce(v_ip,v_match.ip_address);
    v_new.http_port:=coalesce(nullif(v_row->>'http_port','')::integer,v_match.http_port);
    v_new.access_station_no:=coalesce(nullif(v_row->>'access_station_no',''),v_match.access_station_no);
    v_new.network_cable_no:=coalesce(nullif(v_row->>'network_cable_no',''),v_match.network_cable_no);
    v_new.cabinet:=coalesce(nullif(v_row->>'cabinet',''),v_match.cabinet);
    v_new.details:=coalesce(nullif(v_row->>'details',''),v_match.details);
    v_new.notes:=coalesce(nullif(v_row->>'notes',''),v_match.notes);
    v_new.manual_url:=coalesce(nullif(v_row->>'manual_url',''),v_match.manual_url);
    v_new.status:=coalesce(v_status,v_match.status);
    v_new.serial_number:=coalesce(nullif(v_row->>'serial_number',''),v_match.serial_number);
    v_new.installed_on:=coalesce(nullif(v_row->>'installed_on','')::date,v_match.installed_on);
    v_new.warranty_end_on:=coalesce(nullif(v_row->>'warranty_end_on','')::date,v_match.warranty_end_on);
    v_new.supports_audio:=coalesce((v_row->>'supports_audio')::boolean,v_match.supports_audio);
    v_new.resolution_width:=coalesce(nullif(v_row->>'resolution_width','')::integer,v_match.resolution_width);
    v_new.resolution_height:=coalesce(nullif(v_row->>'resolution_height','')::integer,v_match.resolution_height);
    v_new.fps:=coalesce(nullif(v_row->>'fps','')::integer,v_match.fps);
    v_new.spreadsheet_fields:=coalesce(v_match.spreadsheet_fields,'{}')||v_fields;
    v_new.credential_configured:=v_match.credential_configured or v_credential is not null;
    if v_credential is not null or v_new is distinct from v_match then
     update public.site_devices set device_no=v_new.device_no,device_name=v_new.device_name,device_type=v_new.device_type,device_brand=v_new.device_brand,device_model=v_new.device_model,
      ip_address=v_new.ip_address,http_port=v_new.http_port,access_station_no=v_new.access_station_no,network_cable_no=v_new.network_cable_no,cabinet=v_new.cabinet,
      details=v_new.details,notes=v_new.notes,manual_url=v_new.manual_url,status=v_new.status,serial_number=v_new.serial_number,installed_on=v_new.installed_on,
      warranty_end_on=v_new.warranty_end_on,supports_audio=v_new.supports_audio,resolution_width=v_new.resolution_width,resolution_height=v_new.resolution_height,fps=v_new.fps,
      equipment_type=v_new.equipment_type,building_name=v_new.building_name,floor=v_new.floor,installation_location=v_new.installation_location,
      spreadsheet_fields=v_new.spreadsheet_fields,credential_configured=v_new.credential_configured,updated_by=v_actor
     where id=v_match.id;
     if v_credential is not null then
      insert into public.site_device_credentials(device_id,username_ciphertext,username_iv,username_authentication_tag,password_ciphertext,password_iv,password_authentication_tag,masked_username,key_version,updated_by)
      values(v_match.id,decode(v_credential->>'username_ciphertext','base64'),decode(v_credential->>'username_iv','base64'),decode(v_credential->>'username_authentication_tag','base64'),decode(v_credential->>'password_ciphertext','base64'),decode(v_credential->>'password_iv','base64'),decode(v_credential->>'password_authentication_tag','base64'),v_credential->>'masked_username','v1',v_actor)
      on conflict (device_id) do update set username_ciphertext=excluded.username_ciphertext,username_iv=excluded.username_iv,username_authentication_tag=excluded.username_authentication_tag,
       password_ciphertext=excluded.password_ciphertext,password_iv=excluded.password_iv,password_authentication_tag=excluded.password_authentication_tag,
       masked_username=excluded.masked_username,key_version=excluded.key_version,updated_by=excluded.updated_by,updated_at=now();
     end if;
     v_updated:=v_updated+1;
    else
     v_unchanged:=v_unchanged+1;
    end if;
   else
    v_device_id:=gen_random_uuid();
    insert into public.site_devices(id,site_id,device_no,device_name,device_type,device_brand,device_model,ip_address,http_port,access_station_no,network_cable_no,cabinet,details,notes,manual_url,status,serial_number,installed_on,warranty_end_on,supports_audio,resolution_width,resolution_height,fps,credential_configured,created_by,updated_by,source,spreadsheet_fields,spreadsheet_import_id,equipment_type,building_name,floor,installation_location)
    values(v_device_id,v_site_id,coalesce(nullif(btrim(v_row->>'device_no'),''),(case when v_service.code='surveillance' then 'MON-' when v_service.equipment_import_template='access_control' then 'ACS-' else 'DEV-' end)||lpad(nextval('public.site_device_monitoring_no_seq')::text,6,'0')),
     coalesce(btrim(v_row->>'device_name'),''),v_type,nullif(v_row->>'device_brand',''),nullif(v_row->>'device_model',''),case when nullif(v_row->>'ip_address','') is not null then host((v_row->>'ip_address')::inet) end,
     nullif(v_row->>'http_port','')::integer,nullif(v_row->>'access_station_no',''),nullif(v_row->>'network_cable_no',''),nullif(v_row->>'cabinet',''),nullif(v_row->>'details',''),nullif(v_row->>'notes',''),nullif(v_row->>'manual_url',''),coalesce(v_status,'planned'),
     nullif(v_row->>'serial_number',''),nullif(v_row->>'installed_on','')::date,nullif(v_row->>'warranty_end_on','')::date,(v_row->>'supports_audio')::boolean,
     nullif(v_row->>'resolution_width','')::integer,nullif(v_row->>'resolution_height','')::integer,nullif(v_row->>'fps','')::integer,v_credential is not null,v_actor,v_actor,'site_data',coalesce(v_row->'spreadsheet_fields','{}'),v_import_id,
     nullif(btrim(v_row->>'equipment_type'),''),v_location->>'building_name',v_location->>'floor',v_location->>'installation_location');
    if v_credential is not null then
     insert into public.site_device_credentials(device_id,username_ciphertext,username_iv,username_authentication_tag,password_ciphertext,password_iv,password_authentication_tag,masked_username,key_version,updated_by)
     values(v_device_id,decode(v_credential->>'username_ciphertext','base64'),decode(v_credential->>'username_iv','base64'),decode(v_credential->>'username_authentication_tag','base64'),decode(v_credential->>'password_ciphertext','base64'),decode(v_credential->>'password_iv','base64'),decode(v_credential->>'password_authentication_tag','base64'),v_credential->>'masked_username','v1',v_actor);
    end if;
    v_inserted:=v_inserted+1;
   end if;
  else
   foreach v_key in array array['event_type','occurred_at'] loop
    if v_row ? v_key and jsonb_typeof(v_row->v_key) not in ('string','null') then raise exception 'Excel 欄位 % 格式不正確。',v_key; end if;
   end loop;
   for v_key,v_limit in select * from (values ('description',4000),('cause',2000),('handling_process',2000),('result',2000),('notes',2000),('worker_names_text',2000)) fields(k,n) loop
    if v_row ? v_key and jsonb_typeof(v_row->v_key) not in ('string','null') or char_length(coalesce(v_row->>v_key,''))>v_limit then raise exception 'Excel 欄位 % 格式或長度不正確。',v_key; end if;
   end loop;
   v_text:=nullif(v_row->>'occurred_at','');
   if v_text is not null and (v_text !~ '^\d{4}-\d{2}-\d{2}$' or not pg_input_is_valid(v_text,'date')) then raise exception '紀錄日期格式不正確。'; end if;
   v_date:=v_text::date; v_type:=coalesce(nullif(v_row->>'event_type',''),'OTHER');
   if v_type not in ('SOFTWARE_CONFIG','LINE_REPAIR','LINE_REPLACEMENT','REPAIR','REPLACEMENT','EQUIPMENT_TEST','INSTALLATION','MAINTENANCE','PROGRAM_CONFIG','INSPECTION','OTHER') then raise exception '事件類型格式不正確。'; end if;
   insert into public.maintenance_events(work_log_id,service_id,event_type,occurred_at,description,cause,handling_process,result,notes,created_by,updated_by,spreadsheet_import_id,worker_names_text,spreadsheet_fields)
   values(null,p_service_id,v_type,v_date,coalesce(v_row->>'description',''),nullif(v_row->>'cause',''),nullif(v_row->>'handling_process',''),coalesce(v_row->>'result',''),nullif(v_row->>'notes',''),p_actor_user_id,p_actor_user_id,v_import_id,nullif(v_row->>'worker_names_text',''),coalesce(v_row->'spreadsheet_fields','{}')) returning id into v_event_id;
   insert into public.maintenance_event_equipment(event_id,equipment_id) values(v_event_id,v_equipment.id);
   insert into public.audit_logs(entity_type,entity_id,action,after_data,source,actor)
   values('maintenance_events',v_event_id,'insert',jsonb_build_object('spreadsheet_import_id',v_import_id,'customer_id',p_customer_id,'service_id',p_service_id,'equipment_id',v_equipment.id),'site_data',v_actor);
   v_inserted:=v_inserted+1;
  end if;
  v_count:=v_count+1;
 end loop;
 update public.site_spreadsheet_imports set inserted_count=v_inserted,updated_count=v_updated where id=v_import_id;
 insert into public.audit_logs(entity_type,entity_id,action,after_data,source,actor)
 values('site_spreadsheet_imports',v_import_id,'insert',jsonb_build_object('customer_id',p_customer_id,'service_id',p_service_id,'kind',p_kind,'inserted',v_inserted,'updated',v_updated,'unchanged',v_unchanged),'site_data',v_actor);
 return jsonb_build_object('import_id',v_import_id,'inserted',v_inserted,'updated',v_updated,'unchanged',v_unchanged,'replayed',false);
end $$;

-- ERP 施工規劃清冊同步。
CREATE OR REPLACE FUNCTION public.sync_construction_roster_site_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_actor text; v_project public.projects; v_customer public.customers; v_scope jsonb;
  v_mapping jsonb:=coalesce(p_payload->'mapping','{}'::jsonb); v_dry boolean; v_services jsonb; v_service jsonb;
  v_sites jsonb:='{}'::jsonb; v_rows jsonb:='[]'::jsonb; v_types jsonb; v_key text; v_value jsonb;
  d record; v_service_id uuid; v_site_id uuid; v_existing public.site_devices; v_matches integer;
  v_action text; v_reason text; v_fields text[]; v_device_type text; v_name text; v_notes text; v_surveillance boolean;
  v_codes text[]; v_place text; v_conflict boolean; v_location jsonb; v_insert integer:=0; v_fill integer:=0; v_unchanged integer:=0; v_skipped integer:=0;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(v_mapping) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(v_mapping))>200
    or coalesce(jsonb_typeof(p_payload->'dry_run'),'boolean')<>'boolean'
    then raise exception '同步設定格式不正確。'; end if;
  v_dry:=coalesce((p_payload->>'dry_run')::boolean,true);
  -- codes：只同步使用者勾選的設備（不分大小寫）；未提供時處理全部設備。
  if p_payload ? 'codes' and jsonb_typeof(p_payload->'codes')<>'null' then
    if jsonb_typeof(p_payload->'codes')<>'array' or jsonb_array_length(p_payload->'codes')>5000
      or exists(select from jsonb_array_elements(p_payload->'codes') c where jsonb_typeof(c)<>'string' or char_length(c#>>'{}') not between 1 and 80)
      then raise exception '同步設定格式不正確。'; end if;
    v_codes:=array(select distinct lower(btrim(c#>>'{}')) from jsonb_array_elements(p_payload->'codes') c);
  end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  select * into v_project from public.projects where id=p_project_id and deleted_at is null;
  if not found then raise exception '找不到施工工作內容。'; end if;
  select * into v_customer from public.customers where id=v_project.customer_id and deleted_at is null;
  if not found then raise exception '此工作內容沒有有效的客戶，無法同步到案場承攬系統。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',v_customer.id));
  -- 只讀取使用者看得到的施工規劃，且至少要能管理其中一筆清冊。
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  if not exists(select from jsonb_array_elements(v_scope) p where p->>'project_id'=p_project_id::text and (p->>'can_manage')::boolean)
    then raise exception '沒有管理此案設備清冊的權限。'; end if;
  if not v_dry then
    -- 與清冊儲存（projects for update）互斥，確保寫入時讀到的是同一份清冊。
    perform 1 from public.projects where id=p_project_id for share;
    perform pg_advisory_xact_lock(hashtextextended('construction-roster-site-sync:'||p_project_id,0));
  end if;

  -- 此客戶可同步的承攬項目與使用者在案場系統的權限（與 import_site_spreadsheet_v1 相同的判斷）。
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',t.id,'code',t.code,'name',t.name,'equipment_import_template',t.equipment_import_template,
      'site_id',(select s.id from public.sites s where s.customer_id=v_customer.id and s.contract_service_type_id=t.id limit 1),
      'site_closed',coalesce((select s.status='closed' from public.sites s where s.customer_id=v_customer.id and s.contract_service_type_id=t.id limit 1),false),
      'can_create',public.has_app_permission_v1(p_actor_user_id,'site','VIEW')
        and public.has_app_permission_v1(p_actor_user_id,case when t.code='surveillance' then 'monitoring' else 'equipment' end,'VIEW')
        and public.has_app_permission_v1(p_actor_user_id,case when t.code='surveillance' then 'monitoring_import' else 'equipment' end,'CREATE'),
      'can_update',public.has_app_permission_v1(p_actor_user_id,'site','VIEW')
        and public.has_app_permission_v1(p_actor_user_id,case when t.code='surveillance' then 'monitoring' else 'equipment' end,'UPDATE')
    ) order by t.sort_order,t.name),'[]'::jsonb) into v_services
  from public.customer_contract_services c join public.contract_service_types t on t.id=c.service_type_id
  where c.customer_id=v_customer.id and c.is_active and t.is_active and t.code<>'phone_system';

  for v_key,v_value in select * from jsonb_each(v_mapping) loop
    if char_length(v_key)>160 or jsonb_typeof(v_value) not in ('string','null')
      or (jsonb_typeof(v_value)='string' and not exists(select from jsonb_array_elements(v_services) s where s->>'id'=v_value#>>'{}'))
      then raise exception '「%」選擇的承攬項目不屬於此客戶或已停用。',left(v_key,40); end if;
  end loop;

  for d in
    with plans as (
      select c.id,c.construction_date,c.drawing_points from public.construction_plans c
      join jsonb_array_elements(v_scope) p on (p->>'id')::uuid=c.id
      where c.project_id=p_project_id and c.deleted_at is null
    ), all_points as (
      select lower(btrim(e->>'code')) k,btrim(e->>'code') code,
        nullif(btrim(e->>'name'),'') name,nullif(btrim(e->>'type'),'') type,nullif(btrim(e->>'model'),'') model,
        nullif(btrim(e->>'building'),'') building,nullif(btrim(e->>'location'),'') location,nullif(btrim(e->>'note'),'') note,
        nullif(btrim(e->>'floor'),'') floor,case when pg_input_is_valid(e->>'id','uuid') then (e->>'id')::uuid end eid,
        p.construction_date,p.id plan_id,x.ord
      from plans p cross join lateral jsonb_array_elements(p.drawing_points) with ordinality x(e,ord)
      where nullif(btrim(e->>'code'),'') is not null
    ), points as (
      select * from all_points where v_codes is null or k=any(v_codes)
    ), devices as (
      -- 同編號在各主項目的值，取第一個非空白值（依施工日期與清冊順序）；設置區域依主項目保存，同樣取第一個非空白值。
      select k,
        (array_agg(code order by construction_date,plan_id,ord))[1] code,
        (array_agg(name order by construction_date,plan_id,ord) filter (where name is not null))[1] name,
        (array_agg(type order by construction_date,plan_id,ord) filter (where type is not null))[1] type,
        (array_agg(model order by construction_date,plan_id,ord) filter (where model is not null))[1] model,
        (array_agg(building order by construction_date,plan_id,ord) filter (where building is not null))[1] building,
        (array_agg(location order by construction_date,plan_id,ord) filter (where location is not null))[1] location,
        (array_agg(note order by construction_date,plan_id,ord) filter (where note is not null))[1] note,
        (array_agg(floor order by construction_date,plan_id,ord) filter (where floor is not null))[1] floor,
        (array_agg(eid order by construction_date,plan_id,ord) filter (where eid is not null))[1] eid,
        min(construction_date) first_date,min(ord) first_ord
      from points group by k
    ), equipment as (
      -- 設備識別碼 → 編號、類型（機櫃與上游設備的編號；只用使用者看得到的施工規劃）。
      select distinct on (eid) eid,code,type from all_points where eid is not null order by eid,construction_date,plan_id,ord
    ), specs as (
      select s.equipment_id,s.rack_equipment_id,s.rack_units from public.construction_equipment_specs s where s.project_id=p_project_id
    ), links as (
      select l.id,l.cable_no,l.from_equipment_id,l.to_equipment_id,l.created_at from public.construction_cable_links l
      where l.project_id=p_project_id and l.deleted_at is null
    ), code_keys as (
      -- 設備目前與過去的編號（與昇位圖相同：線路編號等於這些編號時依清冊編號）。
      select h.equipment_id eid,lower(btrim(x.code)) code from public.construction_equipment_code_changes h
        cross join lateral (values (h.old_code),(h.new_code)) x(code) where h.project_id=p_project_id
    )
    select g.*,
      left(cable.no,120) cable_no,left(cabinet.no,160) cabinet
    from devices g
    left join lateral (
      select string_agg(n.no,'、' order by n.grp,n.seq) no from (
        select r.grp,r.seq,case when r.grp=0 and r.total>1 then g.code||'-'||r.seq when r.grp=0 then g.code else r.cable_no end no
        from (
          select l.cable_no,case when roster.yes then 0 else 1 end grp,
            row_number() over (partition by roster.yes order by case when roster.yes then null else lower(l.cable_no) end,l.created_at,l.id) seq,
            count(*) over (partition by roster.yes) total
          from links l
          cross join lateral (select nullif(btrim(coalesce(l.cable_no,'')),'') is null or exists(
              select from (select lower(g.code) code union select c.code from code_keys c where c.eid=g.eid) ck
              where ck.code<>'' and (lower(l.cable_no)=ck.code or (left(lower(l.cable_no),char_length(ck.code)+1)=ck.code||'-'
                and substr(lower(l.cable_no),char_length(ck.code)+2) ~ '^[0-9]+$'))) yes) roster
          where g.eid is not null and l.from_equipment_id=g.eid
        ) r
      ) n
    ) cable on true
    left join lateral (
      select coalesce(
        (select r.code from specs s join equipment r on r.eid=s.rack_equipment_id where s.equipment_id=g.eid),
        (select string_agg(distinct x.code,'、' order by x.code) from (
          select case when coalesce(ts.rack_units,0)>0 or coalesce(t.type,'') ~* '(機櫃|rack)' then t.code
            -- 終端設備（不是配線節點）才沿用所接設備的安裝機櫃；配線節點的判斷與昇位圖相同：類型屬於機房／機櫃／交換器等，或有其他設備接到它。
            when not (coalesce(g.type,'') ~* '(機房|電信室|配線架|機櫃|rack|\ymdf\y|\yidf\y|弱電箱|接線箱|收容箱|交換器|switch|集線器|控制器|控制主機|錄影主機|\ynvr\y|主機|擴大機)'
              or exists(select from links i where i.to_equipment_id=g.eid)) then tr.code end code
          from links l join equipment t on t.eid=l.to_equipment_id
          left join specs ts on ts.equipment_id=l.to_equipment_id
          left join equipment tr on tr.eid=ts.rack_equipment_id
          where g.eid is not null and l.from_equipment_id=g.eid
        ) x where x.code is not null)
      ) no
    ) cabinet on true
    order by g.first_date,g.first_ord,g.k
  loop
    v_action:=null;v_reason:=null;v_fields:='{}';v_existing:=null;v_service:=null;v_site_id:=null;v_matches:=0;v_conflict:=false;
    v_service_id:=nullif(v_mapping->>coalesce(d.type,''),'')::uuid;
    select e into v_service from jsonb_array_elements(v_services) as t(e) where e->>'id'=v_service_id::text;
    v_surveillance:=v_service->>'code'='surveillance';
    -- 案場系統的監控設備分主機、攝影機、集線器；其他承攬項目不分種類。
    v_device_type:=case when not coalesce(v_surveillance,false) then null
      when coalesce(d.type,'')||' '||coalesce(d.name,'') ~* '(主機|NVR|DVR|錄影)' then 'monitoring_host'
      when coalesce(d.type,'')||' '||coalesce(d.name,'') ~* '(集線器|交換器|hub|switch|poe)' then 'hub'
      else 'camera' end;
    -- 清冊沒有名稱時以設備編號作為名稱。
    v_name:=left(coalesce(d.name,d.code),160);
    -- 建築物、樓層、設置區域各自寫入案場設備的欄位；v_place 只用於預覽顯示：重複或已被其他值包含的文字只寫一次。
    select string_agg(t,' ' order by o) into v_place from unnest(array[d.building,d.floor,d.location]) with ordinality u(t,o)
      where t is not null and not exists(select from unnest(array[d.building,d.floor,d.location]) with ordinality w(s,q)
        where s is not null and ((s<>t and position(t in s)>0) or (s=t and q<o)));
    v_location:=public.site_device_location_v1(jsonb_build_object('building_name',left(d.building,160),'floor',left(d.floor,40),'installation_location',left(d.location,160)));
    v_notes:=left(d.note,1000);
    if v_service_id is null then
      v_action:='skipped';v_reason:='未選擇承攬項目';
    elsif not (v_service->>'can_create')::boolean and not (v_service->>'can_update')::boolean then
      v_action:='skipped';v_reason:='沒有此承攬項目的案場設備權限';
    elsif (v_service->>'site_closed')::boolean then
      v_action:='skipped';v_reason:='此承攬案場已結案';
    else
      v_site_id:=coalesce((v_sites->>v_service_id::text)::uuid,(v_service->>'site_id')::uuid);
      if v_site_id is not null then
        -- 先以設備識別碼找已同步的同一台設備（修改編號後仍能對應），找不到才以編號比對既有資料並建立關聯。
        select * into v_existing from public.site_devices x where x.site_id=v_site_id and x.construction_equipment_id=d.eid
          order by x.deleted_at is not null,x.created_at limit 1;
        if v_existing.id is not null then v_matches:=1;
        else
          -- 已刪除的設備不算重複：案場重新建立相同編號的設備時，對應到現有的那一台。
          select count(*) into v_matches from public.site_devices x where x.site_id=v_site_id and lower(btrim(x.device_no))=d.k and x.deleted_at is null;
          select * into v_existing from public.site_devices x where x.site_id=v_site_id and lower(btrim(x.device_no))=d.k
            order by x.deleted_at is not null,x.created_at limit 1;
        end if;
      end if;
      if v_matches>1 then
        v_action:='skipped';v_reason:='案場系統有多筆相同編號的設備，請先在案場系統整理';
      elsif v_existing.id is not null and v_existing.deleted_at is not null then
        v_action:='skipped';v_reason:='案場系統已刪除此編號的設備，不會重新建立';
      elsif v_existing.id is not null and v_existing.construction_equipment_id is not null and v_existing.construction_equipment_id is distinct from d.eid then
        v_action:='skipped';v_reason:='案場系統已有相同編號的其他設備（來自其他工作內容），請修改設備編號後再同步';
      elsif v_existing.id is not null then
        -- 設備基本資料由清冊管理：建立關聯、設備編號與設備類型；名稱、型號、備註、網路線號、機櫃、建築物、樓層、設置區域只補空白；其餘詳細欄位由案場承攬系統管理，同步不碰。
        if v_existing.construction_equipment_id is null and d.eid is not null then v_fields:=array_append(v_fields,'link'); end if;
        if v_existing.device_no is distinct from d.code then
          if exists(select from public.site_devices x where x.site_id=v_site_id and x.id<>v_existing.id and x.deleted_at is null and lower(btrim(x.device_no))=d.k) then v_conflict:=true;
          else v_fields:=array_append(v_fields,'device_no'); end if;
        end if;
        if btrim(coalesce(v_existing.equipment_type,''))='' and d.type is not null then v_fields:=array_append(v_fields,'equipment_type'); end if;
        if btrim(coalesce(v_existing.device_name,''))='' then v_fields:=array_append(v_fields,'device_name'); end if;
        if btrim(coalesce(v_existing.device_model,''))='' and d.model is not null then v_fields:=array_append(v_fields,'device_model'); end if;
        if btrim(coalesce(v_existing.notes,''))='' and v_notes is not null then v_fields:=array_append(v_fields,'notes'); end if;
        if v_existing.device_type is null and v_device_type is not null then v_fields:=array_append(v_fields,'device_type'); end if;
        if btrim(coalesce(v_existing.network_cable_no,''))='' and d.cable_no is not null then v_fields:=array_append(v_fields,'network_cable_no'); end if;
        if btrim(coalesce(v_existing.cabinet,''))='' and d.cabinet is not null then v_fields:=array_append(v_fields,'cabinet'); end if;
        if btrim(coalesce(v_existing.building_name,''))='' and v_location->>'building_name' is not null then v_fields:=array_append(v_fields,'building_name'); end if;
        if btrim(coalesce(v_existing.floor,''))='' and v_location->>'floor' is not null then v_fields:=array_append(v_fields,'floor'); end if;
        if btrim(coalesce(v_existing.installation_location,''))='' and v_location->>'installation_location' is not null then v_fields:=array_append(v_fields,'installation_location'); end if;
        if v_conflict then v_action:='skipped';v_reason:='案場系統已有設備編號 '||d.code||'，請先在案場系統處理';
        elsif cardinality(v_fields)=0 then v_action:='unchanged';
        elsif not (v_service->>'can_update')::boolean then v_action:='skipped';v_reason:='沒有修改此承攬項目案場設備的權限';
        else v_action:='fill';
        end if;
      elsif not (v_service->>'can_create')::boolean then
        v_action:='skipped';v_reason:='沒有新增此承攬項目案場設備的權限';
      else v_action:='insert';
      end if;
    end if;

    if not v_dry and v_action='insert' then
      if v_site_id is null then
        perform public.ensure_customer_contract_site_v1(v_customer.id,v_service_id,v_actor);
        select s.id into strict v_site_id from public.sites s where s.customer_id=v_customer.id and s.contract_service_type_id=v_service_id;
        v_sites:=v_sites||jsonb_build_object(v_service_id::text,v_site_id);
      end if;
      insert into public.site_devices(site_id,project_id,construction_equipment_id,equipment_type,device_no,device_name,device_type,device_model,notes,network_cable_no,cabinet,building_name,floor,installation_location,status,source,created_by,updated_by)
      values(v_site_id,p_project_id,d.eid,d.type,d.code,v_name,v_device_type,d.model,v_notes,d.cable_no,d.cabinet,
        v_location->>'building_name',v_location->>'floor',v_location->>'installation_location','planned','construction_roster',v_actor,v_actor);
    elsif not v_dry and v_action='fill' then
      update public.site_devices x set
        device_name=case when 'device_name'=any(v_fields) then v_name else x.device_name end,
        device_model=case when 'device_model'=any(v_fields) then d.model else x.device_model end,
        notes=case when 'notes'=any(v_fields) then v_notes else x.notes end,
        device_type=case when 'device_type'=any(v_fields) then v_device_type else x.device_type end,
        device_no=case when 'device_no'=any(v_fields) then d.code else x.device_no end,
        construction_equipment_id=case when 'link'=any(v_fields) then d.eid else x.construction_equipment_id end,
        equipment_type=case when 'equipment_type'=any(v_fields) then d.type else x.equipment_type end,
        network_cable_no=case when 'network_cable_no'=any(v_fields) then d.cable_no else x.network_cable_no end,
        cabinet=case when 'cabinet'=any(v_fields) then d.cabinet else x.cabinet end,
        building_name=case when 'building_name'=any(v_fields) then v_location->>'building_name' else x.building_name end,
        floor=case when 'floor'=any(v_fields) then v_location->>'floor' else x.floor end,
        installation_location=case when 'installation_location'=any(v_fields) then v_location->>'installation_location' else x.installation_location end,
        project_id=coalesce(x.project_id,p_project_id),updated_by=v_actor
      where x.id=v_existing.id;
    end if;
    case v_action when 'insert' then v_insert:=v_insert+1; when 'fill' then v_fill:=v_fill+1; when 'unchanged' then v_unchanged:=v_unchanged+1; else v_skipped:=v_skipped+1; end case;
    v_rows:=v_rows||jsonb_build_object('code',d.code,'name',v_name,'type',d.type,'model',d.model,'location',v_place,'equipment_id',d.eid,
      'network_cable_no',d.cable_no,'cabinet',d.cabinet,
      'building_name',v_location->>'building_name','floor',v_location->>'floor','installation_location',v_location->>'installation_location',
      'service_id',v_service_id,'device_type',v_device_type,'action',v_action,'reason',v_reason,'fields',to_jsonb(v_fields));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('type',t.type,'count',t.n,'service_id',v_mapping->>t.type) order by t.n desc,t.type),'[]'::jsonb) into v_types
  from (select coalesce(r->>'type','') type,count(*) n from jsonb_array_elements(v_rows) r group by 1) t;
  return jsonb_build_object('committed',not v_dry,'project_id',p_project_id,'customer',jsonb_build_object('id',v_customer.id,'name',v_customer.name),
    'services',v_services,'types',v_types,'rows',v_rows,
    'summary',jsonb_build_object('insert',v_insert,'fill',v_fill,'unchanged',v_unchanged,'skipped',v_skipped,'total',jsonb_array_length(v_rows)));
end $function$;

notify pgrst,'reload schema';
commit;
