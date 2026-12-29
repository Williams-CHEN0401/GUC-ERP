// 案場圖面開放電話系統（20261229130000_site_phone_drawings.sql）的資料庫驗證。
// 需要尚未套用此 migration 的隔離 PostgreSQL 容器；以 SITE_DB_CONTAINER／SITE_DB_NAME 指定，拒絕正式資料庫容器。
// 同一個交易內先確認套用前電話系統被拒，再套用 migration 驗證權限與圖面流程；結束一律 ROLLBACK，資料與函式都與驗證前相同。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.SITE_DB_CONTAINER||'guc-test-supabase-db',database=process.env.SITE_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>{const run=spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:100e6});
  if(run.status!==0)throw Error(run.stderr||'psql failed');return run.stdout.trim().split('\n').filter(Boolean);};
const lit=v=>v===null?'null':`'${String(v).replaceAll("'","''")}'`,json=v=>`${lit(JSON.stringify(v))}::jsonb`;
const migration=readFileSync(new URL('../supabase/migrations/20261229130000_site_phone_drawings.sql',import.meta.url),'utf8').replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'');

// 三種角色各一個啟用中的帳號，以及三種承攬內容各一位客戶；電話的客戶尚未有案場時由登記流程建立。
const contract=code=>`(select jsonb_build_object('customer',c.id,'service',t.id) from public.customer_contract_services l join public.customers c on c.id=l.customer_id and c.deleted_at is null
  join public.contract_service_types t on t.id=l.service_type_id and t.is_active and t.code='${code}' where l.is_active order by c.customer_code,c.id limit 1)`;
const picked=JSON.parse(psql(`select jsonb_build_object('admin',(select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'staff',(select id from public.app_users where role='operator' and is_active order by created_at,id limit 1),
  'phone',${contract('phone_system')},'cctv',${contract('surveillance')},'cabling',${contract('office_cabling')},
  'none',(select id from public.customers c where c.deleted_at is null and not exists(select from public.customer_contract_services l join public.contract_service_types t on t.id=l.service_type_id where l.customer_id=c.id and t.code='phone_system') order by c.id limit 1));\n`)[0]);
const {admin,staff,phone,cctv,cabling,none}=picked;assert(admin&&staff&&phone&&cctv&&cabling&&none,'Needs an admin, an operator, customers with phone, surveillance and cabling contracts, and one without phone');

const TARGET="'public.site_drawing_access_v1(uuid,uuid,uuid)'::regprocedure";
const others=`(select md5(string_agg(md5(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'')),',' order by p.oid)) from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' and p.oid<>${TARGET})`;
const target=`(select jsonb_build_object('definer',p.prosecdef,'config',p.proconfig,'acl',p.proacl::text,'owner',p.proowner::regrole::text) from pg_proc p where p.oid=${TARGET})`;
const rows=`(select md5(concat_ws('|',(select string_agg(to_jsonb(a)::text,',' order by a.id) from public.site_assets a),(select string_agg(to_jsonb(s)::text,',' order by s.id) from public.sites s),(select string_agg(to_jsonb(r)::text,',' order by r.role_code,r.module) from public.role_permissions r))))`;
const fingerprint=`select md5(concat_ws('|',${rows},${others},(select md5(pg_get_functiondef(${TARGET}))),(select count(*)::text from public.audit_logs)));\n`;
const before=psql(fingerprint)[0];

const results=[];
const step=(name,sql)=>{results.push(name);return `select jsonb_build_object('step',${lit(name)},'value',(${sql}));\n`;};
const fails=(name,statement)=>{results.push(name);return `do $f$ begin begin ${statement}; raise exception 'NOT_REJECTED'; exception when others then perform set_config('verify.message',sqlerrm,true); end; end $f$;\nselect jsonb_build_object('step',${lit(name)},'value',current_setting('verify.message'));\n`;};
const args=(actor,c)=>`'${actor}'::uuid,'${c.customer}'::uuid,'${c.service}'::uuid`;
const access=(actor,c)=>`select a-'customer_id'-'customer_name'-'service_id'-'service_name'-'site_id' from public.site_drawing_access_v1(${args(actor,c)}) a`;
const id=randomUUID(),drawing=(asset=id)=>`(select jsonb_build_array(jsonb_build_object('id',${lit(asset)},'title','驗證圖面','drawing_kind','drawing','drawing_year',2026,'category','{"building":"驗證棟"}'::jsonb,'description','','original_name','plan.pdf','file_size',10,'sha256',repeat('0',64),
  'log_date',(x->'folder_parts'->>3),'uploaded_at',now(),'nas_path',(x->>'upload_root')||'/'||(x->'folder_parts'->>0)||'/'||(x->'folder_parts'->>1)||'/'||(x->'folder_parts'->>2)||'/'||(x->'folder_parts'->>3)||'/'||${lit(asset+'.pdf')})) from public.site_drawing_upload_context_v1(${args(admin,phone)},'create') x)`;
