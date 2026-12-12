begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 施工規劃清冊同步到案場承攬系統：加帶網路線號與機櫃（只補空白），免去在案場承攬系統重複輸入。
-- 只取代 sync_construction_roster_site_v1（參數、權限、略過規則與回傳格式不變，回傳的每台設備另加 network_cable_no、cabinet）；
-- 不新增資料表或欄位，案場承攬系統沿用既有的 site_devices.network_cable_no、cabinet。
-- 網路線號：與昇位圖相同的線路編號。以這台設備為起點的線路（攝影機到交換器、交換器的上聯）：
--   依清冊編號的線路（編號空白，或等於設備目前或過去的編號，可含 -序號）用設備編號，多條時為 編號-1、編號-2；
--   自訂編號（例如 F-01）照原值；同一台設備有多條線路時全部列出，以「、」分隔。
-- 機櫃：設備規格指定的「安裝機櫃」；攝影機等終端設備沒有指定時，帶它所接設備（交換器）的安裝機櫃；
--   線路直接接到機櫃（機櫃容量大於 0 或類型含「機櫃」）時帶該機櫃。交換器等配線節點不沿用上游的機櫃。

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
        -- 設備基本資料由清冊管理：建立關聯、設備編號與設備類型；名稱、型號、備註、網路線號、機櫃只補空白；其餘詳細欄位由案場承攬系統管理，同步不碰。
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
        if btrim(coalesce(v_existing.network_cable_no,''))='' and d.cable_no is not null then v_fields:=array_append(v_fields,'network_cable_no'); end if;
        if btrim(coalesce(v_existing.cabinet,''))='' and d.cabinet is not null then v_fields:=array_append(v_fields,'cabinet'); end if;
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
      insert into public.site_devices(site_id,project_id,construction_equipment_id,equipment_type,device_no,device_name,device_type,device_model,notes,network_cable_no,cabinet,status,source,created_by,updated_by)
      values(v_site_id,p_project_id,d.eid,d.type,d.code,v_name,v_device_type,d.model,v_notes,d.cable_no,d.cabinet,'planned','construction_roster',v_actor,v_actor);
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
        project_id=coalesce(x.project_id,p_project_id),updated_by=v_actor
      where x.id=v_existing.id;
    end if;
    case v_action when 'insert' then v_insert:=v_insert+1; when 'fill' then v_fill:=v_fill+1; when 'unchanged' then v_unchanged:=v_unchanged+1; else v_skipped:=v_skipped+1; end case;
    v_rows:=v_rows||jsonb_build_object('code',d.code,'name',v_name,'type',d.type,'model',d.model,'location',v_place,'equipment_id',d.eid,
      'network_cable_no',d.cable_no,'cabinet',d.cabinet,
      'service_id',v_service_id,'device_type',v_device_type,'action',v_action,'reason',v_reason,'fields',to_jsonb(v_fields));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('type',t.type,'count',t.n,'service_id',v_mapping->>t.type) order by t.n desc,t.type),'[]'::jsonb) into v_types
  from (select coalesce(r->>'type','') type,count(*) n from jsonb_array_elements(v_rows) r group by 1) t;
  return jsonb_build_object('committed',not v_dry,'project_id',p_project_id,'customer',jsonb_build_object('id',v_customer.id,'name',v_customer.name),
    'services',v_services,'types',v_types,'rows',v_rows,
    'summary',jsonb_build_object('insert',v_insert,'fill',v_fill,'unchanged',v_unchanged,'skipped',v_skipped,'total',jsonb_array_length(v_rows)));
end $function$;

revoke all on function public.sync_construction_roster_site_v1(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.sync_construction_roster_site_v1(uuid,uuid,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
