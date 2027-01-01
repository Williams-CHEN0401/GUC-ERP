begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- ERP 同步到案場的圖面（工程圖、昇位圖、系統拓樸）可以在案場承攬系統修改、刪除與還原，操作與權限和案場上傳的圖面相同。
-- 刪除：只在同步紀錄標記（removed_at），案場不再顯示；ERP 施工規劃的原圖、點位、圖面版本與 NAS 原檔都不受影響，可還原。
-- 修改：site_fields 只保存「與 ERP 不同」的欄位（名稱、類型、年份、建築物／樓層／區域、說明），沒有改過的欄位仍跟著 ERP 更新；不會改寫 ERP 的資料。
-- 更換檔案：以新檔案登記為案場上傳的圖面，同時刪除（標記）原本同步的這一份；ERP 原圖不變。
-- 再次同步：ERP 重新勾選已在案場刪除的圖面時，視為重新同步（清除案場的修改）；沒有勾選的維持刪除，不會自動回到案場。

alter table public.site_construction_views
  add column site_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(site_fields)='object'),
  add column removed_at timestamptz,
  add column removed_by uuid references public.app_users(id) on delete set null,
  add column updated_at timestamptz,
  add column updated_by uuid references public.app_users(id) on delete set null,
  add column row_version integer not null default 1;
create trigger site_construction_views_increment_row_version before update on public.site_construction_views
  for each row execute function public.increment_row_version();

-- 共用：一份同步圖面在 ERP 的名稱、類型、年份與位置（尚未套用案場的修改），欄位與案場上傳的圖面相同。
create function public.site_construction_view_fields_v1(p_view public.site_construction_views)
returns jsonb language sql stable security invoker set search_path='' as $$
  select case when p_view.view_type='drawing' then (
    select jsonb_build_object('title',btrim(regexp_replace(coalesce(nullif(btrim(a.title),''),a.original_name,'工程圖'),'\s+',' ','g')),'drawing_kind','drawing',
      'drawing_year',extract(year from c.construction_date)::integer,
      'category',coalesce((select jsonb_object_agg(k.key,btrim(regexp_replace(k.value,'\s+',' ','g')))
        from jsonb_each_text(case when jsonb_typeof(a.drawing_category)='object' then a.drawing_category else '{}'::jsonb end) k
        where k.key in ('building','floor','area') and btrim(k.value)<>''),'{}'::jsonb),
      'description',null)
    from public.site_assets a left join public.construction_plans c on c.id=a.construction_plan_id where a.id=p_view.drawing_asset_id)
  else (
    select jsonb_build_object('title',btrim(regexp_replace(coalesce(nullif(btrim(v.title),''),case p_view.view_type when 'riser' then '昇位圖' else '系統拓樸' end),'\s+',' ','g')),
      'drawing_kind',p_view.view_type,'drawing_year',extract(year from coalesce(v.approved_at,v.created_at) at time zone 'Asia/Taipei')::integer,
      'category','{}'::jsonb,'description',null)
    from public.construction_riser_versions v where v.id=p_view.riser_version_id) end;
$$;

