begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 工具領用單（進出貨管理 → 工具領用單子頁籤）：公司工具、公司貨車、領用單（領用人、貨車、工具明細與歸還日期）。
-- 人員沿用 app_users；權限沿用 pickups（取貨）模組的查看／新增／修改／刪除；稽核沿用 audit_internal.capture_form。
-- 不修改既有資料表、庫存帳或任何既有函式；工具不是庫存品項，不影響即時庫存。
do $guard$ begin
 if to_regprocedure('public.has_app_permission_v1(uuid,text,text)') is null
  or to_regprocedure('public.website_access_v1(uuid,text,text)') is null
  or to_regprocedure('public.next_business_number_value_v1(text)') is null
  or to_regprocedure('audit_internal.capture_form()') is null
  or to_regprocedure('public.increment_row_version()') is null
  or to_regprocedure('public.set_updated_at()') is null
  or to_regclass('public.app_users') is null
 then raise exception 'Unexpected baseline: tool checkout dependencies missing'; end if;
 if to_regclass('public.company_tools') is not null or to_regclass('public.company_vehicles') is not null
  or to_regclass('public.tool_checkout_documents') is not null
 then raise exception 'Tool checkout already installed'; end if;
end $guard$;

-- 公司貨車：以車牌識別，名稱選填（例如「1 號貨車」）。
create table public.company_vehicles (
 id uuid primary key default gen_random_uuid(),
 plate_no text not null check (plate_no ~ '^[A-Z0-9-]{2,12}$'),
 name text check (name is null or char_length(name) between 1 and 40),
 is_active boolean not null default true,
 note text not null default '' check (char_length(note) <= 200),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web')
);
create unique index company_vehicles_plate_uidx on public.company_vehicles(plate_no);
create index company_vehicles_created_by_idx on public.company_vehicles(created_by_user_id);
create index company_vehicles_updated_by_idx on public.company_vehicles(updated_by_user_id);

-- 公司工具：一筆一種工具；同款多件以持有數量記錄（單件工具數量為 1）。
create table public.company_tools (
 id uuid primary key default gen_random_uuid(),
 tool_code text not null check (tool_code ~ '^[A-Z0-9-]{1,20}$'),
 name text not null check (char_length(name) between 1 and 80),
 category text not null default '' check (char_length(category) <= 40),
 brand text not null default '' check (char_length(brand) <= 60),
 model text not null default '' check (char_length(model) <= 80),
 serial_no text not null default '' check (char_length(serial_no) <= 80),
 quantity integer not null default 1 check (quantity between 1 and 9999),
 is_active boolean not null default true,
 note text not null default '' check (char_length(note) <= 500),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web')
);
create unique index company_tools_code_uidx on public.company_tools(tool_code);
create index company_tools_created_by_idx on public.company_tools(created_by_user_id);
create index company_tools_updated_by_idx on public.company_tools(updated_by_user_id);

-- 領用單：單號 TCyyMMdd-nnn；貨車可不填（未放貨車）。識別碼由前端產生，重送同一張新增單不會重複建立。
create table public.tool_checkout_documents (
 id uuid primary key,
 document_no text not null unique,
 checkout_date date not null,
 vehicle_id uuid references public.company_vehicles(id) on delete restrict,
 note text not null default '' check (char_length(note) <= 500),
 created_by_user_id uuid not null references public.app_users(id) on delete restrict,
 updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 row_version integer not null default 1,
 source text not null default 'web' check (source = 'web')
);
create index tool_checkout_documents_date_idx on public.tool_checkout_documents(checkout_date desc, document_no desc);
create index tool_checkout_documents_vehicle_idx on public.tool_checkout_documents(vehicle_id);
create index tool_checkout_documents_created_by_idx on public.tool_checkout_documents(created_by_user_id);
create index tool_checkout_documents_updated_by_idx on public.tool_checkout_documents(updated_by_user_id);

