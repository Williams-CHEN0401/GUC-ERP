begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 案場承攬系統的設備 Excel 匯入：已存在的設備改為「更新」，不再另外新增一台相同的設備。
-- 比對規則：同一案場（客戶＋承攬）未刪除的設備；有填設備編號時比對設備編號，未填編號時比對設備名稱
--   （去除前後空白、全形半形與大小寫視為相同）。交換器常共用名稱（例如「24路POE集線器」），所以編號優先。
-- 用來比對的欄位（編號或名稱）不會被改寫；其他欄位只覆寫 Excel 有填寫的內容，空白欄位保留原值；
--   自訂欄位只合併有填寫的項目；有填帳密才更新帳密。
-- 案場已有兩台以上相同編號（或名稱）的設備、或同一份檔案出現相同編號（或名稱）時，整批不匯入並指出列號，請先刪除重複設備。
-- 更新既有設備需要該承攬的設備修改權限（監控：monitoring UPDATE；其他：equipment UPDATE），與手動修改相同。
-- 參數、權限入口（Gateway 呼叫 import_site_spreadsheet_v1）不變；回傳另加 updated、unchanged。
-- 維修／設定紀錄（kind=history）的匯入行為不變。

alter table public.site_spreadsheet_imports
  add column updated_count integer not null default 0 check(updated_count between 0 and 1000);
alter table public.site_spreadsheet_imports
  drop constraint site_spreadsheet_imports_inserted_count_check,
  add constraint site_spreadsheet_imports_inserted_count_check check(inserted_count between 0 and 1000);
comment on column public.site_spreadsheet_imports.inserted_count is '本次 Excel 匯入新增的筆數。';
comment on column public.site_spreadsheet_imports.updated_count is '本次 Excel 匯入更新既有設備（內容有變動）的筆數。';

create function public.site_device_import_key_v1(p_value text) returns text
language sql immutable security invoker set search_path='' as $$
  select nullif(lower(regexp_replace(normalize(coalesce(p_value,''),NFKC),'^\s+|\s+$','','g')),'');
$$;
revoke all on function public.site_device_import_key_v1(text) from public,anon,authenticated;
grant execute on function public.site_device_import_key_v1(text) to service_role;

create or replace function public.import_site_spreadsheet_v1(
 p_customer_id uuid,p_service_id uuid,p_kind text,p_source_id uuid,p_file_name text,p_sheet_name text,p_file_hash text,p_request_id uuid,p_rows jsonb,p_actor_user_id uuid
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 v_actor text; v_service public.contract_service_types; v_site_id uuid; v_equipment public.equipment_registry;
 v_receipt public.site_spreadsheet_imports; v_import_id uuid; v_row jsonb; v_credential jsonb; v_device_id uuid; v_event_id uuid;
 v_count integer:=0; v_key text; v_limit integer; v_text text; v_port integer; v_type text; v_status text; v_date date;
 v_match_key text; v_by_no boolean; v_keys jsonb:='{}'; v_matches integer; v_match public.site_devices; v_new public.site_devices;
 v_can_update boolean:=false; v_ip text; v_fields jsonb; v_inserted integer:=0; v_updated integer:=0; v_unchanged integer:=0;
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
   for v_key,v_limit in select * from (values ('device_no',120),('device_name',160),('device_brand',120),('device_model',160),('network_cable_no',120),('cabinet',160),('details',4000),('notes',4000),('access_station_no',80),('serial_number',160)) fields(k,n) loop
    if v_row ? v_key and jsonb_typeof(v_row->v_key) not in ('string','null') or char_length(coalesce(v_row->>v_key,''))>v_limit then raise exception 'Excel 欄位 % 格式或長度不正確。',v_key; end if;
   end loop;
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
    insert into public.site_devices(id,site_id,device_no,device_name,device_type,device_brand,device_model,ip_address,http_port,access_station_no,network_cable_no,cabinet,details,notes,manual_url,status,serial_number,installed_on,warranty_end_on,supports_audio,resolution_width,resolution_height,fps,credential_configured,created_by,updated_by,source,spreadsheet_fields,spreadsheet_import_id)
    values(v_device_id,v_site_id,coalesce(nullif(btrim(v_row->>'device_no'),''),(case when v_service.code='surveillance' then 'MON-' when v_service.equipment_import_template='access_control' then 'ACS-' else 'DEV-' end)||lpad(nextval('public.site_device_monitoring_no_seq')::text,6,'0')),
     coalesce(btrim(v_row->>'device_name'),''),v_type,nullif(v_row->>'device_brand',''),nullif(v_row->>'device_model',''),case when nullif(v_row->>'ip_address','') is not null then host((v_row->>'ip_address')::inet) end,
     nullif(v_row->>'http_port','')::integer,nullif(v_row->>'access_station_no',''),nullif(v_row->>'network_cable_no',''),nullif(v_row->>'cabinet',''),nullif(v_row->>'details',''),nullif(v_row->>'notes',''),nullif(v_row->>'manual_url',''),coalesce(v_status,'planned'),
     nullif(v_row->>'serial_number',''),nullif(v_row->>'installed_on','')::date,nullif(v_row->>'warranty_end_on','')::date,(v_row->>'supports_audio')::boolean,
     nullif(v_row->>'resolution_width','')::integer,nullif(v_row->>'resolution_height','')::integer,nullif(v_row->>'fps','')::integer,v_credential is not null,v_actor,v_actor,'site_data',coalesce(v_row->'spreadsheet_fields','{}'),v_import_id);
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
revoke all on function public.import_site_spreadsheet_v1(uuid,uuid,text,uuid,text,text,text,uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.import_site_spreadsheet_v1(uuid,uuid,text,uuid,text,text,text,uuid,jsonb,uuid) to service_role;
notify pgrst,'reload schema';
commit;
