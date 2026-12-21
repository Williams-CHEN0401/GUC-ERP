-- PDF 工程圖可放置設備的資料庫驗證。由 verify-construction-drawing-pdf-markers-db.mjs 在單一交易內
-- 套用 migration 20261221100000 後執行，結束一律 ROLLBACK；只建立暫時的工程圖資料列（同交易內）。
-- 使用第一位啟用中的管理員與任一有設備清冊的施工規劃；有楠梓國小「監視系統施工」時優先使用。
do $verify$
declare
  actor uuid; v_plan public.construction_plans; code text; other text; sha text:=repeat('a',64);
  pdf uuid:=gen_random_uuid(); upper_pdf uuid:=gen_random_uuid(); png uuid:=gen_random_uuid(); dwg uuid:=gen_random_uuid(); heic uuid:=gen_random_uuid();
  result jsonb; moved jsonb; rv integer;
begin
  select u.id into actor from public.app_users u where u.is_active and u.role='admin' order by u.created_at,u.id limit 1;
  if actor is null then raise exception 'Verification needs an active admin account.'; end if;
  select p.* into v_plan from public.construction_plans p
   where p.deleted_at is null and jsonb_typeof(p.drawing_points)='array' and jsonb_array_length(p.drawing_points)>1
   order by (p.id='5898b9fe-b682-4f59-af90-a35674ef02a6') desc,p.created_at,p.id limit 1;
  if v_plan.id is null then raise exception 'Verification needs a construction plan with at least two roster devices.'; end if;
  code:=v_plan.drawing_points->0->>'code'; other:=v_plan.drawing_points->1->>'code';

  -- 暫時的工程圖資料列（與上傳流程相同的施工規劃關聯；交易結束即回滾）。
  perform set_config('app.construction_drawing_plan_id',v_plan.id::text,true);
  insert into public.site_assets(id,project_id,construction_plan_id,asset_type,title,original_name,mime_type,file_size,nas_path,upload_status,uploaded_by,uploaded_at,sha256,source)
  select x.id,v_plan.project_id,v_plan.id,'drawing','驗證工程圖 '||x.name,x.name,x.mime,1000,'/verify-pdf-markers/'||x.id||'/'||x.name,'uploaded','verify',statement_timestamp(),sha,'nas_webdav'
  from (values (pdf,'驗證平面圖.pdf','application/pdf'),(upper_pdf,'驗證平面圖-大寫.PDF','application/pdf'),(png,'驗證平面圖.png','image/png'),
               (dwg,'驗證平面圖.dwg','application/octet-stream'),(heic,'驗證平面圖.heic','image/heic')) x(id,name,mime);
  perform set_config('app.construction_drawing_plan_id','',true);

  -- 1. PDF 工程圖可放置、移動（含圖上編號）與移除設備；大寫副檔名相同。
  result:=public.save_construction_drawing_marker_v1(actor,pdf,sha,code,null,'{"x":0.25,"y":0.5}'::jsonb);
  if result->code is distinct from '{"x":0.25,"y":0.5}'::jsonb then raise exception 'PDF marker was not saved: %',result; end if;
  select row_version into rv from public.site_assets where id=pdf;
  result:=public.save_construction_drawing_marker_v1(actor,pdf,sha,code,'{"x":0.25,"y":0.5}'::jsonb,'{"x":0.3,"y":0.6,"label":{"x":0.31,"y":0.58}}'::jsonb);
  moved:=result->code;
  if moved->'label' is null or (select row_version from public.site_assets where id=pdf)<>rv+1 then raise exception 'PDF marker move/label failed: %',result; end if;
  result:=public.save_construction_drawing_marker_v1(actor,upper_pdf,sha,other,null,'{"x":0.9,"y":0.1}'::jsonb);
  if result->other is null then raise exception 'Upper-case .PDF marker was not saved.'; end if;
  result:=public.save_construction_drawing_marker_v1(actor,pdf,sha,code,moved,null);
  if result ? code then raise exception 'PDF marker removal failed: %',result; end if;
  raise notice 'PASS PDF drawings (.pdf and .PDF) accept device markers, moves with label anchors and removal';

  -- 2. 圖片工程圖照舊；其他格式（DWG、HEIC）仍不能放置。
  result:=public.save_construction_drawing_marker_v1(actor,png,sha,code,null,'{"x":0.4,"y":0.4}'::jsonb);
  if result->code is null then raise exception 'PNG marker regression.'; end if;
  begin perform public.save_construction_drawing_marker_v1(actor,dwg,sha,code,null,'{"x":0.4,"y":0.4}'::jsonb); raise exception 'DWG accepted';
  exception when others then if sqlerrm<>'工程圖已變更或格式不支援，請重新開啟。' then raise; end if; end;
  begin perform public.save_construction_drawing_marker_v1(actor,heic,sha,code,null,'{"x":0.4,"y":0.4}'::jsonb); raise exception 'HEIC accepted';
  exception when others then if sqlerrm<>'工程圖已變更或格式不支援，請重新開啟。' then raise; end if; end;
  raise notice 'PASS image drawings unchanged; DWG and HEIC drawings still rejected';

  -- 3. 其他既有檢查在 PDF 上仍然有效：工程圖版本、清冊外設備、座標範圍、他人已變更。
  begin perform public.save_construction_drawing_marker_v1(actor,pdf,repeat('b',64),code,null,'{"x":0.4,"y":0.4}'::jsonb); raise exception 'stale sha accepted';
  exception when others then if sqlerrm<>'工程圖已變更或格式不支援，請重新開啟。' then raise; end if; end;
  begin perform public.save_construction_drawing_marker_v1(actor,pdf,sha,'不存在的設備-'||gen_random_uuid(),null,'{"x":0.4,"y":0.4}'::jsonb); raise exception 'unknown code accepted';
  exception when others then if sqlerrm<>'設備編號不在工程圖所屬規劃的清冊內。' then raise; end if; end;
  begin perform public.save_construction_drawing_marker_v1(actor,pdf,sha,code,null,'{"x":1.4,"y":0.4}'::jsonb); raise exception 'out of range accepted';
  exception when others then if sqlerrm<>'點位必須在工程圖範圍內。' then raise; end if; end;
  begin perform public.save_construction_drawing_marker_v1(actor,upper_pdf,sha,other,null,'{"x":0.5,"y":0.5}'::jsonb); raise exception 'concurrent change accepted';
  exception when others then if sqlerrm<>'其他人已變更點位，請重新讀取工程圖。' then raise; end if; end;
  raise notice 'PASS drawing version, roster, coordinate range and concurrent-change checks still apply to PDF drawings';

  -- 4. 權限與函式設定不變。
  if has_function_privilege('authenticated','public.save_construction_drawing_marker_v1(uuid,uuid,text,text,jsonb,jsonb)','execute')
     or has_function_privilege('anon','public.save_construction_drawing_marker_v1(uuid,uuid,text,text,jsonb,jsonb)','execute')
     or not has_function_privilege('service_role','public.save_construction_drawing_marker_v1(uuid,uuid,text,text,jsonb,jsonb)','execute')
     or (select prosecdef from pg_proc where oid='public.save_construction_drawing_marker_v1(uuid,uuid,text,text,jsonb,jsonb)'::regprocedure)
     or (select proconfig from pg_proc where oid='public.save_construction_drawing_marker_v1(uuid,uuid,text,text,jsonb,jsonb)'::regprocedure) is distinct from array['search_path=""']
  then raise exception 'Function privileges or settings changed.'; end if;
  raise notice 'PASS function privileges and settings unchanged';
  raise notice 'construction drawing pdf marker checks passed';
end $verify$;