-- 領用人（可多人）：沿用 app_users。
create table public.tool_checkout_borrowers (
 document_id uuid not null references public.tool_checkout_documents(id) on delete cascade,
 user_id uuid not null references public.app_users(id) on delete restrict,
 created_at timestamptz not null default now(),
 primary key (document_id, user_id)
);
create index tool_checkout_borrowers_user_idx on public.tool_checkout_borrowers(user_id);

-- 領用工具明細：同一張單同一工具一列；歸還日期空白表示仍在外（領用中）。
create table public.tool_checkout_lines (
 id uuid primary key default gen_random_uuid(),
 document_id uuid not null references public.tool_checkout_documents(id) on delete cascade,
 tool_id uuid not null references public.company_tools(id) on delete restrict,
 quantity integer not null check (quantity between 1 and 9999),
 returned_on date,
 returned_by_user_id uuid references public.app_users(id) on delete restrict,
 note text not null default '' check (char_length(note) <= 200),
 sort_order integer not null default 0 check (sort_order between 0 and 1000),
 created_at timestamptz not null default now(),
 constraint tool_checkout_lines_document_tool_key unique (document_id, tool_id),
 constraint tool_checkout_lines_returned_check check ((returned_on is null) = (returned_by_user_id is null))
);
create index tool_checkout_lines_tool_idx on public.tool_checkout_lines(tool_id);
create index tool_checkout_lines_open_idx on public.tool_checkout_lines(tool_id) where returned_on is null;
create index tool_checkout_lines_returned_by_idx on public.tool_checkout_lines(returned_by_user_id);

create trigger company_vehicles_increment_row_version before update on public.company_vehicles
 for each row execute function public.increment_row_version();
create trigger company_vehicles_set_updated_at before update on public.company_vehicles
 for each row execute function public.set_updated_at();
create trigger company_tools_increment_row_version before update on public.company_tools
 for each row execute function public.increment_row_version();
create trigger company_tools_set_updated_at before update on public.company_tools
 for each row execute function public.set_updated_at();
create trigger tool_checkout_documents_increment_row_version before update on public.tool_checkout_documents
 for each row execute function public.increment_row_version();
create trigger tool_checkout_documents_set_updated_at before update on public.tool_checkout_documents
 for each row execute function public.set_updated_at();
create trigger company_vehicles_form_audit after insert or update or delete on public.company_vehicles
 for each row execute function audit_internal.capture_form('id');
create trigger company_tools_form_audit after insert or update or delete on public.company_tools
 for each row execute function audit_internal.capture_form('id');
create trigger tool_checkout_documents_form_audit after insert or update or delete on public.tool_checkout_documents
 for each row execute function audit_internal.capture_form('id');
create trigger tool_checkout_borrowers_form_audit after insert or update or delete on public.tool_checkout_borrowers
 for each row execute function audit_internal.capture_form('document_id,user_id');
create trigger tool_checkout_lines_form_audit after insert or update or delete on public.tool_checkout_lines
 for each row execute function audit_internal.capture_form('id');

alter table public.company_vehicles enable row level security;
alter table public.company_tools enable row level security;
alter table public.tool_checkout_documents enable row level security;
alter table public.tool_checkout_borrowers enable row level security;
alter table public.tool_checkout_lines enable row level security;
revoke all on public.company_vehicles, public.company_tools, public.tool_checkout_documents, public.tool_checkout_borrowers, public.tool_checkout_lines
 from public, anon, authenticated;
grant select, insert, update, delete on public.company_vehicles, public.company_tools, public.tool_checkout_documents,
 public.tool_checkout_borrowers, public.tool_checkout_lines to service_role;

-- 今天（台灣時間）：領用與歸還日期不可晚於今天。
create function public.tool_checkout_today_v1() returns date
language sql stable security invoker set search_path='' as $$
 select (pg_catalog.now() at time zone 'Asia/Taipei')::date;
$$;

