-- 弱電昇位圖第五階段：資料庫驗證（測試站正式資料快照，由執行腳本 ROLLBACK）。
-- 情境：土庫國小 2F 機櫃 RACK-02（PoE SW-02）接 CAM10～CAM20，SW-02 以 12 芯光纖接 1F 核心交換器 CORE-SW01。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  tuku uuid:='16e2fa0f-55bc-405f-9b24-7b4e33379a3a'; install public.construction_plans; versions jsonb; result jsonb; ids jsonb; links jsonb; items uuid[];
  failed boolean; message text; worker uuid; temp_auth uuid; link jsonb; spec jsonb; layout jsonb; v1 jsonb; v2 jsonb; svg text;
  cams text[];
begin
  select * into strict install from public.construction_plans where id='5c758994-f702-4612-9b53-f52450357d36';
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  -- 配線節點是清冊設備：缺少時才在設備安裝規劃新增（測試站可能已有先前驗收建立的節點）。
  perform public.save_construction_roster_v1(admin,install.id,jsonb_build_object('versions',versions,'points',install.drawing_points||coalesce((select jsonb_agg(n) from jsonb_array_elements(
    '[{"code":"RACK-02","name":"2F 弱電機櫃","type":"網路機櫃","location":"2F","floor":"2F"},{"code":"SW-02","name":"PoE SW-02","type":"PoE 交換器","location":"2F","floor":"2F"},{"code":"CORE-SW01","name":"核心交換器","type":"網路交換器","location":"1F 主機房","floor":"1F"}]'::jsonb) n
    where not exists(select from jsonb_array_elements(install.drawing_points) e where lower(e->>'code')=lower(n->>'code'))),'[]'::jsonb)));
  select jsonb_object_agg(e->>'code',e->>'id') into ids from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=install.id;
  select array_agg(id order by sort_order) into items from public.construction_plan_items where construction_plan_id=install.id and deleted_at is null;
  -- 清冊前 11 台攝影機（依編號數字排序；正式資料為 CAM10～CAM20 附近）。
  select array_agg(code order by n) into cams from (select e->>'code' code,(substring(e->>'code' from '[0-9]+'))::int n from jsonb_array_elements(install.drawing_points) e
    where e->>'code' ~ '^CAM[0-9]+$' order by 2 limit 11) s;
  if coalesce(cardinality(cams),0)<>11 then raise exception '0 fixture: fewer than 11 cameras'; end if;
  if coalesce(cardinality(items),0)<1 then raise exception '0 fixture: install plan has no sub-items'; end if;

  -- 1. 線路：光纖芯數與施工子項目關聯。
  select jsonb_agg(jsonb_build_object('cable_no','C2-'||lpad(n::text,2,'0'),'system','監視系統','from_equipment_id',ids->>c,'to_equipment_id',ids->>'SW-02','to_port','P'||n,
      'cable_type','網路線','cable_spec','CAT.6','construction_item_ids',jsonb_build_array(items[1]))) into links from unnest(cams) with ordinality u(c,n);
  links:=links||jsonb_build_array(jsonb_build_object('cable_no','F-01','system','網路骨幹','from_equipment_id',ids->>'SW-02','to_equipment_id',ids->>'CORE-SW01','cable_type','光纖','fiber_cores','12'));
  result:=public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',links));
  if (result->>'saved')::int<>12 then raise exception '1 batch %',result->>'saved'; end if;
  select to_jsonb(l) into link from public.construction_cable_links l where project_id=tuku and cable_no='F-01';
  if (link->>'fiber_cores')::int<>12 or (select construction_item_ids from public.construction_cable_links where project_id=tuku and cable_no='C2-01')<>array[items[1]] then raise exception '1 new fields not saved'; end if;
  -- 舊版畫面未送新欄位：修改時保留芯數與子項目。
  result:=public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array((link-'fiber_cores'-'construction_item_ids')||'{"status":"in_progress"}'::jsonb)));
  if (select (fiber_cores,status) from public.construction_cable_links where id=(link->>'id')::uuid) is distinct from (12,'in_progress'::text) then raise exception '1 legacy update dropped fields'; end if;
  select to_jsonb(l) into link from public.construction_cable_links l where project_id=tuku and cable_no='F-01';
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(link||jsonb_build_object('construction_item_ids',jsonb_build_array(gen_random_uuid()))))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%施工子項目%' then raise exception '1 foreign item accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(link||'{"fiber_cores":"0"}'::jsonb))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%光纖芯數%' then raise exception '1 zero cores accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(jsonb_build_object('to_equipment_id',ids->>'SW-02')))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%起點與終點%' then raise exception '1 missing endpoint: %',message; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(link||'{"construction_item_ids":[null]}'::jsonb))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%施工子項目%' then raise exception '1 null item accepted: %',message; end if;
  result:=public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(link||'{"fiber_cores":"","construction_item_ids":[]}'::jsonb)));
  if (select (fiber_cores is null and construction_item_ids='{}') from public.construction_cable_links where id=(link->>'id')::uuid) is not true then raise exception '1 clear fields'; end if;

  -- 2. 設備規格：設備與機櫃須為清冊設備，數值範圍與整數，版本檢查。
  result:=public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(
    jsonb_build_object('equipment_id',ids->>'SW-02','poe_budget_watts','120','port_count','24','height_units','1','rack_equipment_id',ids->>'RACK-02'),
    jsonb_build_object('equipment_id',ids->>'RACK-02','rack_units','12','note','42U 機櫃預留'),
    jsonb_build_object('equipment_id',ids->>cams[1],'power_watts',6.5))));
  if (result->>'saved')::int<>3 then raise exception '2 save %',result; end if;
  result:=public.construction_riser_v1(admin,tuku);
  if jsonb_array_length(result->'specs')<3 or not (result->>'can_manage')::boolean or jsonb_array_length(result->'links')<>12 then raise exception '2 read %',result->'specs'; end if;
  select s into spec from jsonb_array_elements(result->'specs') s where s->>'equipment_id'=ids->>'SW-02';
  if (spec->>'poe_budget_watts')::numeric<>120 or (spec->>'port_count')::int<>24 or spec->>'rack_equipment_id'<>ids->>'RACK-02' or (spec->>'row_version')::int<>1 then raise exception '2 values %',spec; end if;
  result:=public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(spec||'{"poe_budget_watts":"240"}'::jsonb)));
  failed:=false; begin perform public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(spec))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%其他使用者%' then raise exception '2 stale spec accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(jsonb_build_object('equipment_id',ids->>cams[2])))); exception when others then failed:=true; end;
  if failed then raise exception '2 new spec without version rejected'; end if;
  failed:=false; begin perform public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(jsonb_build_object('equipment_id',ids->>cams[2])))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%其他使用者%' then raise exception '2 concurrent insert accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(jsonb_build_object('equipment_id',gen_random_uuid())))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%清冊內%' then raise exception '2 foreign equipment accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(jsonb_build_object('equipment_id',ids->>cams[3],'rack_equipment_id',ids->>cams[3])))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%所屬機櫃%' then raise exception '2 self rack accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(jsonb_build_object('equipment_id',ids->>cams[3],'port_count','2.5')))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%連接埠數須為 1 至 1000 的整數%' then raise exception '2 fractional ports accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_equipment_specs_v1(admin,tuku,jsonb_build_object('specs',jsonb_build_array(jsonb_build_object('equipment_id',ids->>cams[3],'power_watts','-1')))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%耗電%' then raise exception '2 negative power accepted: %',message; end if;

  -- 3. 手動版面：整份覆寫與版本檢查；格式限制。
  layout:=public.save_construction_riser_layout_v1(admin,tuku,jsonb_build_object('overrides',jsonb_build_object(ids->>'SW-02',jsonb_build_object('dx',40,'dy',-8),'topo:'||(ids->>'SW-02'),jsonb_build_object('dx',16,'dy',0)),'row_version',null));
  if (layout->>'row_version')::int<>1 or (public.construction_riser_v1(admin,tuku)->'layout'->'overrides'->(ids->>'SW-02')->>'dx')::int<>40 then raise exception '3 layout %',layout; end if;
  failed:=false; begin perform public.save_construction_riser_layout_v1(admin,tuku,jsonb_build_object('overrides','{}'::jsonb,'row_version',null)); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%其他使用者%' then raise exception '3 concurrent first layout accepted: %',message; end if;
  layout:=public.save_construction_riser_layout_v1(admin,tuku,jsonb_build_object('overrides','{}'::jsonb,'row_version',1));
  failed:=false; begin perform public.save_construction_riser_layout_v1(admin,tuku,jsonb_build_object('overrides','{}'::jsonb,'row_version',1)); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%其他使用者%' then raise exception '3 stale layout accepted: %',message; end if;
  for v1 in select * from jsonb_array_elements('[{"a":{"dx":1}},{"a":{"dx":1,"dy":2,"x":3}},{"a":{"dx":"1","dy":2}},{"a":{"dx":60000,"dy":0}},{"a":5},[]]'::jsonb) loop
    failed:=false; begin perform public.save_construction_riser_layout_v1(admin,tuku,jsonb_build_object('overrides',v1,'row_version',2)); exception when others then failed:=true; message:=sqlerrm; end;
    if not failed or message not like '%格式不正確%' then raise exception '3 invalid overrides accepted % : %',v1,message; end if;
  end loop;

  -- 4. 圖面版本：快照另存、清單不含圖檔；核定後不可修改或刪除；草稿內容不可改寫；大小上限。
  svg:='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>土庫國小 昇位圖</text></svg>';
  v1:=public.save_construction_riser_version_v1(admin,tuku,jsonb_build_object('title','土庫國小 弱電工程圖 v1','paper','A3','svg',svg,'data_summary','{"view":"riser","links":12}'::jsonb));
  v2:=public.save_construction_riser_version_v1(admin,tuku,jsonb_build_object('title','土庫國小 系統拓樸 v2','paper','A2','svg',svg,'note','測試'));
  if (v1->>'version_no')::int<>1 or (v2->>'version_no')::int<>2 or v1->>'svg_sha256'<>encode(sha256(convert_to(svg,'UTF8')),'hex') then raise exception '4 save % %',v1,v2; end if;
  result:=public.construction_riser_v1(admin,tuku);
  if jsonb_array_length(result->'versions')<>2 or (result->'versions'->0->>'version_no')::int<>2 or result->'versions'->0 ? 'svg' or (result->'versions'->1->>'svg_bytes')::int<>octet_length(svg) then raise exception '4 list %',result->'versions'; end if;
  if public.construction_riser_version_v1(admin,tuku,(v1->>'id')::uuid)->>'svg'<>svg then raise exception '4 snapshot read'; end if;
  result:=public.approve_construction_riser_version_v1(admin,tuku,jsonb_build_object('id',v1->>'id'));
  if result->>'status'<>'approved' then raise exception '4 approve %',result; end if;
  failed:=false; begin perform public.approve_construction_riser_version_v1(admin,tuku,jsonb_build_object('id',v1->>'id')); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%已核定%' then raise exception '4 double approve: %',message; end if;
  failed:=false; begin update public.construction_riser_versions set title='改寫' where id=(v1->>'id')::uuid; exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%不可修改%' then raise exception '4 approved row updated: %',message; end if;
  failed:=false; begin delete from public.construction_riser_versions where id=(v1->>'id')::uuid; exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%不可刪除%' then raise exception '4 approved row deleted: %',message; end if;
  failed:=false; begin update public.construction_riser_versions set title='改寫' where id=(v2->>'id')::uuid; exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%不可修改%' then raise exception '4 draft content updated: %',message; end if;
  failed:=false; begin update public.construction_riser_version_snapshots set svg='<svg/>' where version_id=(v1->>'id')::uuid; exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%不可修改%' then raise exception '4 snapshot updated: %',message; end if;
  failed:=false; begin perform public.save_construction_riser_version_v1(admin,tuku,jsonb_build_object('title','過大','paper','A3','svg','<svg>'||repeat('x',1500000)||'</svg>')); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%1.5 MB%' then raise exception '4 oversize accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_riser_version_v1(admin,tuku,jsonb_build_object('title','非圖面','paper','A3','svg','<html></html>')); exception when others then failed:=true; end;
  if not failed then raise exception '4 non-svg accepted'; end if;
  failed:=false; begin perform public.save_construction_riser_version_v1(admin,tuku,jsonb_build_object('title','尺寸','paper','B4','svg',svg)); exception when others then failed:=true; end;
  if not failed then raise exception '4 invalid paper accepted'; end if;

  -- 5. 權限：不能管理清冊的使用者不能寫入；沒有施工規劃查看權限的使用者不能讀取。
  worker:=(select u.id from public.app_users u where u.is_active and u.role<>'admin'
    and not exists(select from jsonb_array_elements(coalesce((select public.construction_scope_without_progress_v1(u.id,null)->'construction_plans'),'[]')) v
      where v->>'project_id'=tuku::text and (v->>'can_manage')::boolean) limit 1);
  if worker is not null then
    failed:=false; begin perform public.save_construction_equipment_specs_v1(worker,tuku,jsonb_build_object('specs',jsonb_build_array(jsonb_build_object('equipment_id',ids->>cams[4],'power_watts','5')))); exception when others then failed:=true; end;
    if not failed then raise exception '5 unauthorized spec accepted'; end if;
    failed:=false; begin perform public.save_construction_riser_layout_v1(worker,tuku,jsonb_build_object('overrides','{}'::jsonb,'row_version',2)); exception when others then failed:=true; end;
    if not failed then raise exception '5 unauthorized layout accepted'; end if;
    failed:=false; begin perform public.save_construction_riser_version_v1(worker,tuku,jsonb_build_object('title','x','paper','A3','svg',svg)); exception when others then failed:=true; end;
    if not failed then raise exception '5 unauthorized version accepted'; end if;
    failed:=false; begin perform public.approve_construction_riser_version_v1(worker,tuku,jsonb_build_object('id',v2->>'id')); exception when others then failed:=true; end;
    if not failed then raise exception '5 unauthorized approve accepted'; end if;
    failed:=false; begin perform public.save_construction_cable_links_v1(worker,tuku,jsonb_build_object('links',jsonb_build_array(jsonb_build_object('from_equipment_id',ids->>cams[3],'to_equipment_id',ids->>'SW-02')))); exception when others then failed:=true; end;
    if not failed then raise exception '5 unauthorized link accepted'; end if;
    -- 可查看者讀取時 can_manage 為 false。
    begin result:=public.construction_riser_v1(worker,tuku); if (result->>'can_manage')::boolean then raise exception '5 worker can manage'; end if;
    exception when others then if sqlerrm like '5 %' then raise; end if; end;
  end if;
  -- 沒有施工規劃查看權限的帳號：正式資料沒有時，在本交易內暫時建立無權限角色與帳號（隨 ROLLBACK 移除）。
  worker:=(select u.id from public.app_users u where u.is_active and u.role<>'admin' and not public.construction_permission_v1(u.id,'construction_plans','VIEW') limit 1);
  if worker is null then
    insert into auth.users(id) values(gen_random_uuid()) returning id into temp_auth;
    insert into public.app_roles(code,name,is_system,project_scoped) values('qa_riser_noview','驗證用無權限角色（暫時）',false,false);
    insert into public.app_users(auth_user_id,username,display_name,role,can_work_on_site,payroll_excluded) values(temp_auth,'qa-riser-noview','驗證用（暫時）','qa_riser_noview',false,true) returning id into worker;
    if public.construction_permission_v1(worker,'construction_plans','VIEW') then raise exception '5 temp role unexpectedly has view'; end if;
  end if;
  failed:=false; begin perform public.construction_riser_v1(worker,tuku); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%查看權限%' then raise exception '5 riser read without view permission: %',message; end if;
  failed:=false; begin perform public.construction_riser_version_v1(worker,tuku,(v1->>'id')::uuid); exception when others then failed:=true; end;
  if not failed then raise exception '5 snapshot read without view permission'; end if;

  -- 6. 系統日誌：規格、版面、版本異動與操作者；版本稽核不重複保存整份圖檔。
  if (select count(distinct entity_type) from public.audit_logs where entity_type in ('construction_equipment_specs','construction_riser_layouts','construction_riser_versions')
      and actor=(select username from public.app_users where id=admin))<>3 then raise exception '6 audit missing'; end if;
  if exists(select from public.audit_logs where entity_type='construction_riser_versions' and (after_data ? 'svg' or before_data ? 'svg')) then raise exception '6 svg copied into audit'; end if;
  raise notice 'riser phase 5 checks passed';
end $verify$;
