begin;
-- 弱電工程昇位圖第五階段：設備規格與工程檢核、線路與施工子項目關聯、手動調整版面、圖面版本管理。
-- 設備仍以施工規劃清冊（drawing_points.id）為唯一來源；規格表只存工程設計數值並以設備識別碼關聯，不另建設備資料。
-- 只新增資料表、欄位與函式，並取代 save_construction_cable_links_v1（參數與權限不變，未送新欄位時行為相同）；既有資料不變。

-- 共用：此案可查看（無權限時由 construction_scope_without_progress_v1 拒絕）與可管理（任一施工規劃可管理清冊）。
create function public.construction_project_can_manage_v1(p_actor_user_id uuid, p_project_id uuid)
returns boolean
language plpgsql stable
set search_path=''
as $$
begin
  return exists(select from jsonb_array_elements(coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb)) p
    where p->>'project_id'=p_project_id::text and (p->>'can_manage')::boolean);
end $$;
create function public.construction_project_equipment_ids_v1(p_project_id uuid)
returns uuid[]
language sql stable
set search_path=''
as $$
  select coalesce(array_agg(distinct (e->>'id')::uuid),'{}') from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
  where c.project_id=p_project_id and c.deleted_at is null and pg_input_is_valid(e->>'id','uuid');
$$;

-- 1. 設備規格（工程設計數值）：耗電功率、PoE 供電預算、連接埠數、機櫃容量（U）、設備高度（U）、安裝於哪個機櫃。
create table public.construction_equipment_specs(
  project_id uuid not null references public.projects(id) on delete restrict,
  equipment_id uuid not null,
  power_watts numeric(8,2) check (power_watts is null or power_watts between 0 and 10000),
  poe_budget_watts numeric(9,2) check (poe_budget_watts is null or poe_budget_watts between 0 and 100000),
  port_count integer check (port_count is null or port_count between 1 and 1000),
  rack_units integer check (rack_units is null or rack_units between 1 and 100),
  height_units integer check (height_units is null or height_units between 1 and 100),
  rack_equipment_id uuid,
  note text check (note is null or char_length(note)<=500),
  row_version integer not null default 1,
  updated_by uuid references public.app_users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (project_id,equipment_id),
  check (rack_equipment_id is null or rack_equipment_id<>equipment_id)
);
alter table public.construction_equipment_specs enable row level security;
revoke all on table public.construction_equipment_specs from public,anon,authenticated;
grant select,insert,update on table public.construction_equipment_specs to service_role;
create trigger construction_equipment_specs_form_audit after insert or delete or update on public.construction_equipment_specs
  for each row execute function audit_internal.capture_form('project_id,equipment_id');

-- 2. 線路：光纖芯數、關聯的施工子項目（配管、配線、測試等）。
alter table public.construction_cable_links
  add column fiber_cores integer check (fiber_cores is null or fiber_cores between 1 and 1000),
  add column construction_item_ids uuid[] not null default '{}' check (cardinality(construction_item_ids)<=20);

-- 3. 手動調整版面：各圖面元件（設備節點、設備群組）的位移，重新產生圖面時套用。
create table public.construction_riser_layouts(
  project_id uuid primary key references public.projects(id) on delete restrict,
  overrides jsonb not null default '{}'::jsonb check (jsonb_typeof(overrides)='object' and octet_length(overrides::text)<=200000),
  row_version integer not null default 1,
  updated_by uuid references public.app_users(id) on delete restrict,
  updated_at timestamptz not null default now()
);
alter table public.construction_riser_layouts enable row level security;
revoke all on table public.construction_riser_layouts from public,anon,authenticated;
grant select,insert,update on table public.construction_riser_layouts to service_role;
create trigger construction_riser_layouts_form_audit after insert or delete or update on public.construction_riser_layouts
  for each row execute function audit_internal.capture_form('project_id');

