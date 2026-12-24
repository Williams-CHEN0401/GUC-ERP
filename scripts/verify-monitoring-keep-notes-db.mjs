// 監控設備存檔時保留備註（20261224230000_monitoring_keep_notes.sql）的資料庫驗證。
// 需要已套用 20261224180000_site_device_location.sql 的隔離 PostgreSQL 容器；以 SITE_DB_CONTAINER／SITE_DB_NAME 指定，拒絕正式資料庫容器。
// 同一個交易內先重現修正前的行為，再套用 migration 驗證；結束一律 ROLLBACK，資料與函式都與驗證前相同。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.SITE_DB_CONTAINER||'guc-test-supabase-db',database=process.env.SITE_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>{const run=spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:100e6});
  if(run.status!==0)throw Error(run.stderr||'psql failed');return run.stdout.trim().split('\n').filter(Boolean);};
const lit=v=>v===null?'null':`'${String(v).replaceAll("'","''")}'`,json=v=>`${lit(JSON.stringify(v))}::jsonb`;
const migration=readFileSync(new URL('../supabase/migrations/20261224230000_monitoring_keep_notes.sql',import.meta.url),'utf8').replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'');

const picked=JSON.parse(psql(`select jsonb_build_object(
  'admin',(select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'staff',(select id from public.app_users where role='operator' and is_active order by created_at,id limit 1),
  'site',(select jsonb_build_object('id',s.id,'customer',s.customer_id) from public.sites s join public.contract_service_types t on t.id=s.contract_service_type_id and t.code='surveillance'
    join public.site_devices d on d.site_id=s.id and d.deleted_at is null and d.device_brand is not null and d.device_model is not null and d.device_type in ('camera','hub','monitoring_host')
    where s.status<>'closed' group by s.id having count(*)>=4 order by count(*) desc,s.id limit 1));\n`)[0]);
const {admin,staff,site}=picked;assert(admin&&staff&&site,'Needs an admin, an operator and a customer with at least four monitoring devices');

const others=`(select md5(string_agg(md5(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'')),',' order by p.oid)) from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' and p.proname<>'upsert_monitoring_device_v2')`;
const target=`(select jsonb_build_object('definer',p.prosecdef,'config',p.proconfig,'acl',p.proacl::text,'owner',p.proowner::regrole::text,'count',(select count(*) from pg_proc x where x.proname=p.proname)) from pg_proc p where p.proname='upsert_monitoring_device_v2')`;
const rowsHash=`(select md5(string_agg(to_jsonb(d)::text,',' order by d.id)) from public.site_devices d)`;
const fingerprint=`select md5(concat_ws('|',${rowsHash},${others},(select md5(pg_get_functiondef(oid)) from pg_proc where proname='upsert_monitoring_device_v2'),(select count(*)::text from public.audit_logs)));\n`;
const before=psql(fingerprint)[0];

const results=[];
const step=(name,sql)=>{results.push(name);return `select jsonb_build_object('step',${lit(name)},'value',(${sql}));\n`;};
const fails=(name,statement)=>{results.push(name);return `do $f$ begin begin ${statement}; raise exception 'NOT_REJECTED'; exception when others then perform set_config('verify.message',sqlerrm,true); end; end $f$;\nselect jsonb_build_object('step',${lit(name)},'value',current_setting('verify.message'));\n`;};
// 與畫面相同：表單送出全部欄位（沒有備註），批次只送出要改的欄位。
const form=changes=>`(jsonb_build_object('device_name',d.device_name,'device_type',d.device_type,'device_brand',d.device_brand,'device_model',d.device_model,'status',d.status,'ip_address',d.ip_address,'http_port',d.http_port,'supports_audio',d.supports_audio,'network_cable_no',d.network_cable_no,'cabinet',d.cabinet,'manual_url',d.manual_url,'details',d.details,'building_name',d.building_name,'floor',d.floor,'installation_location',d.installation_location)||${json(changes)})`;
const single=(n,changes,actor=admin,version='d.row_version')=>`public.save_monitoring_device_v4(d.id,${version},'${site.customer}'::uuid,${form(changes)},null,'${actor}'::uuid) from public.site_devices d join verify_pick v on v.id=d.id and v.n=${n}`;
const save=(n,changes)=>`select jsonb_build_object('notes',r.notes,'details',r.details,'cabinet',r.cabinet) from (select (x.s).notes,(x.s).details,(x.s).cabinet from (select ${single(n,changes).replace(' from public.site_devices d',' s from public.site_devices d')}) x) r`;
const batch=(patch,where='true')=>`select public.batch_update_monitoring_devices_v1('${site.customer}'::uuid,(select jsonb_agg(jsonb_build_object('id',d.id,'row_version',d.row_version)) from public.site_devices d join verify_pick v on v.id=d.id where ${where}),${json(patch)},'${admin}'::uuid)`;
const state=`select jsonb_object_agg(v.n,jsonb_build_array(d.notes,d.details)) from public.site_devices d join verify_pick v on v.id=d.id`;
// 1：只有備註（ERP 清冊同步）；2：備註與詳細資料不同；3：備註由詳細資料複製；4：兩者都空白。
const setup=`update public.site_devices d set notes=case v.n when 1 then '1F 行政大樓-總務處' when 2 then '新大樓 1F' when 3 then '高處' end,details=case v.n when 2 then '需自備梯子' when 3 then '高處' end from verify_pick v where v.id=d.id;\n`;

