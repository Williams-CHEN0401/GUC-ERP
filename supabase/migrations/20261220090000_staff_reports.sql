begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 員工回報：員工在 ERP 內把材料不足、工作回覆、現場或設備問題回報給管理者，管理者回覆、改狀態或轉成工作指派。
-- 人員沿用 app_users；權限沿用 role_permissions，新增模組 staff_reports：
--   查看＝看自己送出的回報；新增＝送出回報與補充留言；修改＝查看並處理全部回報。
-- 回報只記錄需求：不修改庫存、工作指派或任何既有資料（材料只記下回報當下的系統庫存）。
-- 資料表開啟 RLS、只開放 service_role（經 Gateway 呼叫）；稽核沿用 audit_internal.capture_form。
do $guard$ begin
 if to_regprocedure('public.has_app_permission_v1(uuid,text,text)') is null
  or to_regprocedure('public.website_access_v1(uuid,text,text)') is null
  or to_regprocedure('public.next_business_number_value_v1(text)') is null
  or to_regprocedure('public.current_inventory_quantity(uuid)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
  or to_regprocedure('public.increment_row_version()') is null
  or to_regprocedure('public.set_updated_at()') is null
  or to_regclass('public.app_users') is null or to_regclass('public.app_roles') is null
  or to_regclass('public.work_assignments') is null or to_regclass('public.inventory_items') is null
  or to_regclass('public.product_categories') is null
 then raise exception 'Unexpected baseline: staff report dependencies missing'; end if;
 if to_regclass('public.staff_reports') is not null then raise exception 'Staff reports already installed'; end if;
end $guard$;

-- 權限模組：沿用既有角色權限表，只放寬模組名稱檢查。
do $constraint$ declare d text;begin
 select pg_get_constraintdef(oid) into d from pg_constraint where conrelid='public.role_permissions'::regclass and conname='role_permissions_module_check';
 if d is null then raise exception 'Unexpected baseline: role_permissions_module_check missing'; end if;
 if position('staff_reports' in d)=0 then
  alter table public.role_permissions drop constraint role_permissions_module_check;
  execute 'alter table public.role_permissions add constraint role_permissions_module_check check (('||substring(d from 8 for length(d)-8)||') or module = ''staff_reports'')';
 end if;
end $constraint$;

-- 預設：施工人員、操作員可送出回報並查看自己的回報；管理員本來就有全部權限。
-- 只補上尚未設定的列，不改動任何既有權限。其他角色由管理員在「角色權限」自行勾選。
insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete)
select r.code,'staff_reports',true,true,false,false from public.app_roles r where r.code in ('worker','operator')
on conflict (role_code,module) do nothing;

-- 回報主檔：單號 SRyyMMdd-nnn；識別碼由前端產生，重送同一張回報不會重複建立。
create table public.staff_reports (
 id uuid primary key,
 report_no text not null unique,
 category text not null check (category in ('material_shortage','assignment_reply','site_issue','equipment_issue','other')),
 priority text not null default 'normal' check (priority in ('normal','urgent')),
 content text not null default '' check (char_length(content) <= 2000),
 status text not null default 'submitted' check (status in ('submitted','read','in_progress','resolved','rejected')),
 reporter_user_id uuid not null references public.app_users(id) on delete restrict,
 work_assignment_id uuid references public.work_assignments(id) on delete set null,
 linked_assignment_request_id uuid,
 manager_unread boolean not null default true,
 reporter_unread boolean not null default false,
 handled_by_user_id uuid references public.app_users(id) on delete restrict,
 handled_at timestamptz,
 closed_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1 check (row_version > 0),
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 source text not null default 'web' check (source = 'web'),
 constraint staff_reports_closed_check check ((status in ('resolved','rejected')) = (closed_at is not null)),
 constraint staff_reports_handled_check check ((handled_by_user_id is null) = (handled_at is null))
);
create index staff_reports_created_idx on public.staff_reports(created_at desc, id desc);
create index staff_reports_reporter_idx on public.staff_reports(reporter_user_id, created_at desc);
create index staff_reports_open_idx on public.staff_reports(status) where status in ('submitted','read','in_progress');
create index staff_reports_manager_unread_idx on public.staff_reports(created_at) where manager_unread;
create index staff_reports_assignment_idx on public.staff_reports(work_assignment_id);
create index staff_reports_linked_request_idx on public.staff_reports(linked_assignment_request_id);
create index staff_reports_handled_by_idx on public.staff_reports(handled_by_user_id);
create index staff_reports_updated_by_idx on public.staff_reports(updated_by_user_id);

