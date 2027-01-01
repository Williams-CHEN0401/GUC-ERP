-- 還原 20270102090000_equipment_type_codes_name_source.sql：恢復原本的函式並移除新增的欄位、函式與縮寫表。
-- 順序：先將 ERP、案場網站與 Gateway 換回舊版，若已套用 20270102091000 則先執行該檔的還原，再執行本檔。執行前請先備份資料庫。
-- 已產生的設備編號與名稱保留（舊版可正常使用）；移除的只有名稱來源標記、清冊帶入值與縮寫表的內容。
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';
do $$ begin if to_regclass('public.roster_area_backup') is not null and exists(select from public.roster_area_backup where restored_at is null)
  then raise exception '請先還原 20270102091000_retire_roster_area.sql。'; end if; end $$;
-- 清冊移除名稱來源標記（舊版欄位檢查不接受），並補回必填的設置區域。
select set_config('app.plan_drawing_points','',true);
update public.construction_plans c set drawing_points=(select jsonb_agg((p-'name_source')||case when p ? 'location' then '{}'::jsonb else '{"location":""}'::jsonb end order by ord) from jsonb_array_elements(c.drawing_points) with ordinality x(p,ord)),row_version=row_version+1
  where exists(select from jsonb_array_elements(c.drawing_points) p where p ? 'name_source' or not p ? 'location');