-- 4. 圖面版本：保存當時的 SVG 快照與資料摘要；核定後不可修改或刪除，異動以新版本反映。
create table public.construction_riser_versions(
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete restrict,
  version_no integer not null check (version_no between 1 and 100000),
  title text not null check (char_length(btrim(title)) between 1 and 160),
  paper text not null check (paper in ('A4','A3','A2')),
  note text check (note is null or char_length(note)<=1000),
  svg_sha256 text not null check (svg_sha256 ~ '^[0-9a-f]{64}$'),
  svg_bytes integer not null check (svg_bytes between 1 and 1500000),
  data_summary jsonb not null default '{}'::jsonb check (jsonb_typeof(data_summary)='object' and octet_length(data_summary::text)<=20000),
  status text not null default 'draft' check (status in ('draft','approved')),
  created_by uuid not null references public.app_users(id) on delete restrict,
  created_at timestamptz not null default now(),
  approved_by uuid references public.app_users(id) on delete restrict,
  approved_at timestamptz,
  unique (project_id,version_no),
  check ((status='approved')=(approved_at is not null and approved_by is not null))
);
alter table public.construction_riser_versions enable row level security;
revoke all on table public.construction_riser_versions from public,anon,authenticated;
grant select,insert,update on table public.construction_riser_versions to service_role;
create function public.guard_construction_riser_version_v1() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='DELETE' then
    if old.status='approved' then raise exception '已核定的圖面版本不可刪除。'; end if;
    return old;
  end if;
  if old.status='approved' then raise exception '已核定的圖面版本不可修改，請儲存新版本。'; end if;
  -- 草稿只允許核定（狀態、核定人、核定時間），圖面內容不可改寫。
  if (to_jsonb(new)-array['status','approved_by','approved_at']) is distinct from (to_jsonb(old)-array['status','approved_by','approved_at']) then
    raise exception '圖面版本內容不可修改，請儲存新版本。'; end if;
  return new;
end $$;
create trigger guard_construction_riser_version before update or delete on public.construction_riser_versions
  for each row execute function public.guard_construction_riser_version_v1();
create trigger construction_riser_versions_form_audit after insert or delete or update on public.construction_riser_versions
  for each row execute function audit_internal.capture_form('id');
-- 圖面快照另存（只可新增），稽核紀錄只記版本資料與快照雜湊，不重複保存整份圖檔。
create table public.construction_riser_version_snapshots(
  version_id uuid primary key references public.construction_riser_versions(id) on delete restrict,
  svg text not null check (left(svg,4)='<svg' and octet_length(svg)<=1500000)
);
alter table public.construction_riser_version_snapshots enable row level security;
revoke all on table public.construction_riser_version_snapshots from public,anon,authenticated;
grant select,insert on table public.construction_riser_version_snapshots to service_role;
create function public.guard_construction_riser_snapshot_v1() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception '圖面快照不可修改或刪除。';
end $$;
create trigger guard_construction_riser_snapshot before update or delete on public.construction_riser_version_snapshots
  for each row execute function public.guard_construction_riser_snapshot_v1();

-- 5. 讀取：線路、規格、版面、版本清單（不含 SVG），與施工規劃相同的查看權限。
create function public.construction_riser_v1(p_actor_user_id uuid, p_project_id uuid)
returns jsonb
language plpgsql stable
set search_path=''
as $$
declare v_manage boolean:=public.construction_project_can_manage_v1(p_actor_user_id,p_project_id);
begin
  return jsonb_build_object('can_manage',v_manage,
    'links',coalesce((select jsonb_agg(to_jsonb(l)-'created_by'-'updated_by'-'deleted_at' order by l.cable_no nulls last,l.created_at,l.id)
      from public.construction_cable_links l where l.project_id=p_project_id and l.deleted_at is null),'[]'::jsonb),
    'specs',coalesce((select jsonb_agg(to_jsonb(s)-'updated_by'-'project_id' order by s.equipment_id) from public.construction_equipment_specs s where s.project_id=p_project_id),'[]'::jsonb),
    'layout',coalesce((select jsonb_build_object('overrides',l.overrides,'row_version',l.row_version,'updated_at',l.updated_at) from public.construction_riser_layouts l where l.project_id=p_project_id),
      jsonb_build_object('overrides','{}'::jsonb,'row_version',null)),
    'versions',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'version_no',v.version_no,'title',v.title,'paper',v.paper,'note',v.note,'status',v.status,'data_summary',v.data_summary,
        'created_at',v.created_at,'created_by',coalesce(cu.display_name,cu.username),'approved_at',v.approved_at,'approved_by',coalesce(au.display_name,au.username),'svg_bytes',v.svg_bytes,'svg_sha256',v.svg_sha256) order by v.version_no desc)
      from public.construction_riser_versions v left join public.app_users cu on cu.id=v.created_by left join public.app_users au on au.id=v.approved_by where v.project_id=p_project_id),'[]'::jsonb));