-- 不足材料：連結既有庫存品項；品名與單位另存回報當下的文字，品項日後刪除時仍看得懂。
create table public.staff_report_items (
 id uuid primary key default gen_random_uuid(),
 report_id uuid not null references public.staff_reports(id) on delete cascade,
 inventory_item_id uuid references public.inventory_items(id) on delete set null,
 item_label text not null check (char_length(item_label) between 1 and 400),
 unit text not null default '' check (char_length(unit) <= 30),
 quantity_needed numeric(12,2) not null check (quantity_needed > 0 and quantity_needed <= 99999),
 stock_snapshot numeric,
 note text not null default '' check (char_length(note) <= 200),
 sort_order integer not null default 0 check (sort_order between 0 and 100),
 created_at timestamptz not null default now(),
 constraint staff_report_items_report_item_key unique (report_id, inventory_item_id)
);
create index staff_report_items_item_idx on public.staff_report_items(inventory_item_id);

-- 往來紀錄：留言與狀態變更（狀態變更可附說明）。
create table public.staff_report_messages (
 id uuid primary key default gen_random_uuid(),
 report_id uuid not null references public.staff_reports(id) on delete cascade,
 author_user_id uuid not null references public.app_users(id) on delete restrict,
 kind text not null check (kind in ('comment','status')),
 status_to text check (status_to in ('read','in_progress','resolved','rejected')),
 body text not null default '' check (char_length(body) <= 2000),
 created_at timestamptz not null default now(),
 constraint staff_report_messages_kind_body_check check (
  (kind = 'comment' and status_to is null and char_length(btrim(body)) >= 1) or (kind = 'status' and status_to is not null))
);
create index staff_report_messages_report_idx on public.staff_report_messages(report_id, created_at, id);
create index staff_report_messages_author_idx on public.staff_report_messages(author_user_id);

create trigger staff_reports_increment_row_version before update on public.staff_reports
 for each row execute function public.increment_row_version();
create trigger staff_reports_set_updated_at before update on public.staff_reports
 for each row execute function public.set_updated_at();
create trigger staff_reports_form_audit after insert or update or delete on public.staff_reports
 for each row execute function audit_internal.capture_form('id');
create trigger staff_report_items_form_audit after insert or update or delete on public.staff_report_items
 for each row execute function audit_internal.capture_form('id');
create trigger staff_report_messages_form_audit after insert or update or delete on public.staff_report_messages
 for each row execute function audit_internal.capture_form('id');

alter table public.staff_reports enable row level security;
alter table public.staff_report_items enable row level security;
alter table public.staff_report_messages enable row level security;
revoke all on public.staff_reports, public.staff_report_items, public.staff_report_messages from public, anon, authenticated;
grant select, insert, update, delete on public.staff_reports, public.staff_report_items, public.staff_report_messages to service_role;

-- 今天（台灣時間），用於單號日期。
create function public.staff_report_today_v1() returns date
language sql stable security invoker set search_path='' as $$
 select (pg_catalog.now() at time zone 'Asia/Taipei')::date;
$$;

