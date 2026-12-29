-- 工作日誌附件檢視／刪除的資料庫驗證：看得到日誌的人都能檢視、只有上傳者與管理員能刪除、停用、權限、版本衝突、工程圖與案場圖面隔離、私人資料、日誌改歸、同名覆蓋、稽核與 ACL。
-- 由 verify-work-log-attachment-review-db.mjs 在隔離測試庫同一交易執行，結束一律 ROLLBACK；驗證用角色、帳號、日誌與附件都不會留下。
create function pg_temp.expect_error(p_sql text, p_pattern text) returns void language plpgsql as $$
begin
 begin
  execute p_sql;
 exception when others then
  if sqlerrm !~ p_pattern then raise exception 'expected error /%/ but got: %', p_pattern, sqlerrm; end if;
  return;
 end;
 raise exception 'expected error /%/ but statement succeeded: %', p_pattern, left(p_sql, 200);
end $$;
create function pg_temp.check(p_ok boolean, p_message text) returns void language plpgsql as $$
begin if p_ok is distinct from true then raise exception 'check failed: %', p_message; end if; end $$;
create function pg_temp.asset(p_log uuid, p_name text, p_by text) returns uuid language plpgsql as $$
declare v_id uuid; v_log public.site_work_logs;
begin
 select * into v_log from public.site_work_logs where id=p_log;
 insert into public.site_assets(id,site_id,project_id,work_log_id,asset_type,title,original_name,mime_type,file_size,nas_path,upload_status,uploaded_by,uploaded_at,sha256,source,updated_by)
 values(gen_random_uuid(),v_log.site_id,v_log.project_id,p_log,'photo',p_name,p_name,'image/jpeg',1234,'/GUC-ERP/驗證客戶/驗證承攬/驗證工作/2026-12-29/'||p_log||'-'||p_name,'uploaded',p_by,now(),repeat('a',64),'nas_webdav',p_by) returning id into v_id;
 return v_id;
end $$;

do $verify$
declare
 u uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); n uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); x uuid:=gen_random_uuid();
 v_log public.site_work_logs; v_other public.projects; v_customer uuid; a1 uuid; a2 uuid; a3 uuid; v_drawing uuid; v_version integer; v_count integer; res jsonb; v_guard text;
