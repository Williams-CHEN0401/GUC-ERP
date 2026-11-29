begin;
-- 工作管理暨案場承攬第二階段（一）：設備唯一識別碼、編號異動歷程、案場設備關聯與同步欄位對應。
-- 沿用既有主資料：設備基本資料仍以施工規劃清冊（construction_plans.drawing_points）為唯一來源，
-- 每台設備（同案同編號）新增不可變更的識別碼 id；案場承攬系統 site_devices 以 construction_equipment_id 關聯，不另建設備主檔。
-- 只新增一張歷程表與兩個欄位、取代四個函式；既有資料只回填識別碼，不刪改其他內容。

-- 1. 案場設備與清冊設備的關聯、ERP 設備類型（供圖示與顯示；非監控承攬項目沒有 device_type）。
alter table public.site_devices
  add column construction_equipment_id uuid,
  add column equipment_type text check (equipment_type is null or char_length(equipment_type)<=160);
create index site_devices_construction_equipment_idx on public.site_devices(construction_equipment_id) where construction_equipment_id is not null;

-- 2. 設備編號異動歷程：保留原編號、新編號、原因、人員與同步狀態；搜尋可用舊編號找到設備。
create table public.construction_equipment_code_changes(
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete restrict,
  equipment_id uuid not null,
  old_code text not null check (char_length(old_code) between 1 and 80),
  new_code text not null check (char_length(new_code) between 1 and 80),
  reason text check (reason is null or char_length(reason)<=500),
  actor_user_id uuid not null references public.app_users(id) on delete restrict,
  changed_at timestamptz not null default now(),
  plan_count integer not null default 0,
  item_count integer not null default 0,
  drawing_count integer not null default 0,
  log_count integer not null default 0,
  site_device_count integer not null default 0,
  site_sync_status text not null check (site_sync_status in ('synced','not_synced'))
);
create index construction_equipment_code_changes_project_idx on public.construction_equipment_code_changes(project_id,changed_at desc);
create index construction_equipment_code_changes_equipment_idx on public.construction_equipment_code_changes(equipment_id);
alter table public.construction_equipment_code_changes enable row level security;
revoke all on table public.construction_equipment_code_changes from public,anon,authenticated;
grant select,insert on table public.construction_equipment_code_changes to service_role;

-- 3. 回填設備識別碼：同一案件同編號（不分大小寫）在各施工規劃共用同一個 id。只加入 id，不改其他欄位、不改版本。
with ids as (
  select c.project_id,lower(e->>'code') k,gen_random_uuid()::text id
  from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
  where not e ? 'id' group by 1,2
)
update public.construction_plans c set drawing_points=(
  select coalesce(jsonb_agg(case when p ? 'id' then p else p||jsonb_build_object('id',(select i.id from ids i where i.project_id=c.project_id and i.k=lower(p->>'code'))) end order by ord),'[]')
  from jsonb_array_elements(c.drawing_points) with ordinality t(p,ord))
where exists(select from jsonb_array_elements(c.drawing_points) e where not e ? 'id');

-- 4. 清冊驗證觸發器：允許 id（uuid）與 floor（所屬樓層）；缺少 id 時沿用原設備或同案其他施工規劃同編號的 id，否則新產生；
--    同案同 id 必須是同一個編號（修改編號流程期間除外）。其餘規則與前版相同。
create or replace function public.apply_plan_drawing_points_v1() returns trigger
language plpgsql set search_path='' as $$
declare context jsonb:=nullif(current_setting('app.plan_drawing_points',true),'')::jsonb;
  points jsonb:=context->'points'; renaming text:=nullif(current_setting('app.equipment_rename',true),'');