const out=psql(`begin;
set local lock_timeout='5s';
create temp table verify_pick on commit drop as select id,row_number() over(order by id) n from (select d.id from public.site_devices d where d.site_id='${site.id}' and d.deleted_at is null and d.device_brand is not null and d.device_model is not null and d.device_type in ('camera','hub','monitoring_host') order by d.id limit 4) x;
savepoint old_behaviour;
${setup}${step('before fix: single edit clears the note',save(1,{cabinet:'RK-1'}))}
${setup}${step('before fix: cabinet batch',batch({cabinet:'RK-2'},'v.n=1'))}
${step('before fix: cabinet batch clears the note',state)}
rollback to savepoint old_behaviour;
create temp table verify_before on commit drop as select ${rowsHash} rows,${others} others,${target} target;
${migration}
${step('migration keeps data, other functions and permissions',`select jsonb_build_object('rows',b.rows=${rowsHash},'others',b.others=${others},'target',b.target=${target}) from verify_before b`)}
${fails('applying twice stops',`execute ${lit(migration.replace(/^set local .*$/gm,'').replace(/^--.*$/gm,'').trim().replace(/;$/,''))}`)}
${setup}${step('single edit keeps an ERP note',save(1,{cabinet:'RK-1'}))}
${step('single edit adds details and keeps the note',save(1,{details:'需自備梯子'}))}
${step('single edit clears details and keeps the note',save(1,{details:null}))}
${step('single edit keeps a different note',save(2,{details:'改用高空車'}))}
${step('unchanged details keep the copied note',save(3,{cabinet:'RK-3'}))}
${step('copied note follows new details',save(3,{details:'更換支架'}))}
${step('copied note is cleared with the details',save(3,{details:''}))}
${step('blank device behaves as before',save(4,{details:'新填寫'}))}
${setup}${step('cabinet batch',batch({cabinet:'RK-9',status:'maintenance'}))}
${step('cabinet batch keeps every note',state)}
${step('details batch',batch({details:'統一說明'}))}
${step('details batch keeps separate notes',state)}
${step('new device',`select jsonb_build_object('notes',(x.s).notes,'details',(x.s).details) from (select public.save_monitoring_device_v4(null,null,'${site.customer}'::uuid,'{"device_name":"驗證攝影機","device_type":"camera","device_brand":"驗證","device_model":"V1","status":"active","details":"門口"}'::jsonb,null,'${admin}'::uuid) s) x`)}
${fails('stale version rejected',`perform ${single(1,{cabinet:'X'},admin,'999999')}`)}
update public.app_users set role='viewer' where id='${staff}';
${fails('viewer rejected',`perform ${single(1,{cabinet:'X'},staff)}`)}
${step('rejected saves changed nothing',state)}
rollback;
`).filter(line=>line.startsWith('{"step"')||line.startsWith('{"value"')).map(line=>JSON.parse(line));
const value=Object.fromEntries(out.map(row=>[row.step,row.value]));
assert.deepEqual(out.map(row=>row.step),results,'every step ran');

assert.deepEqual(value['before fix: single edit clears the note'],{notes:null,details:null,cabinet:'RK-1'});
assert.deepEqual(value['before fix: cabinet batch'],{updated:1});assert.deepEqual(value['before fix: cabinet batch clears the note'][1],[null,null]);
assert.deepEqual(value['migration keeps data, other functions and permissions'],{rows:true,others:true,target:true});
assert.match(value['applying twice stops'],/baseline changed; review before replacing/);
assert.deepEqual(value['single edit keeps an ERP note'],{notes:'1F 行政大樓-總務處',details:null,cabinet:'RK-1'});
assert.deepEqual(value['single edit adds details and keeps the note'],{notes:'1F 行政大樓-總務處',details:'需自備梯子',cabinet:'RK-1'});
assert.deepEqual(value['single edit clears details and keeps the note'],{notes:'1F 行政大樓-總務處',details:null,cabinet:'RK-1'});
const pair=name=>[value[name].notes,value[name].details];
assert.deepEqual(pair('single edit keeps a different note'),['新大樓 1F','改用高空車']);
assert.deepEqual(pair('unchanged details keep the copied note'),['高處','高處']);
assert.deepEqual(pair('copied note follows new details'),['更換支架','更換支架']);
assert.deepEqual(pair('copied note is cleared with the details'),[null,null]);
assert.deepEqual(pair('blank device behaves as before'),['新填寫','新填寫']);
assert.deepEqual(value['cabinet batch'],{updated:4});
assert.deepEqual(value['cabinet batch keeps every note'],{1:['1F 行政大樓-總務處',null],2:['新大樓 1F','需自備梯子'],3:['高處','高處'],4:[null,null]});
assert.deepEqual(value['details batch'],{updated:4});
const final={1:['1F 行政大樓-總務處','統一說明'],2:['新大樓 1F','統一說明'],3:['統一說明','統一說明'],4:['統一說明','統一說明']};
assert.deepEqual(value['details batch keeps separate notes'],final);
assert.deepEqual(value['new device'],{notes:'門口',details:'門口'});
assert.match(value['stale version rejected'],/已被其他使用者更新/);assert.match(value['viewer rejected'],/沒有執行設備修改的權限/);
assert.deepEqual(value['rejected saves changed nothing'],final);
assert.equal(psql(fingerprint)[0],before,'Database changed after rollback');
console.log(JSON.stringify({steps:out.length,rolledBack:true}));
console.log('monitoring notes database verification passed (migration applied in transaction, rolled back).');