-- 寫入前的權限檢查：ERP 登入權限、員工回報查看權限及對應操作權限；記錄操作者供稽核。
create function public.staff_report_actor_v1(p_actor uuid, p_action text) returns text
language plpgsql security invoker set search_path='' as $$
declare v_actor text;
begin
 if p_action not in ('VIEW','CREATE','UPDATE')
  or not public.website_access_v1(p_actor,'erp','LOGIN')
  or not public.has_app_permission_v1(p_actor,'staff_reports','VIEW')
  or not public.has_app_permission_v1(p_actor,'staff_reports',p_action) then
  raise exception '沒有員工回報%權限。', case p_action when 'CREATE' then '新增' when 'UPDATE' then '處理' else '查看' end;
 end if;
 select username into v_actor from public.app_users where id = p_actor and is_active and deleted_at is null;
 if v_actor is null then raise exception '無法確認操作帳號。'; end if;
 perform pg_catalog.set_config('app.actor', v_actor, true);
 return v_actor;
end $$;

-- 單筆回報（含材料、往來紀錄、關聯工作指派）。回報當下庫存只給處理人員；目前庫存另需商品與庫存查看權限。
create function public.staff_report_json_v1(p_id uuid, p_manage boolean, p_stock boolean) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
  'id',r.id,'report_no',r.report_no,'category',r.category,'priority',r.priority,'content',r.content,'status',r.status,
  'reporter_user_id',r.reporter_user_id,'reporter_name',coalesce(ru.display_name,ru.username),
  'work_assignment_id',r.work_assignment_id,
  'assignment',case when wa.id is null then null else jsonb_build_object('id',wa.id,'assignment_type',wa.assignment_type,'status',wa.status,
    'instructions',left(wa.instructions,300),'assigned_date',wa.assigned_date,'project_id',wa.project_id,'project_code',p.project_code,
    'project_name',p.name,'customer_id',coalesce(wa.customer_id,p.customer_id),'customer_name',c.name) end,
  'linked_assignment_request_id',r.linked_assignment_request_id,
  'linked_assignees',case when r.linked_assignment_request_id is null then '[]'::jsonb else
   (select coalesce(jsonb_agg(coalesce(u.display_name,u.username) order by coalesce(u.display_name,u.username)),'[]')
    from public.work_assignments a join public.app_users u on u.id = a.assignee_user_id
    where a.assignment_request_id = r.linked_assignment_request_id) end,
  'manager_unread',r.manager_unread,'reporter_unread',r.reporter_unread,
  'handled_by_name',coalesce(hu.display_name,hu.username),'handled_at',r.handled_at,'closed_at',r.closed_at,
  'created_at',r.created_at,'updated_at',r.updated_at,'row_version',r.row_version,
  'items',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'inventory_item_id',i.inventory_item_id,'item_label',i.item_label,
     'unit',i.unit,'quantity_needed',i.quantity_needed,'note',i.note,
     'stock_snapshot',case when p_manage then i.stock_snapshot end,
     'current_stock',case when p_stock and i.inventory_item_id is not null then public.current_inventory_quantity(i.inventory_item_id) end)
    order by i.sort_order, i.created_at, i.id),'[]') from public.staff_report_items i where i.report_id = r.id),
  'messages',(select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'author_user_id',m.author_user_id,
     'author_name',coalesce(mu.display_name,mu.username),'kind',m.kind,'status_to',m.status_to,'body',m.body,'created_at',m.created_at)
    order by m.created_at, m.id),'[]')
    from public.staff_report_messages m join public.app_users mu on mu.id = m.author_user_id where m.report_id = r.id))
 from public.staff_reports r
 join public.app_users ru on ru.id = r.reporter_user_id
 left join public.app_users hu on hu.id = r.handled_by_user_id
 left join public.work_assignments wa on wa.id = r.work_assignment_id
 left join public.projects p on p.id = wa.project_id
 left join public.customers c on c.id = coalesce(wa.customer_id, p.customer_id)
 where r.id = p_id;
$$;

