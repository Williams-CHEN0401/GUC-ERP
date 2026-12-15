begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 工程圖、昇位圖、系統拓樸同步到案場承攬系統。
-- 同步只記錄「哪一份圖面給哪一個案場（客戶 × 承攬內容）」，不另外複製檔案：
--   工程圖：沿用施工規劃上傳到 NAS 的同一份工程圖（site_assets，asset_type='drawing'）與其點位；
--   昇位圖、系統拓樸：沿用昇位圖「圖面版本」已保存的 SVG 快照（construction_riser_versions，不可修改）。
-- 案場承攬系統只能檢視與下載已同步的圖面；ERP 封存的工程圖不再顯示。
-- 寫入權限與施工規劃清冊同步相同（可管理此案清冊，且有案場承攬系統查看權限）；讀取需案場承攬系統查看權限與客戶私有資料範圍。

create table public.site_construction_views(
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete restrict,
  view_type text not null check (view_type in ('drawing','riser','topology')),
  drawing_asset_id uuid references public.site_assets(id) on delete cascade,
  riser_version_id uuid references public.construction_riser_versions(id) on delete restrict,
  synced_by uuid not null references public.app_users(id) on delete restrict,
  synced_at timestamptz not null default now(),
  check ((view_type='drawing' and drawing_asset_id is not null and riser_version_id is null)
      or (view_type in ('riser','topology') and riser_version_id is not null and drawing_asset_id is null))
);
create unique index site_construction_views_drawing_uidx on public.site_construction_views(site_id,drawing_asset_id) where view_type='drawing';
create unique index site_construction_views_version_uidx on public.site_construction_views(site_id,project_id,view_type) where view_type<>'drawing';
create index site_construction_views_project_idx on public.site_construction_views(project_id);
create index site_construction_views_version_idx on public.site_construction_views(riser_version_id) where riser_version_id is not null;
create index site_construction_views_asset_idx on public.site_construction_views(drawing_asset_id) where drawing_asset_id is not null;
alter table public.site_construction_views enable row level security;
revoke all on table public.site_construction_views from public,anon,authenticated;
grant select,insert,update,delete on table public.site_construction_views to service_role;
create trigger site_construction_views_form_audit after insert or delete or update on public.site_construction_views
  for each row execute function audit_internal.capture_form('id');

-- ERP：此案可同步的承攬內容、工程圖、圖面版本與目前已同步的項目（同步視窗）。
create function public.construction_site_views_v1(p_actor_user_id uuid, p_project_id uuid)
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
      where x.project_id=p_project_id and s.customer_id=v_customer.id),'[]'::jsonb));
end $$;

-- ERP：設定某一承攬內容的案場要顯示此案的哪些工程圖與圖面版本（以送出的選擇為準，未勾選的移除）。
-- payload：{service_id, drawings:[工程圖編號], riser_version_id|null, topology_version_id|null}
create function public.sync_construction_site_views_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_actor text; v_project public.projects; v_customer public.customers; v_scope jsonb; v_plans uuid[]; v_manage boolean;
  v_service public.contract_service_types; v_site public.sites; v_drawings uuid[]; v_versions jsonb; v_kind text; v_version uuid; v_existing public.site_construction_views;
  v_added integer:=0; v_removed integer:=0; v_kept integer:=0; v_result jsonb:='{}'::jsonb;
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

  -- 工程圖：移除未勾選的（只處理使用者看得到的規劃，與已封存的工程圖），新增勾選但尚未同步的。
  with gone as (
    delete from public.site_construction_views x where x.site_id=v_site.id and x.project_id=p_project_id and x.view_type='drawing'
      and x.drawing_asset_id<>all(v_drawings)
      and exists(select from public.site_assets a where a.id=x.drawing_asset_id and (a.upload_status<>'uploaded' or a.construction_plan_id=any(v_plans)))
    returning 1)
  select count(*) into v_removed from gone;
  select count(*) into v_kept from public.site_construction_views x where x.site_id=v_site.id and x.view_type='drawing' and x.drawing_asset_id=any(v_drawings);
  with added as (
    insert into public.site_construction_views(site_id,project_id,view_type,drawing_asset_id,synced_by)
    select v_site.id,p_project_id,'drawing',d.id,p_actor_user_id from unnest(v_drawings) d(id)
    where not exists(select from public.site_construction_views x where x.site_id=v_site.id and x.view_type='drawing' and x.drawing_asset_id=d.id)
    returning 1)
  select count(*) into v_added from added;

  -- 昇位圖、系統拓樸：每個案場與工作內容各保留一個版本。
  for v_kind in select unnest(array['riser','topology']) loop
    v_version:=case when jsonb_typeof(v_versions->v_kind)='string' then (v_versions->>v_kind)::uuid end;
    select * into v_existing from public.site_construction_views x where x.site_id=v_site.id and x.project_id=p_project_id and x.view_type=v_kind;
    if v_existing.id is null and v_version is null then v_result:=v_result||jsonb_build_object(v_kind,'none');
    elsif v_existing.id is null then
      insert into public.site_construction_views(site_id,project_id,view_type,riser_version_id,synced_by) values(v_site.id,p_project_id,v_kind,v_version,p_actor_user_id);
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
create function public.site_construction_views_v1(p_actor_user_id uuid, p_customer_id uuid, p_service_id uuid)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_site public.sites;
begin
  if not exists(select from public.app_users where id=p_actor_user_id and is_active) then raise exception '請先登入。'; end if;
  if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') then raise exception '沒有案場承攬系統的查看權限。'; end if;
  if not exists(select from public.customers where id=p_customer_id and deleted_at is null) then raise exception '找不到客戶。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',p_customer_id));
  select * into v_site from public.sites where customer_id=p_customer_id and contract_service_type_id=p_service_id;
  if not found then return jsonb_build_object('site_id',null,'items','[]'::jsonb); end if;
  return jsonb_build_object('site_id',v_site.id,'items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',x.id,'view_type',x.view_type,'synced_at',x.synced_at,'synced_by',coalesce(u.display_name,u.username),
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
    where x.site_id=v_site.id and p.deleted_at is null and (x.view_type<>'drawing' or a.upload_status='uploaded')),'[]'::jsonb));
end $$;

-- 案場承攬系統：單一已同步圖面的內容。昇位圖／系統拓樸回傳 SVG 快照；工程圖回傳 NAS 讀檔所需的紀錄（由 ERP 的 NAS 服務讀取原檔）。
create function public.site_construction_view_content_v1(p_actor_user_id uuid, p_view_id uuid)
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

revoke all on function public.construction_site_views_v1(uuid,uuid),public.sync_construction_site_views_v1(uuid,uuid,jsonb),
  public.site_construction_views_v1(uuid,uuid,uuid),public.site_construction_view_content_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.construction_site_views_v1(uuid,uuid),public.sync_construction_site_views_v1(uuid,uuid,jsonb),
  public.site_construction_views_v1(uuid,uuid,uuid),public.site_construction_view_content_v1(uuid,uuid) to service_role;

notify pgrst,'reload schema';
commit;