-- 寫入：ERP 登入權限加上取貨模組的查看與對應的新增／修改／刪除，並記錄操作者供稽核。
create function public.tool_checkout_actor_v1(p_actor uuid, p_action text) returns text
language plpgsql security invoker set search_path='' as $$
declare v_actor text;
begin
 if p_action not in ('CREATE','UPDATE','DELETE')
  or not public.website_access_v1(p_actor,'erp','LOGIN')
  or not public.has_app_permission_v1(p_actor,'pickups','VIEW')
  or not public.has_app_permission_v1(p_actor,'pickups',p_action) then
  raise exception '沒有工具領用%權限。', case p_action when 'CREATE' then '新增' when 'UPDATE' then '修改' else '刪除' end;
 end if;
 select username into v_actor from public.app_users where id = p_actor and is_active;
 if v_actor is null then raise exception '無法確認操作帳號。'; end if;
 perform pg_catalog.set_config('app.actor', v_actor, true);
 return v_actor;
end $$;

-- 查詢：工具（含領用中數量）、貨車、領用單（領用人、工具明細）、可選的領用人與權限。
create function public.tool_checkout_read_v1(p_actor uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
 if not public.website_access_v1(p_actor,'erp','LOGIN') or not public.has_app_permission_v1(p_actor,'pickups','VIEW') then
  raise exception '沒有工具領用查看權限。';
 end if;
 return jsonb_build_object(
  'tools', coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'tool_code',t.tool_code,'name',t.name,'category',t.category,
    'brand',t.brand,'model',t.model,'serial_no',t.serial_no,'quantity',t.quantity,'out_quantity',coalesce(o.out_quantity,0),
    'is_active',t.is_active,'note',t.note,'row_version',t.row_version,'updated_at',t.updated_at) order by t.tool_code, t.id)
   from public.company_tools t
   left join (select l.tool_id, sum(l.quantity)::integer as out_quantity from public.tool_checkout_lines l
              where l.returned_on is null group by l.tool_id) o on o.tool_id = t.id),'[]'),
  'vehicles', coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'plate_no',v.plate_no,'name',v.name,'is_active',v.is_active,
    'note',v.note,'row_version',v.row_version,'updated_at',v.updated_at) order by v.plate_no, v.id)
   from public.company_vehicles v),'[]'),
  'documents', coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'document_no',d.document_no,'checkout_date',d.checkout_date,
    'vehicle_id',d.vehicle_id,'note',d.note,'row_version',d.row_version,'updated_at',d.updated_at,
    'created_by_name',coalesce(cu.display_name,cu.username),'updated_by_name',coalesce(uu.display_name,uu.username),
    'borrowers',(select coalesce(jsonb_agg(jsonb_build_object('user_id',b.user_id,'display_name',coalesce(u.display_name,u.username))
       order by coalesce(u.display_name,u.username), b.user_id),'[]')
      from public.tool_checkout_borrowers b join public.app_users u on u.id = b.user_id where b.document_id = d.id),
    'lines',(select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'tool_id',l.tool_id,'quantity',l.quantity,'returned_on',l.returned_on,
       'note',l.note) order by l.sort_order, l.created_at, l.id),'[]')
      from public.tool_checkout_lines l where l.document_id = d.id))
    order by d.checkout_date desc, d.document_no desc)
   from public.tool_checkout_documents d
   left join public.app_users cu on cu.id = d.created_by_user_id
   left join public.app_users uu on uu.id = d.updated_by_user_id),'[]'),
  'users', coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'display_name',coalesce(u.display_name,u.username),
    'can_work_on_site',coalesce(u.can_work_on_site,false)) order by coalesce(u.display_name,u.username), u.id)
   from public.app_users u where u.is_active and u.deleted_at is null),'[]'),
  'today', public.tool_checkout_today_v1(),
  'permissions', jsonb_build_object(
   'create', public.has_app_permission_v1(p_actor,'pickups','CREATE'),
   'update', public.has_app_permission_v1(p_actor,'pickups','UPDATE'),
   'delete', public.has_app_permission_v1(p_actor,'pickups','DELETE')));
end $$;

