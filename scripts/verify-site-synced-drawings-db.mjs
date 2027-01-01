// ERP 同步圖面在案場修改、刪除與還原（20270101150000_site_synced_drawings.sql）的資料庫驗證。
// 需要尚未套用此 migration 的隔離 PostgreSQL 容器；以 SITE_DB_CONTAINER／SITE_DB_NAME 指定，拒絕正式資料庫容器。
// 在同一個交易內套用 migration，以既有施工規劃的工程圖跑完同步、修改、刪除、還原、更換檔案與權限；結束一律 ROLLBACK。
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
const migration=readFileSync(new URL('../supabase/migrations/20270101150000_site_synced_drawings.sql',import.meta.url),'utf8').replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'');

// 有至少兩張工程圖，且客戶有非電話承攬內容的案件。
const picked=JSON.parse(psql(`select jsonb_build_object('admin',(select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'admin_name',(select username from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'staff',(select id from public.app_users where role='operator' and is_active order by created_at,id limit 1),
  'case',(select jsonb_build_object('project',p.id,'customer',p.customer_id,'service',(select t.id from public.customer_contract_services l join public.contract_service_types t on t.id=l.service_type_id
      where l.customer_id=p.customer_id and l.is_active and t.is_active and t.code<>'phone_system' order by t.sort_order desc,t.id limit 1),'drawings',jsonb_agg(a.id order by a.created_at,a.id))
    from public.site_assets a join public.construction_plans c on c.id=a.construction_plan_id and c.deleted_at is null join public.projects p on p.id=c.project_id and p.deleted_at is null
    where a.asset_type='drawing' and a.upload_status='uploaded' and exists(select from public.customer_contract_services l join public.contract_service_types t on t.id=l.service_type_id where l.customer_id=p.customer_id and l.is_active and t.is_active and t.code<>'phone_system')
      and not exists(select from public.site_construction_views v where v.project_id=p.id)
    group by p.id,p.customer_id having count(*)>=2 order by p.id limit 1));\n`)[0]);
const {admin,admin_name:adminName,staff}=picked,c=picked.case;assert(admin&&staff&&c?.service,'Needs an admin, an operator and an unsynced project with two or more construction drawings');
const [first,second]=c.drawings,total=c.drawings.length,version=randomUUID();

const CHANGED=['construction_site_views_v1','sync_construction_site_views_v1','site_construction_views_v1','site_construction_view_content_v1','site_construction_view_fields_v1','manage_site_construction_view_v1'];
const names=`array[${CHANGED.map(lit)}]`;
const others=`(select md5(string_agg(md5(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'')),',' order by p.oid)) from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' and p.proname<>all(${names}))`;
const rows=`(select md5(concat_ws('|',(select string_agg(to_jsonb(a)::text,',' order by a.id) from public.site_assets a),(select string_agg(to_jsonb(s)::text,',' order by s.id) from public.sites s),
  (select string_agg(to_jsonb(r)::text,',' order by r.role_code,r.module) from public.role_permissions r),(select string_agg(to_jsonb(v)::text,',' order by v.id) from public.construction_riser_versions v))))`;
const erp=`(select md5(string_agg((to_jsonb(a))::text,',' order by a.id)) from public.site_assets a where a.construction_plan_id is not null)`;
const fingerprint=`select md5(concat_ws('|',${rows},${others},(select string_agg(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''),',' order by p.proname) from pg_proc p where p.proname=any(${names})),
  (select string_agg(to_jsonb(v)::text,',' order by v.id) from public.site_construction_views v),(select count(*)::text from public.audit_logs)));\n`;
const before=psql(fingerprint)[0];