end $$;
create function public.construction_riser_version_v1(p_actor_user_id uuid, p_project_id uuid, p_version_id uuid)
returns jsonb
language plpgsql stable
set search_path=''
as $$
declare v_row public.construction_riser_versions; v_svg text;
begin
  perform public.construction_project_can_manage_v1(p_actor_user_id,p_project_id);
  select * into v_row from public.construction_riser_versions where id=p_version_id and project_id=p_project_id;
  if not found then raise exception '找不到圖面版本。'; end if;
  select svg into v_svg from public.construction_riser_version_snapshots where version_id=v_row.id;
  return jsonb_build_object('id',v_row.id,'version_no',v_row.version_no,'title',v_row.title,'paper',v_row.paper,'status',v_row.status,'svg',v_svg,'svg_sha256',v_row.svg_sha256);
end $$;

-- 6. 儲存設備規格（批次）：設備與所屬機櫃須為此案清冊設備；既有規格須符合版本。
create function public.save_construction_equipment_specs_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_actor text; v_ids uuid[]; v_spec jsonb; v_id uuid; v_rack uuid; v_row public.construction_equipment_specs; v_saved jsonb:='[]'::jsonb;
  v_key text; v_label text; v_min numeric; v_max numeric; v_int boolean;
begin
  if jsonb_typeof(p_payload->'specs') is distinct from 'array' or jsonb_array_length(p_payload->'specs') not between 1 and 1000 then raise exception '每次可儲存 1 至 1000 筆設備規格。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  if not public.construction_project_can_manage_v1(p_actor_user_id,p_project_id) then raise exception '沒有管理此案設備清冊的權限。'; end if;
  v_ids:=public.construction_project_equipment_ids_v1(p_project_id);
  perform set_config('app.actor',v_actor,true);
  for v_spec in select value from jsonb_array_elements(p_payload->'specs') loop
    if jsonb_typeof(v_spec) is distinct from 'object' or not coalesce(pg_input_is_valid(v_spec->>'equipment_id','uuid'),false) then raise exception '設備不在此案的設備清冊內。'; end if;
    if not ((v_spec->>'equipment_id')::uuid=any(v_ids)) then raise exception '設備不在此案的設備清冊內。'; end if;
    v_id:=(v_spec->>'equipment_id')::uuid;
    if coalesce(v_spec->>'row_version','') !~ '^[0-9]*$' then raise exception '設備規格版本不正確，請重新整理。'; end if;
    v_rack:=case when nullif(v_spec->>'rack_equipment_id','') is null then null when pg_input_is_valid(v_spec->>'rack_equipment_id','uuid') then (v_spec->>'rack_equipment_id')::uuid end;
    if nullif(v_spec->>'rack_equipment_id','') is not null and (v_rack is null or not (v_rack=any(v_ids)) or v_rack=v_id) then raise exception '所屬機櫃須為此案其他清冊設備。'; end if;
    for v_key,v_label,v_min,v_max,v_int in select * from (values ('power_watts','耗電（W）',0,10000,false),('poe_budget_watts','PoE 預算（W）',0,100000,false),
        ('port_count','連接埠數',1,1000,true),('rack_units','機櫃容量（U）',1,100,true),('height_units','設備高度（U）',1,100,true)) f(k,l,lo,hi,i) loop
      if v_spec ? v_key and jsonb_typeof(v_spec->v_key) not in ('string','number','null') then raise exception '%須為數字。',v_label; end if;
      if nullif(v_spec->>v_key,'') is not null and (not pg_input_is_valid(v_spec->>v_key,'numeric') or v_int and v_spec->>v_key !~ '^[0-9]+$'
        or (v_spec->>v_key)::numeric not between v_min and v_max) then raise exception '%',v_label||'須為 '||v_min||' 至 '||v_max||case when v_int then ' 的整數' else '' end||'。'; end if;
    end loop;
    if char_length(coalesce(v_spec->>'note',''))>500 then raise exception '規格備註最多 500 字。'; end if;
    select * into v_row from public.construction_equipment_specs where project_id=p_project_id and equipment_id=v_id for update;
    if found then
      if v_row.row_version is distinct from nullif(v_spec->>'row_version','')::integer then raise exception '設備規格已被其他使用者變更，請重新整理。'; end if;
      update public.construction_equipment_specs set power_watts=nullif(v_spec->>'power_watts','')::numeric,poe_budget_watts=nullif(v_spec->>'poe_budget_watts','')::numeric,
        port_count=nullif(v_spec->>'port_count','')::numeric::integer,rack_units=nullif(v_spec->>'rack_units','')::numeric::integer,height_units=nullif(v_spec->>'height_units','')::numeric::integer,
        rack_equipment_id=v_rack,note=nullif(btrim(coalesce(v_spec->>'note','')),''),row_version=row_version+1,updated_by=p_actor_user_id,updated_at=now()
      where project_id=p_project_id and equipment_id=v_id returning * into v_row;
    else
      insert into public.construction_equipment_specs(project_id,equipment_id,power_watts,poe_budget_watts,port_count,rack_units,height_units,rack_equipment_id,note,updated_by)
      values(p_project_id,v_id,nullif(v_spec->>'power_watts','')::numeric,nullif(v_spec->>'poe_budget_watts','')::numeric,nullif(v_spec->>'port_count','')::numeric::integer,
        nullif(v_spec->>'rack_units','')::numeric::integer,nullif(v_spec->>'height_units','')::numeric::integer,v_rack,nullif(btrim(coalesce(v_spec->>'note','')),''),p_actor_user_id)
      returning * into v_row;
    end if;
    v_saved:=v_saved||(to_jsonb(v_row)-'updated_by'-'project_id');
  end loop;
  return jsonb_build_object('saved',jsonb_array_length(v_saved),'specs',v_saved);
