-- 第二階段（二）線路與配線關聯：資料庫驗證（測試站正式資料快照，由執行腳本 ROLLBACK）。
-- 情境：土庫國小 2F 機櫃 RACK-02（PoE SW-02）接 CAM10～CAM20，SW-02 以光纖接 1F 核心交換器 CORE-SW01。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  tuku uuid:='16e2fa0f-55bc-405f-9b24-7b4e33379a3a'; install public.construction_plans; versions jsonb; result jsonb; ids jsonb; links jsonb;
  failed boolean; message text; worker uuid; link jsonb; cams text[]:=array['CAM10','CAM11','CAM12','CAM13','CAM14','CAM15','CAM16','CAM17','CAM18','CAM19','CAM20'];
begin
  select * into strict install from public.construction_plans where id='5c758994-f702-4612-9b53-f52450357d36';
  -- 配線節點是清冊設備：在設備安裝規劃新增 RACK-02、SW-02、CORE-SW01。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  perform public.save_construction_roster_v1(admin,install.id,jsonb_build_object('versions',versions,'points',install.drawing_points||
    '[{"code":"RACK-02","name":"2F 弱電機櫃","type":"網路機櫃","location":"2F","floor":"2F"},{"code":"SW-02","name":"PoE SW-02","type":"PoE 交換器","location":"2F","floor":"2F"},{"code":"CORE-SW01","name":"核心交換器","type":"網路交換器","location":"1F 主機房","floor":"1F"}]'::jsonb));
  select jsonb_object_agg(e->>'code',e->>'id') into ids from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=install.id;

  -- 1. 批次：CAM10～CAM20 共 11 條 CAT.6 接到 SW-02（經過 RACK-02），加一條光纖骨幹。
  select jsonb_agg(jsonb_build_object('cable_no','C2-'||lpad(n::text,2,'0'),'system','監視系統','from_equipment_id',ids->>c,'to_equipment_id',ids->>'SW-02','to_port','P'||n,
      'via_equipment_ids',jsonb_build_array(ids->>'RACK-02'),'cable_type','網路線','cable_spec','CAT.6')) into links
    from unnest(cams) with ordinality u(c,n);
  links:=links||jsonb_build_array(jsonb_build_object('cable_no','F-01','system','網路骨幹','from_equipment_id',ids->>'SW-02','to_equipment_id',ids->>'CORE-SW01','cable_type','光纖'));
  result:=public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',links));
  if (result->>'saved')::int<>12 then raise exception '1 batch %',result->>'saved'; end if;
  -- 未提供的規格與長度保留空白（待設定）。
  if exists(select from public.construction_cable_links where project_id=tuku and cable_no='F-01' and (cable_spec is not null or estimated_length is not null)) then raise exception '1 unspecified fields generated'; end if;
  result:=public.construction_cable_links_v1(admin,tuku);
  if jsonb_array_length(result->'links')<>12 or not (result->>'can_manage')::boolean then raise exception '1 read %',jsonb_array_length(result->'links'); end if;

  -- 2. 修改編號後線路仍指向同一台設備（以識別碼關聯）。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  perform public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','CAM20','to','CAM120','versions',versions));
  if not exists(select from public.construction_cable_links where project_id=tuku and from_equipment_id=(ids->>'CAM20')::uuid and cable_no='C2-11') then raise exception '2 link lost after rename'; end if;

  -- 3. 修改與刪除需版本；線路編號不可重複；端點須在清冊；起終點不可相同；經過節點不可為端點。
  select to_jsonb(l) into link from public.construction_cable_links l where project_id=tuku and cable_no='C2-01';
  result:=public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(link||'{"status":"completed","actual_length":"35.5"}'::jsonb)));
  if (select (status,actual_length) from public.construction_cable_links where id=(link->>'id')::uuid) is distinct from ('completed'::text,35.5::numeric) then raise exception '3 update'; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(link))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%其他使用者%' then raise exception '3 stale update accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(jsonb_build_object('cable_no','c2-02','from_equipment_id',ids->>'CAM11','to_equipment_id',ids->>'SW-02')))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%已存在%' then raise exception '3 duplicate cable no accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(jsonb_build_object('from_equipment_id',gen_random_uuid(),'to_equipment_id',ids->>'SW-02')))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%清冊內%' then raise exception '3 foreign endpoint accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(jsonb_build_object('from_equipment_id',ids->>'SW-02','to_equipment_id',ids->>'SW-02')))); exception when others then failed:=true; end;
  if not failed then raise exception '3 self link accepted'; end if;
  failed:=false; begin perform public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('links',jsonb_build_array(jsonb_build_object('from_equipment_id',ids->>'CAM12','to_equipment_id',ids->>'SW-02','via_equipment_ids',jsonb_build_array(ids->>'SW-02'))))); exception when others then failed:=true; end;
  if not failed then raise exception '3 via endpoint accepted'; end if;
  select to_jsonb(l) into link from public.construction_cable_links l where project_id=tuku and cable_no='C2-01';
  result:=public.save_construction_cable_links_v1(admin,tuku,jsonb_build_object('delete',jsonb_build_array(jsonb_build_object('id',link->>'id','row_version',link->'row_version'))));
  if (result->>'deleted')::int<>1 or jsonb_array_length(public.construction_cable_links_v1(admin,tuku)->'links')<>11 then raise exception '3 delete'; end if;

  -- 4. 不能管理清冊的使用者不能新增線路。
  worker:=(select u.id from public.app_users u where u.is_active and u.role<>'admin'
    and not exists(select from jsonb_array_elements(coalesce((select public.construction_scope_without_progress_v1(u.id,null)->'construction_plans'),'[]')) v
      where v->>'project_id'=tuku::text and (v->>'can_manage')::boolean) limit 1);
  if worker is not null then
    failed:=false; begin perform public.save_construction_cable_links_v1(worker,tuku,jsonb_build_object('links',jsonb_build_array(jsonb_build_object('from_equipment_id',ids->>'CAM12','to_equipment_id',ids->>'SW-02')))); exception when others then failed:=true; end;
    if not failed then raise exception '4 unauthorized link accepted'; end if;
  end if;
  -- 5. 系統日誌記錄線路異動與操作者。
  if not exists(select from public.audit_logs where entity_type='construction_cable_links' and actor=(select username from public.app_users where id=admin)) then raise exception '5 audit missing'; end if;
  raise notice 'construction cable checks passed';
end $verify$;
