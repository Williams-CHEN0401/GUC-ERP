-- 工作日誌附件：上傳者（與管理員）可檢視原檔，並刪除誤上傳的檔案。
-- * 沿用 public.site_assets；不新增資料表、欄位、權限或角色，不改任何資料列。
-- * 刪除＝標示為 archived（與工程圖、案場圖面的刪除相同）：清單不再顯示，紀錄與 NAS 原檔保留，稽核由既有觸發器記錄。
-- * 檢視：此日誌的查看權限（assert_work_log_access_v1）、私人資料範圍，且為上傳者或管理員。
--   刪除：另需上傳附件的權限（案場查看＋設備新增），並核對 row_version；一般人員沒有設備刪除權限，仍可刪除自己誤上傳的檔案。
-- * upsert_customer_project_work_log_v3 只改一個條件：附件都已刪除的日誌可以改歸其他工作內容；其餘檢查、擁有者、ACL 不變。
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $baseline$ begin
 if md5(replace(pg_get_functiondef('public.upsert_customer_project_work_log_v3'::regproc),chr(13),''))<>'e7f597763902f802bc2893933737a5d5'
 then raise exception 'Unexpected baseline: upsert_customer_project_work_log_v3'; end if;
 if to_regprocedure('public.work_log_attachment_access_v1(uuid,uuid)') is not null
  or to_regprocedure('public.work_log_attachment_file_v1(uuid,uuid)') is not null
  or to_regprocedure('public.delete_work_log_attachment_v1(uuid,uuid,integer)') is not null
 then raise exception 'Unexpected baseline: work log attachment functions already exist'; end if;
end $baseline$;

-- 共用檢查：附件存在、未刪除、屬於目前可查看的工作日誌，且操作人是上傳者或管理員。
create function public.work_log_attachment_access_v1(p_actor_user_id uuid, p_asset_id uuid)
 returns public.site_assets
 language plpgsql
 set search_path to ''
as $function$
declare v_actor public.app_users; v_asset public.site_assets; v_log public.site_work_logs;
begin
 select * into v_actor from public.app_users where id=p_actor_user_id and is_active;
 if not found then raise exception '沒有資料存取權限。'; end if;
 perform public.erp_private_prepare_v1(p_actor_user_id);
 -- 工程圖與案場圖面各有專屬的權限流程，不從這裡讀取或刪除。
 select * into v_asset from public.site_assets where id=p_asset_id and work_log_id is not null and construction_plan_id is null and drawing_kind is null;
 if not found or v_asset.upload_status is distinct from 'uploaded' then raise exception '找不到工作日誌附件，或已刪除。'; end if;
 select * into v_log from public.site_work_logs where id=v_asset.work_log_id and deleted_at is null;
 if not found then raise exception '找不到工作日誌附件，或已刪除。'; end if;
 perform public.erp_private_assert_v1(to_jsonb(v_asset));
 perform public.erp_private_assert_v1(to_jsonb(v_log));
 perform public.assert_work_log_access_v1(p_actor_user_id,v_log.project_id,v_log.id,'VIEW');
 if v_actor.role<>'admin' and v_asset.uploaded_by is distinct from v_actor.username then
  raise exception '沒有此附件的權限，只有上傳者或管理員可以檢視與刪除。';
 end if;
 return v_asset;
end $function$;

create function public.work_log_attachment_file_v1(p_actor_user_id uuid, p_asset_id uuid)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare v_asset public.site_assets;
begin
 v_asset:=public.work_log_attachment_access_v1(p_actor_user_id,p_asset_id);
 return jsonb_build_object('id',v_asset.id,'work_log_id',v_asset.work_log_id,'nas_path',v_asset.nas_path,'original_name',v_asset.original_name,
  'mime_type',v_asset.mime_type,'file_size',v_asset.file_size,'sha256',v_asset.sha256,'storage_provider','nas');
end $function$;

create function public.delete_work_log_attachment_v1(p_actor_user_id uuid, p_asset_id uuid, p_row_version integer)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare v_asset public.site_assets; v_saved public.site_assets; v_actor text;
begin
 if p_asset_id is null or p_row_version is null or p_row_version<1 then raise exception '請重新整理附件清單後再刪除。'; end if;
 perform public.work_log_attachment_access_v1(p_actor_user_id,p_asset_id);
 if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') or not public.has_app_permission_v1(p_actor_user_id,'equipment','CREATE') then
  raise exception '沒有附件上傳與刪除的權限。';
 end if;
 select * into v_asset from public.site_assets where id=p_asset_id for update;
 -- 鎖定後再核對一次：同名檔案被覆蓋上傳或已由其他人刪除時，不會刪到別人的新檔案。
 if not found or v_asset.upload_status is distinct from 'uploaded' or v_asset.row_version<>p_row_version then
  raise exception '此附件已被其他使用者更新，請重新整理後再試。';
 end if;
 select username into v_actor from public.app_users where id=p_actor_user_id;
 update public.site_assets set upload_status='archived',updated_by=v_actor where id=v_asset.id returning * into v_saved;
 return jsonb_build_object('id',v_saved.id,'work_log_id',v_saved.work_log_id,'upload_status',v_saved.upload_status,'row_version',v_saved.row_version);
end $function$;

revoke all on function public.work_log_attachment_access_v1(uuid,uuid) from public,anon,authenticated;
revoke all on function public.work_log_attachment_file_v1(uuid,uuid) from public,anon,authenticated;
revoke all on function public.delete_work_log_attachment_v1(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.work_log_attachment_access_v1(uuid,uuid) to service_role;
grant execute on function public.work_log_attachment_file_v1(uuid,uuid) to service_role;
grant execute on function public.delete_work_log_attachment_v1(uuid,uuid,integer) to service_role;

do $move$
declare
 v_source text:=pg_get_functiondef('public.upsert_customer_project_work_log_v3'::regproc);
 v_before constant text:='if exists(select 1 from public.site_assets where work_log_id=p_id) then';
 v_after constant text:='if exists(select 1 from public.site_assets where work_log_id=p_id and upload_status is distinct from ''archived'') then';
begin
 if (length(v_source)-length(replace(v_source,v_before,'')))/length(v_before)<>1 then raise exception 'Unexpected baseline: attachment move guard'; end if;
 execute replace(v_source,v_before,v_after);
end $move$;

notify pgrst,'reload schema';
commit;