-- ERP 同步視窗：published 只列案場目前看得到的圖面；removed 為已在案場刪除的，視窗不會預先勾選。
create or replace function public.construction_site_views_v1(p_actor_user_id uuid, p_project_id uuid)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_project public.projects; v_customer public.customers; v_scope jsonb; v_plans uuid[]; v_manage boolean; v_site boolean;
begin
  if not exists(select from public.app_users where id=p_actor_user_id and is_active) then raise exception '請先登入。'; end if;
  select * into v_project from public.projects where id=p_project_id and deleted_at is null;
  if not found then raise exception '找不到施工工作內容。'; end if;
  select * into v_customer from public.customers where id=v_project.customer_id and deleted_at is null;
  if not found then raise exception '此工作內容沒有有效的客戶，無法同步到案場承攬系統。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',v_customer.id));
  -- 只列出使用者看得到的施工規劃的工程圖。
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  select coalesce(array_agg((p->>'id')::uuid),'{}'::uuid[]),coalesce(bool_or(coalesce((p->>'can_manage')::boolean,false)),false) into v_plans,v_manage
    from jsonb_array_elements(v_scope) p where p->>'project_id'=p_project_id::text;
  if cardinality(v_plans)=0 then raise exception '沒有查看此案施工規劃的權限。'; end if;
  v_site:=public.has_app_permission_v1(p_actor_user_id,'site','VIEW');
  return jsonb_build_object(
    'project_id',p_project_id,
    'customer',jsonb_build_object('id',v_customer.id,'name',v_customer.name),
    'can_view_site',v_site,
    'can_manage',v_manage and v_site,
    'services',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'code',t.code,'name',t.name,'site_id',s.id,'site_closed',coalesce(s.status='closed',false)) order by t.sort_order,t.name)
      from public.customer_contract_services c join public.contract_service_types t on t.id=c.service_type_id
      left join public.sites s on s.customer_id=v_customer.id and s.contract_service_type_id=t.id
      where c.customer_id=v_customer.id and c.is_active and t.is_active and t.code<>'phone_system'),'[]'::jsonb),
    'drawings',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'title',coalesce(nullif(btrim(a.title),''),a.original_name),'original_name',a.original_name,'mime_type',a.mime_type,
        'file_size',a.file_size,'construction_plan_id',a.construction_plan_id,'plan_date',c.construction_date,'plan_content',c.content,'contract_service_type_id',a.contract_service_type_id,
        'category',a.drawing_category,'marker_count',case when jsonb_typeof(a.drawing_markers)='object' then (select count(*) from jsonb_object_keys(a.drawing_markers)) else 0 end,
        'uploaded_at',a.uploaded_at) order by c.construction_date,a.created_at,a.id)
      from public.site_assets a join public.construction_plans c on c.id=a.construction_plan_id
      where a.asset_type='drawing' and a.upload_status='uploaded' and c.project_id=p_project_id and c.deleted_at is null and a.construction_plan_id=any(v_plans)),'[]'::jsonb),
    'versions',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'version_no',v.version_no,'title',v.title,'status',v.status,'paper',v.paper,
        'view',case when v.data_summary->>'view'='topology' then 'topology' else 'riser' end,'svg_bytes',v.svg_bytes,'created_at',v.created_at,'approved_at',v.approved_at) order by v.version_no desc)
      from public.construction_riser_versions v where v.project_id=p_project_id),'[]'::jsonb),
    'published',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'site_id',x.site_id,'service_id',s.contract_service_type_id,'view_type',x.view_type,
        'drawing_asset_id',x.drawing_asset_id,'riser_version_id',x.riser_version_id,'synced_at',x.synced_at,'synced_by',coalesce(u.display_name,u.username)) order by x.synced_at,x.id)
      from public.site_construction_views x join public.sites s on s.id=x.site_id left join public.app_users u on u.id=x.synced_by
      where x.project_id=p_project_id and s.customer_id=v_customer.id and x.removed_at is null),'[]'::jsonb),
    'removed',coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'service_id',s.contract_service_type_id,'view_type',x.view_type,
        'drawing_asset_id',x.drawing_asset_id,'riser_version_id',x.riser_version_id,'removed_at',x.removed_at,'removed_by',coalesce(u.display_name,u.username)) order by x.removed_at,x.id)
      from public.site_construction_views x join public.sites s on s.id=x.site_id left join public.app_users u on u.id=x.removed_by
      where x.project_id=p_project_id and s.customer_id=v_customer.id and x.removed_at is not null),'[]'::jsonb));
end $$;

