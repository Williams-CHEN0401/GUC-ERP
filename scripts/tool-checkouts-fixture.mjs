// 工具領用單隔離資料庫：只用記憶體內 PGlite，不連線正式或測試站資料庫。
// 基底物件是正式環境既有函式的複本（權限、網站登入、單號、版本、稽核），再原樣套用本次 migration 並以真實函式建立範例資料。
import {readFile} from 'node:fs/promises';

const pad=n=>String(n).padStart(12,'0');
export const toolIds={
 admin:'50000000-0000-4000-8000-'+pad(1),reader:'50000000-0000-4000-8000-'+pad(2),
 wang:'50000000-0000-4000-8000-'+pad(11),lee:'50000000-0000-4000-8000-'+pad(12),chen:'50000000-0000-4000-8000-'+pad(13),gone:'50000000-0000-4000-8000-'+pad(14),
 openDoc:'51000000-0000-4000-8000-'+pad(1),closedDoc:'51000000-0000-4000-8000-'+pad(2)
};

const BASELINE=String.raw`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create table auth.users(id uuid primary key, email text);
create schema audit_internal;
create table public.app_roles(code text primary key, name text not null, project_scoped boolean not null default false, is_system boolean not null default false, row_version integer not null default 1);
create table public.role_permissions(role_code text not null references public.app_roles(code), module text not null,
 can_view boolean not null default false, can_create boolean not null default false, can_update boolean not null default false, can_delete boolean not null default false,
 primary key(role_code, module));
create table public.app_users(id uuid primary key, auth_user_id uuid references auth.users(id), username text not null unique, display_name text not null,
 role text not null references public.app_roles(code), is_active boolean not null default true, can_work_on_site boolean not null default false,
 payroll_excluded boolean not null default false, deleted_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 row_version integer not null default 1);
create table public.business_number_counters(sequence_key text primary key, current_value bigint not null check (current_value >= 0), updated_at timestamptz not null default now());
create table public.audit_logs(id bigserial primary key, entity_type text not null, entity_id uuid, entity_key jsonb, record_label text, action text not null,
 before_data jsonb, after_data jsonb, source text, actor text, event_kind text, created_at timestamptz not null default now());

CREATE FUNCTION public.has_app_permission_v1(p_user_id uuid,p_module text,p_action text)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.app_users u join public.app_roles r on r.code=u.role
 left join public.role_permissions p on p.role_code=r.code and p.module=p_module
 where u.id=p_user_id and u.is_active and (u.role='admin' or
 case p_action when 'VIEW' then p.can_view when 'CREATE' then p.can_create when 'UPDATE' then p.can_update when 'DELETE' then p.can_delete else false end));
$$;
CREATE FUNCTION public.website_access_v1(p_user_id uuid, p_website text, p_action text DEFAULT 'LOGIN'::text)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
declare actor public.app_users; permission public.role_permissions;begin
 if p_website not in ('erp','accounting','site') or p_action not in ('VIEW','LOGIN') then return false;end if;
 select * into actor from public.app_users where id=p_user_id and is_active;
 if not found then return false;end if;
 if actor.role='admin' then return true;end if;
 select * into permission from public.role_permissions where role_code=actor.role and module='website_'||p_website;
 if found then return permission.can_view and (p_action='VIEW' or permission.can_create);end if;
 if p_website='erp' then return true;end if;
 return false;
end $function$;
CREATE FUNCTION public.next_business_number_value_v1(p_sequence_key text) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $function$
  insert into public.business_number_counters(sequence_key, current_value, updated_at)
  values (p_sequence_key, 1, now())
  on conflict (sequence_key) do update
    set current_value = public.business_number_counters.current_value + 1, updated_at = now()
  returning current_value;
$function$;
CREATE FUNCTION public.increment_row_version() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS $function$
BEGIN
  NEW.row_version := OLD.row_version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;
CREATE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS $function$
begin new.updated_at = now(); return new; end;
$function$;
create function audit_internal.capture_form() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare b jsonb; a jsonb; r jsonb; identity jsonb='{}'; k text; entity uuid; label text; kind text;
begin
 b=case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end;
 a=case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end;
 if tg_op='UPDATE' and (b-array['updated_at','row_version','updated_by']) is not distinct from (a-array['updated_at','row_version','updated_by']) then return new; end if;
 r=coalesce(a,b);
 foreach k in array string_to_array(tg_argv[0],',') loop identity=identity||jsonb_build_object(k,r->k); end loop;
 foreach k in array array['id','project_id','work_log_id','document_id','construction_plan_id','customer_id','inventory_item_id','supplier_id','user_id'] loop
  if (r->>k) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then entity=(r->>k)::uuid;exit;end if;
 end loop;
 label=left(coalesce(r->>'document_no',r->>'receipt_document_no',r->>'pickup_document_no',r->>'log_no',r->>'repair_no',r->>'inventory_code',r->>'project_code',r->>'customer_code',r->>'item_name',r->>'name',r->>'title',r->>'display_name',r->>'role_code',r->>'code',''),240);
 b=b-array['auth_user_id','source_rows'];a=a-array['auth_user_id','source_rows'];
 kind=tg_table_name;
 insert into public.audit_logs(entity_type,entity_id,entity_key,record_label,action,before_data,after_data,source,actor,event_kind)
 values(kind,entity,identity,label,lower(tg_op),b,a,coalesce(r->>'source','database'),nullif(current_setting('app.actor',true),''),'change');
 return coalesce(new,old);
end $$;
revoke all on function audit_internal.capture_form() from public,anon,authenticated,service_role;
grant usage on schema public to service_role;
grant select on public.app_users, public.app_roles, public.role_permissions to service_role;
`;

