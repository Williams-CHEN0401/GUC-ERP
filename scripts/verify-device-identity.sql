-- 第二階段：設備唯一識別碼、編號異動歷程、案場設備以識別碼對應。資料庫驗證（測試站正式資料快照，由執行腳本 ROLLBACK）。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  tuku uuid:='16e2fa0f-55bc-405f-9b24-7b4e33379a3a'; fengxin uuid:='b5defa3d-fe0a-49f2-b751-1691667d1f21';
  install public.construction_plans; pipe public.construction_plans; surveillance uuid; broadcast uuid; tuku_site uuid; access uuid;
  mapping jsonb; versions jsonb; result jsonb; failed boolean; message text; cam10 text; logs_before jsonb; log_text_before text; points jsonb; new_id text; history jsonb;
begin
  select * into strict install from public.construction_plans where id='5c758994-f702-4612-9b53-f52450357d36';
  select * into strict pipe from public.construction_plans where id='315d1883-0830-48f8-831d-67bb98654164';
  select id into strict surveillance from public.contract_service_types where code='surveillance';
  select id into strict broadcast from public.contract_service_types where name='廣播系統';
  select id into strict access from public.contract_service_types where equipment_import_template='access_control';
  select id into strict tuku_site from public.sites where customer_id=(select customer_id from public.projects where id=tuku) and contract_service_type_id=surveillance;
  mapping:=jsonb_build_object('網路攝影機',surveillance,'廣播喇叭',broadcast);

  -- 1. 回填：每台設備都有識別碼；同案同編號在各施工規劃共用同一個識別碼；同一規劃內不重複。
  if exists(select from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where not e ? 'id') then raise exception '1 point without id'; end if;
  if exists(select from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.deleted_at is null group by c.project_id,lower(e->>'code') having count(distinct e->>'id')>1) then raise exception '1 same code different ids'; end if;
  if exists(select from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e group by c.id,e->>'id' having count(*)>1) then raise exception '1 duplicate id in plan'; end if;
  select e->>'id' into strict cam10 from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=install.id and e->>'code'='CAM10';

  -- 2. 新設備（舊版用戶端不送 id）自動取得識別碼；加入其他施工規劃時沿用同一個識別碼；樓層依編號同步各規劃。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  perform public.save_construction_roster_v1(admin,install.id,jsonb_build_object('versions',versions,'points',install.drawing_points||'[{"code":"RACK-02","name":"2F 弱電機櫃","type":"網路機櫃","location":"2F","floor":"2F"}]'::jsonb));
  select e->>'id' into strict new_id from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=install.id and e->>'code'='RACK-02';
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  select drawing_points into points from public.construction_plans where id=pipe.id;
  perform public.save_construction_roster_v1(admin,pipe.id,jsonb_build_object('versions',versions,'points',points||'[{"code":"rack-02","location":"2F機房"}]'::jsonb));
  if (select e->>'id' from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=pipe.id and lower(e->>'code')='rack-02') is distinct from new_id then raise exception '2 sibling id not reused'; end if;
  -- 舊版用戶端只送部分欄位時保留識別碼。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  select jsonb_agg(e-'id') into points from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=install.id;
  perform public.save_construction_roster_v1(admin,install.id,jsonb_build_object('versions',versions,'points',points));
  if (select e->>'id' from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=install.id and e->>'code'='CAM10') is distinct from cam10 then raise exception '2 id lost on legacy save'; end if;
  -- 用別台設備的識別碼存成不同編號（非修改編號流程）會被拒絕。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  select drawing_points into points from public.construction_plans where id=pipe.id;
  failed:=false; begin perform public.save_construction_roster_v1(admin,pipe.id,jsonb_build_object('versions',versions,'points',points||jsonb_build_array(jsonb_build_object('code','FAKE01','location','','id',cam10)))); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or (message not like '%編號不一致%' and message not like '%識別碼重複%') then raise exception '2 foreign id accepted: %',message; end if;
  -- 只在單一施工規劃改編號（不經修改編號流程）會與其他規劃不一致而被拒絕。
  select jsonb_agg(case when e->>'code'='SPK-C-02' then jsonb_set(e,'{code}','"SPK-C-02X"') else e end) into points from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.id=pipe.id;
  failed:=false; begin perform public.save_construction_roster_v1(admin,pipe.id,jsonb_build_object('versions',versions,'points',points)); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%編號不一致%' then raise exception '2 single-plan code change accepted: %',message; end if;
  failed:=false; begin perform public.save_construction_roster_v1(admin,pipe.id,jsonb_build_object('versions',versions,'points',points||'[{"code":"BAD01","location":"","floor":"這是一個超過四十個字的樓層名稱這是一個超過四十個字的樓層名稱這是一個"}]'::jsonb)); exception when others then failed:=true; end;
  if not failed then raise exception '2 long floor accepted'; end if;

  -- 3. 先同步，再把已有施工紀錄的 CAM10 改為 CAM110：施工紀錄、子項目指派、案場設備以識別碼對應；日誌保留原始編號，文字內容不變。
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',false,'mapping',mapping,'codes',jsonb_build_array('CAM10','CAM11')));
  if (result#>>'{summary,insert}')::int<>2 then raise exception '3 sync %',result->'summary'; end if;
  if not exists(select from public.site_devices where site_id=tuku_site and device_no='CAM10' and construction_equipment_id=cam10::uuid and equipment_type='網路攝影機') then raise exception '3 link or type not stored'; end if;
  select jsonb_agg(jsonb_build_object('id',l.id,'n',jsonb_array_length(l.equipment_progress))),string_agg(md5(concat_ws('|',l.summary,l.completed_content,l.pending_content,l.log_date,l.time_period,l.status)),',' order by l.id)
    into logs_before,log_text_before from public.site_work_logs l join public.construction_plans c on c.id=l.construction_plan_id where c.project_id=tuku and l.equipment_progress @> '[{"code":"CAM10"}]';
  if logs_before is null then raise exception 'fixture: CAM10 has no work log record'; end if;
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  result:=public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','CAM10','to','CAM110','reason','依竣工圖重新編號','versions',versions));
  if (result->>'log_count')::int<1 or (result->>'site_device_count')::int<>1 or result->>'equipment_id'<>cam10 then raise exception '3 rename result %',result; end if;
  if exists(select from public.site_work_logs l join public.construction_plans c on c.id=l.construction_plan_id cross join lateral jsonb_array_elements(l.equipment_progress) e where c.project_id=tuku and e->>'code'='CAM10') then raise exception '3 old code still in logs'; end if;
  -- 進度格式不變（只有 code／item／status），日誌儲存驗證照舊；修改前的進度保存在系統日誌。
  if not exists(select from public.site_work_logs l join public.construction_plans c on c.id=l.construction_plan_id cross join lateral jsonb_array_elements(l.equipment_progress) e
    where c.project_id=tuku and e->>'code'='CAM110' and (e-'code'-'item'-'status')='{}'::jsonb) then raise exception '3 progress not renamed or shape changed'; end if;
  if not exists(select from public.audit_logs a where a.entity_type='site_work_logs' and a.before_data->'equipment_progress' @> '[{"code":"CAM10"}]' and a.after_data->'equipment_progress' @> '[{"code":"CAM110"}]')
    then raise exception '3 log snapshot not in audit'; end if;
  if (select string_agg(md5(concat_ws('|',l.summary,l.completed_content,l.pending_content,l.log_date,l.time_period,l.status)),',' order by l.id) from public.site_work_logs l
    where l.id in (select (x->>'id')::uuid from jsonb_array_elements(logs_before) x)) is distinct from log_text_before then raise exception '3 log text changed'; end if;
  -- 施工進度查詢（construction_scope_v1）以新編號回傳原紀錄。
  if not exists(select from jsonb_array_elements(public.construction_scope_v1(admin,tuku)->'construction_plans') p cross join lateral jsonb_array_elements(p->'equipment_state') e where e->>'code'='CAM110')
    then raise exception '3 equipment state lost'; end if;
  if not exists(select from public.construction_plan_items i join public.construction_plans c on c.id=i.construction_plan_id where c.project_id=tuku and 'CAM110'=any(i.equipment_codes)) then raise exception '3 item assignment lost'; end if;
  -- 案場設備：同一筆（識別碼不變）更新編號，詳細資料保留；再次同步為已同步。
  if not exists(select from public.site_devices where site_id=tuku_site and device_no='CAM110' and construction_equipment_id=cam10::uuid) then raise exception '3 site device not renamed'; end if;
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',mapping,'codes',jsonb_build_array('CAM110')));
  if (result#>>'{summary,unchanged}')::int<>1 then raise exception '3 resync %',result->'summary'; end if;
  -- 異動歷程：原編號、新編號、原因、人員、同步狀態；可用舊編號查到。
  history:=public.construction_equipment_code_changes_v1(admin,tuku);
  if not exists(select from jsonb_array_elements(history) h where h->>'old_code'='CAM10' and h->>'new_code'='CAM110' and h->>'reason'='依竣工圖重新編號' and h->>'site_sync_status'='synced' and h->>'equipment_id'=cam10)
    then raise exception '3 history %',history; end if;
  -- 新編號已屬於其他設備：阻止，不合併。
  select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=tuku and deleted_at is null;
  failed:=false; begin perform public.rename_construction_equipment_v1(admin,tuku,jsonb_build_object('from','CAM110','to','cam11','versions',versions)); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message not like '%不能合併或覆蓋%' then raise exception '3 merge accepted: %',message; end if;

  -- 4. 案場已有同編號、但關聯到其他設備（其他工作內容）的資料：不合併，列為略過。
  update public.site_devices set construction_equipment_id=gen_random_uuid() where site_id=tuku_site and device_no='CAM11';
  result:=public.sync_construction_roster_site_v1(admin,tuku,jsonb_build_object('dry_run',true,'mapping',mapping,'codes',jsonb_build_array('CAM11')));
  if (select r->>'reason' from jsonb_array_elements(result->'rows') r where r->>'code'='CAM11') not like '%其他設備%' then raise exception '4 foreign link merged %',result->'rows'; end if;

  -- 5. 設置位置去除重複文字：鳳新高中建築物與區域都填「行政大樓」時只寫一次。
  result:=public.sync_construction_roster_site_v1(admin,fengxin,jsonb_build_object('dry_run',true,'mapping',jsonb_build_object('門禁讀卡機',access)));
  if exists(select from jsonb_array_elements(result->'rows') r where r->>'location' like '%行政大樓 行政大樓%') then raise exception '5 duplicated place %',result->'rows'; end if;
  raise notice 'device identity checks passed';
end $verify$;