-- 新增或修改工具。編號留空時自動編為 T0001 起；持有數量不可少於領用中數量，領用中的工具不能停用。
create function public.save_company_tool_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_old public.company_tools; v_row public.company_tools;
 v_code text := upper(btrim(coalesce(p_payload->>'tool_code',''))); v_name text := btrim(coalesce(p_payload->>'name',''));
 v_category text := btrim(coalesce(p_payload->>'category','')); v_brand text := btrim(coalesce(p_payload->>'brand',''));
 v_model text := btrim(coalesce(p_payload->>'model','')); v_serial text := btrim(coalesce(p_payload->>'serial_no',''));
 v_note text := btrim(coalesce(p_payload->>'note','')); v_quantity integer; v_active boolean; v_out integer := 0; v_n bigint;
begin
 perform public.tool_checkout_actor_v1(p_actor, case when v_id is null then 'CREATE' else 'UPDATE' end);
 if jsonb_typeof(p_payload->'quantity') is distinct from 'number' or (p_payload->>'quantity')::numeric not between 1 and 9999
  or (p_payload->>'quantity')::numeric <> trunc((p_payload->>'quantity')::numeric) then
  raise exception '持有數量須為 1–9999 的整數。';
 end if;
 v_quantity := (p_payload->>'quantity')::integer;
 if p_payload ? 'is_active' and jsonb_typeof(p_payload->'is_active') <> 'boolean' then raise exception '啟用狀態格式不正確。'; end if;
 v_active := coalesce((p_payload->>'is_active')::boolean, true);
 if char_length(v_name) not between 1 and 80 then raise exception '請填寫工具名稱（最多 80 字）。'; end if;
 if char_length(v_category) > 40 or char_length(v_brand) > 60 or char_length(v_model) > 80 or char_length(v_serial) > 80 or char_length(v_note) > 500 then
  raise exception '分類最多 40 字、廠牌 60 字、型號與序號各 80 字、備註 500 字。';
 end if;
 if v_code <> '' and v_code !~ '^[A-Z0-9-]{1,20}$' then raise exception '工具編號限 1–20 個英文字母、數字或「-」。'; end if;
 if v_id is not null then
  select * into v_old from public.company_tools where id = v_id for update;
  if v_old.id is null or v_old.row_version is distinct from nullif(p_payload->>'row_version','')::integer then
   raise exception '此工具已被其他使用者更新或刪除，請重新載入。';
  end if;
  if v_code = '' then v_code := v_old.tool_code; end if;
  select coalesce(sum(quantity),0) into v_out from public.tool_checkout_lines where tool_id = v_id and returned_on is null;
  if v_quantity < v_out then raise exception '「%」目前有 % 件領用中，持有數量不可少於領用中數量。', v_old.name, v_out; end if;
  if not v_active and v_out > 0 then raise exception '「%」仍有 % 件領用中，歸還後才能停用。', v_old.name, v_out; end if;
  update public.company_tools
  set tool_code = v_code, name = v_name, category = v_category, brand = v_brand, model = v_model, serial_no = v_serial,
   quantity = v_quantity, is_active = v_active, note = v_note, updated_by_user_id = p_actor
  where id = v_id returning * into v_row;
 else
  if v_code = '' then
   loop
    v_n := public.next_business_number_value_v1('company_tool');
    v_code := 'T' || lpad(v_n::text, 4, '0');
    exit when not exists (select 1 from public.company_tools where tool_code = v_code);
   end loop;
  end if;
  insert into public.company_tools(tool_code,name,category,brand,model,serial_no,quantity,is_active,note,created_by_user_id,updated_by_user_id)
  values (v_code, v_name, v_category, v_brand, v_model, v_serial, v_quantity, v_active, v_note, p_actor, p_actor) returning * into v_row;
 end if;
 return to_jsonb(v_row) || jsonb_build_object('out_quantity', v_out);
exception when unique_violation then
 raise exception '工具編號「%」已被使用，請改用其他編號。', v_code;
end $$;

-- 刪除工具：領用中不可刪除；已有領用紀錄時改為停用，保留歷史。
create function public.delete_company_tool_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.company_tools;
begin
 perform public.tool_checkout_actor_v1(p_actor,'DELETE');
 select * into v_old from public.company_tools where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此工具已被其他使用者更新或刪除，請重新載入。';
 end if;
 if exists (select 1 from public.tool_checkout_lines where tool_id = p_id and returned_on is null) then
  raise exception '「%」仍有領用中紀錄，歸還後才能刪除。', v_old.name;
 end if;
 begin
  delete from public.company_tools where id = p_id;
 exception when foreign_key_violation or restrict_violation then
  update public.company_tools set is_active = false, updated_by_user_id = p_actor where id = p_id and is_active;
  return jsonb_build_object('deleted', 0, 'deactivated', true);
 end;
 return jsonb_build_object('deleted', 1, 'deactivated', false);