const register=(actor,asset)=>`public.register_site_drawings_v1(${args(actor,phone)},${drawing(asset)})`;
const manage=(actor,payload)=>`public.manage_site_drawing_v1('${actor}'::uuid,'${id}'::uuid,${json(payload)}||jsonb_build_object('row_version',(select row_version from public.site_assets where id='${id}')))`;
const edit={action:'update',title:'驗證圖面改',drawing_kind:'other',drawing_year:null,category:{},description:'說明'};

const out=psql(`begin;
set local lock_timeout='5s';
${fails('before: phone contract rejected',`perform public.site_drawing_access_v1(${args(admin,phone)})`)}
${step('before: monitoring access',access(staff,cctv))}
${step('before: equipment access',access(staff,cabling))}
create temp table verify_before on commit drop as select ${rows} rows,${others} others,${target} target;
${migration}
${step('migration keeps data, other functions and permissions',`select jsonb_build_object('rows',b.rows=${rows},'others',b.others=${others},'target',b.target=${target}) from verify_before b`)}
${fails('applying twice stops',`execute ${lit(migration.replace(/^set local .*$/gm,'').replace(/^--.*$/gm,'').trim().replace(/;$/,''))}`)}
${step('after: monitoring access',access(staff,cctv))}
${step('after: equipment access',access(staff,cabling))}
${step('admin phone access',access(admin,phone))}
${step('operator phone access',access(staff,phone))}
${fails('customer without phone rejected',`perform public.site_drawing_access_v1('${admin}'::uuid,'${none}'::uuid,'${phone.service}'::uuid)`)}
${fails('unknown account rejected',`perform public.site_drawing_access_v1('${randomUUID()}'::uuid,'${phone.customer}'::uuid,'${phone.service}'::uuid)`)}
${step('operator registers a phone drawing',`select jsonb_array_length(${register(staff,id)}->'items')`)}
${step('phone drawing is listed',`select jsonb_build_object('module',l->>'module','mine',(select count(*) from jsonb_array_elements(l->'items') i where i->>'id'='${id}')) from public.site_drawings_v1(${args(staff,phone)},false) l`)}
${step('phone drawing file can be read',`select public.site_drawing_file_v1('${staff}'::uuid,'${id}'::uuid)->>'original_name'`)}
${step('operator edits',`select ${manage(staff,edit)}->'item'->>'title'`)}
${fails('operator cannot delete',`perform ${manage(staff,{action:'archive'})}`)}
${step('admin deletes',`select ${manage(admin,{action:'archive'})}->'item'->>'status'`)}
${step('admin restores',`select ${manage(admin,{action:'restore'})}->'item'->>'status'`)}
${fails('device batch still excludes phone',`perform public.site_device_batch_scope_v1('${phone.customer}'::uuid,'${phone.service}'::uuid,'[]'::jsonb,'${admin}'::uuid,'UPDATE'`+')')}
update public.app_users set role='viewer' where id='${staff}';
${step('viewer phone access',access(staff,phone))}
${fails('viewer cannot register',`perform ${register(staff,randomUUID())}`)}
${fails('viewer cannot edit',`perform ${manage(staff,edit)}`)}
rollback;
`).filter(line=>line.startsWith('{"step"')||line.startsWith('{"value"')).map(line=>JSON.parse(line));
const value=Object.fromEntries(out.map(row=>[row.step,row.value]));
assert.deepEqual(out.map(row=>row.step),results,'every step ran');

assert.match(value['before: phone contract rejected'],/承攬內容不屬於此客戶或已停用/);
assert.deepEqual(value['migration keeps data, other functions and permissions'],{rows:true,others:true,target:true});
assert.match(value['applying twice stops'],/baseline changed; review before replacing/);
assert.equal(value['before: monitoring access'].module,'monitoring');assert.deepEqual(value['after: monitoring access'],value['before: monitoring access']);
assert.equal(value['before: equipment access'].module,'equipment');assert.deepEqual(value['after: equipment access'],value['before: equipment access']);
assert.deepEqual(value['admin phone access'],{module:'phone',can_create:true,can_update:true,can_delete:true});
assert.deepEqual(value['operator phone access'],{module:'phone',can_create:true,can_update:true,can_delete:false});
assert.deepEqual(value['viewer phone access'],{module:'phone',can_create:false,can_update:false,can_delete:false});
assert.match(value['customer without phone rejected'],/承攬內容不屬於此客戶或已停用/);assert.match(value['unknown account rejected'],/請先登入/);
assert.equal(value['operator registers a phone drawing'],1);assert.deepEqual(value['phone drawing is listed'],{module:'phone',mine:1});
assert.equal(value['phone drawing file can be read'],'plan.pdf');assert.equal(value['operator edits'],'驗證圖面改');
assert.match(value['operator cannot delete'],/沒有刪除案場圖面的權限/);assert.equal(value['admin deletes'],'archived');assert.equal(value['admin restores'],'uploaded');
assert.match(value['device batch still excludes phone'],/請使用監控設備的批次作業/);
assert.match(value['viewer cannot register'],/沒有新增案場圖面的權限/);assert.match(value['viewer cannot edit'],/沒有修改案場圖面的權限/);
assert.equal(psql(fingerprint)[0],before,'Database changed after rollback');
console.log(JSON.stringify({steps:out.length,rolledBack:true}));
console.log('site phone drawings database verification passed (migration applied in transaction, rolled back).');
