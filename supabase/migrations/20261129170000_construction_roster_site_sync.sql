begin;
-- 施工規劃清冊同步到案場承攬系統。
-- 本案各施工規劃清冊（construction_plans.drawing_points，同案同編號即同一台設備）寫入客戶承攬案場的既有設備表 site_devices，
-- 沿用 ensure_customer_contract_site_v1 建立案場、沿用案場系統的承攬權限（與 import_site_spreadsheet_v1 相同），不建立新的設備主檔。
-- 規則：
--   * 承攬項目由呼叫端依「設備類型」指定（p_payload.mapping：{設備類型: 承攬項目 id}），只接受此客戶啟用中、非電話系統的承攬項目。
--   * 案場系統沒有此編號 → 新增（狀態「已規劃」）；已有 → 只補空白欄位（名稱、型號、備註、監控設備種類），不覆寫已填內容。
--   * 清冊移除的設備不會刪除案場資料；案場系統已刪除的同編號設備不會被重新建立。
--   * dry_run=true 只回傳預覽，不寫入；預覽與寫入使用同一段判斷。
create function public.sync_construction_roster_site_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare
  v_actor text; v_project public.projects; v_customer public.customers; v_scope jsonb;
  v_mapping jsonb:=coalesce(p_payload->'mapping','{}'::jsonb); v_dry boolean; v_services jsonb; v_service jsonb;
  v_sites jsonb:='{}'::jsonb; v_rows jsonb:='[]'::jsonb; v_types jsonb; v_key text; v_value jsonb;
  d record; v_service_id uuid; v_site_id uuid; v_existing public.site_devices; v_matches integer;
  v_action text; v_reason text; v_fields text[]; v_device_type text; v_name text; v_notes text; v_surveillance boolean;
  v_insert integer:=0; v_fill integer:=0; v_unchanged integer:=0; v_skipped integer:=0;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(v_mapping) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(v_mapping))>200
    or coalesce(jsonb_typeof(p_payload->'dry_run'),'boolean')<>'boolean'
    then raise exception '同步設定格式不正確。'; end if;
  v_dry:=coalesce((p_payload->>'dry_run')::boolean,true);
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
        p.construction_date,p.id plan_id,x.ord
      from plans p cross join lateral jsonb_array_elements(p.drawing_points) with ordinality x(e,ord)
      where nullif(btrim(e->>'code'),'') is not null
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
      min(construction_date) first_date,min(ord) first_ord
    from points group by k order by first_date,first_ord,k
  loop
    v_action:=null;v_reason:=null;v_fields:='{}';v_existing:=null;v_service:=null;v_site_id:=null;v_matches:=0;
    v_service_id:=nullif(v_mapping->>coalesce(d.type,''),'')::uuid;
    select e into v_service from jsonb_array_elements(v_services) as t(e) where e->>'id'=v_service_id::text;
    v_surveillance:=v_service->>'code'='surveillance';
    -- 案場系統的監控設備分主機、攝影機、集線器；其他承攬項目不分種類。
    v_device_type:=case when not coalesce(v_surveillance,false) then null
      when coalesce(d.type,'')||' '||coalesce(d.name,'') ~* '(主機|NVR|DVR|錄影)' then 'monitoring_host'
      when coalesce(d.type,'')||' '||coalesce(d.name,'') ~* '(集線器|交換器|hub|switch|poe)' then 'hub'
      else 'camera' end;
    v_name:=left(coalesce(d.name,nullif(concat_ws(' ',d.building,d.location,d.type),''),d.code),160);
    v_notes:=left(nullif(concat_ws('；',nullif(concat_ws(' ',d.building,d.location),''),d.note),''),1000);
    if v_service_id is null then
      v_action:='skipped';v_reason:='未選擇承攬項目';
    elsif not (v_service->>'can_create')::boolean and not (v_service->>'can_update')::boolean then
      v_action:='skipped';v_reason:='沒有此承攬項目的案場設備權限';
    elsif (v_service->>'site_closed')::boolean then
      v_action:='skipped';v_reason:='此承攬案場已結案';
    else
      v_site_id:=coalesce((v_sites->>v_service_id::text)::uuid,(v_service->>'site_id')::uuid);
      if v_site_id is not null then
        select count(*) into v_matches from public.site_devices x where x.site_id=v_site_id and lower(btrim(x.device_no))=d.k;
        select * into v_existing from public.site_devices x where x.site_id=v_site_id and lower(btrim(x.device_no))=d.k
          order by x.deleted_at is not null,x.created_at limit 1;
      end if;
      if v_matches>1 then
        v_action:='skipped';v_reason:='案場系統有多筆相同編號的設備，請先在案場系統整理';
      elsif v_existing.id is not null and v_existing.deleted_at is not null then
        v_action:='skipped';v_reason:='案場系統已刪除此編號的設備，不會重新建立';
      elsif v_existing.id is not null then
        if btrim(coalesce(v_existing.device_name,''))='' then v_fields:=array_append(v_fields,'device_name'); end if;
        if btrim(coalesce(v_existing.device_model,''))='' and d.model is not null then v_fields:=array_append(v_fields,'device_model'); end if;
        if btrim(coalesce(v_existing.notes,''))='' and v_notes is not null then v_fields:=array_append(v_fields,'notes'); end if;
        if v_existing.device_type is null and v_device_type is not null then v_fields:=array_append(v_fields,'device_type'); end if;
        if cardinality(v_fields)=0 then v_action:='unchanged';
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
      insert into public.site_devices(site_id,project_id,device_no,device_name,device_type,device_model,notes,status,source,created_by,updated_by)
      values(v_site_id,p_project_id,d.code,v_name,v_device_type,d.model,v_notes,'planned','construction_roster',v_actor,v_actor);
    elsif not v_dry and v_action='fill' then
      update public.site_devices x set
        device_name=case when 'device_name'=any(v_fields) then v_name else x.device_name end,
        device_model=case when 'device_model'=any(v_fields) then d.model else x.device_model end,
        notes=case when 'notes'=any(v_fields) then v_notes else x.notes end,
        device_type=case when 'device_type'=any(v_fields) then v_device_type else x.device_type end,
        project_id=coalesce(x.project_id,p_project_id),updated_by=v_actor
      where x.id=v_existing.id;
    end if;
    case v_action when 'insert' then v_insert:=v_insert+1; when 'fill' then v_fill:=v_fill+1; when 'unchanged' then v_unchanged:=v_unchanged+1; else v_skipped:=v_skipped+1; end case;
    v_rows:=v_rows||jsonb_build_object('code',d.code,'name',v_name,'type',d.type,'model',d.model,'location',nullif(concat_ws(' ',d.building,d.location),''),
      'service_id',v_service_id,'device_type',v_device_type,'action',v_action,'reason',v_reason,'fields',to_jsonb(v_fields));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('type',t.type,'count',t.n,'service_id',v_mapping->>t.type) order by t.n desc,t.type),'[]'::jsonb) into v_types
  from (select coalesce(r->>'type','') type,count(*) n from jsonb_array_elements(v_rows) r group by 1) t;
  return jsonb_build_object('committed',not v_dry,'project_id',p_project_id,'customer',jsonb_build_object('id',v_customer.id,'name',v_customer.name),
    'services',v_services,'types',v_types,'rows',v_rows,
    'summary',jsonb_build_object('insert',v_insert,'fill',v_fill,'unchanged',v_unchanged,'skipped',v_skipped,'total',jsonb_array_length(v_rows)));
end $$;

revoke all on function public.sync_construction_roster_site_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.sync_construction_roster_site_v1(uuid,uuid,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
