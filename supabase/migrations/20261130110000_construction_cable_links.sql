begin;
-- 工作管理暨案場承攬第二階段（二）：弱電線路與配線關聯。
-- 線路的起點、終點與經過節點一律引用施工規劃清冊的設備識別碼（drawing_points.id），機櫃、弱電箱、交換器等配線節點
-- 也是清冊設備，不另建設備資料；昇位圖、系統拓樸與線路清冊都由此表與清冊產生。
-- 未提供的線材規格、長度、連接埠保留空白（畫面標示「待設定」），系統不自動產生。

create table public.construction_cable_links(
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete restrict,
  cable_no text check (cable_no is null or (char_length(cable_no) between 1 and 80 and cable_no=btrim(cable_no))),
  system text check (system is null or char_length(system)<=80),
  from_equipment_id uuid not null,
  from_port text check (from_port is null or char_length(from_port)<=80),
  to_equipment_id uuid not null,
  to_port text check (to_port is null or char_length(to_port)<=80),
  via_equipment_ids uuid[] not null default '{}' check (cardinality(via_equipment_ids)<=20),
  cable_type text check (cable_type is null or char_length(cable_type)<=80),
  cable_spec text check (cable_spec is null or char_length(cable_spec)<=120),
  quantity integer not null default 1 check (quantity between 1 and 1000),
  estimated_length numeric(10,2) check (estimated_length is null or estimated_length between 0 and 100000),
  actual_length numeric(10,2) check (actual_length is null or actual_length between 0 and 100000),
  status text not null default 'pending' check (status in ('pending','in_progress','completed')),
  note text check (note is null or char_length(note)<=1000),
  source text not null default 'web',
  row_version integer not null default 1,
  created_by uuid references public.app_users(id) on delete restrict,
  updated_by uuid references public.app_users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (from_equipment_id<>to_equipment_id)
);
create unique index construction_cable_links_no_uidx on public.construction_cable_links(project_id,lower(cable_no)) where deleted_at is null and cable_no is not null;
create index construction_cable_links_project_idx on public.construction_cable_links(project_id) where deleted_at is null;
create index construction_cable_links_from_idx on public.construction_cable_links(from_equipment_id) where deleted_at is null;
create index construction_cable_links_to_idx on public.construction_cable_links(to_equipment_id) where deleted_at is null;
alter table public.construction_cable_links enable row level security;
revoke all on table public.construction_cable_links from public,anon,authenticated;
grant select,insert,update on table public.construction_cable_links to service_role;
create trigger construction_cable_links_form_audit after insert or delete or update on public.construction_cable_links
  for each row execute function audit_internal.capture_form('id');

-- 線路清冊讀取：與施工規劃相同的查看權限。
create function public.construction_cable_links_v1(p_actor_user_id uuid, p_project_id uuid)
returns jsonb
language plpgsql stable
set search_path=''
as $$
declare v_scope jsonb;
begin
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  return jsonb_build_object(
    'can_manage',exists(select from jsonb_array_elements(v_scope) p where p->>'project_id'=p_project_id::text and (p->>'can_manage')::boolean),
    'links',coalesce((select jsonb_agg(to_jsonb(l)-'created_by'-'updated_by'-'deleted_at' order by l.cable_no nulls last,l.created_at,l.id)
      from public.construction_cable_links l where l.project_id=p_project_id and l.deleted_at is null),'[]'::jsonb));
end $$;