end $$;

-- 7. 儲存版面位移（整份覆寫，版本檢查）。
create function public.save_construction_riser_layout_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_actor text; v_overrides jsonb:=p_payload->'overrides'; v_row public.construction_riser_layouts;
begin
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  -- 依序檢查（避免對非物件值取鍵）：整體為物件、每個值為只有 dx／dy 的物件、位移為數字且在範圍內。
  if jsonb_typeof(v_overrides) is distinct from 'object' or coalesce(p_payload->>'row_version','') !~ '^[0-9]*$' then raise exception '版面調整資料格式不正確。'; end if;
  if (select count(*) from jsonb_object_keys(v_overrides))>2000 or exists(select from jsonb_each(v_overrides) o where char_length(o.key) not between 1 and 600 or jsonb_typeof(o.value)<>'object')
    then raise exception '版面調整資料格式不正確。'; end if;
  if exists(select from jsonb_each(v_overrides) o where (o.value-'dx'-'dy')<>'{}'::jsonb or jsonb_typeof(o.value->'dx') is distinct from 'number' or jsonb_typeof(o.value->'dy') is distinct from 'number'
      or abs((o.value->>'dx')::numeric)>50000 or abs((o.value->>'dy')::numeric)>50000)
    then raise exception '版面調整資料格式不正確。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  if not public.construction_project_can_manage_v1(p_actor_user_id,p_project_id) then raise exception '沒有管理此案設備清冊的權限。'; end if;
  perform set_config('app.actor',v_actor,true);
  select * into v_row from public.construction_riser_layouts where project_id=p_project_id for update;
  if found then
    if v_row.row_version is distinct from nullif(p_payload->>'row_version','')::integer then raise exception '版面已被其他使用者調整，請重新整理。'; end if;
    update public.construction_riser_layouts set overrides=v_overrides,row_version=row_version+1,updated_by=p_actor_user_id,updated_at=now() where project_id=p_project_id returning * into v_row;
  else
    if nullif(p_payload->>'row_version','') is not null then raise exception '版面已被其他使用者調整，請重新整理。'; end if;
    insert into public.construction_riser_layouts(project_id,overrides,updated_by) values(p_project_id,v_overrides,p_actor_user_id) returning * into v_row;
  end if;
  return jsonb_build_object('overrides',v_row.overrides,'row_version',v_row.row_version,'updated_at',v_row.updated_at);
end $$;