-- 查詢：處理人員看全部未結案及近 180 天的回報；一般員工只看自己的回報。
-- 可送出回報的人另外取得品項清單（不含價格與庫存）及指派給自己的工作，供表單選擇。
create function public.staff_reports_read_v1(p_actor uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare v_manage boolean; v_create boolean; v_stock boolean;
begin
 if not public.website_access_v1(p_actor,'erp','LOGIN') or not public.has_app_permission_v1(p_actor,'staff_reports','VIEW') then
  raise exception '沒有員工回報查看權限。';
 end if;
 v_manage := public.has_app_permission_v1(p_actor,'staff_reports','UPDATE');
 v_create := public.has_app_permission_v1(p_actor,'staff_reports','CREATE');
 v_stock := v_manage and public.has_app_permission_v1(p_actor,'inventory','VIEW');
 return jsonb_build_object(
  'reports',coalesce((select jsonb_agg(public.staff_report_json_v1(x.id, v_manage, v_stock) order by x.created_at desc, x.id desc) from (
    select r.id, r.created_at from public.staff_reports r
    where r.reporter_user_id = p_actor
     or (v_manage and (r.status in ('submitted','read','in_progress') or r.manager_unread or r.updated_at > pg_catalog.now() - interval '180 days'))
    order by r.created_at desc, r.id desc limit 500) x),'[]'),
  'inventory_items',case when v_create then coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'code',i.inventory_code,'name',i.item_name,
    'brand',i.brand,'model',i.model,'unit',i.unit,'category',pc.name) order by pc.name nulls last, i.item_name, i.id)
    from public.inventory_items i left join public.product_categories pc on pc.id = i.category_id
    where i.inventory_status = 'active'),'[]') else '[]'::jsonb end,
  'my_assignments',case when v_create then coalesce((select jsonb_agg(x.row order by x.sort_date desc, x.created_at desc, x.id) from (
    select a.id, a.created_at, coalesce(a.assigned_date, (a.created_at at time zone 'Asia/Taipei')::date) as sort_date,
     jsonb_build_object('id',a.id,'assignment_type',a.assignment_type,'status',a.status,'instructions',left(a.instructions,300),
      'assigned_date',a.assigned_date,'project_id',a.project_id,'project_code',p.project_code,'project_name',p.name,
      'customer_id',coalesce(a.customer_id,p.customer_id),'customer_name',c.name,'created_at',a.created_at) as row
    from public.work_assignments a
    left join public.projects p on p.id = a.project_id
    left join public.customers c on c.id = coalesce(a.customer_id, p.customer_id)
    where a.assignee_user_id = p_actor
     and (a.status in ('pending','in_progress') or (a.status = 'completed' and a.completed_at > pg_catalog.now() - interval '30 days'))
    order by coalesce(a.assigned_date, (a.created_at at time zone 'Asia/Taipei')::date) desc, a.created_at desc limit 100) x),'[]')
   else '[]'::jsonb end,
  'counts',jsonb_build_object(
   'manager_unread',case when v_manage then (select count(*) from public.staff_reports where manager_unread) else 0 end,
   'open',case when v_manage then (select count(*) from public.staff_reports where status in ('submitted','read','in_progress')) else 0 end,
   'mine_unread',(select count(*) from public.staff_reports where reporter_user_id = p_actor and reporter_unread)),
  'permissions',jsonb_build_object('create',v_create,'manage',v_manage,'stock',v_stock),
  'today',public.staff_report_today_v1());
end $$;