begin
  if context->>'id' is distinct from new.id::text or points is null then return new; end if;
  if jsonb_typeof(points)<>'array' or jsonb_array_length(points)>1000 then raise exception '每筆施工規劃最多 1000 個設備編號。'; end if;
  if exists(select 1 from jsonb_array_elements(points) p where jsonb_typeof(p->'code') is distinct from 'string'
      or length(btrim(p->>'code')) not between 1 and 80 or p->>'code'<>btrim(p->>'code')
      or jsonb_typeof(p->'location') is distinct from 'string' or length(p->>'location')>160
      or (p->>'code') ~ '[[:cntrl:]]' or (p->>'location') ~ '[[:cntrl:]]'
      or (p ? 'id' and (jsonb_typeof(p->'id') is distinct from 'string' or not pg_input_is_valid(p->>'id','uuid')))
      or (p ? 'name' and
        (jsonb_typeof(p->'name') is distinct from 'string' or length(p->>'name')>160 or (p->>'name') ~ '[[:cntrl:]]'))
      or exists(select from jsonb_each(p-'code'-'location'-'id') f where f.key not in ('name','type','model','building','floor','note')
        or jsonb_typeof(f.value) is distinct from 'string'
        or length(f.value#>>'{}')>case when f.key='note' then 500 when f.key='floor' then 40 else 160 end
        or (f.value#>>'{}') ~ '[[:cntrl:]]'))
    or exists(select 1 from jsonb_array_elements(points) p group by lower(p->>'code') having count(*)>1)
    then raise exception '設備編號格式錯誤或重複。'; end if;
  if tg_op='UPDATE' and old.drawing_points is distinct from points and exists(
    select 1 from public.site_work_logs l cross join lateral jsonb_array_elements(l.equipment_progress) e
    where l.construction_plan_id=new.id and not exists(select from jsonb_array_elements(points) p where p->>'code'=e->>'code')
  ) then raise exception '已有施工紀錄的設備編號必須保留。'; end if;
  if tg_op='UPDATE' then
    select coalesce(jsonb_agg(point||coalesce((select jsonb_object_agg(k,old_point->k) from unnest(array['id','name','type','model','building','floor','note']) k
      where not point ? k and old_point ? k),'{}'::jsonb) order by ord),'[]')
    into points from jsonb_array_elements(points) with ordinality as p(point,ord)
    left join jsonb_array_elements(old.drawing_points) as prev(old_point) on old_point->>'code'=point->>'code';
  end if;
  -- 新設備取得識別碼：同案其他施工規劃已有同編號設備時沿用，否則新產生。
  select coalesce(jsonb_agg(case when point ? 'id' then point else point||jsonb_build_object('id',coalesce(
      (select s->>'id' from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) s
        where c.project_id=new.project_id and c.id<>new.id and lower(s->>'code')=lower(point->>'code') and s ? 'id' limit 1),
      gen_random_uuid()::text)) end order by ord),'[]')
  into points from jsonb_array_elements(points) with ordinality as p(point,ord);
  if exists(select 1 from jsonb_array_elements(points) p group by p->>'id' having count(*)>1) then raise exception '設備識別碼重複，請重新開啟清冊。'; end if;
  if exists(select 1 from jsonb_array_elements(points) p join public.construction_plans c on c.project_id=new.project_id and c.id<>new.id
      cross join lateral jsonb_array_elements(c.drawing_points) s
      where s->>'id'=p->>'id' and lower(s->>'code')<>lower(p->>'code') and p->>'id' is distinct from renaming)
    then raise exception '同一台設備在各施工規劃的編號不一致，請重新開啟清冊後再儲存。'; end if;
  new.drawing_points:=points;
  return new;
end $$;

-- 5. 清冊儲存（取代前版）：所屬樓層 floor 與名稱、類型等一樣依編號同步此案各施工規劃。
CREATE OR REPLACE FUNCTION public.save_construction_roster_v1(p_actor_user_id uuid, p_plan_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  project_key uuid; selected public.construction_plans; sibling public.construction_plans;
  scope jsonb; permissions jsonb; points jsonb:=p_payload->'points'; renames jsonb; revised jsonb;
  previous_context text:=current_setting('app.plan_drawing_points',true); actor_name text; affected integer:=0;
begin
  select project_id into strict project_key from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if not exists(select from jsonb_array_elements(scope) v where v->>'id'=p_plan_id::text and (v->>'can_manage')::boolean)
    then raise exception '沒有管理設備清冊的權限。'; end if;
  if jsonb_typeof(points) is distinct from 'array' or jsonb_array_length(points)>1000
    then raise exception '清冊格式錯誤或超過 1000 筆。'; end if;
  perform 1 from public.projects where id=project_key for update;
  perform 1 from public.construction_plans where project_id=project_key and deleted_at is null order by id for update;
  select * into strict selected from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if selected.row_version is distinct from (p_payload->'versions'->>p_plan_id::text)::integer
    then raise exception '清冊已變更，請重新開啟後核對。'; end if;
  select coalesce(jsonb_object_agg(x.code,x.changes),'{}') into renames from (
    select p->>'code' code,(select jsonb_object_agg(k,p->k) from unnest(array['name','type','model','building','floor','note']) k
      where p ? k and p->k is distinct from oldp->k) changes
    from jsonb_array_elements(points) p left join jsonb_array_elements(selected.drawing_points) oldp on oldp->>'code'=p->>'code'
    where p->>'code' is not null) x where x.changes is not null;
  if exists(select from public.site_assets a cross join lateral jsonb_object_keys(a.drawing_markers) as k(code)
    where a.construction_plan_id=p_plan_id and a.upload_status='uploaded'
    and exists(select from jsonb_array_elements(selected.drawing_points) oldp where oldp->>'code'=k.code)
    and not exists(select from jsonb_array_elements(points) p where p->>'code'=k.code))
    then raise exception '請先移除工程圖上的定位，再刪除該設備。'; end if;
  select username into strict actor_name from public.app_users where id=p_actor_user_id and is_active;
  for sibling in select * from public.construction_plans where project_id=project_key and deleted_at is null order by id loop
    if sibling.id=p_plan_id then revised:=points;
    else
      if not exists(select from jsonb_array_elements(sibling.drawing_points) p where renames ? (p->>'code')) then continue; end if;
      select jsonb_agg(case when renames ? (p->>'code') then p||(renames->(p->>'code')) else p end order by ord)
        into revised from jsonb_array_elements(sibling.drawing_points) with ordinality t(p,ord);
    end if;
    if revised=sibling.drawing_points then continue; end if;
    select v into permissions from jsonb_array_elements(scope) v where v->>'id'=sibling.id::text;
    if not coalesce((permissions->>'can_manage')::boolean,false) then raise exception '此變更需要相關施工規劃的管理權限。'; end if;
    if sibling.row_version is distinct from (p_payload->'versions'->>sibling.id::text)::integer then raise exception '相關規劃已變更，請重新開啟後核對。'; end if;
    perform set_config('app.plan_drawing_points',jsonb_build_object('id',sibling.id,'points',revised)::text,true);
    update public.construction_plans set drawing_points=revised,row_version=row_version+1,updated_at=now() where id=sibling.id;
    insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
      values ('construction_plans',sibling.id,'update',jsonb_build_object('drawing_points',sibling.drawing_points),jsonb_build_object('drawing_points',revised),'web',actor_name);
    affected:=affected+1;
  end loop;
  perform set_config('app.plan_drawing_points',coalesce(previous_context,''),true);
  return jsonb_build_object('plan_count',affected);
end $function$;

-- 5b. 同步到案場承攬系統（取代前版）：以設備識別碼對應已同步設備、建立舊資料關聯、同步設備編號與設備類型；
--     名稱、型號、備註只補空白；設置位置去除重複文字；同編號但屬於其他工作內容的案場設備不合併。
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
  v_codes text[]; v_place text; v_conflict boolean; v_insert integer:=0; v_fill integer:=0; v_unchanged integer:=0; v_skipped integer:=0;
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
    ), points as (
      select lower(btrim(e->>'code')) k,btrim(e->>'code') code,
        nullif(btrim(e->>'name'),'') name,nullif(btrim(e->>'type'),'') type,nullif(btrim(e->>'model'),'') model,
        nullif(btrim(e->>'building'),'') building,nullif(btrim(e->>'location'),'') location,nullif(btrim(e->>'note'),'') note,
        nullif(btrim(e->>'floor'),'') floor,case when pg_input_is_valid(e->>'id','uuid') then (e->>'id')::uuid end eid,
        p.construction_date,p.id plan_id,x.ord
      from plans p cross join lateral jsonb_array_elements(p.drawing_points) with ordinality x(e,ord)
      where nullif(btrim(e->>'code'),'') is not null and (v_codes is null or lower(btrim(e->>'code'))=any(v_codes))
    )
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
    from points group by k order by first_date,first_ord,k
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
    -- 建築物、樓層、設置區域組成設置位置；重複或已被其他值包含的文字只寫一次（例如建築物與區域都填「行政大樓」）。
    select string_agg(t,' ' order by o) into v_place from unnest(array[d.building,d.floor,d.location]) with ordinality u(t,o)
      where t is not null and not exists(select from unnest(array[d.building,d.floor,d.location]) with ordinality w(s,q)
        where s is not null and ((s<>t and position(t in s)>0) or (s=t and q<o)));
    v_notes:=left(nullif(concat_ws('；',v_place,d.note),''),1000);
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
          select count(*) into v_matches from public.site_devices x where x.site_id=v_site_id and lower(btrim(x.device_no))=d.k;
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
        -- 設備基本資料由清冊管理：建立關聯、設備編號與設備類型；名稱、型號、備註只補空白；其餘詳細欄位由案場承攬系統管理，同步不碰。
        if v_existing.construction_equipment_id is null and d.eid is not null then v_fields:=array_append(v_fields,'link'); end if;
        if v_existing.device_no is distinct from d.code then
          if exists(select from public.site_devices x where x.site_id=v_site_id and x.id<>v_existing.id and lower(btrim(x.device_no))=d.k) then v_conflict:=true;
          else v_fields:=array_append(v_fields,'device_no'); end if;
        end if;
        if btrim(coalesce(v_existing.equipment_type,''))='' and d.type is not null then v_fields:=array_append(v_fields,'equipment_type'); end if;
        if btrim(coalesce(v_existing.device_name,''))='' then v_fields:=array_append(v_fields,'device_name'); end if;
        if btrim(coalesce(v_existing.device_model,''))='' and d.model is not null then v_fields:=array_append(v_fields,'device_model'); end if;
        if btrim(coalesce(v_existing.notes,''))='' and v_notes is not null then v_fields:=array_append(v_fields,'notes'); end if;
        if v_existing.device_type is null and v_device_type is not null then v_fields:=array_append(v_fields,'device_type'); end if;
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
      insert into public.site_devices(site_id,project_id,construction_equipment_id,equipment_type,device_no,device_name,device_type,device_model,notes,status,source,created_by,updated_by)
      values(v_site_id,p_project_id,d.eid,d.type,d.code,v_name,v_device_type,d.model,v_notes,'planned','construction_roster',v_actor,v_actor);
    elsif not v_dry and v_action='fill' then
      update public.site_devices x set
        device_name=case when 'device_name'=any(v_fields) then v_name else x.device_name end,
        device_model=case when 'device_model'=any(v_fields) then d.model else x.device_model end,
        notes=case when 'notes'=any(v_fields) then v_notes else x.notes end,
        device_type=case when 'device_type'=any(v_fields) then v_device_type else x.device_type end,
        device_no=case when 'device_no'=any(v_fields) then d.code else x.device_no end,
        construction_equipment_id=case when 'link'=any(v_fields) then d.eid else x.construction_equipment_id end,
        equipment_type=case when 'equipment_type'=any(v_fields) then d.type else x.equipment_type end,
        project_id=coalesce(x.project_id,p_project_id),updated_by=v_actor
      where x.id=v_existing.id;
    end if;
    case v_action when 'insert' then v_insert:=v_insert+1; when 'fill' then v_fill:=v_fill+1; when 'unchanged' then v_unchanged:=v_unchanged+1; else v_skipped:=v_skipped+1; end case;
    v_rows:=v_rows||jsonb_build_object('code',d.code,'name',v_name,'type',d.type,'model',d.model,'location',v_place,'equipment_id',d.eid,
      'service_id',v_service_id,'device_type',v_device_type,'action',v_action,'reason',v_reason,'fields',to_jsonb(v_fields));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('type',t.type,'count',t.n,'service_id',v_mapping->>t.type) order by t.n desc,t.type),'[]'::jsonb) into v_types
  from (select coalesce(r->>'type','') type,count(*) n from jsonb_array_elements(v_rows) r group by 1) t;
  return jsonb_build_object('committed',not v_dry,'project_id',p_project_id,'customer',jsonb_build_object('id',v_customer.id,'name',v_customer.name),
    'services',v_services,'types',v_types,'rows',v_rows,
    'summary',jsonb_build_object('insert',v_insert,'fill',v_fill,'unchanged',v_unchanged,'skipped',v_skipped,'total',jsonb_array_length(v_rows)));
end $function$;

-- 6. 修改設備編號（取代前版）：以設備識別碼辨識同一台設備，一次更新此案所有施工規劃清冊、子項目指派、工程圖定位與指定顯示設備、
--    已同步的案場承攬系統設備；已有施工紀錄的設備也可以修改：施工日誌的設備進度改為新編號（格式不變，日誌儲存驗證照舊），
--    日誌文字、日期、人員與其他內容不變；填報當時的原始編號由 construction_equipment_code_changes 依時間推得，
--    修改前的完整進度另由系統日誌（site_work_logs 表單稽核）保存。
create or replace function public.rename_construction_equipment_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare
  v_from text:=p_payload->>'from'; v_to text:=p_payload->>'to'; v_reason text:=nullif(btrim(coalesce(p_payload->>'reason','')),'');
  v_scope jsonb; v_actor text; v_plan public.construction_plans; v_revised jsonb; v_equipment text; v_log record;
  v_previous_points text:=current_setting('app.plan_drawing_points',true); v_previous_drawing text:=current_setting('app.construction_drawing_plan_id',true);
  v_previous_rename text:=current_setting('app.equipment_rename',true);
  v_plans integer:=0; v_items integer:=0; v_drawings integer:=0; v_logs integer:=0; v_devices integer:=0; v_count integer; v_device record;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload->'from') is distinct from 'string' or jsonb_typeof(p_payload->'to') is distinct from 'string'
    or jsonb_typeof(p_payload->'versions') is distinct from 'object' or (p_payload ? 'reason' and jsonb_typeof(p_payload->'reason') not in ('string','null'))
    then raise exception '請重新核對要修改的設備編號。'; end if;
  if v_to<>btrim(v_to) or char_length(v_to) not between 1 and 80 or v_to ~ '[[:cntrl:]]' then raise exception '新設備編號須為 1 至 80 字，且前後不可有空白。'; end if;
  if v_to=v_from then raise exception '新設備編號與原編號相同。'; end if;
  if char_length(coalesce(v_reason,''))>500 or coalesce(v_reason,'') ~ '[[:cntrl:]]' then raise exception '異動原因最多 500 字。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  perform 1 from public.construction_plans where project_id=p_project_id and deleted_at is null order by id for update;
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  select e->>'id' into v_equipment from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.project_id=p_project_id and c.deleted_at is null and e->>'code'=v_from limit 1;
  if v_equipment is null then raise exception '找不到設備編號 %。',v_from; end if;
  -- 新編號已屬於其他設備時阻止（不合併、不覆蓋）；只改大小寫可以。
  if exists(select from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.project_id=p_project_id and c.deleted_at is null and lower(e->>'code')=lower(v_to) and e->>'id' is distinct from v_equipment)
    then raise exception '設備編號 % 已屬於此案其他設備，不能合併或覆蓋。',v_to; end if;
  for v_plan in select * from public.construction_plans c where c.project_id=p_project_id and c.deleted_at is null
    and exists(select from jsonb_array_elements(c.drawing_points) e where e->>'id'=v_equipment) order by c.id loop
    if not exists(select from jsonb_array_elements(v_scope) v where v->>'id'=v_plan.id::text and (v->>'can_manage')::boolean)
      then raise exception '「%」沒有清冊管理權限，不能修改此設備編號。',v_plan.content; end if;
    if v_plan.row_version is distinct from (p_payload->'versions'->>v_plan.id::text)::integer then raise exception '清冊已變更，請重新開啟後再修改。'; end if;
  end loop;
  -- 已同步到案場承攬系統的設備（以識別碼關聯，舊資料以本案＋原編號）：新編號在該案場不可重複，且需要案場設備修改權限。
  for v_device in select d.id,d.site_id,t.code service_code from public.site_devices d join public.sites s on s.id=d.site_id
    left join public.contract_service_types t on t.id=s.contract_service_type_id
    where d.deleted_at is null and (d.construction_equipment_id=v_equipment::uuid or (d.construction_equipment_id is null and d.project_id=p_project_id and lower(btrim(d.device_no))=lower(v_from))) loop
    if not public.has_app_permission_v1(p_actor_user_id,case when v_device.service_code='surveillance' then 'monitoring' else 'equipment' end,'UPDATE')
      then raise exception '此設備已同步到案場承攬系統，需要案場設備修改權限才能修改編號。'; end if;
    if exists(select from public.site_devices x where x.site_id=v_device.site_id and x.id<>v_device.id and lower(btrim(x.device_no))=lower(v_to))
      then raise exception '案場承攬系統已有設備編號 %，請先在案場系統處理。',v_to; end if;
  end loop;

  -- 先更新施工日誌設備進度、子項目指派與工程圖，再更新清冊；清冊的移除同步觸發器因此不會移除改名的設備。
  for v_log in select l.id,l.equipment_progress from public.site_work_logs l join public.construction_plans c on c.id=l.construction_plan_id
    where c.project_id=p_project_id and exists(select from jsonb_array_elements(coalesce(l.equipment_progress,'[]'::jsonb)) e where e->>'code'=v_from) loop
    perform set_config('app.actor',v_actor,true);
    update public.site_work_logs set equipment_progress=(select jsonb_agg(case when e->>'code'=v_from
        then jsonb_set(e,'{code}',to_jsonb(v_to)) else e end order by ord)
      from jsonb_array_elements(v_log.equipment_progress) with ordinality t(e,ord)) where id=v_log.id;
    v_logs:=v_logs+1;
  end loop;
  update public.construction_plan_items i set equipment_codes=array_replace(i.equipment_codes,v_from,v_to),row_version=row_version+1,updated_at=now()
  where i.deleted_at is null and v_from=any(i.equipment_codes) and i.construction_plan_id in (select id from public.construction_plans where project_id=p_project_id and deleted_at is null);
  get diagnostics v_items=row_count;
  for v_plan in select * from public.construction_plans c where c.project_id=p_project_id and c.deleted_at is null order by c.id loop
    perform set_config('app.construction_drawing_plan_id',v_plan.id::text,true);
    update public.site_assets a set
      drawing_codes=case when a.drawing_codes is null then null else array_replace(a.drawing_codes,v_from,v_to) end,
      drawing_markers=case when a.drawing_markers ? v_from then (a.drawing_markers-v_from)||jsonb_build_object(v_to,a.drawing_markers->v_from) else a.drawing_markers end
    where a.construction_plan_id=v_plan.id and (v_from=any(coalesce(a.drawing_codes,'{}')) or coalesce(a.drawing_markers,'{}'::jsonb) ? v_from);
    get diagnostics v_count=row_count;v_drawings:=v_drawings+v_count;
  end loop;
  perform set_config('app.construction_drawing_plan_id',coalesce(v_previous_drawing,''),true);
  perform set_config('app.equipment_rename',v_equipment,true);
  for v_plan in select * from public.construction_plans c where c.project_id=p_project_id and c.deleted_at is null
    and exists(select from jsonb_array_elements(c.drawing_points) e where e->>'id'=v_equipment) order by c.id loop
    select jsonb_agg(case when p->>'id'=v_equipment then jsonb_set(p,'{code}',to_jsonb(v_to)) else p end order by ord) into v_revised
      from jsonb_array_elements(v_plan.drawing_points) with ordinality t(p,ord);
    perform set_config('app.plan_drawing_points',jsonb_build_object('id',v_plan.id,'points',v_revised)::text,true);
    update public.construction_plans set drawing_points=v_revised,row_version=row_version+1,updated_at=now() where id=v_plan.id;
    insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
      values ('construction_plans',v_plan.id,'update',jsonb_build_object('drawing_points',v_plan.drawing_points),jsonb_build_object('drawing_points',v_revised,'renamed_equipment',jsonb_build_object('id',v_equipment,'from',v_from,'to',v_to,'reason',v_reason)),'web',v_actor);
    v_plans:=v_plans+1;
  end loop;
  perform set_config('app.plan_drawing_points',coalesce(v_previous_points,''),true);
  perform set_config('app.equipment_rename',coalesce(v_previous_rename,''),true);
  update public.site_devices d set device_no=v_to,construction_equipment_id=coalesce(d.construction_equipment_id,v_equipment::uuid),updated_by=v_actor
  where d.deleted_at is null and (d.construction_equipment_id=v_equipment::uuid or (d.construction_equipment_id is null and d.project_id=p_project_id and lower(btrim(d.device_no))=lower(v_from)));
  get diagnostics v_devices=row_count;
  insert into public.construction_equipment_code_changes(project_id,equipment_id,old_code,new_code,reason,actor_user_id,plan_count,item_count,drawing_count,log_count,site_device_count,site_sync_status)
  values(p_project_id,v_equipment::uuid,v_from,v_to,v_reason,p_actor_user_id,v_plans,v_items,v_drawings,v_logs,v_devices,case when v_devices>0 then 'synced' else 'not_synced' end);
  return jsonb_build_object('equipment_id',v_equipment,'from',v_from,'to',v_to,'plan_count',v_plans,'item_count',v_items,'drawing_count',v_drawings,'log_count',v_logs,'site_device_count',v_devices);
end $$;

-- 7. 編號異動歷程查詢：與施工規劃相同的查看權限（construction_scope_without_progress_v1 無權限時拒絕）。
create function public.construction_equipment_code_changes_v1(p_actor_user_id uuid, p_project_id uuid)
returns jsonb
language plpgsql stable
set search_path=''
as $$
begin
  perform public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id);
  return coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'equipment_id',h.equipment_id,'old_code',h.old_code,'new_code',h.new_code,'reason',h.reason,
      'changed_at',h.changed_at,'actor',coalesce(u.display_name,u.username),'log_count',h.log_count,'site_device_count',h.site_device_count,'site_sync_status',h.site_sync_status) order by h.changed_at desc)
    from public.construction_equipment_code_changes h left join public.app_users u on u.id=h.actor_user_id where h.project_id=p_project_id),'[]'::jsonb);
end $$;
revoke all on function public.construction_equipment_code_changes_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.construction_equipment_code_changes_v1(uuid,uuid) to service_role;

notify pgrst,'reload schema';
commit;
