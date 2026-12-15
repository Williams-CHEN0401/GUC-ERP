begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 案場圖面：在案場承攬系統直接上傳的工程圖、昇位圖、系統拓樸（例如過去幾年、ERP 沒有施工規劃的案子）。
-- 檔案存放在 ERP 的 NAS：/施工規劃圖/客戶/承攬內容/案場圖面/上傳日期/檔名；索引沿用 site_assets（NAS 附件索引），歸屬案場（客戶 × 承攬內容）。
-- 刪除只封存（upload_status='archived'）：NAS 原檔與稽核紀錄保留，可還原；不提供永久刪除。
-- 權限：查看＝案場承攬系統查看權限與客戶私有範圍；新增／修改／刪除＝此承攬內容的設備權限（監控設備為 monitoring，其餘為 equipment）。
-- ERP 施工規劃同步過來的圖面（site_construction_views）不受影響，仍只能在 ERP 管理。

alter table public.site_assets add column drawing_kind text, add column drawing_year smallint;
alter table public.site_assets add constraint site_assets_drawing_kind_check
  check (drawing_kind is null or drawing_kind in ('drawing','riser','topology','other'));
alter table public.site_assets add constraint site_assets_drawing_year_check
  check (drawing_year is null or drawing_year between 1950 and 2100);
alter table public.site_assets add constraint site_assets_site_drawing_owner_check
  check (drawing_kind is null or (asset_type='drawing' and site_id is not null and project_id is null and work_log_id is null and construction_plan_id is null and nas_path is not null));
create index site_assets_site_drawings_idx on public.site_assets(site_id,uploaded_at desc,id) where drawing_kind is not null;

-- 案場圖面只能經由本檔的函式新增或修改，不能用一般附件流程改寫、改關聯或刪除（案場本身被刪除時的連帶刪除除外）。
create function public.guard_site_drawing_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if not ((TG_OP in ('UPDATE','DELETE') and old.drawing_kind is not null) or (TG_OP in ('INSERT','UPDATE') and new.drawing_kind is not null)) then
    return case when TG_OP='DELETE' then old else new end;
  end if;
  if TG_OP='DELETE' then
    if not exists(select from public.sites where id=old.site_id) then return old; end if;
    raise exception '案場圖面不能直接刪除，請在案場承攬系統按「刪除」（只從清單移除，保留 NAS 原檔）。';
  end if;
  if TG_OP='UPDATE' and (old.drawing_kind is null or new.drawing_kind is null or old.site_id is distinct from new.site_id) then
    raise exception '不能變更案場圖面的案場，或在案場圖面與其他附件之間轉換。';
  end if;
  if nullif(current_setting('app.site_drawing_site_id',true),'') is distinct from new.site_id::text then
    raise exception '案場圖面必須使用案場承攬系統的圖面流程。';
  end if;
  return new;
end $$;
create trigger guard_site_drawing before insert or update or delete on public.site_assets
  for each row execute function public.guard_site_drawing_v1();

-- 共用：登入者對此客戶 × 承攬內容的案場圖面權限。電話系統沒有圖面分頁，不提供。
create function public.site_drawing_access_v1(p_actor_user_id uuid, p_customer_id uuid, p_service_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_customer public.customers; v_service public.contract_service_types; v_site public.sites; v_module text;
begin
  if not exists(select from public.app_users where id=p_actor_user_id and is_active) then raise exception '請先登入。'; end if;
  if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') then raise exception '沒有案場承攬系統的查看權限。'; end if;
  select * into v_customer from public.customers where id=p_customer_id and deleted_at is null;
  if not found then raise exception '找不到客戶。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',v_customer.id));
  select t.* into v_service from public.customer_contract_services c join public.contract_service_types t on t.id=c.service_type_id
    where c.customer_id=v_customer.id and t.id=p_service_id and c.is_active and t.is_active and t.code<>'phone_system';
  if not found then raise exception '承攬內容不屬於此客戶或已停用。'; end if;
  v_module:=case when v_service.code='surveillance' then 'monitoring' else 'equipment' end;
  select * into v_site from public.sites where customer_id=v_customer.id and contract_service_type_id=v_service.id;
  return jsonb_build_object('customer_id',v_customer.id,'customer_name',v_customer.name,'service_id',v_service.id,'service_name',v_service.name,
    'site_id',v_site.id,'module',v_module,
    'can_create',public.has_app_permission_v1(p_actor_user_id,v_module,'CREATE'),
    'can_update',public.has_app_permission_v1(p_actor_user_id,v_module,'UPDATE'),
    'can_delete',public.has_app_permission_v1(p_actor_user_id,v_module,'DELETE'));