-- ERP：設定某一承攬內容的案場要顯示此案的哪些工程圖與圖面版本（以送出的選擇為準，未勾選的移除）。
-- 已在案場刪除的圖面：重新勾選＝重新同步；沒有勾選＝維持刪除（保留紀錄，案場仍可還原）。
-- payload：{service_id, drawings:[工程圖編號], riser_version_id|null, topology_version_id|null}
create or replace function public.sync_construction_site_views_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_actor text; v_project public.projects; v_customer public.customers; v_scope jsonb; v_plans uuid[]; v_manage boolean;
  v_service public.contract_service_types; v_site public.sites; v_drawings uuid[]; v_versions jsonb; v_kind text; v_version uuid; v_existing public.site_construction_views;
  v_added integer:=0; v_restored integer:=0; v_removed integer:=0; v_kept integer:=0; v_result jsonb:='{}'::jsonb;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'drawings') is distinct from 'array'
    or jsonb_array_length(p_payload->'drawings')>500
    or exists(select from jsonb_array_elements(p_payload->'drawings') e where jsonb_typeof(e)<>'string' or (e#>>'{}')!~'^[0-9a-fA-F-]{36}$')
    or coalesce(jsonb_typeof(p_payload->'riser_version_id'),'null') not in ('null','string')
    or coalesce(jsonb_typeof(p_payload->'topology_version_id'),'null') not in ('null','string')
    or coalesce(p_payload->>'service_id','')!~'^[0-9a-fA-F-]{36}$'
    then raise exception '同步設定格式不正確。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  select * into v_project from public.projects where id=p_project_id and deleted_at is null;
  if not found then raise exception '找不到施工工作內容。'; end if;
  select * into v_customer from public.customers where id=v_project.customer_id and deleted_at is null;
  if not found then raise exception '此工作內容沒有有效的客戶，無法同步到案場承攬系統。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',v_customer.id));
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  select coalesce(array_agg((p->>'id')::uuid),'{}'::uuid[]),coalesce(bool_or(coalesce((p->>'can_manage')::boolean,false)),false) into v_plans,v_manage
    from jsonb_array_elements(v_scope) p where p->>'project_id'=p_project_id::text;
  if not v_manage then raise exception '沒有管理此案設備清冊的權限。'; end if;
  if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') then raise exception '沒有案場承攬系統的權限，無法同步。'; end if;

  select t.* into v_service from public.customer_contract_services c join public.contract_service_types t on t.id=c.service_type_id
    where c.customer_id=v_customer.id and t.id=(p_payload->>'service_id')::uuid and c.is_active and t.is_active and t.code<>'phone_system';
  if not found then raise exception '選擇的承攬內容不屬於此客戶或已停用。'; end if;

  -- 與清冊儲存互斥；同一案場的圖面同步依序處理。
  perform 1 from public.projects where id=p_project_id for share;
  perform pg_advisory_xact_lock(hashtextextended('construction-site-views:'||v_customer.id||':'||v_service.id,0));
  select * into v_site from public.sites where customer_id=v_customer.id and contract_service_type_id=v_service.id;
  if found and v_site.status='closed' then raise exception '此承攬內容的案場已結案，無法同步圖面。'; end if;

  v_drawings:=array(select distinct (e#>>'{}')::uuid from jsonb_array_elements(p_payload->'drawings') e);
  if exists(select from unnest(v_drawings) d(id) where not exists(
      select from public.site_assets a join public.construction_plans c on c.id=a.construction_plan_id
      where a.id=d.id and a.asset_type='drawing' and a.upload_status='uploaded' and c.project_id=p_project_id and c.deleted_at is null and a.construction_plan_id=any(v_plans)))
    then raise exception '有工程圖已封存或不屬於此案，請重新整理後再同步。'; end if;
  v_versions:=jsonb_build_object('riser',p_payload->'riser_version_id','topology',p_payload->'topology_version_id');
  for v_kind in select unnest(array['riser','topology']) loop
    if jsonb_typeof(v_versions->v_kind)='string' then
      if (v_versions->>v_kind)!~'^[0-9a-fA-F-]{36}$' or not exists(select from public.construction_riser_versions v where v.id=(v_versions->>v_kind)::uuid and v.project_id=p_project_id
          and (case when v.data_summary->>'view'='topology' then 'topology' else 'riser' end)=v_kind)
        then raise exception '選擇的%版本不屬於此案，請重新整理後再同步。',case v_kind when 'riser' then '昇位圖' else '系統拓樸' end; end if;
    end if;
  end loop;

  if v_site.id is null then
    if cardinality(v_drawings)=0 and jsonb_typeof(v_versions->'riser') is distinct from 'string' and jsonb_typeof(v_versions->'topology') is distinct from 'string' then
      return jsonb_build_object('committed',true,'summary',jsonb_build_object('added',0,'removed',0,'kept',0,'riser','none','topology','none'),
        'state',public.construction_site_views_v1(p_actor_user_id,p_project_id));
    end if;
    v_site:=public.ensure_customer_contract_site_v1(v_customer.id,v_service.id,v_actor);
  end if;

  -- 工程圖：移除未勾選的（只處理使用者看得到的規劃，與已封存的工程圖），新增勾選但尚未同步或已在案場刪除的。
  with gone as (
    delete from public.site_construction_views x where x.site_id=v_site.id and x.project_id=p_project_id and x.view_type='drawing'
      and x.removed_at is null and x.drawing_asset_id<>all(v_drawings)
      and exists(select from public.site_assets a where a.id=x.drawing_asset_id and (a.upload_status<>'uploaded' or a.construction_plan_id=any(v_plans)))
    returning 1)
  select count(*) into v_removed from gone;
  select count(*) into v_kept from public.site_construction_views x where x.site_id=v_site.id and x.view_type='drawing' and x.removed_at is null and x.drawing_asset_id=any(v_drawings);
  with again as (
    update public.site_construction_views x set removed_at=null,removed_by=null,site_fields='{}'::jsonb,synced_by=p_actor_user_id,synced_at=now(),updated_by=p_actor_user_id
    where x.site_id=v_site.id and x.view_type='drawing' and x.removed_at is not null and x.drawing_asset_id=any(v_drawings)
    returning 1)
  select count(*) into v_restored from again;
  with added as (
    insert into public.site_construction_views(site_id,project_id,view_type,drawing_asset_id,synced_by)
    select v_site.id,p_project_id,'drawing',d.id,p_actor_user_id from unnest(v_drawings) d(id)
    where not exists(select from public.site_construction_views x where x.site_id=v_site.id and x.view_type='drawing' and x.drawing_asset_id=d.id)
    returning 1)
  select count(*) into v_added from added;
  v_added:=v_added+v_restored;

  -- 昇位圖、系統拓樸：每個案場與工作內容各保留一個版本。
  for v_kind in select unnest(array['riser','topology']) loop
    v_version:=case when jsonb_typeof(v_versions->v_kind)='string' then (v_versions->>v_kind)::uuid end;
    select * into v_existing from public.site_construction_views x where x.site_id=v_site.id and x.project_id=p_project_id and x.view_type=v_kind;
    if (v_existing.id is null or v_existing.removed_at is not null) and v_version is null then v_result:=v_result||jsonb_build_object(v_kind,'none');
    elsif v_existing.id is null then
      insert into public.site_construction_views(site_id,project_id,view_type,riser_version_id,synced_by) values(v_site.id,p_project_id,v_kind,v_version,p_actor_user_id);
      v_result:=v_result||jsonb_build_object(v_kind,'added');
    elsif v_existing.removed_at is not null then
      update public.site_construction_views set riser_version_id=v_version,removed_at=null,removed_by=null,site_fields='{}'::jsonb,synced_by=p_actor_user_id,synced_at=now(),updated_by=p_actor_user_id where id=v_existing.id;
      v_result:=v_result||jsonb_build_object(v_kind,'added');
    elsif v_version is null then
      delete from public.site_construction_views where id=v_existing.id;v_result:=v_result||jsonb_build_object(v_kind,'removed');
    elsif v_existing.riser_version_id=v_version then v_result:=v_result||jsonb_build_object(v_kind,'unchanged');
    else
      update public.site_construction_views set riser_version_id=v_version,synced_by=p_actor_user_id,synced_at=now() where id=v_existing.id;
      v_result:=v_result||jsonb_build_object(v_kind,'updated');
    end if;
    v_existing:=null;
  end loop;

  return jsonb_build_object('committed',true,'site_id',v_site.id,
    'summary',jsonb_build_object('added',v_added,'removed',v_removed,'kept',v_kept)||v_result,
    'state',public.construction_site_views_v1(p_actor_user_id,p_project_id));
end $$;

-- 案場承攬系統：此客戶此承攬內容的案場已同步的圖面清單（不含圖檔）。
-- fields 為案場顯示的名稱、類型、年份、位置與說明（ERP 的值套用案場的修改）；drawing／version 仍為 ERP 的原始資料。
-- 已刪除的只有具刪除權限的人可以列出（用於還原）。沒有傳 p_include_removed 的舊呼叫方式結果不變。
drop function public.site_construction_views_v1(uuid,uuid,uuid);
create function public.site_construction_views_v1(p_actor_user_id uuid, p_customer_id uuid, p_service_id uuid, p_include_removed boolean default false)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_site public.sites; v_removed boolean:=false;
begin
  if not exists(select from public.app_users where id=p_actor_user_id and is_active) then raise exception '請先登入。'; end if;
  if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') then raise exception '沒有案場承攬系統的查看權限。'; end if;
  if not exists(select from public.customers where id=p_customer_id and deleted_at is null) then raise exception '找不到客戶。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',p_customer_id));
  if coalesce(p_include_removed,false) then
    v_removed:=(public.site_drawing_access_v1(p_actor_user_id,p_customer_id,p_service_id)->>'can_delete')::boolean;
  end if;
  select * into v_site from public.sites where customer_id=p_customer_id and contract_service_type_id=p_service_id;
  if not found then return jsonb_build_object('site_id',null,'include_archived',v_removed,'items','[]'::jsonb); end if;
  return jsonb_build_object('site_id',v_site.id,'include_archived',v_removed,'items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',x.id,'view_type',x.view_type,'synced_at',x.synced_at,'synced_by',coalesce(u.display_name,u.username),
      'status',case when x.removed_at is null then 'uploaded' else 'archived' end,'row_version',x.row_version,
      'fields',public.site_construction_view_fields_v1(x)||x.site_fields,'edited',x.site_fields<>'{}'::jsonb,
      'removed_at',x.removed_at,'removed_by',(select coalesce(r.display_name,r.username) from public.app_users r where r.id=x.removed_by),
      'project',jsonb_build_object('id',p.id,'name',p.name,'code',p.project_code),
      'drawing',case when x.view_type='drawing' then jsonb_build_object('title',coalesce(nullif(btrim(a.title),''),a.original_name),'original_name',a.original_name,'mime_type',a.mime_type,
        'file_size',a.file_size,'plan_date',c.construction_date,'category',a.drawing_category,'uploaded_at',a.uploaded_at,
        'markers',case when jsonb_typeof(a.drawing_markers)='object' then a.drawing_markers else '{}'::jsonb end,
        'devices',coalesce((select jsonb_object_agg(lower(btrim(d.device_no)),jsonb_build_object('name',d.device_name,'type',coalesce(d.equipment_type,d.device_type)))
          from public.site_devices d where d.site_id=v_site.id and lower(btrim(d.device_no)) in (select lower(btrim(k))
            from jsonb_object_keys(case when jsonb_typeof(a.drawing_markers)='object' then a.drawing_markers else '{}'::jsonb end) k)),'{}'::jsonb)) end,
      'version',case when x.view_type<>'drawing' then jsonb_build_object('version_no',v.version_no,'title',v.title,'status',v.status,'paper',v.paper,'svg_bytes',v.svg_bytes,
        'created_at',v.created_at,'approved_at',v.approved_at,'nodes',v.data_summary->'nodes','terminals',v.data_summary->'terminals','links',v.data_summary->'links') end)
      order by p.name,p.id,case x.view_type when 'riser' then 0 when 'topology' then 1 else 2 end,c.construction_date,a.title,x.id)
    from public.site_construction_views x join public.projects p on p.id=x.project_id
    left join public.app_users u on u.id=x.synced_by
    left join public.site_assets a on a.id=x.drawing_asset_id
    left join public.construction_plans c on c.id=a.construction_plan_id
    left join public.construction_riser_versions v on v.id=x.riser_version_id
    where x.site_id=v_site.id and p.deleted_at is null and (x.view_type<>'drawing' or a.upload_status='uploaded') and (x.removed_at is null or v_removed)),'[]'::jsonb));