begin
 insert into public.app_roles(code,name) values('zz_file_worker','附件驗證人員'),('zz_file_reader','附件驗證唯讀'),('zz_file_none','附件驗證無權限');
 insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete) values
  ('zz_file_worker','worklogs',true,true,true,false),('zz_file_worker','projects',true,true,true,false),('zz_file_worker','site',true,false,false,false),('zz_file_worker','equipment',true,true,true,false),
  ('zz_file_reader','worklogs',true,false,false,false),('zz_file_reader','site',true,false,false,false),
  ('zz_file_none','customers',true,true,true,true);
 insert into auth.users(id,email) select i,'file-'||left(i::text,8)||'@verify.invalid' from unnest(array[u,o,r,n,a,x]) i;
 insert into public.app_users(id,auth_user_id,username,display_name,role,is_active) values
  (u,u,'zz-file-uploader','附件驗證上傳者','zz_file_worker',true),(o,o,'zz-file-other','附件驗證同事','zz_file_worker',true),(r,r,'zz-file-reader','附件驗證唯讀','zz_file_reader',true),
  (n,n,'zz-file-none','附件驗證無權限','zz_file_none',true),(a,a,'zz-file-admin','附件驗證管理員','admin',true),(x,x,'zz-file-inactive','附件驗證停用','zz_file_worker',false);
 -- 沒有附件、取貨、設備履歷的一般日誌；避開私人資料。
 perform public.erp_private_prepare_v1(u);
 select l.* into v_log from public.site_work_logs l where l.deleted_at is null and l.construction_plan_id is null and l.project_id is not null
  and not exists(select 1 from public.site_assets s where s.work_log_id=l.id) and not exists(select 1 from public.pickup_records p where p.work_log_id=l.id)
  and not exists(select 1 from public.maintenance_events e where e.work_log_id=l.id) and public.erp_private_json_visible_v1(to_jsonb(l)) order by l.created_at desc limit 1;
 perform pg_temp.check(v_log.id is not null,'需要一筆可用的一般日誌');
 a1:=pg_temp.asset(v_log.id,'甲.jpg','zz-file-uploader');a2:=pg_temp.asset(v_log.id,'乙.jpg','zz-file-other');a3:=pg_temp.asset(v_log.id,'丙.jpg','zz-file-reader');

 -- 1. 檢視：看得到日誌的人都可以，回傳 NAS 路徑與雜湊值；沒有日誌權限、停用與不存在的檔案都被拒。
 res:=public.work_log_attachment_file_v1(u,a1);
 perform pg_temp.check(res->>'id'=a1::text and res->>'work_log_id'=v_log.id::text and res->>'nas_path' like '/GUC-ERP/%甲.jpg' and res->>'sha256'=repeat('a',64) and (res->>'file_size')::int=1234 and res->>'storage_provider'='nas','上傳者檢視');
 perform pg_temp.check(public.work_log_attachment_file_v1(a,a1)->>'id'=a1::text and public.work_log_attachment_file_v1(a,a2)->>'id'=a2::text,'管理員檢視');
 perform pg_temp.check(public.work_log_attachment_file_v1(r,a3)->>'id'=a3::text,'沒有設備權限的上傳者仍可檢視自己的附件');
 perform pg_temp.check(public.work_log_attachment_file_v1(o,a1)->>'id'=a1::text and public.work_log_attachment_file_v1(r,a2)->>'id'=a2::text,'不是上傳者也可以檢視');
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',n,a1),'權限');
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',x,a1),'沒有資料存取權限');
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',u,gen_random_uuid()),'^找不到');
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(null,%L)',a1),'沒有資料存取權限');

 -- 2. 工程圖、案場圖面與不屬於日誌的附件，不能從這裡讀取或刪除。
 for v_drawing in (select id from public.site_assets where construction_plan_id is not null limit 1) union all (select id from public.site_assets where drawing_kind is not null limit 1)
  union all (select id from public.site_assets where work_log_id is null and construction_plan_id is null and drawing_kind is null limit 1) loop
  perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',a,v_drawing),'^找不到');
  perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,1)',a,v_drawing),'^找不到');
 end loop;

 -- 私人資料：日誌在操作人的私人資料範圍外時，即使是自己上傳的附件也不能檢視或刪除。
 perform set_config('app.private_scope',jsonb_build_object('configured',true,'direct',false,'blocked_ids',jsonb_build_array(v_log.id))::text,true);perform set_config('app.private_actor',u::text,true);
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',u,a1),'沒有此私人資料的操作權限');
 perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,1)',u,a1),'沒有此私人資料的操作權限');
 perform set_config('app.private_scope','',true);perform set_config('app.private_actor','',true);

 -- 3. 刪除：只有上傳者或管理員，要有上傳附件的權限；版本不符會被擋下；不是實體刪除。
 select row_version into v_version from public.site_assets where id=a1;
 perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,%s)',o,a1,v_version),'只有上傳者或管理員');
 perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,1)',r,a3),'沒有附件上傳與刪除的權限');
 perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,%s)',u,a1,v_version+1),'其他使用者更新');
 perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,null)',u,a1),'重新整理');
 res:=public.delete_work_log_attachment_v1(u,a1,v_version);
 perform pg_temp.check(res->>'id'=a1::text and res->>'upload_status'='archived' and (res->>'row_version')::int=v_version+1,'刪除回傳新版本');
 perform pg_temp.check(exists(select 1 from public.site_assets where id=a1 and upload_status='archived' and updated_by='zz-file-uploader' and uploaded_by='zz-file-uploader' and work_log_id=v_log.id),'紀錄保留');
 perform pg_temp.check((select count(*) from public.site_assets where id in(a2,a3) and upload_status='uploaded')=2,'其他附件不受影響');
 perform pg_temp.check(exists(select 1 from public.audit_logs where entity_type='site_assets' and entity_id=a1 and action='update' and after_data->>'upload_status'='archived' and before_data->>'upload_status'='uploaded'),'留下稽核紀錄');
 perform pg_temp.expect_error(format('select public.delete_work_log_attachment_v1(%L,%L,%s)',u,a1,v_version+1),'^找不到');
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',a,a1),'^找不到');

 -- 4. 同名檔案重新上傳（覆蓋）會恢復同一筆紀錄，並改為新的版本與上傳者。
 update public.site_assets set upload_status='uploaded',uploaded_by='zz-file-uploader',sha256=repeat('b',64) where id=a1;
 perform pg_temp.check(public.work_log_attachment_file_v1(u,a1)->>'sha256'=repeat('b',64),'重新上傳後可以檢視');
 select row_version into v_version from public.site_assets where id=a1;perform public.delete_work_log_attachment_v1(a,a1,v_version);

 -- 5. 日誌改歸其他工作內容：還有附件時照舊拒絕；附件都已刪除後可以改歸。
 select p.* into v_other from public.projects p join public.projects c on c.id=v_log.project_id
  where p.customer_id=c.customer_id and p.department_id is not distinct from c.department_id and p.id<>c.id and p.deleted_at is null and p.status<>'completed' limit 1;
 if v_other.id is null then
  select customer_id into v_customer from public.projects where id=v_log.project_id;
  insert into public.projects(id,customer_id,department_id,name,project_type,status,project_date) select gen_random_uuid(),customer_id,department_id,'附件驗證工作內容',project_type,'in_progress',current_date from public.projects where id=v_log.project_id returning * into v_other;
 end if;
 v_guard:=format('select public.upsert_customer_project_work_log_v3(%L,(select row_version from public.site_work_logs where id=%L),%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
  v_log.id,v_log.id,v_other.id,v_other.customer_id,v_other.name,v_log.log_date,v_log.work_type,coalesce(nullif(v_log.summary,''),'附件驗證'),v_log.time_period,v_log.status,
  (select coalesce(array_agg(user_id),array[a]) from public.site_work_log_workers where work_log_id=v_log.id),coalesce(v_log.reporter_user_id,a),'zz-file-admin');
 perform pg_temp.expect_error(v_guard,'此日誌已有歷史附件關聯');
 perform public.delete_work_log_attachment_v1(a,a2,(select row_version from public.site_assets where id=a2));
 perform pg_temp.expect_error(v_guard,'此日誌已有歷史附件關聯');
 perform public.delete_work_log_attachment_v1(a,a3,(select row_version from public.site_assets where id=a3));
 execute v_guard;
 perform pg_temp.check((select project_id from public.site_work_logs where id=v_log.id)=v_other.id,'附件都已刪除後可以改歸');

 -- 6. 日誌已刪除時，附件不能再檢視或刪除。
 a1:=pg_temp.asset(v_log.id,'丁.jpg','zz-file-uploader');
 update public.site_work_logs set deleted_at=now() where id=v_log.id;
 perform pg_temp.expect_error(format('select public.work_log_attachment_file_v1(%L,%L)',a,a1),'^找不到');

 -- 7. 只有 service_role 可以執行；沒有新增資料表權限。
 for v_guard in select unnest(array['public.work_log_attachment_access_v1(uuid,uuid)','public.work_log_attachment_file_v1(uuid,uuid)','public.delete_work_log_attachment_v1(uuid,uuid,integer)','public.upsert_customer_project_work_log_v3']) loop
  if v_guard like '%)' then
   perform pg_temp.check(has_function_privilege('service_role',v_guard,'execute') and not has_function_privilege('anon',v_guard,'execute') and not has_function_privilege('authenticated',v_guard,'execute'),'ACL '||v_guard);
  else
   perform pg_temp.check((select has_function_privilege('service_role',oid,'execute') and not has_function_privilege('anon',oid,'execute') and not has_function_privilege('authenticated',oid,'execute') and prosecdef and pg_get_userbyid(proowner)='postgres' from pg_proc where oid=v_guard::regproc),'ACL '||v_guard);
  end if;
 end loop;
 raise notice 'work log attachment review checks passed';
end $verify$;