end $$;

-- 共用：清單與操作結果的一筆圖面（不含 NAS 路徑）。
create function public.site_drawing_item_v1(p_asset public.site_assets)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('id',p_asset.id,'title',p_asset.title,'original_name',p_asset.original_name,'mime_type',p_asset.mime_type,
    'file_size',p_asset.file_size,'sha256',p_asset.sha256,'drawing_kind',p_asset.drawing_kind,'drawing_year',p_asset.drawing_year,
    'category',p_asset.drawing_category,'description',p_asset.description,'status',p_asset.upload_status,
    'uploaded_at',p_asset.uploaded_at,'uploaded_by',coalesce((select coalesce(nullif(btrim(u.display_name),''),u.username) from public.app_users u where u.username=p_asset.uploaded_by limit 1),p_asset.uploaded_by),
    'updated_at',p_asset.updated_at,'updated_by',coalesce((select coalesce(nullif(btrim(u.display_name),''),u.username) from public.app_users u where u.username=p_asset.updated_by limit 1),p_asset.updated_by),
    'row_version',p_asset.row_version);
$$;

-- 共用：檢查圖面欄位（標題、類型、年份、建築物／樓層／區域、說明），回傳整理後的值。
create function public.site_drawing_fields_v1(p_row jsonb)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare v_title text; v_kind text; v_year integer; v_description text; v_category jsonb:='{}'::jsonb; v_key text; v_value text;
begin
  if jsonb_typeof(p_row) is distinct from 'object' then raise exception '圖面資料格式不正確。'; end if;
  if coalesce(jsonb_typeof(p_row->'title'),'null') not in ('string','null') or coalesce(jsonb_typeof(p_row->'description'),'null') not in ('string','null')
    or coalesce(jsonb_typeof(p_row->'drawing_year'),'null') not in ('number','null') or coalesce(jsonb_typeof(p_row->'category'),'null') not in ('object','null')
    then raise exception '圖面資料格式不正確。'; end if;
  v_title:=btrim(regexp_replace(coalesce(p_row->>'title',''),'\s+',' ','g'));
  if char_length(v_title) not between 1 and 160 or v_title ~ '[[:cntrl:]]' then raise exception '請填寫圖面名稱（最多 160 字）。'; end if;
  v_kind:=p_row->>'drawing_kind';
  if v_kind is null or v_kind not in ('drawing','riser','topology','other') then raise exception '請選擇圖面類型。'; end if;
  if jsonb_typeof(p_row->'drawing_year')='number' then
    if (p_row->>'drawing_year')!~'^\d{4}$' then raise exception '年份請填 1950～2100 的西元年。'; end if;
    v_year:=(p_row->>'drawing_year')::integer;
    if v_year not between 1950 and 2100 then raise exception '年份請填 1950～2100 的西元年。'; end if;
  end if;
  v_description:=nullif(btrim(coalesce(p_row->>'description','')),'');
  if char_length(coalesce(v_description,''))>1000 then raise exception '說明最多 1000 字。'; end if;
  if jsonb_typeof(p_row->'category')='object' then
    for v_key in select jsonb_object_keys(p_row->'category') loop
      if v_key not in ('building','floor','area') or coalesce(jsonb_typeof(p_row->'category'->v_key),'null') not in ('string','null') then raise exception '建築物、樓層或區域格式不正確。'; end if;
      v_value:=btrim(regexp_replace(coalesce(p_row->'category'->>v_key,''),'\s+',' ','g'));
      if char_length(v_value)>60 or v_value ~ '[[:cntrl:]]' then raise exception '建築物、樓層或區域最多 60 字。'; end if;
      if v_value<>'' then v_category:=v_category||jsonb_build_object(v_key,v_value); end if;
    end loop;
  end if;
  return jsonb_build_object('title',v_title,'drawing_kind',v_kind,'drawing_year',v_year,'category',v_category,'description',v_description);
