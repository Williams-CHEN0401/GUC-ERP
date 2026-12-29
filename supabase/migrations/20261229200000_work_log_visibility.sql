-- 工作日誌查看權限：
-- 1. 施工日誌改用與一般日誌相同的查看規則（有工作日誌查看權限者都能看），不再只限建立者、工作內容負責人與管理員；修改與刪除的權限不變。
-- 2. 管理員可以隱藏個別日誌：隱藏後只有管理員看得到日誌、維修紀錄、結清事項與附件；工作內容、進度與統計數字不變。
-- 3. 看得到日誌的人都能檢視附件；刪除仍限上傳者或管理員。
-- 隱藏狀態存在獨立資料表，不改日誌主檔的欄位、版本與異動紀錄；私人資料的設定與判斷不變。
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $guard$ begin
 if to_regprocedure('public.erp_private_scope_v1(uuid)') is null
  or to_regprocedure('public.has_project_permission_v1(uuid,uuid,text)') is null
  or to_regprocedure('public.construction_project_legacy_access_v1(uuid,uuid,boolean)') is null
  or to_regprocedure('public.delete_work_log_attachment_v1(uuid,uuid,integer)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
 then raise exception 'Unexpected baseline: work log visibility dependencies missing'; end if;
 if to_regclass('public.hidden_work_logs') is not null or to_regprocedure('public.erp_private_scope_without_hidden_logs_v1(uuid)') is not null
 then raise exception 'Work log visibility already installed'; end if;
end $guard$;

create table public.hidden_work_logs (
 work_log_id uuid primary key references public.site_work_logs(id) on delete cascade,
 hidden_by_user_id uuid references public.app_users(id) on delete set null,
 created_at timestamptz not null default now()
);
comment on table public.hidden_work_logs is '管理員隱藏的工作日誌：有紀錄者只有管理員可以查看。';
create index hidden_work_logs_hidden_by_idx on public.hidden_work_logs(hidden_by_user_id);
create trigger hidden_work_logs_form_audit after insert or update or delete on public.hidden_work_logs
 for each row execute function audit_internal.capture_form('work_log_id');
-- 與日誌主檔相同的擁有者：以擁有者身分執行的範圍函式才讀得到完整的隱藏清單。
alter table public.hidden_work_logs owner to postgres;
alter table public.hidden_work_logs enable row level security;
revoke all on public.hidden_work_logs from public, anon, authenticated, service_role;
grant select, insert, delete on public.hidden_work_logs to service_role;

-- 此日誌是否對這個帳號隱藏：啟用中的管理員不受影響，其他人（包含建立者）都看不到。
create function public.work_log_hidden_from_v1(p_user_id uuid, p_log_id uuid)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
 select exists(select 1 from public.hidden_work_logs h where h.work_log_id=p_log_id)
 and not exists(select 1 from public.app_users u where u.id=p_user_id and u.is_active and u.role='admin');
$function$;

-- 施工日誌：與一般日誌相同，有工作日誌查看權限且看得到該工作內容即可查看；指派的施工人員一律可以查看。
create or replace function public.construction_log_legacy_visible_v1(p_user_id uuid, p_log public.site_work_logs)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
 select public.has_app_permission_v1(p_user_id,'worklogs','VIEW') and
 (p_log.access_creator_user_id=p_user_id
 or public.has_project_permission_v1(p_user_id,p_log.project_id,'VIEW')
 or exists(select 1 from public.construction_plan_assignees where construction_plan_id=p_log.construction_plan_id and user_id=p_user_id)
 or public.construction_project_legacy_access_v1(p_user_id,p_log.project_id,false));
$function$;

create or replace function public.construction_log_visible_v1(p_user_id uuid, p_log public.site_work_logs)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
 select not public.work_log_hidden_from_v1(p_user_id,p_log.id)
 and public.construction_permission_v1(p_user_id,'construction_plans','VIEW')
 and public.construction_permission_v1(p_user_id,'construction_logs','VIEW') and
 (p_log.access_creator_user_id=p_user_id or
  case when exists(select 1 from public.role_permissions p join public.app_users u on u.role=p.role_code where u.id=p_user_id and p.module='construction_logs_all')
  then public.construction_permission_v1(p_user_id,'construction_logs_all','VIEW') and public.construction_project_scope_v1(p_user_id,p_log.project_id)
  else public.construction_log_legacy_visible_v1(p_user_id,p_log) end);
$function$;

-- 一般日誌的查看與寫入、結清事項清單、已核准的共用日誌、報價工作歷程：只加上隱藏判斷，其他內容不變。
do $patch$
declare v_patch record; v_source text;
begin
 for v_patch in select * from (values
  ('public.assert_regular_work_log_access_v1(uuid,uuid,uuid,text)',
   'if p_action<>''DELETE'' and not public.has_project_permission_v1(p_user_id,p_project_id,p_action)',
   'if p_log_id is not null and public.work_log_hidden_from_v1(p_user_id,p_log_id) then raise exception ''此工作日誌已由管理員隱藏，沒有查看或修改的權限。''; end if;'||chr(10)||
   ' if p_action<>''DELETE'' and not public.has_project_permission_v1(p_user_id,p_project_id,p_action)'),
  ('public.pending_work_log_items_v1(uuid,uuid,date,uuid)',
   'and l.work_type not in (''文書作業'',''送貨'',''維修紀錄'') and public.erp_private_json_visible_v1(to_jsonb(l))',
   'and l.work_type not in (''文書作業'',''送貨'',''維修紀錄'') and public.erp_private_json_visible_v1(to_jsonb(l)) and not public.work_log_hidden_from_v1(p_actor_user_id,l.id)'),
  ('public.pending_maintenance_items_v1(uuid,uuid,date,uuid)',
   'and btrim(e.pending_content)<>'''' and public.erp_private_json_visible_v1(to_jsonb(l))',
   'and btrim(e.pending_content)<>'''' and public.erp_private_json_visible_v1(to_jsonb(l)) and not public.work_log_hidden_from_v1(p_actor_user_id,l.id)'),
  ('public.read_shared_work_log_v1(uuid,uuid)',
   'if not found or not public.has_app_permission_v1(p_actor_user_id,''worklogs'',''VIEW'') or',
   'if not found or public.work_log_hidden_from_v1(p_actor_user_id,p_work_log_id) or not public.has_app_permission_v1(p_actor_user_id,''worklogs'',''VIEW'') or'),
  ('public.quotation_report_history_v1(uuid,text,uuid,uuid,text,date,date,integer)',
   'and (l.construction_plan_id is null or public.construction_log_visible_v1(p_actor_user_id,l))',
   'and not public.work_log_hidden_from_v1(p_actor_user_id,l.id)'||chr(10)||
   '      and (l.construction_plan_id is null or public.construction_log_visible_v1(p_actor_user_id,l))')
 ) x(fn,before,after) loop
  v_source:=pg_get_functiondef(v_patch.fn::regprocedure);
  if (length(v_source)-length(replace(v_source,v_patch.before,'')))/length(v_patch.before)<>1 then raise exception 'Unexpected baseline: %',v_patch.fn; end if;
  execute replace(v_source,v_patch.before,v_patch.after);
 end loop;
end $patch$;

-- 私人資料範圍再加上管理員隱藏的日誌（與私人資料是否啟用、是否為私人資料查看人無關）。
-- blocked_ids 不變：工作內容、取貨、進度與統計仍照原本的私人資料規則計算，隱藏日誌不會改變數字。
-- site_assets 不列入 filters：上傳附件時仍要知道既有檔案路徑，避免同名檔案覆蓋到隱藏日誌的附件；回應由 hidden_ids 過濾。
alter function public.erp_private_scope_v1(uuid) rename to erp_private_scope_without_hidden_logs_v1;
create function public.erp_private_scope_v1(p_user_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_scope jsonb; v_filters jsonb; v_logs uuid[]; v_events uuid[]; v_assets uuid[]; v_audits jsonb; v_add record;
begin
 v_scope:=public.erp_private_scope_without_hidden_logs_v1(p_user_id);
 -- 管理員看得到全部，並取得隱藏清單供畫面標示。
 if exists(select 1 from public.app_users where id=p_user_id and is_active and role='admin') then
  return v_scope||jsonb_build_object('hidden_ids','[]'::jsonb,'hidden_logs',(select coalesce(jsonb_agg(jsonb_build_object('id',h.work_log_id,'hidden_at',h.created_at,
   'hidden_by',coalesce(nullif(u.display_name,''),u.username)) order by h.created_at desc,h.work_log_id),'[]')
   from public.hidden_work_logs h join public.site_work_logs l on l.id=h.work_log_id and l.deleted_at is null left join public.app_users u on u.id=h.hidden_by_user_id));
 end if;
 select array_agg(work_log_id) into v_logs from public.hidden_work_logs;
 if v_logs is null then return v_scope||jsonb_build_object('hidden_ids','[]'::jsonb,'hidden_logs','[]'::jsonb); end if;
 select coalesce(array_agg(id),'{}') into v_events from public.maintenance_events where work_log_id=any(v_logs);
 select coalesce(array_agg(id),'{}') into v_assets from public.site_assets where work_log_id=any(v_logs);
 select coalesce(jsonb_agg(id),'[]') into v_audits from public.audit_logs where entity_id=any(v_logs||v_events||v_assets);
 v_filters:=v_scope->'filters';
 for v_add in select * from (values('site_work_logs','id',to_jsonb(v_logs)),('site_work_log_workers','work_log_id',to_jsonb(v_logs)),
   ('maintenance_events','id',to_jsonb(v_events)),('maintenance_event_equipment','event_id',to_jsonb(v_events)),('maintenance_event_workers','event_id',to_jsonb(v_events)),
   ('audit_logs','id',v_audits)) x(tbl,col,ids) loop
  if jsonb_array_length(v_add.ids)=0 then continue; end if;
  v_filters:=v_filters||jsonb_build_object(v_add.tbl,coalesce(v_filters->v_add.tbl,'{}'::jsonb)||jsonb_build_object(v_add.col,
   (select jsonb_agg(m.value) from (select value from jsonb_array_elements(coalesce(v_filters#>array[v_add.tbl,v_add.col],'[]'::jsonb)) union select value from jsonb_array_elements(v_add.ids)) m)));
 end loop;
 return v_scope||jsonb_build_object('filters',v_filters,'hidden_ids',to_jsonb(v_logs||v_events||v_assets),'hidden_logs','[]'::jsonb,
  'restricted_logs',(select coalesce(jsonb_agg(value),'[]') from jsonb_array_elements(v_scope->'restricted_logs') where (value->>'id')::uuid<>all(v_logs)),
  'requests',(select coalesce(jsonb_agg(value),'[]') from jsonb_array_elements(v_scope->'requests') where (value->>'work_log_id')::uuid<>all(v_logs)));
end $function$;

alter function public.erp_private_scope_v1(uuid) owner to postgres;

-- 管理員設定隱藏或取消隱藏；重複設定相同狀態不會產生新的紀錄。
create function public.set_work_log_hidden_v1(p_actor_user_id uuid, p_id uuid, p_hidden boolean)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare v_actor public.app_users; v_log public.site_work_logs; v_count integer;
begin
 select * into v_actor from public.app_users where id=p_actor_user_id and is_active and role='admin';
 if not found then raise exception '只有管理員有隱藏工作日誌的權限。'; end if;
 if p_id is null or p_hidden is null then raise exception '請重新整理工作日誌後再設定。'; end if;
 perform public.erp_private_prepare_v1(p_actor_user_id);
 select * into v_log from public.site_work_logs where id=p_id and deleted_at is null for share;
 if not found then raise exception '找不到工作日誌，或已刪除。'; end if;
 perform public.erp_private_assert_v1(to_jsonb(v_log));
 perform set_config('app.actor',v_actor.username,true);
 if p_hidden then insert into public.hidden_work_logs(work_log_id,hidden_by_user_id) values(p_id,p_actor_user_id) on conflict (work_log_id) do nothing;
 else delete from public.hidden_work_logs where work_log_id=p_id; end if;
 get diagnostics v_count=row_count;
 return jsonb_build_object('id',p_id,'hidden',p_hidden,'changed',v_count>0);
end $function$;

-- 附件：看得到日誌的人都能檢視；刪除限上傳者或管理員，並維持原本的上傳權限與版本檢查。
create or replace function public.work_log_attachment_access_v1(p_actor_user_id uuid, p_asset_id uuid)
 returns public.site_assets
 language plpgsql
 set search_path to ''
as $function$
declare v_asset public.site_assets; v_log public.site_work_logs;
begin
 if not exists(select 1 from public.app_users where id=p_actor_user_id and is_active) then raise exception '沒有資料存取權限。'; end if;
 perform public.erp_private_prepare_v1(p_actor_user_id);
 -- 工程圖與案場圖面各有專屬的權限流程，不從這裡讀取或刪除。
 select * into v_asset from public.site_assets where id=p_asset_id and work_log_id is not null and construction_plan_id is null and drawing_kind is null;
 if not found or v_asset.upload_status is distinct from 'uploaded' then raise exception '找不到工作日誌附件，或已刪除。'; end if;
 select * into v_log from public.site_work_logs where id=v_asset.work_log_id and deleted_at is null;
 if not found then raise exception '找不到工作日誌附件，或已刪除。'; end if;
 perform public.erp_private_assert_v1(to_jsonb(v_asset));
 perform public.erp_private_assert_v1(to_jsonb(v_log));
 perform public.assert_work_log_access_v1(p_actor_user_id,v_log.project_id,v_log.id,'VIEW');
 return v_asset;
end $function$;

create or replace function public.delete_work_log_attachment_v1(p_actor_user_id uuid, p_asset_id uuid, p_row_version integer)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare v_asset public.site_assets; v_saved public.site_assets; v_actor public.app_users;
begin
 if p_asset_id is null or p_row_version is null or p_row_version<1 then raise exception '請重新整理附件清單後再刪除。'; end if;
 v_asset:=public.work_log_attachment_access_v1(p_actor_user_id,p_asset_id);
 select * into v_actor from public.app_users where id=p_actor_user_id;
 if v_actor.role<>'admin' and v_asset.uploaded_by is distinct from v_actor.username then
  raise exception '沒有刪除此附件的權限，只有上傳者或管理員可以刪除。';
 end if;
 if not public.has_app_permission_v1(p_actor_user_id,'site','VIEW') or not public.has_app_permission_v1(p_actor_user_id,'equipment','CREATE') then
  raise exception '沒有附件上傳與刪除的權限。';
 end if;
 select * into v_asset from public.site_assets where id=p_asset_id for update;
 -- 鎖定後再核對一次：同名檔案被覆蓋上傳或已由其他人刪除時，不會刪到別人的新檔案。
 if not found or v_asset.upload_status is distinct from 'uploaded' or v_asset.row_version<>p_row_version then
  raise exception '此附件已被其他使用者更新，請重新整理後再試。';
 end if;
 update public.site_assets set upload_status='archived',updated_by=v_actor.username where id=v_asset.id returning * into v_saved;
 return jsonb_build_object('id',v_saved.id,'work_log_id',v_saved.work_log_id,'upload_status',v_saved.upload_status,'row_version',v_saved.row_version);
end $function$;

revoke all on function public.work_log_hidden_from_v1(uuid,uuid), public.erp_private_scope_v1(uuid), public.set_work_log_hidden_v1(uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.work_log_hidden_from_v1(uuid,uuid), public.erp_private_scope_v1(uuid), public.set_work_log_hidden_v1(uuid,uuid,boolean) to service_role;

notify pgrst,'reload schema';
commit;