end $$;

-- 案場承攬系統：單一已同步圖面的內容。已在案場刪除的不提供，其餘與原本相同。
create or replace function public.site_construction_view_content_v1(p_actor_user_id uuid, p_view_id uuid)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_view public.site_construction_views; v_customer uuid; v_asset public.site_assets; v_version public.construction_riser_versions; v_svg text;
begin
  if not exists(select from public.app_users where id=p_actor_user_id and is_active) then raise exception '請先登入。'; end if;
  if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') then raise exception '沒有案場承攬系統的查看權限。'; end if;
  select * into v_view from public.site_construction_views where id=p_view_id;
  if not found then raise exception '找不到已同步的圖面。'; end if;
  select s.customer_id into v_customer from public.sites s join public.customers c on c.id=s.customer_id and c.deleted_at is null where s.id=v_view.site_id;
  if v_customer is null then raise exception '找不到已同步的圖面。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',v_customer));
  if v_view.removed_at is not null then raise exception '這份圖面已在案場承攬系統刪除。'; end if;
  if v_view.view_type='drawing' then
    select * into v_asset from public.site_assets where id=v_view.drawing_asset_id and asset_type='drawing' and upload_status='uploaded' and construction_plan_id is not null;
    if not found then raise exception '這份工程圖已在 ERP 封存。'; end if;
    -- 只回傳 ERP 讀取 NAS 原檔與檢查完整性所需的欄位。
    return jsonb_build_object('id',v_view.id,'view_type',v_view.view_type,'asset',jsonb_build_object('id',v_asset.id,'project_id',v_asset.project_id,
      'construction_plan_id',v_asset.construction_plan_id,'nas_path',v_asset.nas_path,'original_name',v_asset.original_name,'mime_type',v_asset.mime_type,
      'file_size',v_asset.file_size,'sha256',v_asset.sha256,'storage_provider','nas'));
  end if;
  select * into v_version from public.construction_riser_versions where id=v_view.riser_version_id;
  select svg into v_svg from public.construction_riser_version_snapshots where version_id=v_version.id;
  if v_svg is null then raise exception '找不到圖面版本的快照。'; end if;
  return jsonb_build_object('id',v_view.id,'view_type',v_view.view_type,'version_no',v_version.version_no,'title',v_version.title,'svg',v_svg,'svg_sha256',v_version.svg_sha256);