const results=[];
const step=(name,sql)=>{results.push(name);return `select jsonb_build_object('step',${lit(name)},'value',(${sql}));\n`;};
const fails=(name,statement)=>{results.push(name);return `do $f$ begin begin ${statement}; raise exception 'NOT_REJECTED'; exception when others then perform set_config('verify.message',sqlerrm,true); end; end $f$;\nselect jsonb_build_object('step',${lit(name)},'value',current_setting('verify.message'));\n`;};
const sync=(drawings,riser=null)=>`public.sync_construction_site_views_v1('${admin}'::uuid,'${c.project}'::uuid,${json({service_id:c.service,drawings,riser_version_id:riser,topology_version_id:null})})`;
const scope=actor=>`'${actor}'::uuid,'${c.customer}'::uuid,'${c.service}'::uuid`;
const list=(actor,removed)=>`public.site_construction_views_v1(${scope(actor)}${removed===undefined?'':`,${removed}`})`;
const viewOf=asset=>asset==='riser'?`(select id from public.site_construction_views where project_id='${c.project}' and view_type='riser')`:`(select id from public.site_construction_views where drawing_asset_id='${asset}')`;
const manage=(actor,asset,payload,offset=0)=>`public.manage_site_construction_view_v1('${actor}'::uuid,${viewOf(asset)},${json(payload)}||jsonb_build_object('row_version',(select row_version+${offset} from public.site_construction_views where id=${viewOf(asset)})))`;
const item=(asset,actor=admin,removed=true)=>`(select i from jsonb_array_elements(${list(actor,removed)}->'items') i where i->>'id'=${viewOf(asset)}::text)`;
const edit={action:'update',title:'案場改名',drawing_kind:'other',drawing_year:2019,category:{building:'驗證棟',floor:'2F'},description:'案場說明'};
const asErp=asset=>`(select ${json({action:'update'})}||public.site_construction_view_fields_v1(v)||jsonb_build_object('row_version',v.row_version) from public.site_construction_views v where v.drawing_asset_id='${asset}')`;
const fileId=randomUUID(),file=`(select jsonb_build_object('id',${lit(fileId)},'original_name','new.pdf','file_size',10,'sha256',repeat('0',64),'log_date',(x->'folder_parts'->>3),'uploaded_at',now(),
  'nas_path',(x->>'upload_root')||'/'||(x->'folder_parts'->>0)||'/'||(x->'folder_parts'->>1)||'/'||(x->'folder_parts'->>2)||'/'||(x->'folder_parts'->>3)||'/'||${lit(fileId+'.pdf')}) from public.site_drawing_upload_context_v1(${scope(staff)},'create') x)`;