-- 8. 圖面版本：儲存新版本（草稿）與核定。
create function public.save_construction_riser_version_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_actor text; v_row public.construction_riser_versions; v_no integer;
begin
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  if jsonb_typeof(p_payload->'svg') is distinct from 'string' or left(p_payload->>'svg',4)<>'<svg' or octet_length(p_payload->>'svg')>1500000 then raise exception '圖面內容不正確或超過 1.5 MB。'; end if;
  if char_length(btrim(coalesce(p_payload->>'title',''))) not between 1 and 160 or coalesce(p_payload->>'paper','') not in ('A4','A3','A2')
    or char_length(coalesce(p_payload->>'note',''))>1000 or coalesce(jsonb_typeof(p_payload->'data_summary'),'object')<>'object' then raise exception '請填寫圖面版本名稱與尺寸。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  if not public.construction_project_can_manage_v1(p_actor_user_id,p_project_id) then raise exception '沒有管理此案設備清冊的權限。'; end if;
  perform set_config('app.actor',v_actor,true);
  select coalesce(max(version_no),0)+1 into v_no from public.construction_riser_versions where project_id=p_project_id;
  insert into public.construction_riser_versions(project_id,version_no,title,paper,note,svg_sha256,svg_bytes,data_summary,created_by)
  values(p_project_id,v_no,btrim(p_payload->>'title'),p_payload->>'paper',nullif(btrim(coalesce(p_payload->>'note','')),''),
    encode(sha256(convert_to(p_payload->>'svg','UTF8')),'hex'),octet_length(p_payload->>'svg'),coalesce(p_payload->'data_summary','{}'::jsonb),p_actor_user_id)
  returning * into v_row;
  insert into public.construction_riser_version_snapshots(version_id,svg) values(v_row.id,p_payload->>'svg');
  return jsonb_build_object('id',v_row.id,'version_no',v_row.version_no,'status',v_row.status,'svg_sha256',v_row.svg_sha256);
end $$;
create function public.approve_construction_riser_version_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_actor text; v_row public.construction_riser_versions;
begin
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  if not coalesce(pg_input_is_valid(p_payload->>'id','uuid'),false) then raise exception '圖面版本不正確。'; end if;
  if not public.construction_project_can_manage_v1(p_actor_user_id,p_project_id) then raise exception '沒有管理此案設備清冊的權限。'; end if;
  perform set_config('app.actor',v_actor,true);
  select * into v_row from public.construction_riser_versions where id=(p_payload->>'id')::uuid and project_id=p_project_id for update;
  if not found then raise exception '找不到圖面版本。'; end if;
  if v_row.status='approved' then raise exception '此圖面版本已核定。'; end if;
  update public.construction_riser_versions set status='approved',approved_by=p_actor_user_id,approved_at=now() where id=v_row.id returning * into v_row;
  return jsonb_build_object('id',v_row.id,'version_no',v_row.version_no,'status',v_row.status,'approved_at',v_row.approved_at);
end $$;