-- 首頁提醒：未讀數與未結案數（沒有查看權限時回傳 null，不影響首頁其他資料）。
create function public.staff_report_summary_v1(p_actor uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare v_manage boolean;
begin
 if not public.website_access_v1(p_actor,'erp','LOGIN') or not public.has_app_permission_v1(p_actor,'staff_reports','VIEW') then return null; end if;
 v_manage := public.has_app_permission_v1(p_actor,'staff_reports','UPDATE');
 return jsonb_build_object('manage',v_manage,'create',public.has_app_permission_v1(p_actor,'staff_reports','CREATE'),
  'manager_unread',case when v_manage then (select count(*) from public.staff_reports where manager_unread) else 0 end,
  'open',case when v_manage then (select count(*) from public.staff_reports where status in ('submitted','read','in_progress')) else 0 end,
  'urgent_open',case when v_manage then (select count(*) from public.staff_reports where priority = 'urgent' and status in ('submitted','read','in_progress')) else 0 end,
  'mine_unread',(select count(*) from public.staff_reports where reporter_user_id = p_actor and reporter_unread),
  'mine_open',(select count(*) from public.staff_reports where reporter_user_id = p_actor and status in ('submitted','read','in_progress')));
end $$;

-- 送出回報。材料不足須列出 1–30 項有效品項與需要數量，並記下當下系統庫存；其他類型須填寫內容。
-- 可選擇一筆指派給自己的工作（工作回覆必選），工作內容由工作指派帶出，不另存。
create function public.create_staff_report_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
 v_id uuid; v_category text; v_priority text; v_content text; v_assignment uuid; v_items jsonb;
 v_existing public.staff_reports; v_today date := public.staff_report_today_v1(); v_n bigint; v_ids uuid[]; v_count integer;
begin
 perform public.staff_report_actor_v1(p_actor,'CREATE');
 if jsonb_typeof(p_payload) is distinct from 'object' then raise exception '回報資料格式不正確。'; end if;
 if coalesce(p_payload->>'id','') !~ v_uuid then raise exception '回報識別碼不正確，請重新開啟表單。'; end if;
 v_id := (p_payload->>'id')::uuid;
 select * into v_existing from public.staff_reports where id = v_id;
 if found then
  if v_existing.reporter_user_id = p_actor then
   return public.staff_report_json_v1(v_id, public.has_app_permission_v1(p_actor,'staff_reports','UPDATE'), false);
  end if;
  raise exception '回報識別碼重複，請重新開啟表單。';
 end if;
 v_category := btrim(coalesce(p_payload->>'category',''));
 v_priority := coalesce(nullif(btrim(coalesce(p_payload->>'priority','')),''),'normal');
 v_content := btrim(coalesce(p_payload->>'content',''));
 v_items := coalesce(p_payload->'items','[]'::jsonb);
 if v_category not in ('material_shortage','assignment_reply','site_issue','equipment_issue','other') then raise exception '請選擇回報類型。'; end if;
 if v_priority not in ('normal','urgent') then raise exception '緊急程度不正確。'; end if;
 if char_length(v_content) > 2000 then raise exception '回報內容最多 2000 字。'; end if;
 if jsonb_typeof(v_items) <> 'array' then raise exception '材料清單格式不正確。'; end if;
 if nullif(p_payload->>'work_assignment_id','') is not null then
  if p_payload->>'work_assignment_id' !~ v_uuid then raise exception '請選擇指派給您的工作。'; end if;
  v_assignment := (p_payload->>'work_assignment_id')::uuid;
  if not exists (select 1 from public.work_assignments where id = v_assignment and assignee_user_id = p_actor and status <> 'cancelled') then
   raise exception '請選擇指派給您的工作。';
  end if;
 end if;
 if v_category = 'assignment_reply' and v_assignment is null then raise exception '工作回覆請選擇要回覆的工作指派。'; end if;
 if v_category = 'material_shortage' then
  if jsonb_array_length(v_items) not between 1 and 30 then raise exception '請列出 1 至 30 項不足的材料。'; end if;
  if exists (select 1 from jsonb_array_elements(v_items) e
    cross join lateral (select case when jsonb_typeof(e->'quantity') = 'number' then (e->>'quantity')::numeric end as q) x
    where jsonb_typeof(e) <> 'object' or coalesce(e->>'inventory_item_id','') !~ v_uuid
     or x.q is null or x.q <= 0 or x.q > 99999 or x.q <> round(x.q, 2)
     or (e ? 'note' and jsonb_typeof(e->'note') <> 'string') or char_length(btrim(coalesce(e->>'note',''))) > 200) then
   raise exception '每項材料都要選擇品項；需要數量為 0.01–99999（最多兩位小數）；備註最多 200 字。';
  end if;
  select array_agg(distinct (e->>'inventory_item_id')::uuid) into v_ids from jsonb_array_elements(v_items) e;
  if cardinality(v_ids) <> jsonb_array_length(v_items) then raise exception '同一品項請合併成一列。'; end if;
  if (select count(*) from public.inventory_items where id = any(v_ids) and inventory_status = 'active') <> cardinality(v_ids) then
   raise exception '部分品項已停用或不存在，請重新選擇。';
  end if;
 else
  if jsonb_array_length(v_items) > 0 then raise exception '只有「材料不足」可以列出材料。'; end if;
  if char_length(v_content) < 1 then raise exception '請填寫回報內容。'; end if;
 end if;
 select count(*) into v_count from public.staff_reports where reporter_user_id = p_actor and created_at > pg_catalog.now() - interval '1 hour';
 if v_count >= 30 then raise exception '一小時內最多送出 30 筆回報，請稍後再試。'; end if;
 v_n := public.next_business_number_value_v1('staff_report:' || to_char(v_today,'YYMMDD'));
 insert into public.staff_reports(id,report_no,category,priority,content,reporter_user_id,work_assignment_id,updated_by_user_id)
 values (v_id, 'SR' || to_char(v_today,'YYMMDD') || '-' || case when v_n < 1000 then lpad(v_n::text,3,'0') else v_n::text end,
  v_category, v_priority, v_content, p_actor, v_assignment, p_actor);
 insert into public.staff_report_items(report_id,inventory_item_id,item_label,unit,quantity_needed,stock_snapshot,note,sort_order)
 select v_id, i.id, left(concat_ws('｜', i.item_name, nullif(btrim(concat_ws(' ', i.brand, i.model)),'')), 400), left(i.unit, 30),
  (x.e->>'quantity')::numeric, public.current_inventory_quantity(i.id), btrim(coalesce(x.e->>'note','')), x.o::integer
 from jsonb_array_elements(v_items) with ordinality x(e, o)
 join public.inventory_items i on i.id = (x.e->>'inventory_item_id')::uuid;
 return public.staff_report_json_v1(v_id, public.has_app_permission_v1(p_actor,'staff_reports','UPDATE'), false);
exception when unique_violation then
 raise exception '這筆回報可能已經送出，請重新整理確認。';
end $$;

-- 開啟回報時標記已讀：處理人員開啟他人的未讀回報 → 已讀；回報人開啟自己的回報 → 清除新回覆提醒。
create function public.read_staff_report_v1(p_actor uuid, p_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_row public.staff_reports; v_manage boolean; v_handle boolean; v_own boolean;
begin
 perform public.staff_report_actor_v1(p_actor,'VIEW');
 v_manage := public.has_app_permission_v1(p_actor,'staff_reports','UPDATE');
 select * into v_row from public.staff_reports where id = p_id for update;
 if v_row.id is null or (not v_manage and v_row.reporter_user_id <> p_actor) then raise exception '找不到此筆回報。'; end if;
 v_own := v_row.reporter_user_id = p_actor;
 v_handle := v_manage and not v_own and (v_row.manager_unread or v_row.status = 'submitted');
 if v_handle or (v_own and v_row.reporter_unread) then
  update public.staff_reports set
   manager_unread = case when v_handle then false else manager_unread end,
   status = case when v_handle and status = 'submitted' then 'read' else status end,
   handled_by_user_id = case when v_handle and status = 'submitted' then p_actor else handled_by_user_id end,
   handled_at = case when v_handle and status = 'submitted' then pg_catalog.now() else handled_at end,
   reporter_unread = case when v_own then false else reporter_unread end,
   updated_by_user_id = p_actor
  where id = p_id;
 end if;
 return public.staff_report_json_v1(p_id, v_manage, v_manage and public.has_app_permission_v1(p_actor,'inventory','VIEW'));
end $$;

-- 留言：回報人補充（未結案時）；處理人員回覆任何回報。對方會看到新留言提醒。
create function public.comment_staff_report_v1(p_actor uuid, p_id uuid, p_body text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_row public.staff_reports; v_manage boolean; v_own boolean; v_body text := btrim(coalesce(p_body,''));
begin
 perform public.staff_report_actor_v1(p_actor,'VIEW');
 v_manage := public.has_app_permission_v1(p_actor,'staff_reports','UPDATE');
 select * into v_row from public.staff_reports where id = p_id for update;
 if v_row.id is null or (not v_manage and v_row.reporter_user_id <> p_actor) then raise exception '找不到此筆回報。'; end if;
 v_own := v_row.reporter_user_id = p_actor;
 if not v_manage then
  if not public.has_app_permission_v1(p_actor,'staff_reports','CREATE') then raise exception '沒有員工回報新增權限。'; end if;
  if v_row.status in ('resolved','rejected') then raise exception '此回報已結案；如有新狀況，請另外送出回報。'; end if;
 end if;
 if char_length(v_body) not between 1 and 2000 then raise exception '請填寫留言（最多 2000 字）。'; end if;
 insert into public.staff_report_messages(report_id,author_user_id,kind,body) values (p_id, p_actor, 'comment', v_body);
 update public.staff_reports set
  manager_unread = v_own,
  reporter_unread = not v_own,
  status = case when not v_own and status = 'submitted' then 'read' else status end,
  handled_by_user_id = case when v_own then handled_by_user_id else p_actor end,
  handled_at = case when v_own then handled_at else pg_catalog.now() end,
  updated_by_user_id = p_actor
 where id = p_id;
 return public.staff_report_json_v1(p_id, v_manage, v_manage and public.has_app_permission_v1(p_actor,'inventory','VIEW'));
end $$;

-- 處理狀態：處理中、已完成、退回（須填原因）；已結案的回報只能改回處理中。
create function public.set_staff_report_status_v1(p_actor uuid, p_id uuid, p_row_version integer, p_status text, p_note text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_row public.staff_reports; v_note text := btrim(coalesce(p_note,''));
begin
 perform public.staff_report_actor_v1(p_actor,'UPDATE');
 if p_status is null or p_status not in ('in_progress','resolved','rejected') then raise exception '請選擇有效的處理狀態。'; end if;
 if char_length(v_note) > 2000 then raise exception '說明最多 2000 字。'; end if;
 select * into v_row from public.staff_reports where id = p_id for update;
 if v_row.id is null then raise exception '找不到此筆回報。'; end if;
 if v_row.row_version is distinct from p_row_version then raise exception '此回報已被其他使用者更新，請重新載入。'; end if;
 if v_row.status = p_status then raise exception '回報已是「%」狀態。', case p_status when 'in_progress' then '處理中' when 'resolved' then '已完成' else '退回' end; end if;
 if v_row.status in ('resolved','rejected') and p_status <> 'in_progress' then raise exception '已結案的回報只能改回「處理中」。'; end if;
 if p_status = 'rejected' and v_note = '' then raise exception '退回時請填寫原因。'; end if;
 update public.staff_reports set status = p_status,
  closed_at = case when p_status in ('resolved','rejected') then pg_catalog.now() end,
  handled_by_user_id = p_actor, handled_at = pg_catalog.now(),
  manager_unread = false, reporter_unread = reporter_user_id <> p_actor, updated_by_user_id = p_actor
 where id = p_id;
 insert into public.staff_report_messages(report_id,author_user_id,kind,status_to,body) values (p_id, p_actor, 'status', p_status, v_note);
 return public.staff_report_json_v1(p_id, true, public.has_app_permission_v1(p_actor,'inventory','VIEW'));
end $$;

-- 轉成工作指派：工作指派仍由既有「建立工作指派」建立；建立後以該次指派的請求識別碼關聯回報並改為處理中。
-- 找不到本人剛建立的指派（例如取消建立）時不變更回報，回傳 linked=false。
create function public.link_staff_report_assignment_v1(p_actor uuid, p_id uuid, p_request_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_row public.staff_reports; v_names text; v_status text;
begin
 perform public.staff_report_actor_v1(p_actor,'UPDATE');
 if p_request_id is null then raise exception '工作指派資料不正確。'; end if;
 select * into v_row from public.staff_reports where id = p_id for update;
 if v_row.id is null then raise exception '找不到此筆回報。'; end if;
 select string_agg(coalesce(u.display_name,u.username), '、' order by coalesce(u.display_name,u.username)) into v_names
 from public.work_assignments a join public.app_users u on u.id = a.assignee_user_id
 where a.assignment_request_id = p_request_id and a.created_by_user_id = p_actor;
 if v_names is null or v_row.linked_assignment_request_id is not distinct from p_request_id then
  return jsonb_build_object('linked', v_names is not null,
   'report', public.staff_report_json_v1(p_id, true, public.has_app_permission_v1(p_actor,'inventory','VIEW')));
 end if;
 v_status := case when v_row.status in ('submitted','read') then 'in_progress' else v_row.status end;
 update public.staff_reports set linked_assignment_request_id = p_request_id, status = v_status,
  handled_by_user_id = p_actor, handled_at = pg_catalog.now(),
  manager_unread = false, reporter_unread = reporter_user_id <> p_actor, updated_by_user_id = p_actor
 where id = p_id;
 insert into public.staff_report_messages(report_id,author_user_id,kind,status_to,body)
 values (p_id, p_actor, 'status', case when v_status = 'submitted' then 'read' else v_status end, left('已轉成工作指派，指派給：' || v_names, 2000));
 return jsonb_build_object('linked', true,
  'report', public.staff_report_json_v1(p_id, true, public.has_app_permission_v1(p_actor,'inventory','VIEW')));
end $$;

revoke all on function public.staff_report_today_v1(), public.staff_report_actor_v1(uuid,text),
 public.staff_report_json_v1(uuid,boolean,boolean), public.staff_reports_read_v1(uuid), public.staff_report_summary_v1(uuid),
 public.create_staff_report_v1(uuid,jsonb), public.read_staff_report_v1(uuid,uuid), public.comment_staff_report_v1(uuid,uuid,text),
 public.set_staff_report_status_v1(uuid,uuid,integer,text,text), public.link_staff_report_assignment_v1(uuid,uuid,uuid)
 from public, anon, authenticated;
grant execute on function public.staff_report_today_v1(), public.staff_report_actor_v1(uuid,text),
 public.staff_report_json_v1(uuid,boolean,boolean), public.staff_reports_read_v1(uuid), public.staff_report_summary_v1(uuid),
 public.create_staff_report_v1(uuid,jsonb), public.read_staff_report_v1(uuid,uuid), public.comment_staff_report_v1(uuid,uuid,text),
 public.set_staff_report_status_v1(uuid,uuid,integer,text,text), public.link_staff_report_assignment_v1(uuid,uuid,uuid)
 to service_role;

comment on table public.staff_reports is '員工回報：材料不足、工作回覆、現場或設備問題等，由管理者回覆與處理；不修改庫存。';
comment on table public.staff_report_items is '員工回報的不足材料（連結庫存品項，另存回報當下品名、單位與系統庫存）。';
comment on table public.staff_report_messages is '員工回報的留言與狀態變更紀錄。';

notify pgrst,'reload schema';
commit;