-- 線路新增、修改、刪除（同一交易、可批次）：須能管理此案至少一筆清冊；端點須為此案清冊設備；修改與刪除須符合版本。
create function public.save_construction_cable_links_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare
  v_actor text; v_scope jsonb; v_ids uuid[]; v_link jsonb; v_id uuid; v_row public.construction_cable_links; v_saved jsonb:='[]'::jsonb;
  v_from uuid; v_to uuid; v_via uuid[]; v_deleted integer:=0; v_text text; v_key text; v_limit integer;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or coalesce(jsonb_typeof(p_payload->'links'),'array')<>'array' or coalesce(jsonb_typeof(p_payload->'delete'),'array')<>'array'
    or coalesce(jsonb_array_length(p_payload->'links'),0)+coalesce(jsonb_array_length(p_payload->'delete'),0) not between 1 and 1000
    then raise exception '每次可儲存 1 至 1000 條線路。'; end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  if not exists(select from jsonb_array_elements(v_scope) p where p->>'project_id'=p_project_id::text and (p->>'can_manage')::boolean)
    then raise exception '沒有管理此案設備清冊與線路的權限。'; end if;
  select coalesce(array_agg(distinct (e->>'id')::uuid),'{}') into v_ids from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.project_id=p_project_id and c.deleted_at is null and pg_input_is_valid(e->>'id','uuid');
  perform set_config('app.actor',v_actor,true);

  for v_link in select value from jsonb_array_elements(coalesce(p_payload->'delete','[]'::jsonb)) loop
    if jsonb_typeof(v_link) is distinct from 'object' or not pg_input_is_valid(v_link->>'id','uuid') or coalesce(v_link->>'row_version','') !~ '^[0-9]+$' then raise exception '刪除的線路資料不正確。'; end if;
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
    if not pg_input_is_valid(v_link->>'from_equipment_id','uuid') or not pg_input_is_valid(v_link->>'to_equipment_id','uuid') then raise exception '請選擇線路的起點與終點設備。'; end if;
    v_from:=(v_link->>'from_equipment_id')::uuid; v_to:=(v_link->>'to_equipment_id')::uuid;
    if v_from=v_to then raise exception '線路的起點與終點不可為同一台設備。'; end if;
    if not (v_from=any(v_ids)) or not (v_to=any(v_ids)) then raise exception '線路的起點或終點不在此案的設備清冊內。'; end if;
    if v_link ? 'via_equipment_ids' and jsonb_typeof(v_link->'via_equipment_ids')<>'null' then
      if jsonb_typeof(v_link->'via_equipment_ids')<>'array' or jsonb_array_length(v_link->'via_equipment_ids')>20
        or exists(select from jsonb_array_elements_text(v_link->'via_equipment_ids') x where not pg_input_is_valid(x,'uuid') or not (x::uuid=any(v_ids)) or x::uuid in (v_from,v_to))
        then raise exception '經過節點須為此案清冊設備，且不可與起點、終點相同。'; end if;
      v_via:=array(select distinct x::uuid from jsonb_array_elements_text(v_link->'via_equipment_ids') x);
    else v_via:='{}'; end if;
    v_text:=coalesce(v_link->>'status','pending');
    if v_text not in ('pending','in_progress','completed') then raise exception '線路施工狀態不正確。'; end if;
    if v_link ? 'quantity' and (coalesce(v_link->>'quantity','') !~ '^[0-9]+$' or (v_link->>'quantity')::numeric not between 1 and 1000) then raise exception '線路數量須為 1 至 1000。'; end if;
    for v_key in select unnest(array['estimated_length','actual_length']) loop
      if nullif(v_link->>v_key,'') is not null and (not pg_input_is_valid(v_link->>v_key,'numeric') or (v_link->>v_key)::numeric not between 0 and 100000) then raise exception '線路長度須為 0 至 100000 公尺。'; end if;
    end loop;
    begin
      if nullif(v_link->>'id','') is null then
        insert into public.construction_cable_links(project_id,cable_no,system,from_equipment_id,from_port,to_equipment_id,to_port,via_equipment_ids,cable_type,cable_spec,quantity,estimated_length,actual_length,status,note,created_by,updated_by)
        values(p_project_id,nullif(btrim(v_link->>'cable_no'),''),nullif(btrim(v_link->>'system'),''),v_from,nullif(btrim(v_link->>'from_port'),''),v_to,nullif(btrim(v_link->>'to_port'),''),v_via,
          nullif(btrim(v_link->>'cable_type'),''),nullif(btrim(v_link->>'cable_spec'),''),coalesce((v_link->>'quantity')::integer,1),nullif(v_link->>'estimated_length','')::numeric,nullif(v_link->>'actual_length','')::numeric,v_text,nullif(v_link->>'note',''),p_actor_user_id,p_actor_user_id)
        returning * into v_row;
      else
        if not pg_input_is_valid(v_link->>'id','uuid') or coalesce(v_link->>'row_version','') !~ '^[0-9]+$' then raise exception '線路資料或版本不正確。'; end if;
        update public.construction_cable_links set cable_no=nullif(btrim(v_link->>'cable_no'),''),system=nullif(btrim(v_link->>'system'),''),from_equipment_id=v_from,from_port=nullif(btrim(v_link->>'from_port'),''),
          to_equipment_id=v_to,to_port=nullif(btrim(v_link->>'to_port'),''),via_equipment_ids=v_via,cable_type=nullif(btrim(v_link->>'cable_type'),''),cable_spec=nullif(btrim(v_link->>'cable_spec'),''),
          quantity=coalesce((v_link->>'quantity')::integer,1),estimated_length=nullif(v_link->>'estimated_length','')::numeric,actual_length=nullif(v_link->>'actual_length','')::numeric,
          status=v_text,note=nullif(v_link->>'note',''),updated_by=p_actor_user_id,updated_at=now(),row_version=row_version+1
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

revoke all on function public.construction_cable_links_v1(uuid,uuid),public.save_construction_cable_links_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.construction_cable_links_v1(uuid,uuid),public.save_construction_cable_links_v1(uuid,uuid,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