CREATE OR REPLACE FUNCTION public.apply_plan_drawing_points_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    select 1 from public.construction_progress_cells_v1(new.id) e
    where not exists(select from jsonb_array_elements(points) p where p->>'code'=e->>'code')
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
end $function$
;;
CREATE OR REPLACE FUNCTION public.save_construction_roster_v1(p_actor_user_id uuid, p_plan_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  project_key uuid; selected public.construction_plans; sibling public.construction_plans;
  scope jsonb; permissions jsonb; points jsonb:=p_payload->'points'; renames jsonb; revised jsonb;
  previous_context text:=current_setting('app.plan_drawing_points',true); actor_name text; affected integer:=0;
  previous_delete text:=current_setting('app.equipment_progress_delete',true); removing text[]:='{}'; blocked text;
  v_log record; v_count integer; v_records integer:=0; v_logs integer:=0; v_cells integer:=0; deleted jsonb:='{}'::jsonb;
begin
  select project_id into strict project_key from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if not exists(select from jsonb_array_elements(scope) v where v->>'id'=p_plan_id::text and (v->>'can_manage')::boolean)
    then raise exception '沒有管理設備清冊的權限。'; end if;
  if jsonb_typeof(points) is distinct from 'array' or jsonb_array_length(points)>1000
    then raise exception '清冊格式錯誤或超過 1000 筆。'; end if;
  if p_payload ? 'delete_records' and p_payload->'delete_records' is distinct from 'null'::jsonb then
    if jsonb_typeof(p_payload->'delete_records') is distinct from 'array' or jsonb_array_length(p_payload->'delete_records')>1000
      or exists(select from jsonb_array_elements(p_payload->'delete_records') c where jsonb_typeof(c) is distinct from 'string')
      then raise exception '要連同施工紀錄刪除的設備格式錯誤。'; end if;
    removing:=array(select distinct c from jsonb_array_elements_text(p_payload->'delete_records') c);
  end if;
  perform 1 from public.projects where id=project_key for update;
  perform 1 from public.construction_plans where project_id=project_key and deleted_at is null order by id for update;
  select * into strict selected from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if selected.row_version is distinct from (p_payload->'versions'->>p_plan_id::text)::integer
    then raise exception '清冊已變更，請重新開啟後核對。'; end if;
  -- 連同施工紀錄刪除：只能是這次從本清冊移除的設備（仍在清冊或不在清冊的編號都拒絕）。
  select string_agg(c,'、') into blocked from unnest(removing) c
    where not exists(select from jsonb_array_elements(selected.drawing_points) o where o->>'code'=c)
      or exists(select from jsonb_array_elements(points) p where p->>'code'=c);
  if blocked is not null then raise exception '只能連同施工紀錄刪除這次從清冊移除的設備：%',left(blocked,300); end if;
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
  if cardinality(removing)>0 then
    perform set_config('app.actor',actor_name,true);
    perform set_config('app.equipment_progress_delete',jsonb_build_object('plan',p_plan_id,'codes',to_jsonb(removing))::text,true);
    delete from public.construction_equipment_progress r where r.construction_plan_id=p_plan_id and r.code=any(removing);
    get diagnostics v_records=row_count;
    perform set_config('app.equipment_progress_delete',coalesce(previous_delete,''),true);
    for v_log in select l.id,l.equipment_progress from public.site_work_logs l where l.construction_plan_id=p_plan_id
      and exists(select from jsonb_array_elements(coalesce(l.equipment_progress,'[]'::jsonb)) e where e->>'code'=any(removing)) order by l.id loop
      select count(*) into v_count from jsonb_array_elements(v_log.equipment_progress) e where e->>'code'=any(removing);
      update public.site_work_logs set equipment_progress=coalesce((select jsonb_agg(e order by ord)
          from jsonb_array_elements(v_log.equipment_progress) with ordinality t(e,ord) where not (e->>'code'=any(removing))),'[]'::jsonb)
        where id=v_log.id;
      v_logs:=v_logs+1; v_cells:=v_cells+v_count;
    end loop;
    deleted:=jsonb_build_object('deleted_progress',jsonb_build_object('codes',to_jsonb(removing),'record_count',v_records,'log_count',v_logs,'log_cell_count',v_cells));
  end if;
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
      values ('construction_plans',sibling.id,'update',jsonb_build_object('drawing_points',sibling.drawing_points),
        jsonb_build_object('drawing_points',revised)||case when sibling.id=p_plan_id then deleted else '{}'::jsonb end,'web',actor_name);
    affected:=affected+1;
  end loop;
  perform set_config('app.plan_drawing_points',coalesce(previous_context,''),true);
  return jsonb_build_object('plan_count',affected,'deleted_record_count',v_records,'updated_log_count',v_logs,'deleted_log_cell_count',v_cells);
end $function$
;;
CREATE OR REPLACE FUNCTION public.batch_construction_roster_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare plan_key uuid; target public.construction_plans; versions jsonb; duplicate text; plan_count integer:=0;
  incoming jsonb:=p_payload->'points'; item public.construction_plan_items; assigned jsonb;
begin
  if jsonb_typeof(p_payload->'plans') is distinct from 'array' or jsonb_array_length(p_payload->'plans') not between 1 and 50
    then raise exception '請選擇要加入的施工規劃。'; end if;
  if jsonb_typeof(incoming) is distinct from 'array' or jsonb_array_length(incoming) not between 1 and 1000
    then raise exception '每次可建立 1 至 1000 筆設備。'; end if;
  if exists(select from jsonb_array_elements(incoming) n group by lower(n->>'code') having count(*)>1)
    then raise exception '批次設備編號重複。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  for plan_key in select distinct (value#>>'{}')::uuid from jsonb_array_elements(p_payload->'plans') loop
    select * into target from public.construction_plans where id=plan_key and project_id=p_project_id and deleted_at is null for update;
    if not found then raise exception '施工規劃不屬於此案或已刪除。'; end if;
    if target.row_version is distinct from (p_payload->'versions'->>plan_key::text)::integer
      then raise exception '「%」已變更，請重新開啟後再建立。',target.content; end if;
    select string_agg(o->>'code','、') into duplicate from jsonb_array_elements(target.drawing_points) o
      where exists(select from jsonb_array_elements(incoming) n where lower(n->>'code')=lower(o->>'code'));
    if duplicate is not null then raise exception '「%」已有相同設備編號：%',target.content,left(duplicate,300); end if;
  end loop;
  for plan_key in select distinct (value#>>'{}')::uuid from jsonb_array_elements(p_payload->'plans') loop
    select * into strict target from public.construction_plans where id=plan_key;
    select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=p_project_id and deleted_at is null;
    perform public.save_construction_roster_v1(p_actor_user_id,plan_key,jsonb_build_object('points',target.drawing_points||incoming,'versions',versions));
    plan_count:=plan_count+1;
  end loop;
  if p_payload ? 'assign_item_id' and nullif(p_payload->>'assign_item_id','') is not null then
    select * into item from public.construction_plan_items where id=(p_payload->>'assign_item_id')::uuid and deleted_at is null;
    if not found or not exists(select from jsonb_array_elements_text(p_payload->'plans') p where p=item.construction_plan_id::text)
      then raise exception '指派的子項目須屬於所選施工規劃。'; end if;
    -- 由「適用全部」改為指定設備時，保留已有施工紀錄（含設備進度紀錄）的設備，避免歷史進度失去對應。
    assigned:=to_jsonb(coalesce(item.equipment_codes,array(select distinct e->>'code' from public.construction_progress_cells_v1(item.construction_plan_id) e
      where e->>'item'=item.id::text)))
      ||(select jsonb_agg(n->'code') from jsonb_array_elements(incoming) n);
    perform public.assign_construction_item_equipment_v1(p_actor_user_id,item.id,jsonb_build_object('row_version',item.row_version,'codes',assigned));
  end if;
  return jsonb_build_object('plan_count',plan_count,'point_count',jsonb_array_length(incoming));
end $function$
;;
CREATE OR REPLACE FUNCTION public.rename_construction_equipment_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_from text:=p_payload->>'from'; v_to text:=p_payload->>'to'; v_reason text:=nullif(btrim(coalesce(p_payload->>'reason','')),'');
  v_scope jsonb; v_actor text; v_plan public.construction_plans; v_revised jsonb; v_equipment text; v_log record;
  v_previous_points text:=current_setting('app.plan_drawing_points',true); v_previous_drawing text:=current_setting('app.construction_drawing_plan_id',true);
  v_previous_rename text:=current_setting('app.equipment_rename',true);
  v_plans integer:=0; v_items integer:=0; v_drawings integer:=0; v_logs integer:=0; v_devices integer:=0; v_count integer; v_device record; v_records integer:=0;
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

  -- 先更新施工日誌設備進度、設備進度紀錄、子項目指派與工程圖，再更新清冊；清冊的移除同步觸發器因此不會移除改名的設備。
  for v_log in select l.id,l.equipment_progress from public.site_work_logs l join public.construction_plans c on c.id=l.construction_plan_id
    where c.project_id=p_project_id and exists(select from jsonb_array_elements(coalesce(l.equipment_progress,'[]'::jsonb)) e where e->>'code'=v_from) loop
    perform set_config('app.actor',v_actor,true);
    update public.site_work_logs set equipment_progress=(select jsonb_agg(case when e->>'code'=v_from
        then jsonb_set(e,'{code}',to_jsonb(v_to)) else e end order by ord)
      from jsonb_array_elements(v_log.equipment_progress) with ordinality t(e,ord)) where id=v_log.id;
    v_logs:=v_logs+1;
  end loop;
  perform set_config('app.actor',v_actor,true);
  update public.construction_equipment_progress r set code=v_to where r.project_id=p_project_id and r.code=v_from;
  get diagnostics v_records=row_count;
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
  return jsonb_build_object('equipment_id',v_equipment,'from',v_from,'to',v_to,'plan_count',v_plans,'item_count',v_items,'drawing_count',v_drawings,'log_count',v_logs,'record_count',v_records,'site_device_count',v_devices);
end $function$
;;
CREATE OR REPLACE FUNCTION public.import_site_spreadsheet_v1(p_customer_id uuid, p_service_id uuid, p_kind text, p_source_id uuid, p_file_name text, p_sheet_name text, p_file_hash text, p_request_id uuid, p_rows jsonb, p_actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
end $function$
;;
CREATE OR REPLACE FUNCTION public.upsert_monitoring_device_v2(p_id uuid, p_row_version integer, p_customer_id uuid, p_device_name text, p_ip_address text, p_device_type text, p_network_cable_no text, p_cabinet text, p_device_brand text, p_device_model text, p_details text, p_http_port integer, p_supports_audio boolean, p_resolution_width integer, p_resolution_height integer, p_fps integer, p_manual_url text, p_status text, p_credential jsonb, p_actor text)
 RETURNS site_devices
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_device public.site_devices;
  v_device_no text;
  v_service_id uuid;
  v_site_id uuid;
begin
  if p_customer_id is null
     or nullif(btrim(coalesce(p_device_name, '')), '') is null
     or char_length(p_device_name) > 160
     or (nullif(btrim(coalesce(p_ip_address, '')), '') is not null
         and not pg_catalog.pg_input_is_valid(btrim(p_ip_address), 'inet'))
     or p_device_type not in ('monitoring_host', 'camera', 'hub')
     or char_length(coalesce(p_network_cable_no, '')) > 120
     or char_length(coalesce(p_cabinet, '')) > 160
     or nullif(btrim(coalesce(p_device_brand, '')), '') is null
     or char_length(p_device_brand) > 120
     or nullif(btrim(coalesce(p_device_model, '')), '') is null
     or char_length(p_device_model) > 160
     or char_length(coalesce(p_details, '')) > 4000
     or (p_http_port is not null and p_http_port not between 1 and 65535)
     or (p_resolution_width is not null and p_resolution_width not between 1 and 16384)
     or (p_resolution_height is not null and p_resolution_height not between 1 and 16384)
     or (p_fps is not null and p_fps not between 1 and 240)
     or char_length(coalesce(p_manual_url, '')) > 1000
     or (nullif(btrim(coalesce(p_manual_url, '')), '') is not null and p_manual_url !~* '^https?://')
     or p_status not in ('planned', 'installed', 'tested', 'active', 'inactive', 'maintenance')
     or nullif(btrim(coalesce(p_actor, '')), '') is null
     or char_length(p_actor) > 160 then
    raise exception '監控設備資料不完整或格式不正確。';
  end if;

  select id into v_service_id
  from public.contract_service_types
  where code = 'surveillance' and is_active = true
  order by id
  limit 1;
  if v_service_id is null or not exists (
    select 1 from public.customer_contract_services
    where customer_id = p_customer_id and service_type_id = v_service_id
  ) then
    raise exception '此客戶沒有有效的監控承攬關聯。';
  end if;

  select id into v_site_id
  from public.sites
  where customer_id = p_customer_id
    and contract_service_type_id = v_service_id
    and status <> 'closed'
  order by created_at, id
  limit 1;
  if v_site_id is null then
    raise exception '此客戶尚未建立監控承攬資料，請先建立承攬資料。';
  end if;

  if not exists (select 1 from public.monitoring_device_types where code = p_device_type and is_active = true) then
    raise exception '設備類型不存在或已停用。';
  end if;

  if p_credential is not null and (
       p_credential->>'key_version' !~ '^v[1-9][0-9]*$'
       or nullif(p_credential->>'masked_username', '') is null
       or octet_length(decode(coalesce(p_credential->>'username_iv', ''), 'base64')) <> 12
       or octet_length(decode(coalesce(p_credential->>'password_iv', ''), 'base64')) <> 12
       or octet_length(decode(coalesce(p_credential->>'username_authentication_tag', ''), 'base64')) <> 16
       or octet_length(decode(coalesce(p_credential->>'password_authentication_tag', ''), 'base64')) <> 16
     ) then
    raise exception '設備登入資料加密封裝不完整。';
  end if;

  perform set_config('app.actor', p_actor, true);
  if p_id is null then
    v_device_no := concat('MON-', lpad(nextval('public.site_device_monitoring_no_seq')::text, 6, '0'));
    insert into public.site_devices (
      site_id, device_no, device_name, ip_address, device_type, network_cable_no,
      cabinet, device_brand, device_model, details, http_port, supports_audio,
      resolution_width, resolution_height, fps, manual_url, status, notes,
      credential_configured, source, created_by, updated_by
    ) values (
      v_site_id, v_device_no, btrim(p_device_name), case when nullif(btrim(coalesce(p_ip_address, '')), '') is null then null else pg_catalog.host(btrim(p_ip_address)::pg_catalog.inet) end, p_device_type,
      nullif(btrim(coalesce(p_network_cable_no, '')), ''), nullif(btrim(coalesce(p_cabinet, '')), ''),
      btrim(p_device_brand), btrim(p_device_model), nullif(btrim(coalesce(p_details, '')), ''),
      p_http_port, p_supports_audio, p_resolution_width, p_resolution_height, p_fps,
      nullif(btrim(coalesce(p_manual_url, '')), ''), p_status, nullif(btrim(coalesce(p_details, '')), ''),
      p_credential is not null, 'site_data', p_actor, p_actor
    ) returning * into v_device;
  else
    if p_row_version is null or p_row_version < 1 then raise exception '監控設備版本不正確。'; end if;
    update public.site_devices
    set site_id = v_site_id,
        device_name = btrim(p_device_name),
        ip_address = case when nullif(btrim(coalesce(p_ip_address, '')), '') is null then null else pg_catalog.host(btrim(p_ip_address)::pg_catalog.inet) end,
        device_type = p_device_type,
        network_cable_no = nullif(btrim(coalesce(p_network_cable_no, '')), ''),
        cabinet = nullif(btrim(coalesce(p_cabinet, '')), ''),
        device_brand = btrim(p_device_brand),
        device_model = btrim(p_device_model),
        details = nullif(btrim(coalesce(p_details, '')), ''),
        http_port = p_http_port,
        supports_audio = p_supports_audio,
        resolution_width = p_resolution_width,
        resolution_height = p_resolution_height,
        fps = p_fps,
        manual_url = nullif(btrim(coalesce(p_manual_url, '')), ''),
        status = p_status,
        notes = case when nullif(btrim(coalesce(notes, '')), '') is distinct from nullif(btrim(coalesce(details, '')), '') then notes else nullif(btrim(coalesce(p_details, '')), '') end,
        credential_configured = case when p_credential is null then credential_configured else true end,
        source = 'site_data',
        updated_by = p_actor
    where id = p_id and site_id in (
      select id from public.sites where customer_id = p_customer_id and contract_service_type_id = v_service_id
    ) and row_version = p_row_version and deleted_at is null
    returning * into v_device;
    if not found then raise exception '監控設備已被其他使用者更新，或不屬於目前客戶。'; end if;
  end if;

  if p_credential is not null then
    insert into public.site_device_credentials (
      device_id, username_ciphertext, username_iv, username_authentication_tag,
      password_ciphertext, password_iv, password_authentication_tag,
      masked_username, key_version, updated_by
    ) values (
      v_device.id,
      decode(p_credential->>'username_ciphertext', 'base64'),
      decode(p_credential->>'username_iv', 'base64'),
      decode(p_credential->>'username_authentication_tag', 'base64'),
      decode(p_credential->>'password_ciphertext', 'base64'),
      decode(p_credential->>'password_iv', 'base64'),
      decode(p_credential->>'password_authentication_tag', 'base64'),
      p_credential->>'masked_username', p_credential->>'key_version', p_actor
    )
    on conflict (device_id) do update
    set username_ciphertext = excluded.username_ciphertext,
        username_iv = excluded.username_iv,
        username_authentication_tag = excluded.username_authentication_tag,
        password_ciphertext = excluded.password_ciphertext,
        password_iv = excluded.password_iv,
        password_authentication_tag = excluded.password_authentication_tag,
        masked_username = excluded.masked_username,
        key_version = excluded.key_version,
        updated_by = excluded.updated_by;

    insert into public.audit_logs (entity_type, entity_id, action, before_data, after_data, source, actor)
    values ('site_device_credentials', v_device.id, 'UPDATE_CREDENTIAL', null,
      jsonb_build_object('masked_username', p_credential->>'masked_username', 'key_version', p_credential->>'key_version'),
      'site_data', p_actor);
  end if;
  return v_device;
exception
  when unique_violation then raise exception '此 IP 位址已被其他有效設備使用。';
  when invalid_text_representation then raise exception 'IP 位址或加密資料格式不正確。';
end;
$function$
;;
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
end $function$
;;
drop trigger site_devices_auto_name on public.site_devices;
drop view public.erp_private_site_devices;
alter table public.site_devices drop column device_name_source,drop column roster_synced_values;
create or replace view public.erp_private_site_devices with (security_invoker=true) as
 select id,site_id,project_id,inventory_item_id,floor_id,location_id,device_no,device_name,serial_number,ip_address,installed_on,warranty_end_on,
  status,notes,source,updated_by,row_version,created_at,updated_at,device_type,network_cable_no,cabinet,device_brand,device_model,details,manual_url,
  credential_configured,created_by,deleted_at,http_port,supports_audio,resolution_width,resolution_height,fps,building_name,floor,installation_location
 from public.site_devices r where public.erp_private_json_visible_v1(to_jsonb(r.*));
alter view public.erp_private_site_devices owner to postgres;
revoke all on public.erp_private_site_devices from public,anon,authenticated;
grant all on public.erp_private_site_devices to service_role;
drop function public.site_device_auto_name_v1();
drop function public.construction_roster_renamed_point_v1(jsonb,text);
drop function public.construction_roster_assert_new_codes_v1(uuid,jsonb);
drop function public.construction_roster_points_v1(uuid,uuid,jsonb,jsonb);
drop function public.save_construction_equipment_type_v1(uuid,jsonb);
drop function public.construction_equipment_types_manage_v1(uuid);
drop function public.construction_equipment_types_v1(uuid,uuid);
drop function public.next_site_device_no_v1(uuid,text,text);
drop function public.construction_code_sequences_v1(uuid,uuid,text);
drop function public.construction_equipment_code_v1(text,integer,integer);
drop function public.construction_temp_name_v1(text,text,text);
drop table public.construction_equipment_types;
drop function public.construction_equipment_type_key_v1(text);
commit;