end $$;

-- 新增或修改貨車。車上仍有領用中的工具時不能停用。
create function public.save_company_vehicle_v1(p_actor uuid, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_old public.company_vehicles; v_row public.company_vehicles;
 v_plate text := upper(btrim(coalesce(p_payload->>'plate_no',''))); v_name text := nullif(btrim(coalesce(p_payload->>'name','')),'');
 v_note text := btrim(coalesce(p_payload->>'note','')); v_active boolean;
begin
 perform public.tool_checkout_actor_v1(p_actor, case when v_id is null then 'CREATE' else 'UPDATE' end);
 if v_plate !~ '^[A-Z0-9-]{2,12}$' then raise exception '車牌限 2–12 個英文字母、數字或「-」。'; end if;
 if char_length(coalesce(v_name,'')) > 40 or char_length(v_note) > 200 then raise exception '貨車名稱最多 40 字，備註最多 200 字。'; end if;
 if p_payload ? 'is_active' and jsonb_typeof(p_payload->'is_active') <> 'boolean' then raise exception '啟用狀態格式不正確。'; end if;
 v_active := coalesce((p_payload->>'is_active')::boolean, true);
 if v_id is not null then
  select * into v_old from public.company_vehicles where id = v_id for update;
  if v_old.id is null or v_old.row_version is distinct from nullif(p_payload->>'row_version','')::integer then
   raise exception '此貨車已被其他使用者更新或刪除，請重新載入。';
  end if;
  if not v_active and exists (select 1 from public.tool_checkout_documents d join public.tool_checkout_lines l on l.document_id = d.id
     where d.vehicle_id = v_id and l.returned_on is null) then
   raise exception '貨車「%」上仍有領用中的工具，歸還後才能停用。', v_old.plate_no;
  end if;
  update public.company_vehicles set plate_no = v_plate, name = v_name, note = v_note, is_active = v_active, updated_by_user_id = p_actor
  where id = v_id returning * into v_row;
 else
  insert into public.company_vehicles(plate_no,name,note,is_active,created_by_user_id,updated_by_user_id)
  values (v_plate, v_name, v_note, v_active, p_actor, p_actor) returning * into v_row;
 end if;
 return to_jsonb(v_row);
exception when unique_violation then
 raise exception '車牌「%」已建立，請勿重複新增。', v_plate;
end $$;

-- 刪除貨車：車上仍有領用中的工具時不可刪除；已有領用紀錄時改為停用，保留歷史。
create function public.delete_company_vehicle_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.company_vehicles;
begin
 perform public.tool_checkout_actor_v1(p_actor,'DELETE');
 select * into v_old from public.company_vehicles where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此貨車已被其他使用者更新或刪除，請重新載入。';
 end if;
 if exists (select 1 from public.tool_checkout_documents d join public.tool_checkout_lines l on l.document_id = d.id
    where d.vehicle_id = p_id and l.returned_on is null) then
  raise exception '貨車「%」上仍有領用中的工具，歸還後才能刪除。', v_old.plate_no;
 end if;
 begin
  delete from public.company_vehicles where id = p_id;
 exception when foreign_key_violation or restrict_violation then
  update public.company_vehicles set is_active = false, updated_by_user_id = p_actor where id = p_id and is_active;
  return jsonb_build_object('deleted', 0, 'deactivated', true);
 end;
 return jsonb_build_object('deleted', 1, 'deactivated', false);
end $$;

-- 新增（p_action='create'）或修改（'update'）整張領用單：表頭、領用人、工具明細與各工具歸還日期一次存檔。
-- 鎖定順序：領用單 → 工具（依 id），避免同一工具被同時領用超過持有數量。
create function public.save_tool_checkout_v1(p_actor uuid, p_action text, p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 v_id uuid := nullif(p_payload->>'id','')::uuid; v_version integer := nullif(p_payload->>'row_version','')::integer;
 v_old public.tool_checkout_documents; v_row public.tool_checkout_documents; v_today date := public.tool_checkout_today_v1();
 v_date date; v_vehicle uuid := nullif(p_payload->>'vehicle_id','')::uuid; v_note text := btrim(coalesce(p_payload->>'note',''));
 v_lines jsonb := p_payload->'lines'; v_users uuid[]; v_tools uuid[]; v_bad text; v_n bigint;
 c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
 if p_action not in ('create','update') then raise exception '領用單操作不正確。'; end if;
 perform public.tool_checkout_actor_v1(p_actor, case p_action when 'create' then 'CREATE' else 'UPDATE' end);
 if v_id is null then raise exception '領用單識別碼不正確，請重新整理。'; end if;
 select * into v_old from public.tool_checkout_documents where id = v_id for update;
 if p_action = 'create' and v_old.id is not null then
  -- 同一張新增單重送（例如網路逾時後再按儲存）：回傳已建立的單據，不重複建立。
  if v_old.created_by_user_id = p_actor then return jsonb_build_object('document', to_jsonb(v_old), 'duplicate', true); end if;
  raise exception '領用單識別碼重複，請重新整理。';
 end if;
 if p_action = 'update' and (v_old.id is null or v_old.row_version is distinct from v_version) then
  raise exception '此領用單已被其他使用者更新或刪除，請重新載入。';
 end if;
 if coalesce(p_payload->>'checkout_date','') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception '請填寫領用日期。'; end if;
 v_date := (p_payload->>'checkout_date')::date;
 if v_date > v_today then raise exception '領用日期不可晚於今天（%）。', v_today; end if;
 if v_date < date '2000-01-01' then raise exception '領用日期不正確。'; end if;
 if char_length(v_note) > 500 then raise exception '備註最多 500 字。'; end if;

 -- 領用人：1–20 位；新加入的須為啟用中帳號，原本已在單上的保留。
 if jsonb_typeof(p_payload->'borrower_ids') is distinct from 'array'
  or exists (select 1 from jsonb_array_elements(p_payload->'borrower_ids') e where jsonb_typeof(e) <> 'string' or e#>>'{}' !~* c_uuid) then
  raise exception '請選擇領用人。';
 end if;
 select coalesce(array_agg(distinct (e.value)::uuid),'{}') into v_users from jsonb_array_elements_text(p_payload->'borrower_ids') e;
 if cardinality(v_users) not between 1 and 20 then raise exception '領用人須選擇 1–20 位。'; end if;
 if exists (select 1 from unnest(v_users) x(user_id)
   where not exists (select 1 from public.app_users u where u.id = x.user_id and u.is_active and u.deleted_at is null)
    and not exists (select 1 from public.tool_checkout_borrowers b where b.document_id = v_id and b.user_id = x.user_id)) then
  raise exception '部分領用人已停用或不存在，請重新選擇。';
 end if;

 -- 貨車：可不填；新選的貨車須為啟用中。
 if v_vehicle is not null and not exists (select 1 from public.company_vehicles v
   where v.id = v_vehicle and (v.is_active or v.id is not distinct from v_old.vehicle_id)) then
  raise exception '貨車已停用或不存在，請重新選擇。';
 end if;

 -- 工具明細：1–100 項，同一工具一列，數量 1–9999，歸還日期介於領用日期與今天之間。
 if jsonb_typeof(v_lines) is distinct from 'array' or jsonb_array_length(v_lines) not between 1 and 100 then
  raise exception '每張領用單須有 1–100 項工具。';
 end if;
 if exists (select 1 from jsonb_array_elements(v_lines) e
   where jsonb_typeof(e) <> 'object' or coalesce(e->>'tool_id','') !~* c_uuid
    or jsonb_typeof(e->'quantity') is distinct from 'number' or (e->>'quantity')::numeric not between 1 and 9999
    or (e->>'quantity')::numeric <> trunc((e->>'quantity')::numeric)
    or (e->'returned_on' is not null and jsonb_typeof(e->'returned_on') <> 'null' and coalesce(e->>'returned_on','') !~ '^\d{4}-\d{2}-\d{2}$')
    or (e->'note' is not null and jsonb_typeof(e->'note') not in ('string','null')) or char_length(coalesce(e->>'note','')) > 200) then
  raise exception '工具明細格式不正確（數量須為 1–9999 的整數，備註最多 200 字）。';
 end if;
 select array_agg(distinct (e->>'tool_id')::uuid) into v_tools from jsonb_array_elements(v_lines) e;
 if cardinality(v_tools) <> jsonb_array_length(v_lines) then raise exception '同一張領用單的工具不可重複，請合併數量。'; end if;
 if exists (select 1 from jsonb_array_elements(v_lines) e where nullif(e->>'returned_on','') is not null
   and ((e->>'returned_on')::date < v_date or (e->>'returned_on')::date > v_today)) then
  raise exception '歸還日期須介於領用日期與今天之間。';
 end if;
 perform 1 from public.company_tools where id = any(v_tools) order by id for update;
 if (select count(*) from public.company_tools where id = any(v_tools)) <> cardinality(v_tools) then
  raise exception '部分工具已不存在，請重新載入。';
 end if;
 select string_agg(t.name, '、' order by t.tool_code) into v_bad from public.company_tools t
 where t.id = any(v_tools) and not t.is_active
  and not exists (select 1 from public.tool_checkout_lines l where l.document_id = v_id and l.tool_id = t.id);
 if v_bad is not null then raise exception '已停用的工具不能領用：%', v_bad; end if;
 select string_agg(t.name || '（可領 ' || (t.quantity - coalesce(o.qty,0)) || '，本單 ' || p.qty || '）', '、' order by t.tool_code) into v_bad
 from public.company_tools t
 join (select (e->>'tool_id')::uuid as tool_id, sum((e->>'quantity')::integer) as qty from jsonb_array_elements(v_lines) e
       where nullif(e->>'returned_on','') is null group by 1) p on p.tool_id = t.id
 left join (select l.tool_id, sum(l.quantity) as qty from public.tool_checkout_lines l
            where l.returned_on is null and l.document_id <> v_id group by l.tool_id) o on o.tool_id = t.id
 where coalesce(o.qty,0) + p.qty > t.quantity;
 if v_bad is not null then raise exception '工具數量不足：%', v_bad; end if;

 if p_action = 'create' then
  v_n := public.next_business_number_value_v1('tool_checkout:' || to_char(v_date,'YYMMDD'));
  insert into public.tool_checkout_documents(id,document_no,checkout_date,vehicle_id,note,created_by_user_id,updated_by_user_id)
  values (v_id, 'TC' || to_char(v_date,'YYMMDD') || '-' || lpad(v_n::text, 3, '0'), v_date, v_vehicle, v_note, p_actor, p_actor)
  returning * into v_row;
 else
  update public.tool_checkout_documents set checkout_date = v_date, vehicle_id = v_vehicle, note = v_note, updated_by_user_id = p_actor
  where id = v_id returning * into v_row;
 end if;
 delete from public.tool_checkout_borrowers where document_id = v_id and user_id <> all(v_users);
 insert into public.tool_checkout_borrowers(document_id, user_id) select v_id, x from unnest(v_users) x on conflict do nothing;
 delete from public.tool_checkout_lines where document_id = v_id and tool_id <> all(v_tools);
 insert into public.tool_checkout_lines as l (document_id, tool_id, quantity, returned_on, returned_by_user_id, note, sort_order)
 select v_id, (x.e->>'tool_id')::uuid, (x.e->>'quantity')::integer, nullif(x.e->>'returned_on','')::date,
  case when nullif(x.e->>'returned_on','') is not null then p_actor end, btrim(coalesce(x.e->>'note','')), x.o::integer
 from jsonb_array_elements(v_lines) with ordinality x(e, o)
 on conflict (document_id, tool_id) do update
 set quantity = excluded.quantity, returned_on = excluded.returned_on, note = excluded.note, sort_order = excluded.sort_order,
  returned_by_user_id = case when excluded.returned_on is null then null
   when l.returned_on is not distinct from excluded.returned_on then l.returned_by_user_id else excluded.returned_by_user_id end;
 return jsonb_build_object('document', to_jsonb(v_row), 'duplicate', false);
end $$;

-- 整張歸還：把尚未歸還的工具一次登記歸還日期。
create function public.return_tool_checkout_v1(p_actor uuid, p_id uuid, p_row_version integer, p_returned_on date) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.tool_checkout_documents; v_row public.tool_checkout_documents; v_count integer;
begin
 perform public.tool_checkout_actor_v1(p_actor,'UPDATE');
 select * into v_old from public.tool_checkout_documents where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此領用單已被其他使用者更新或刪除，請重新載入。';
 end if;
 if p_returned_on is null or p_returned_on < v_old.checkout_date or p_returned_on > public.tool_checkout_today_v1() then
  raise exception '歸還日期須介於領用日期與今天之間。';
 end if;
 update public.tool_checkout_lines set returned_on = p_returned_on, returned_by_user_id = p_actor
 where document_id = p_id and returned_on is null;
 get diagnostics v_count = row_count;
 if v_count = 0 then raise exception '此領用單的工具都已歸還。'; end if;
 update public.tool_checkout_documents set updated_by_user_id = p_actor where id = p_id returning * into v_row;
 return jsonb_build_object('returned', v_count, 'document', to_jsonb(v_row));
end $$;

-- 刪除整張領用單（領用人與工具明細一併刪除，稽核紀錄保留）。
create function public.delete_tool_checkout_v1(p_actor uuid, p_id uuid, p_row_version integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_old public.tool_checkout_documents;
begin
 perform public.tool_checkout_actor_v1(p_actor,'DELETE');
 select * into v_old from public.tool_checkout_documents where id = p_id for update;
 if v_old.id is null or v_old.row_version is distinct from p_row_version then
  raise exception '此領用單已被其他使用者更新或刪除，請重新載入。';
 end if;
 delete from public.tool_checkout_documents where id = p_id;
 return jsonb_build_object('deleted', 1, 'document_no', v_old.document_no);
end $$;

revoke all on function public.tool_checkout_today_v1(), public.tool_checkout_actor_v1(uuid,text), public.tool_checkout_read_v1(uuid),
 public.save_company_tool_v1(uuid,jsonb), public.delete_company_tool_v1(uuid,uuid,integer),
 public.save_company_vehicle_v1(uuid,jsonb), public.delete_company_vehicle_v1(uuid,uuid,integer),
 public.save_tool_checkout_v1(uuid,text,jsonb), public.return_tool_checkout_v1(uuid,uuid,integer,date), public.delete_tool_checkout_v1(uuid,uuid,integer)
 from public, anon, authenticated;
grant execute on function public.tool_checkout_today_v1(), public.tool_checkout_actor_v1(uuid,text), public.tool_checkout_read_v1(uuid),
 public.save_company_tool_v1(uuid,jsonb), public.delete_company_tool_v1(uuid,uuid,integer),
 public.save_company_vehicle_v1(uuid,jsonb), public.delete_company_vehicle_v1(uuid,uuid,integer),
 public.save_tool_checkout_v1(uuid,text,jsonb), public.return_tool_checkout_v1(uuid,uuid,integer,date), public.delete_tool_checkout_v1(uuid,uuid,integer)
 to service_role;

comment on table public.company_vehicles is '公司貨車（工具領用單的放置貨車）。';
comment on table public.company_tools is '公司工具（非庫存品項）；同款多件以持有數量記錄。';
comment on table public.tool_checkout_documents is '工具領用單表頭：領用日期、放置貨車與備註。';
comment on table public.tool_checkout_borrowers is '工具領用單的領用人（沿用 app_users）。';
comment on table public.tool_checkout_lines is '工具領用明細；歸還日期空白表示仍在外。';

notify pgrst,'reload schema';
commit;