export async function toolCheckoutDatabase(){
 const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
 const db=new PGlite();
 await db.exec(BASELINE);
 await db.exec(await readFile(new URL('../supabase/migrations/20261213110000_tool_checkouts.sql',import.meta.url),'utf8'));
 const i=toolIds;
 await db.exec(`insert into public.app_roles(code,name,is_system) values ('admin','管理者',true),('tool_reader','工具查看',false);
  insert into public.role_permissions(role_code,module,can_view) values ('tool_reader','pickups',true);`);
 const users=[[i.admin,'fixture-admin','測試管理員','admin',false],[i.reader,'fixture-reader','測試查看者','tool_reader',false],[i.wang,'worker-wang','王小明','tool_reader',true],
  [i.lee,'worker-lee','李大華','tool_reader',true],[i.chen,'worker-chen','陳志強','tool_reader',true],[i.gone,'worker-gone','已離職人員','tool_reader',true]];
 for(const [id,username,name,role,site] of users){
  await db.query('insert into auth.users(id,email) values($1,$2)',[id,username+'@fixture.invalid']);
  await db.query('insert into public.app_users(id,auth_user_id,username,display_name,role,can_work_on_site) values($1,$1,$2,$3,$4,$5)',[id,username,name,role,site]);
 }
 const call=async(fn,args)=>{await db.exec('set role service_role');try{return (await db.query(`select to_jsonb(${fn}) as r`,args)).rows[0].r;}finally{await db.exec('reset role');}};
 const vehicle=async payload=>(await call('public.save_company_vehicle_v1($1::uuid,$2::jsonb)',[i.admin,JSON.stringify(payload)])).id;
 const tool=async payload=>(await call('public.save_company_tool_v1($1::uuid,$2::jsonb)',[i.admin,JSON.stringify(payload)])).id;
 const truck1=await vehicle({plate_no:'ABC-1234',name:'1 號貨車',note:'工程部'}),truck2=await vehicle({plate_no:'XYZ-5678',name:'2 號貨車'});
 const drill=await tool({name:'充電式電鑽',category:'電動工具',brand:'Makita',model:'DF333D',serial_no:'MK-0001',quantity:2,note:'含電池兩顆'});
 const meter=await tool({name:'三用電表',category:'量測儀器',brand:'Fluke',model:'117',quantity:1});
 const stripper=await tool({name:'剝線鉗',category:'手工具',quantity:5});
 const tester=await tool({name:'網路線測試器',category:'量測儀器',brand:'Fluke',model:'MS2-100',quantity:1});
 const today=(await db.query("select public.tool_checkout_today_v1()::text as d")).rows[0].d;
 const days=n=>{const d=new Date(today+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-n);return d.toISOString().slice(0,10);};
 await call('public.save_tool_checkout_v1($1::uuid,$2::text,$3::jsonb)',[i.admin,'create',JSON.stringify({id:i.closedDoc,checkout_date:days(3),vehicle_id:truck2,borrower_ids:[i.chen],
  lines:[{tool_id:tester,quantity:1,returned_on:days(1)},{tool_id:stripper,quantity:2,returned_on:days(1)}],note:'北區巡檢'})]);
 await call('public.save_tool_checkout_v1($1::uuid,$2::text,$3::jsonb)',[i.admin,'create',JSON.stringify({id:i.openDoc,checkout_date:days(1),vehicle_id:truck1,borrower_ids:[i.wang,i.lee],
  lines:[{tool_id:drill,quantity:1,note:'含電池'},{tool_id:meter,quantity:1}],note:'土庫國小佈線'})]);
 await db.query('update public.app_users set is_active=false,deleted_at=now() where id=$1',[i.gone]);
 return {db,today,ids:{...i,truck1,truck2,drill,meter,stripper,tester},call};
}