end $$;

-- 案場承攬系統：修改、刪除（標記）、還原一份 ERP 同步的圖面。權限與案場上傳的圖面相同（此承攬內容的設備權限與客戶私有範圍）。
-- payload：{action:'update'|'archive'|'restore', row_version, title, drawing_kind, drawing_year, category, description, file?:{NAS 上傳結果}}
create function public.manage_site_construction_view_v1(p_actor_user_id uuid, p_view_id uuid, p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_action text; v_view public.site_construction_views; v_site public.sites; v_access jsonb; v_fields jsonb; v_base jsonb; v_changes jsonb; v_registered jsonb;
  v_saved public.site_construction_views;
begin
  v_action:=p_payload->>'action';
  if jsonb_typeof(p_payload) is distinct from 'object' or v_action is null or v_action not in ('update','archive','restore')
    or jsonb_typeof(p_payload->'row_version') is distinct from 'number' or (p_payload->>'row_version')!~'^\d{1,9}$'
    or coalesce(jsonb_typeof(p_payload->'file'),'null') not in ('object','null') then raise exception '請重新讀取圖面後再操作。'; end if;
  select * into v_view from public.site_construction_views where id=p_view_id for update;
  if not found then raise exception '找不到 ERP 同步的圖面，請重新讀取。'; end if;
  select * into v_site from public.sites where id=v_view.site_id;
  if not found then raise exception '找不到 ERP 同步的圖面，請重新讀取。'; end if;
  v_access:=public.site_drawing_access_v1(p_actor_user_id,v_site.customer_id,v_site.contract_service_type_id);
  if v_action='update' and not (v_access->>'can_update')::boolean then raise exception '沒有修改案場圖面的權限。'; end if;
  if v_action<>'update' and not (v_access->>'can_delete')::boolean then raise exception '沒有刪除案場圖面的權限。'; end if;
  if v_view.row_version<>(p_payload->>'row_version')::integer then raise exception '這份圖面已被其他使用者更新，請重新讀取。'; end if;
  if v_action in ('update','archive') and v_view.removed_at is not null then raise exception '這份圖面已刪除，請先還原。'; end if;
  if v_action='restore' and v_view.removed_at is null then raise exception '這份圖面沒有被刪除，不需要還原。'; end if;
  if v_action='restore' and v_view.view_type='drawing' and not exists(select from public.site_assets a where a.id=v_view.drawing_asset_id and a.upload_status='uploaded') then
    raise exception '這份工程圖已在 ERP 封存，無法還原。'; end if;

  -- 操作紀錄記下是誰修改、刪除或還原。
  perform set_config('app.actor',(select username from public.app_users where id=p_actor_user_id),true);
  if v_action='update' then
    v_fields:=public.site_drawing_fields_v1(p_payload);
    if jsonb_typeof(p_payload->'file')='object' then
      -- 更換檔案：新檔案成為案場上傳的圖面（需要新增權限），同步的這一份標記為刪除；兩者在同一交易完成。
      v_registered:=public.register_site_drawings_v1(p_actor_user_id,v_site.customer_id,v_site.contract_service_type_id,jsonb_build_array((p_payload->'file')||v_fields));
      update public.site_construction_views set removed_at=now(),removed_by=p_actor_user_id,updated_by=p_actor_user_id where id=v_view.id returning * into v_saved;
      return jsonb_build_object('action','replace','id',v_saved.id,'row_version',v_saved.row_version,'item',v_registered->'items'->0);
    end if;
    v_base:=public.site_construction_view_fields_v1(v_view);
    select coalesce(jsonb_object_agg(f.key,f.value),'{}'::jsonb) into v_changes from jsonb_each(v_fields) f where f.value is distinct from v_base->f.key;
    update public.site_construction_views set site_fields=v_changes,updated_by=p_actor_user_id where id=v_view.id returning * into v_saved;
  elsif v_action='archive' then
    update public.site_construction_views set removed_at=now(),removed_by=p_actor_user_id,updated_by=p_actor_user_id where id=v_view.id returning * into v_saved;
  else
    update public.site_construction_views set removed_at=null,removed_by=null,updated_by=p_actor_user_id where id=v_view.id returning * into v_saved;
  end if;
  return jsonb_build_object('action',v_action,'id',v_saved.id,'row_version',v_saved.row_version,'fields',public.site_construction_view_fields_v1(v_saved)||v_saved.site_fields);
end $$;

revoke all on function public.site_construction_view_fields_v1(public.site_construction_views),public.site_construction_views_v1(uuid,uuid,uuid,boolean),
  public.manage_site_construction_view_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.site_construction_view_fields_v1(public.site_construction_views),public.site_construction_views_v1(uuid,uuid,uuid,boolean),
  public.manage_site_construction_view_v1(uuid,uuid,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