const out=psql(`begin;
set local lock_timeout='5s';
create temp table verify_before on commit drop as select ${rows} rows,${others} others,${erp} erp,(select jsonb_object_agg(proname,jsonb_build_array(proacl::text,proowner::regrole::text,prosecdef,proconfig)) from pg_proc where proname=any(${names})) acl;
${migration}
${step('migration keeps data, other functions and grants',`select jsonb_build_object('rows',b.rows=${rows},'others',b.others=${others},'acl',(select bool_and(b.acl->p.proname=jsonb_build_array(p.proacl::text,p.proowner::regrole::text,p.prosecdef,p.proconfig)) from pg_proc p where p.proname=any(${names}) and b.acl ? p.proname)) from verify_before b`)}
${step('browser roles cannot call the functions',`select bool_or(has_function_privilege(r,p.oid,'execute')) from pg_proc p,unnest(array['anon','authenticated']) r where p.proname=any(${names})`)}
insert into public.construction_riser_versions(id,project_id,version_no,title,paper,svg_sha256,svg_bytes,data_summary,status,created_by) values('${version}','${c.project}',9001,'驗證昇位圖','A3',repeat('0',64),11,'{"view":"riser"}','draft','${admin}');
insert into public.construction_riser_version_snapshots(version_id,svg) values('${version}','<svg></svg>');
${step('first sync',`select ${sync(c.drawings,version)}->'summary'`)}
${step('old three-argument call still works',`select jsonb_array_length(${list(admin)}->'items')`)}
${step('fields start as the ERP values',`select jsonb_build_object('same',i->'fields'->>'title'=btrim(regexp_replace(i->'drawing'->>'title','\\s+',' ','g')),'year',i->'fields'->>'drawing_year'=left(i->'drawing'->>'plan_date',4),'edited',i->'edited','status',i->'status') from ${item(first)} i`)}
${step('operator edits',`select ${manage(staff,first,edit)}->'fields'`)}
${step('edit shows on the site',`select jsonb_build_object('title',i->'fields'->'title','edited',i->'edited','erp',i->'drawing'->>'title'<>'案場改名') from ${item(first)} i`)}
${step('saving the ERP values removes the edit',`select (select public.manage_site_construction_view_v1('${admin}'::uuid,${viewOf(first)},${asErp(first)})) is not null and true`)}
${step('no edit left',`select site_fields from public.site_construction_views where drawing_asset_id='${first}'`)}
${step('clearing only the year keeps one edit',`select public.manage_site_construction_view_v1('${admin}'::uuid,${viewOf(first)},${asErp(first)}||'{"drawing_year":null}')->'fields'->'drawing_year'`)}
${step('only the changed field is stored',`select site_fields from public.site_construction_views where drawing_asset_id='${first}'`)}
${fails('invalid title rejected',`perform ${manage(admin,first,{...edit,title:' '})}`)}
${fails('stale version rejected',`perform ${manage(admin,first,edit,-1)}`)}
${fails('operator cannot delete',`perform ${manage(staff,first,{action:'archive'})}`)}
${fails('restoring a visible view rejected',`perform ${manage(admin,first,{action:'restore'})}`)}
${step('admin deletes',`select ${manage(admin,first,{action:'archive'})}->'action'`)}
${step('deleted view leaves the list',`select jsonb_build_object('default',jsonb_array_length(${list(admin,false)}->'items'),'admin',jsonb_array_length(${list(admin,true)}->'items'),'operator',jsonb_array_length(${list(staff,true)}->'items'),'status',(select i->'status' from ${item(first)} i))`)}
${fails('deleted view cannot be opened',`perform public.site_construction_view_content_v1('${admin}'::uuid,${viewOf(first)})`)}
${fails('deleted view cannot be edited',`perform ${manage(admin,first,edit)}`)}
${step('ERP dialog lists it as deleted on the site',`select jsonb_build_object('published',jsonb_array_length(s->'published'),'removed',jsonb_array_length(s->'removed'),'asset',s->'removed'->0->>'drawing_asset_id'='${first}') from public.construction_site_views_v1('${admin}'::uuid,'${c.project}'::uuid) s`)}
${step('syncing the rest does not bring it back',`select ${sync(c.drawings.slice(1),version)}->'summary'`)}
${step('it can still be restored with its edit',`select ${manage(admin,first,{action:'restore'})}->'fields'->'drawing_year'`)}
${step('restored view opens',`select public.site_construction_view_content_v1('${admin}'::uuid,${viewOf(first)})->'asset'->>'id'='${first}'`)}
${step('delete again',`select ${manage(admin,first,{action:'archive'})}->'action'`)}
${step('ticking it in ERP syncs it again',`select ${sync(c.drawings,version)}->'summary'`)}
${step('a new sync starts from the ERP values',`select jsonb_build_object('fields',site_fields,'removed',removed_at) from public.site_construction_views where drawing_asset_id='${first}'`)}
${step('unticking in ERP still removes a visible view',`select ${sync(c.drawings.slice(1),version)}->'summary'->'removed'`)}
${step('riser edit and delete',`select jsonb_build_array(${manage(admin,'riser',{...edit,drawing_kind:'riser'})}->'fields'->'title')`)}
${step('riser deleted',`select ${manage(admin,'riser',{action:'archive'})}->'action'`)}
${step('riser stays deleted without a version',`select ${sync(c.drawings.slice(1))}->'summary'->'riser'`)}
${step('riser syncs again when chosen',`select ${sync(c.drawings.slice(1),version)}->'summary'->'riser'`)}
${step('operator replaces the file',`select jsonb_build_object('action',r->'action','title',r->'item'->'title','file',r->'item'->'original_name') from (select public.manage_site_construction_view_v1('${staff}'::uuid,${viewOf(second)},${json(edit)}||jsonb_build_object('file',${file},'row_version',(select row_version from public.site_construction_views where drawing_asset_id='${second}'))) r) x`)}
${step('replacement is a site upload and the synced one is deleted',`select jsonb_build_object('upload',(select count(*) from jsonb_array_elements(public.site_drawings_v1(${scope(admin)},false)->'items') i where i->>'id'='${fileId}'),'synced',(select i->'status' from ${item(second)} i))`)}
${step('ERP drawings are unchanged',`select b.erp=${erp} from verify_before b`)}
${step('audit records who did it',`select jsonb_build_object('admin',bool_or(actor=${lit(adminName)}),'missing',count(*) filter(where actor is null and action='update')) from public.audit_logs where entity_type='site_construction_views' and entity_id=${viewOf('riser')}`)}
${fails('unknown account rejected',`perform ${manage(randomUUID(),'riser',{action:'archive'})}`)}
${fails('unknown view rejected',`perform public.manage_site_construction_view_v1('${admin}'::uuid,'${randomUUID()}'::uuid,'{"action":"archive","row_version":1}')`)}
update public.app_users set role='viewer' where id='${staff}';
${step('viewer can read',`select jsonb_array_length(${list(staff,false)}->'items')>0`)}
${fails('viewer cannot edit',`perform ${manage(staff,'riser',edit)}`)}
rollback;
`).filter(line=>/^\{"(step|value)"/.test(line)).map(line=>JSON.parse(line));
const value=Object.fromEntries(out.map(row=>[row.step,row.value]));
assert.deepEqual(out.map(row=>row.step),results,'every step ran');
const is=(name,expected)=>assert.deepEqual(value[name],expected,name),says=(name,pattern)=>assert.match(value[name],pattern,name);

is('migration keeps data, other functions and grants',{rows:true,others:true,acl:true});is('browser roles cannot call the functions',false);
is('first sync',{added:total,removed:0,kept:0,riser:'added',topology:'none'});is('old three-argument call still works',total+1);
is('fields start as the ERP values',{same:true,year:true,edited:false,status:'uploaded'});
is('operator edits',{title:'案場改名',drawing_kind:'other',drawing_year:2019,category:{building:'驗證棟',floor:'2F'},description:'案場說明'});
is('edit shows on the site',{title:'案場改名',edited:true,erp:true});is('no edit left',{});
is('clearing only the year keeps one edit',null);is('only the changed field is stored',{drawing_year:null});
says('invalid title rejected',/請填寫圖面名稱/);says('stale version rejected',/已被其他使用者更新/);says('operator cannot delete',/沒有刪除案場圖面的權限/);says('restoring a visible view rejected',/不需要還原/);
is('admin deletes','archive');is('deleted view leaves the list',{default:total,admin:total+1,operator:total,status:'archived'});
says('deleted view cannot be opened',/已在案場承攬系統刪除/);says('deleted view cannot be edited',/請先還原/);
is('ERP dialog lists it as deleted on the site',{published:total,removed:1,asset:true});
is('syncing the rest does not bring it back',{added:0,removed:0,kept:total-1,riser:'unchanged',topology:'none'});
is('it can still be restored with its edit',null);is('restored view opens',true);
is('ticking it in ERP syncs it again',{added:1,removed:0,kept:total-1,riser:'unchanged',topology:'none'});is('a new sync starts from the ERP values',{fields:{},removed:null});
is('unticking in ERP still removes a visible view',1);
is('riser edit and delete',['案場改名']);is('riser deleted','archive');is('riser stays deleted without a version','none');is('riser syncs again when chosen','added');
is('operator replaces the file',{action:'replace',title:'案場改名',file:'new.pdf'});is('replacement is a site upload and the synced one is deleted',{upload:1,synced:'archived'});
is('ERP drawings are unchanged',true);is('audit records who did it',{admin:true,missing:0});
says('unknown account rejected',/請先登入/);says('unknown view rejected',/找不到 ERP 同步的圖面/);is('viewer can read',true);says('viewer cannot edit',/沒有修改案場圖面的權限/);
assert.equal(psql(fingerprint)[0],before,'Database changed after rollback');
console.log(JSON.stringify({steps:out.length,rolledBack:true}));
console.log('site synced drawings database verification passed (migration applied in transaction, rolled back).');