-- 9. 線路儲存：增加光纖芯數與施工子項目（須為此案施工規劃的子項目）；未送這兩個欄位時，修改保留原值、新增為空白。
create or replace function public.save_construction_cable_links_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare
  v_actor text; v_ids uuid[]; v_item_ids uuid[]; v_link jsonb; v_row public.construction_cable_links; v_saved jsonb:='[]'::jsonb;
  v_from uuid; v_to uuid; v_via uuid[]; v_items uuid[]; v_cores integer; v_deleted integer:=0; v_text text; v_key text; v_limit integer;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or coalesce(jsonb_typeof(p_payload->'links'),'array')<>'array' or coalesce(jsonb_typeof(p_payload->'delete'),'array')<>'array'
    or coalesce(jsonb_array_length(p_payload->'links'),0)+coalesce(jsonb_array_length(p_payload->'delete'),0) not between 1 and 1000
    then raise exception '每次可儲存 1 至 1000 條線路。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  if not public.construction_project_can_manage_v1(p_actor_user_id,p_project_id) then raise exception '沒有管理此案設備清冊與線路的權限。'; end if;
  v_ids:=public.construction_project_equipment_ids_v1(p_project_id);
  select coalesce(array_agg(i.id),'{}') into v_item_ids from public.construction_plan_items i join public.construction_plans c on c.id=i.construction_plan_id
    where c.project_id=p_project_id and c.deleted_at is null and i.deleted_at is null;
  perform set_config('app.actor',v_actor,true);

  for v_link in select value from jsonb_array_elements(coalesce(p_payload->'delete','[]'::jsonb)) loop
    if jsonb_typeof(v_link) is distinct from 'object' or not coalesce(pg_input_is_valid(v_link->>'id','uuid'),false) or coalesce(v_link->>'row_version','') !~ '^[0-9]+$' then raise exception '刪除的線路資料不正確。'; end if;
    update public.construction_cable_links set deleted_at=now(),updated_at=now(),updated_by=p_actor_user_id,row_version=row_version+1
      where id=(v_link->>'id')::uuid and project_id=p_project_id and deleted_at is null and row_version=(v_link->>'row_version')::integer;
    if not found then raise exception '線路已被其他使用者變更或刪除，請重新整理。'; end if;
    v_deleted:=v_deleted+1;
  end loop;

  for v_link in select value from jsonb_array_elements(coalesce(p_payload->'links','[]'::jsonb)) loop
    if jsonb_typeof(v_link) is distinct from 'object' then raise exception '線路資料格式不正確。'; end if;
    for v_key,v_limit in select * from (values ('cable_no',80),('system',80),('from_port',80),('to_port',80),('cable_type',80),('cable_spec',120),('note',1000)) f(k,n) loop
      if v_link ? v_key and (jsonb_typeof(v_link->v_key) not in ('string','null') or char_length(coalesce(v_link->>v_key,''))>v_limit or coalesce(v_link->>v_key,'') ~ '[[:cntrl:]]' and v_key<>'note')
        then raise exception '線路欄位 % 格式或長度不正確。',v_key; end if;
    end loop;
    -- 空值時 pg_input_is_valid 回傳 NULL，須視為不正確（前版未處理，最後由非空限制擋下）。
    if not coalesce(pg_input_is_valid(v_link->>'from_equipment_id','uuid'),false) or not coalesce(pg_input_is_valid(v_link->>'to_equipment_id','uuid'),false) then raise exception '請選擇線路的起點與終點設備。'; end if;
    v_from:=(v_link->>'from_equipment_id')::uuid; v_to:=(v_link->>'to_equipment_id')::uuid;
    if v_from=v_to then raise exception '線路的起點與終點不可為同一台設備。'; end if;
    if not (v_from=any(v_ids)) or not (v_to=any(v_ids)) then raise exception '線路的起點或終點不在此案的設備清冊內。'; end if;
    if v_link ? 'via_equipment_ids' and jsonb_typeof(v_link->'via_equipment_ids')<>'null' then
      if jsonb_typeof(v_link->'via_equipment_ids')<>'array' or jsonb_array_length(v_link->'via_equipment_ids')>20
        or exists(select from jsonb_array_elements_text(v_link->'via_equipment_ids') x where x is null or not pg_input_is_valid(x,'uuid'))
        or exists(select from jsonb_array_elements_text(v_link->'via_equipment_ids') x where not (x::uuid=any(v_ids)) or x::uuid in (v_from,v_to))
        then raise exception '經過節點須為此案清冊設備，且不可與起點、終點相同。'; end if;
      v_via:=array(select distinct x::uuid from jsonb_array_elements_text(v_link->'via_equipment_ids') x);
    else v_via:='{}'; end if;
    v_items:=null;
    if v_link ? 'construction_item_ids' then
      if jsonb_typeof(v_link->'construction_item_ids')='null' then v_items:='{}';
      elsif jsonb_typeof(v_link->'construction_item_ids')<>'array' or jsonb_array_length(v_link->'construction_item_ids')>20
        or exists(select from jsonb_array_elements_text(v_link->'construction_item_ids') x where x is null or not pg_input_is_valid(x,'uuid'))
        or exists(select from jsonb_array_elements_text(v_link->'construction_item_ids') x where not (x::uuid=any(v_item_ids)))
        then raise exception '施工子項目須為此案施工規劃的子項目（最多 20 項）。';
      else v_items:=array(select distinct x::uuid from jsonb_array_elements_text(v_link->'construction_item_ids') x); end if;
    end if;
    v_cores:=null;
    if nullif(v_link->>'fiber_cores','') is not null then
      if coalesce(v_link->>'fiber_cores','') !~ '^[0-9]+$' or (v_link->>'fiber_cores')::numeric not between 1 and 1000 then raise exception '光纖芯數須為 1 至 1000。'; end if;
      v_cores:=(v_link->>'fiber_cores')::integer;
    end if;
    v_text:=coalesce(v_link->>'status','pending');
    if v_text not in ('pending','in_progress','completed') then raise exception '線路施工狀態不正確。'; end if;
    if v_link ? 'quantity' and (coalesce(v_link->>'quantity','') !~ '^[0-9]+$' or (v_link->>'quantity')::numeric not between 1 and 1000) then raise exception '線路數量須為 1 至 1000。'; end if;
    for v_key in select unnest(array['estimated_length','actual_length']) loop
      if nullif(v_link->>v_key,'') is not null and (not pg_input_is_valid(v_link->>v_key,'numeric') or (v_link->>v_key)::numeric not between 0 and 100000) then raise exception '線路長度須為 0 至 100000 公尺。'; end if;
    end loop;
    begin
      if nullif(v_link->>'id','') is null then
        insert into public.construction_cable_links(project_id,cable_no,system,from_equipment_id,from_port,to_equipment_id,to_port,via_equipment_ids,cable_type,cable_spec,quantity,estimated_length,actual_length,status,note,
          fiber_cores,construction_item_ids,created_by,updated_by)
        values(p_project_id,nullif(btrim(v_link->>'cable_no'),''),nullif(btrim(v_link->>'system'),''),v_from,nullif(btrim(v_link->>'from_port'),''),v_to,nullif(btrim(v_link->>'to_port'),''),v_via,
          nullif(btrim(v_link->>'cable_type'),''),nullif(btrim(v_link->>'cable_spec'),''),coalesce((v_link->>'quantity')::integer,1),nullif(v_link->>'estimated_length','')::numeric,nullif(v_link->>'actual_length','')::numeric,v_text,nullif(v_link->>'note',''),
          v_cores,coalesce(v_items,'{}'),p_actor_user_id,p_actor_user_id)
        returning * into v_row;
      else
        if not pg_input_is_valid(v_link->>'id','uuid') or coalesce(v_link->>'row_version','') !~ '^[0-9]+$' then raise exception '線路資料或版本不正確。'; end if;
        update public.construction_cable_links set cable_no=nullif(btrim(v_link->>'cable_no'),''),system=nullif(btrim(v_link->>'system'),''),from_equipment_id=v_from,from_port=nullif(btrim(v_link->>'from_port'),''),
          to_equipment_id=v_to,to_port=nullif(btrim(v_link->>'to_port'),''),via_equipment_ids=v_via,cable_type=nullif(btrim(v_link->>'cable_type'),''),cable_spec=nullif(btrim(v_link->>'cable_spec'),''),
          quantity=coalesce((v_link->>'quantity')::integer,1),estimated_length=nullif(v_link->>'estimated_length','')::numeric,actual_length=nullif(v_link->>'actual_length','')::numeric,
          status=v_text,note=nullif(v_link->>'note',''),
          fiber_cores=case when v_link ? 'fiber_cores' then v_cores else fiber_cores end,construction_item_ids=coalesce(v_items,construction_item_ids),
          updated_by=p_actor_user_id,updated_at=now(),row_version=row_version+1
        where id=(v_link->>'id')::uuid and project_id=p_project_id and deleted_at is null and row_version=(v_link->>'row_version')::integer
        returning * into v_row;
        if not found then raise exception '線路已被其他使用者變更或刪除，請重新整理。'; end if;
      end if;
    exception when unique_violation then raise exception '線路編號 % 已存在於此案。',v_link->>'cable_no';
    end;
    v_saved:=v_saved||(to_jsonb(v_row)-'created_by'-'updated_by'-'deleted_at');
  end loop;
  return jsonb_build_object('saved',jsonb_array_length(v_saved),'deleted',v_deleted,'links',v_saved);
end $$;

revoke all on function public.construction_project_can_manage_v1(uuid,uuid),public.construction_project_equipment_ids_v1(uuid),public.guard_construction_riser_version_v1(),public.guard_construction_riser_snapshot_v1(),
  public.construction_riser_v1(uuid,uuid),public.construction_riser_version_v1(uuid,uuid,uuid),public.save_construction_equipment_specs_v1(uuid,uuid,jsonb),
  public.save_construction_riser_layout_v1(uuid,uuid,jsonb),public.save_construction_riser_version_v1(uuid,uuid,jsonb),public.approve_construction_riser_version_v1(uuid,uuid,jsonb),
  public.save_construction_cable_links_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.construction_project_can_manage_v1(uuid,uuid),public.construction_project_equipment_ids_v1(uuid),
  public.construction_riser_v1(uuid,uuid),public.construction_riser_version_v1(uuid,uuid,uuid),public.save_construction_equipment_specs_v1(uuid,uuid,jsonb),
  public.save_construction_riser_layout_v1(uuid,uuid,jsonb),public.save_construction_riser_version_v1(uuid,uuid,jsonb),public.approve_construction_riser_version_v1(uuid,uuid,jsonb),
  public.save_construction_cable_links_v1(uuid,uuid,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