end $$;

-- 共用：檢查 NAS 上傳結果（路徑必須在此案場的「案場圖面」資料夾、格式與大小在範圍內），回傳整理後的檔案資料。
create function public.site_drawing_file_fields_v1(p_access jsonb, p_row jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_path text; v_folder text; v_file text; v_original text; v_bytes bigint; v_day date; v_uploaded timestamptz; v_ext text;
begin
  if jsonb_typeof(p_row) is distinct from 'object' then raise exception '圖面檔案資料格式不正確。'; end if;
  v_path:=p_row->>'nas_path'; v_original:=p_row->>'original_name';
  begin
    v_bytes:=(p_row->>'file_size')::bigint; v_day:=nullif(p_row->>'log_date','')::date; v_uploaded:=nullif(p_row->>'uploaded_at','')::timestamptz;
  exception when others then raise exception '圖面檔案資料格式不正確。';
  end;
  -- 上傳可能在午夜前開始、午夜後完成；資料夾日期可為上傳當天或前一天。
  if v_day is null or v_uploaded is null or v_uploaded>statement_timestamp()+interval '5 minutes'
    or v_day not between (v_uploaded at time zone 'Asia/Taipei')::date-1 and (v_uploaded at time zone 'Asia/Taipei')::date then
    raise exception '圖面上傳日期與上傳紀錄不相符。'; end if;
  v_folder:='/施工規劃圖/'||public.construction_drawing_path_part_v1(p_access->>'customer_name')||'/'||public.construction_drawing_path_part_v1(p_access->>'service_name')
    ||'/案場圖面/'||to_char(v_day,'YYYY-MM-DD')||'/';
  v_file:=substring(coalesce(v_path,'') from length(v_folder)+1);
  v_ext:=lower(substring(coalesce(v_file,'') from '\.([A-Za-z0-9]+)$'));
  if v_path is null or left(v_path,length(v_folder))<>v_folder or v_file is null or length(v_file) not between 1 and 100
    or v_file in ('.','..') or v_file<>btrim(v_file) or v_file ~ '[[:cntrl:]\\/:*?"<>|]'
    or v_original is null or length(v_original) not between 1 and 160 or v_original ~ '[[:cntrl:]\\/]'
    or lower(v_original) !~ '\.(pdf|jpe?g|png|webp|heic|heif|dwg|dxf)$' or v_ext is null or v_ext !~ '^(pdf|jpe?g|png|webp|heic|heif|dwg|dxf)$'
    or v_bytes is null or v_bytes not between 1 and 52428800 or coalesce(p_row->>'sha256','') !~ '^[0-9a-f]{64}$' then
    raise exception '圖面檔案的格式、大小或 NAS 路徑不正確。'; end if;
  return jsonb_build_object('nas_path',v_path,'original_name',v_original,'file_size',v_bytes,'sha256',p_row->>'sha256','uploaded_at',v_uploaded,
    'mime_type',case v_ext when 'pdf' then 'application/pdf' when 'png' then 'image/png' when 'jpg' then 'image/jpeg' when 'jpeg' then 'image/jpeg'
      when 'webp' then 'image/webp' when 'heic' then 'image/heic' when 'heif' then 'image/heif' else 'application/octet-stream' end);
end $$;

-- 案場承攬系統：此客戶 × 承攬內容的案場圖面清單與權限。已刪除的只有具刪除權限的人可以列出（用於還原）。
create function public.site_drawings_v1(p_actor_user_id uuid, p_customer_id uuid, p_service_id uuid, p_include_archived boolean default false)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_access jsonb; v_archived boolean;
begin
  v_access:=public.site_drawing_access_v1(p_actor_user_id,p_customer_id,p_service_id);
  v_archived:=coalesce(p_include_archived,false) and (v_access->>'can_delete')::boolean;
  return (v_access-'customer_name'-'service_name')||jsonb_build_object('include_archived',v_archived,'items',coalesce((select jsonb_agg(public.site_drawing_item_v1(a)
      order by a.drawing_year desc nulls last,a.uploaded_at desc,a.id)
    from public.site_assets a where v_access->>'site_id' is not null and a.site_id=(v_access->>'site_id')::uuid and a.drawing_kind is not null
      and (a.upload_status='uploaded' or (v_archived and a.upload_status='archived'))),'[]'::jsonb));
end $$;

-- ERP NAS 服務：上傳前取得此案場圖面的 NAS 資料夾（同時檢查新增或修改權限）。
create function public.site_drawing_upload_context_v1(p_actor_user_id uuid, p_customer_id uuid, p_service_id uuid, p_action text,
  p_log_date date default (now() at time zone 'Asia/Taipei')::date)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_access jsonb;
begin
  if p_action is null or p_action not in ('create','update') then raise exception '圖面上傳操作不正確。'; end if;
  v_access:=public.site_drawing_access_v1(p_actor_user_id,p_customer_id,p_service_id);
  if not (v_access->>('can_'||p_action))::boolean then raise exception '沒有%案場圖面的權限。',case p_action when 'create' then '新增' else '修改' end; end if;
  if p_log_date is null then raise exception '圖面上傳日期不正確。'; end if;
  return jsonb_build_object('customer_id',v_access->>'customer_id','contract_service_type_id',v_access->>'service_id','action',p_action,'upload_root','/施工規劃圖',
    'folder_parts',jsonb_build_array(public.construction_drawing_path_part_v1(v_access->>'customer_name'),public.construction_drawing_path_part_v1(v_access->>'service_name'),
      '案場圖面',to_char(p_log_date,'YYYY-MM-DD')));
end $$;

-- 案場承攬系統：登記已寫入 NAS 的圖面（每次 1～30 份）。相同上傳結果重送時不重複建立。
create function public.register_site_drawings_v1(p_actor_user_id uuid, p_customer_id uuid, p_service_id uuid, p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_access jsonb; v_actor text; v_site public.sites; v_row jsonb; v_id uuid; v_fields jsonb; v_file jsonb; v_prior public.site_assets; v_saved public.site_assets;
  v_result jsonb:='[]'::jsonb; v_previous text;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 30 then raise exception '每次請登記 1 至 30 份圖面。'; end if;
  if exists(select from jsonb_array_elements(p_rows) r where jsonb_typeof(r) is distinct from 'object' or coalesce(r->>'id','')!~'^[0-9a-fA-F-]{36}$')
    or (select count(distinct r->>'id') from jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows)
    or (select count(distinct r->>'nas_path') from jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows) then
    raise exception '圖面登記資料含重複或缺少的檔案。'; end if;
  v_access:=public.site_drawing_access_v1(p_actor_user_id,p_customer_id,p_service_id);
  if not (v_access->>'can_create')::boolean then raise exception '沒有新增案場圖面的權限。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  perform pg_advisory_xact_lock(hashtextextended('site-drawings:'||p_customer_id||':'||p_service_id,0));
  v_site:=public.ensure_customer_contract_site_v1(p_customer_id,p_service_id,v_actor);
  v_previous:=current_setting('app.site_drawing_site_id',true);
  perform set_config('app.site_drawing_site_id',v_site.id::text,true);
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_id:=(v_row->>'id')::uuid;
    v_fields:=public.site_drawing_fields_v1(v_row);
    v_file:=public.site_drawing_file_fields_v1(v_access,v_row);
    select * into v_prior from public.site_assets a where a.id=v_id or a.nas_path=v_file->>'nas_path' limit 1 for update;
    if found then
      if v_prior.id=v_id and v_prior.nas_path=v_file->>'nas_path' and v_prior.site_id=v_site.id and v_prior.drawing_kind is not null
        and v_prior.sha256=v_file->>'sha256' and v_prior.file_size=(v_file->>'file_size')::bigint then
        v_result:=v_result||jsonb_build_array(public.site_drawing_item_v1(v_prior)); continue;
      end if;
      raise exception '此圖面編號或 NAS 路徑已屬於其他附件。';
    end if;
    insert into public.site_assets(id,site_id,contract_service_type_id,asset_type,title,description,original_name,mime_type,file_size,nas_path,
      upload_status,uploaded_by,uploaded_at,sha256,source,updated_by,drawing_kind,drawing_year,drawing_category)
    values(v_id,v_site.id,p_service_id,'drawing',v_fields->>'title',v_fields->>'description',v_file->>'original_name',v_file->>'mime_type',
      (v_file->>'file_size')::bigint,v_file->>'nas_path','uploaded',v_actor,(v_file->>'uploaded_at')::timestamptz,v_file->>'sha256','nas_webdav',v_actor,
      v_fields->>'drawing_kind',(v_fields->>'drawing_year')::smallint,v_fields->'category')
    returning * into v_saved;
    v_result:=v_result||jsonb_build_array(public.site_drawing_item_v1(v_saved));
  end loop;
  perform set_config('app.site_drawing_site_id',coalesce(v_previous,''),true);
  return jsonb_build_object('site_id',v_site.id,'items',v_result);
end $$;

-- 案場承攬系統：修改（可更換檔案，舊檔保留在 NAS）、刪除（封存）、還原。
-- payload：{action:'update'|'archive'|'restore', row_version, title, drawing_kind, drawing_year, category, description, file?:{NAS 上傳結果}}
create function public.manage_site_drawing_v1(p_actor_user_id uuid, p_asset_id uuid, p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_action text; v_asset public.site_assets; v_site public.sites; v_access jsonb; v_fields jsonb; v_file jsonb; v_saved public.site_assets;
  v_actor text; v_previous text;
begin
  v_action:=p_payload->>'action';
  if jsonb_typeof(p_payload) is distinct from 'object' or v_action is null or v_action not in ('update','archive','restore')
    or jsonb_typeof(p_payload->'row_version') is distinct from 'number' or (p_payload->>'row_version')!~'^\d+$'
    or coalesce(jsonb_typeof(p_payload->'file'),'null') not in ('object','null') then raise exception '請重新讀取圖面後再操作。'; end if;
  select * into v_asset from public.site_assets where id=p_asset_id and drawing_kind is not null for update;
  if not found then raise exception '找不到案場圖面。'; end if;
  select * into v_site from public.sites where id=v_asset.site_id;
  if not found then raise exception '找不到案場圖面。'; end if;
  v_access:=public.site_drawing_access_v1(p_actor_user_id,v_site.customer_id,v_site.contract_service_type_id);
  if v_action='update' and not (v_access->>'can_update')::boolean then raise exception '沒有修改案場圖面的權限。'; end if;
  if v_action<>'update' and not (v_access->>'can_delete')::boolean then raise exception '沒有刪除案場圖面的權限。'; end if;
  if v_asset.row_version<>(p_payload->>'row_version')::integer then raise exception '這份圖面已被其他使用者更新，請重新讀取。'; end if;
  if v_action in ('update','archive') and v_asset.upload_status<>'uploaded' then raise exception '這份圖面已刪除，請先還原。'; end if;
  if v_action='restore' and v_asset.upload_status<>'archived' then raise exception '這份圖面沒有被刪除，不需要還原。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  v_previous:=current_setting('app.site_drawing_site_id',true);
  perform set_config('app.site_drawing_site_id',v_site.id::text,true);
  if v_action='update' then
    v_fields:=public.site_drawing_fields_v1(p_payload);
    if jsonb_typeof(p_payload->'file')='object' then
      v_file:=public.site_drawing_file_fields_v1(v_access,p_payload->'file');
      if exists(select from public.site_assets a where a.nas_path=v_file->>'nas_path' and a.id<>v_asset.id) then raise exception '此 NAS 路徑已屬於其他附件。'; end if;
    end if;
    update public.site_assets a set title=v_fields->>'title',drawing_kind=v_fields->>'drawing_kind',drawing_year=(v_fields->>'drawing_year')::smallint,
      drawing_category=v_fields->'category',description=v_fields->>'description',
      original_name=coalesce(v_file->>'original_name',a.original_name),mime_type=coalesce(v_file->>'mime_type',a.mime_type),
      file_size=coalesce((v_file->>'file_size')::bigint,a.file_size),nas_path=coalesce(v_file->>'nas_path',a.nas_path),sha256=coalesce(v_file->>'sha256',a.sha256),
      uploaded_by=case when v_file is null then a.uploaded_by else v_actor end,uploaded_at=coalesce((v_file->>'uploaded_at')::timestamptz,a.uploaded_at),
      updated_by=v_actor
    where a.id=v_asset.id returning * into v_saved;
  else
    update public.site_assets a set upload_status=case v_action when 'archive' then 'archived' else 'uploaded' end,updated_by=v_actor
    where a.id=v_asset.id returning * into v_saved;
  end if;
  perform set_config('app.site_drawing_site_id',coalesce(v_previous,''),true);
  return jsonb_build_object('action',v_action,'item',public.site_drawing_item_v1(v_saved));
end $$;

-- ERP NAS 服務：讀取一份案場圖面原檔所需的紀錄（已刪除的不提供）。
create function public.site_drawing_file_v1(p_actor_user_id uuid, p_asset_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_asset public.site_assets; v_site public.sites;
begin
  select * into v_asset from public.site_assets where id=p_asset_id and drawing_kind is not null and upload_status='uploaded';
  if not found then raise exception '找不到案場圖面，或已刪除。'; end if;
  select * into v_site from public.sites where id=v_asset.site_id;
  if not found then raise exception '找不到案場圖面，或已刪除。'; end if;
  perform public.site_drawing_access_v1(p_actor_user_id,v_site.customer_id,v_site.contract_service_type_id);
  return jsonb_build_object('id',v_asset.id,'nas_path',v_asset.nas_path,'original_name',v_asset.original_name,'mime_type',v_asset.mime_type,
    'file_size',v_asset.file_size,'sha256',v_asset.sha256,'storage_provider','nas');
end $$;

revoke all on function public.guard_site_drawing_v1(),public.site_drawing_access_v1(uuid,uuid,uuid),public.site_drawing_item_v1(public.site_assets),
  public.site_drawing_fields_v1(jsonb),public.site_drawing_file_fields_v1(jsonb,jsonb),public.site_drawings_v1(uuid,uuid,uuid,boolean),
  public.site_drawing_upload_context_v1(uuid,uuid,uuid,text,date),public.register_site_drawings_v1(uuid,uuid,uuid,jsonb),
  public.manage_site_drawing_v1(uuid,uuid,jsonb),public.site_drawing_file_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.guard_site_drawing_v1(),public.site_drawing_access_v1(uuid,uuid,uuid),public.site_drawing_item_v1(public.site_assets),
  public.site_drawing_fields_v1(jsonb),public.site_drawing_file_fields_v1(jsonb,jsonb),public.site_drawings_v1(uuid,uuid,uuid,boolean),
  public.site_drawing_upload_context_v1(uuid,uuid,uuid,text,date),public.register_site_drawings_v1(uuid,uuid,uuid,jsonb),
  public.manage_site_drawing_v1(uuid,uuid,jsonb),public.site_drawing_file_v1(uuid,uuid) to service_role;

notify pgrst,'reload schema';
commit;
