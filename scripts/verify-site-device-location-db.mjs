// 案場承攬系統「設備清冊補齊」（建築物、樓層、設置區域與批次作業）的資料庫驗證。
// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 SITE_DB_CONTAINER／SITE_DB_NAME 指定；拒絕正式資料庫容器）的同一個交易內：
// 1. 套用 20261224180000_site_device_location.sql，確認既有設備資料不變、已儲存的設備範本只在最後加欄位。
// 2. 監控設備：單筆與批次修改、只補位置欄位的批次、樓層存成半形大寫、篩選選項、樓層排序。
// 3. 監控以外的承攬內容：Excel 匯入（含設備類型文字）、批次修改、批次刪除（標記刪除、清除帳密、保留維修紀錄）、已刪除編號可再使用。
// 4. 權限與拒絕路徑：沒有權限、監控設備走錯入口、其他案場的設備、版本不符、重複或過多設備、不允許的欄位；失敗時整批不變。
// 5. ERP 清冊同步：位置欄位只補空白、不再寫進備註；案場已刪除的設備不會重新建立。
// 6. 結束一律 ROLLBACK，資料與函式都與驗證前相同。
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
const migration=readFileSync(new URL('../supabase/migrations/20261224180000_site_device_location.sql',import.meta.url),'utf8')
  .replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'').replace(/^notify .*$/m,'');

const picked=JSON.parse(psql(`select jsonb_build_object(
  'admin',(select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'staff',(select id from public.app_users where role='operator' and is_active order by created_at,id limit 1),
  'surveillance',(select id from public.contract_service_types where code='surveillance'),
  'monitoring',(select jsonb_build_object('customer',s.customer_id,'site',s.id) from public.sites s join public.contract_service_types t on t.id=s.contract_service_type_id and t.code='surveillance'
    join public.site_devices d on d.site_id=s.id and d.deleted_at is null and d.device_brand is not null and d.device_model is not null and d.status='active' where s.status<>'closed' group by s.id having count(*)>=3 order by count(*) desc,s.id limit 1),
  'other',(select jsonb_build_object('customer',c.customer_id,'service',t.id) from public.customer_contract_services c join public.contract_service_types t on t.id=c.service_type_id and t.is_active and t.code not in ('surveillance','phone_system')
    join public.customers u on u.id=c.customer_id and u.deleted_at is null
    where c.is_active and not exists(select from public.sites s join public.site_devices d on d.site_id=s.id where s.customer_id=c.customer_id and s.contract_service_type_id=t.id) order by t.code,c.customer_id limit 1),
  'project',(select jsonb_build_object('id',p.id,'plan',cp.id,'customer',p.customer_id) from public.construction_plans cp join public.projects p on p.id=cp.project_id and p.deleted_at is null
    join public.customer_contract_services c on c.customer_id=p.customer_id and c.is_active and c.service_type_id=(select id from public.contract_service_types where code='surveillance')
    where cp.deleted_at is null order by jsonb_array_length(cp.drawing_points) desc,cp.id limit 1));\n`)[0]);
const {admin,staff,surveillance,monitoring,other,project}=picked;
assert(admin&&staff&&surveillance&&monitoring&&other&&project,'Needs admin, operator, surveillance devices, another contracted service and a construction plan');

const fingerprint=`select md5(concat_ws('|',(select string_agg(to_jsonb(d)::text,',' order by d.id) from public.site_devices d),(select string_agg(to_jsonb(t)::text,',' order by t.id) from public.site_spreadsheet_templates t),
  (select count(*)::text from public.sites),(select count(*)::text from public.audit_logs),(select string_agg(to_jsonb(c)::text,',' order by c.id) from public.construction_plans c),
  (select string_agg(md5(pg_get_functiondef(p.oid)),',' order by p.oid) from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'),(select md5(pg_get_viewdef('public.erp_private_site_devices'::regclass)))));\n`;
const before=psql(fingerprint)[0];

const tag=randomUUID().slice(0,6).toUpperCase(),results=[];
// 每一步輸出 {step,value}；預期失敗的呼叫包在子交易內，輸出錯誤訊息並確認整批沒有變更。
const step=(name,sql)=>{results.push(name);return `select jsonb_build_object('step',${lit(name)},'value',(${sql}));\n`;};
const fails=(name,call)=>failsSql(name,`perform ${call}`);
const failsSql=(name,statement)=>{results.push(name);return `do $f$ begin begin ${statement}; raise exception 'NOT_REJECTED'; exception when others then perform set_config('verify.message',sqlerrm,true); end; end $f$;\nselect jsonb_build_object('step',${lit(name)},'value',current_setting('verify.message'));\n`;};
const versions=where=>`(select jsonb_agg(jsonb_build_object('id',d.id,'row_version',d.row_version) order by d.id) from public.site_devices d where ${where})`;
const otherSite=`(select id from public.sites where customer_id='${other.customer}' and contract_service_type_id='${other.service}')`;
const mine=`d.site_id=${otherSite} and d.deleted_at is null`,device=no=>`${mine} and d.device_no=${lit(no)}`;
const update=(rows,patch,actor=admin,customer=other.customer,service=other.service)=>`public.batch_update_site_devices_v1(${lit(customer)}::uuid,${lit(service)}::uuid,${rows},${json(patch)},${lit(actor)}::uuid)`;
const remove=(rows,actor=admin,customer=other.customer,service=other.service)=>`public.batch_delete_site_devices_v1(${lit(customer)}::uuid,${lit(service)}::uuid,${rows},${lit(actor)}::uuid)`;
const importRows=(rows,customer=other.customer,service=other.service)=>`public.import_site_spreadsheet_v1('${customer}'::uuid,'${service}'::uuid,'devices',null,'verify.xlsx','設備','${randomUUID().replaceAll('-','').repeat(2)}','${randomUUID()}'::uuid,${json(rows)},'${admin}'::uuid)`;
const snapshot=where=>`select jsonb_object_agg(d.device_no,jsonb_build_object('name',d.device_name,'type',d.equipment_type,'code',d.device_type,'building',d.building_name,'floor',d.floor,'location',d.installation_location,'brand',d.device_brand,'model',d.device_model,'notes',d.notes,'status',d.status,'installed',d.installed_on)) from public.site_devices d where ${where}`;
const A=`A-${tag}`,B=`B-${tag}`,C=`C-${tag}`;
const camera={id:randomUUID(),code:`VCAM-${tag}`,name:'驗證攝影機',type:'監視攝影機',building:'行政大樓',floor:'2f',location:'2F 走廊',note:'高處'},blank={id:randomUUID(),code:`VCAM2-${tag}`,name:'驗證攝影機二',type:'監視攝影機'};
const sync=(dry,code)=>`public.sync_construction_roster_site_v1('${admin}'::uuid,'${project.id}'::uuid,jsonb_build_object('dry_run',${dry},'mapping',${json({[camera.type]:surveillance})},'codes',${json(code)}))`;
const projectSite=`(select id from public.sites where customer_id='${project.customer}' and contract_service_type_id='${surveillance}')`;
const monitoringIds=`d.id in (select x.id from public.site_devices x where x.site_id='${monitoring.site}' and x.deleted_at is null and x.device_brand is not null and x.device_model is not null and x.status='active' order by x.id limit 3)`;
const monitoringBatch=patch=>`public.batch_update_monitoring_devices_v1('${monitoring.customer}'::uuid,${versions(monitoringIds)},${json(patch)},'${admin}'::uuid)`;
const monitoringPlanned=patch=>`public.batch_update_monitoring_devices_v1('${monitoring.customer}'::uuid,${versions('d.id in (select id from verify_planned)')},${json(patch)},'${admin}'::uuid)`;

const out=psql(`begin;
set local lock_timeout='5s';
create temp table verify_devices on commit drop as select id,to_jsonb(d) data from public.site_devices d;
create temp table verify_templates on commit drop as select id,columns from public.site_spreadsheet_templates where kind='devices';
${migration}
${step('existing devices unchanged',`select count(*) from public.site_devices d join verify_devices v on v.id=d.id where to_jsonb(d)-'building_name'-'floor'-'installation_location' is distinct from v.data or d.building_name is not null or d.floor is not null or d.installation_location is not null`)}
${step('templates only appended',`select jsonb_build_object('templates',count(*),'bad',count(*) filter (where (select jsonb_agg(c order by o) from jsonb_array_elements(t.columns) with ordinality x(c,o) where o<=jsonb_array_length(v.columns)) is distinct from v.columns or not public.site_spreadsheet_columns_valid_v1('devices',t.columns)
  or not (t.columns @> '[{"key":"building_name"},{"key":"floor"},{"key":"installation_location"}]'::jsonb))) from public.site_spreadsheet_templates t join verify_templates v on v.id=t.id`)}
${step('normalize',`select public.site_device_location_v1('{"building_name":"  行政  大樓 ","floor":"２f","installation_location":" "}'::jsonb)`)}
${fails('floor too long',`public.site_device_location_v1(jsonb_build_object('floor',repeat('F',41)))`)}
${step('floor order',`select jsonb_object_agg(f,public.floor_order(jsonb_populate_record(null::public.site_devices,jsonb_build_object('floor',f)))) from unnest(array['B2','B1F','1F','2F','10F','3樓','三樓','RF','屋頂','夾層']) f`)}
${step('monitoring location batch',`select ${monitoringBatch({building_name:'行政大樓',floor:'３f',installation_location:'走廊'})}`)}
${step('monitoring saved',`select jsonb_agg(distinct jsonb_build_array(d.building_name,d.floor,d.installation_location)) from public.site_devices d where ${monitoringIds}`)}
${step('monitoring mixed batch',`select ${monitoringBatch({floor:'',cabinet:'RK-V'})}`)}
${step('monitoring mixed saved',`select jsonb_agg(distinct jsonb_build_array(d.building_name,d.floor,d.installation_location,d.cabinet)) from public.site_devices d where ${monitoringIds}`)}
${step('monitoring filters',`select public.monitoring_customer_filters_v1('${monitoring.customer}'::uuid)->'buildings'`)}
${step('monitoring single save',`select to_jsonb(public.save_monitoring_device_v4(d.id,d.row_version,'${monitoring.customer}'::uuid,jsonb_build_object('device_name',d.device_name,'device_type',d.device_type,'device_brand',d.device_brand,'device_model',d.device_model,'status','active','ip_address',d.ip_address,'floor','b1f'),null,'${admin}'::uuid)) from public.site_devices d where ${monitoringIds} order by d.id limit 1`)}
${fails('monitoring stale version',`public.batch_update_monitoring_devices_v1('${monitoring.customer}'::uuid,(select jsonb_agg(r||'{"row_version":999999}'::jsonb) from jsonb_array_elements(${versions(monitoringIds)}) r),'{"floor":"9F"}'::jsonb,'${admin}'::uuid)`)}
-- 已規劃的監控設備：單筆與批次修改保留原狀態，也可改成其他狀態；不存在的狀態仍拒絕。
create temp table verify_planned on commit drop as select d.id from public.site_devices d where ${monitoringIds};
update public.site_devices d set status='planned' where d.id in (select id from verify_planned);
${step('planned batch keeps status',`select ${monitoringPlanned({cabinet:'RK-P'})}`)}
${step('planned batch saved',`select jsonb_agg(distinct jsonb_build_array(d.status,d.cabinet)) from public.site_devices d join verify_planned p on p.id=d.id`)}
${step('planned single save',`select to_jsonb(public.save_monitoring_device_v4(d.id,d.row_version,'${monitoring.customer}'::uuid,jsonb_build_object('device_name',d.device_name,'device_type',d.device_type,'device_brand',d.device_brand,'device_model',d.device_model,'status',d.status,'ip_address',d.ip_address,'floor','4F'),null,'${admin}'::uuid)) from public.site_devices d join verify_planned p on p.id=d.id order by d.id limit 1`)}
${step('planned to installed',`select ${monitoringPlanned({status:'installed'})}`)}
${step('installed saved',`select jsonb_agg(distinct d.status) from public.site_devices d join verify_planned p on p.id=d.id`)}
${fails('unknown monitoring status',monitoringPlanned({status:'broken'}))}
${step('import insert',`select ${importRows([{source_row:2,device_no:A,device_name:'喇叭 1',equipment_type:'吸頂喇叭',building_name:'行政大樓',floor:'1f',installation_location:'大廳',spreadsheet_fields:{}},{source_row:3,device_no:B,device_name:'喇叭 2',equipment_type:'吸頂喇叭',spreadsheet_fields:{}},{source_row:4,device_no:C,device_name:'擴大機',spreadsheet_fields:{}}])}-'import_id'`)}
${step('import saved',snapshot(mine))}
${step('import overwrite keeps blanks',`select ${importRows([{source_row:2,device_no:A,building_name:'',floor:'2F',equipment_type:'壁掛喇叭',spreadsheet_fields:{}}])}-'import_id'`)}
${step('import overwrite saved',snapshot(device(A)))}
${step('batch update',`select ${update(versions(mine),{building_name:'教學大樓',floor:'３Ｆ',status:'active',installed_on:'2024-05-01'})}`)}
${step('batch update same values',`select ${update(versions(mine),{building_name:'教學大樓'})}`)}
${step('batch saved',snapshot(mine))}
update public.app_users set role='viewer' where id='${staff}';
${fails('viewer update rejected',update(versions(mine),{floor:'9F'},staff))}
${fails('viewer delete rejected',remove(versions(mine),staff))}
insert into public.app_roles(code,name) values('verify_role','驗證角色');
insert into public.role_permissions(role_code,module,can_view,can_create,can_update,can_delete) values('verify_role','site',true,false,false,false),('verify_role','equipment',true,true,true,false);
update public.app_users set role='verify_role' where id='${staff}';
${step('update-only role can update',`select ${update(versions(device(C)),{notes:'由可修改角色填寫'},staff)}`)}
${fails('update-only role cannot delete',remove(versions(mine),staff))}
${fails('surveillance uses its own batch',`public.batch_update_site_devices_v1('${monitoring.customer}'::uuid,'${surveillance}'::uuid,${versions(monitoringIds)},'{"floor":"9F"}'::jsonb,'${admin}'::uuid)`)}
${fails('devices of another site',update(versions(monitoringIds),{floor:'9F'}))}
${fails('stale version rolls back',update(`(select jsonb_agg(case when n=3 then r||'{"row_version":999999}'::jsonb else r end) from jsonb_array_elements(${versions(mine)}) with ordinality x(r,n))`,{floor:'9F'}))}
${fails('duplicate rows',update(`(select ${versions(device(A))}||${versions(device(A))})`,{floor:'9F'}))}
${fails('empty rows',update(`'[]'::jsonb`,{floor:'9F'}))}
${fails('too many rows',update(`(select jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'row_version',1)) from generate_series(1,201))`,{floor:'9F'}))}
${fails('field not allowed',update(versions(mine),{device_no:'X'}))}
${fails('empty patch',update(versions(mine),{}))}
${fails('invalid status',update(versions(mine),{status:'broken'}))}
${fails('invalid date',update(versions(mine),{installed_on:'2024-02-31'}))}
${step('nothing changed by rejected calls',snapshot(mine))}
insert into public.site_device_credentials(device_id,username_ciphertext,username_iv,username_authentication_tag,password_ciphertext,password_iv,password_authentication_tag,masked_username,key_version,updated_by)
  select d.id,'\\x01',decode(repeat('00',12),'hex'),decode(repeat('00',16),'hex'),'\\x01',decode(repeat('00',12),'hex'),decode(repeat('00',16),'hex'),'v***','v1','verify' from public.site_devices d where ${device(A)};
update public.site_devices d set credential_configured=true where ${device(A)};
${step('batch delete',`select ${remove(versions(`${mine} and d.device_no in (${lit(A)},${lit(B)})`))}`)}
${step('delete keeps rows',`select jsonb_build_object('active',(select count(*) from public.site_devices d where ${mine}),'marked',(select count(*) from public.site_devices d where d.site_id=${otherSite} and d.deleted_at is not null and not d.credential_configured),
  'credentials',(select count(*) from public.site_device_credentials c join public.site_devices d on d.id=c.device_id where d.site_id=${otherSite}),'audit',(select count(*) from public.audit_logs a join public.site_devices d on d.id=a.entity_id where d.site_id=${otherSite} and d.deleted_at is not null and a.after_data->>'deleted_at' is not null))`)}
${step('number can be reused',`select ${importRows([{source_row:2,device_no:A,device_name:'新喇叭',spreadsheet_fields:{}}])}-'import_id'`)}
${failsSql('active number stays unique',`insert into public.site_devices(site_id,device_no,device_name,status,source,updated_by) values(${otherSite},${lit(A)},'重複','planned','site_data','verify')`)}
update public.construction_plans set drawing_points=drawing_points||${json([camera,blank])} where id='${project.plan}';
${step('sync preview',`select ${sync(true,[camera.code,blank.code])}->'rows'`)}
${step('sync write',`select ${sync(false,[camera.code,blank.code])}->'summary'`)}
${step('sync saved',snapshot(`d.site_id=${projectSite} and d.device_no in (${lit(camera.code)},${lit(blank.code)}) and d.deleted_at is null`))}
update public.site_devices d set building_name='案場填寫',floor=null where d.site_id=${projectSite} and d.device_no=${lit(camera.code)};
${step('sync fills blanks only',`select ${sync(false,[camera.code])}#>'{rows,0,fields}'`)}
${step('sync keeps site value',snapshot(`d.site_id=${projectSite} and d.device_no=${lit(camera.code)}`))}
update public.site_devices d set deleted_at=now() where d.site_id=${projectSite} and d.device_no=${lit(camera.code)};
${step('sync does not recreate deleted',`select ${sync(false,[camera.code])}#>'{rows,0,reason}'`)}
rollback;
`).filter(line=>line.startsWith('{"step"')||line.startsWith('{"value"')).map(line=>JSON.parse(line));
const value=Object.fromEntries(out.map(row=>[row.step,row.value]));
assert.deepEqual(out.map(row=>row.step),results,'every step ran');

assert.equal(value['existing devices unchanged'],0);
assert.equal(value['templates only appended'].bad,0);
assert.deepEqual(value.normalize,{building_name:'行政 大樓',floor:'2F',installation_location:null});
assert.match(value['floor too long'],/樓層最多 40 字/);
assert.deepEqual(value['floor order'],{'B2':-2,'B1F':-1,'1F':1,'2F':2,'10F':10,'3樓':3,'三樓':3,'RF':1000,'屋頂':1000,'夾層':1001});
assert.deepEqual(value['monitoring location batch'],{updated:3});assert.deepEqual(value['monitoring saved'],[['行政大樓','3F','走廊']]);
assert.deepEqual(value['monitoring mixed batch'],{updated:3});assert.deepEqual(value['monitoring mixed saved'],[['行政大樓',null,'走廊','RK-V']]);
assert(value['monitoring filters'].includes('行政大樓'));
assert.equal(value['monitoring single save'].floor,'B1F');assert.equal(value['monitoring single save'].building_name,'行政大樓');
assert.match(value['monitoring stale version'],/已被其他使用者更新/);
assert.deepEqual(value['planned batch keeps status'],{updated:3});assert.deepEqual(value['planned batch saved'],[['planned','RK-P']]);assert.deepEqual([value['planned single save'].status,value['planned single save'].floor],['planned','4F']);
assert.deepEqual(value['planned to installed'],{updated:3});assert.deepEqual(value['installed saved'],['installed']);assert.match(value['unknown monitoring status'],/狀態必須填寫/);
assert.deepEqual(value['import insert'],{inserted:3,updated:0,unchanged:0,replayed:false});
assert.equal(value['import saved'][A].type,'吸頂喇叭');assert.equal(value['import saved'][A].floor,'1F');assert.equal(value['import saved'][A].location,'大廳');assert.equal(value['import saved'][C].type,null);
assert.deepEqual(value['import overwrite keeps blanks'],{inserted:0,updated:1,unchanged:0,replayed:false});
const kept=value['import overwrite saved'][A];assert.deepEqual([kept.name,kept.type,kept.building,kept.floor,kept.location],['喇叭 1','壁掛喇叭','行政大樓','2F','大廳']);
assert.deepEqual(value['batch update'],{updated:3,unchanged:0});assert.deepEqual(value['batch update same values'],{updated:0,unchanged:3});
for(const no of [A,B,C])assert.deepEqual([value['batch saved'][no].building,value['batch saved'][no].floor,value['batch saved'][no].status,value['batch saved'][no].installed],['教學大樓','3F','active','2024-05-01']);
assert.match(value['viewer update rejected'],/沒有/);assert.match(value['viewer delete rejected'],/沒有/);
assert.deepEqual(value['update-only role can update'],{updated:1,unchanged:0});assert.match(value['update-only role cannot delete'],/沒有刪除此承攬設備的權限/);
assert.match(value['surveillance uses its own batch'],/監控設備請使用監控設備的批次作業/);
assert.match(value['devices of another site'],/找不到所選的設備/);
assert.match(value['stale version rolls back'],/已被其他使用者更新/);
assert.match(value['duplicate rows'],/不可重複/);assert.match(value['empty rows'],/1 至 200/);assert.match(value['too many rows'],/1 至 200/);
assert.match(value['field not allowed'],/有效的批次修改欄位/);assert.match(value['empty patch'],/有效的批次修改欄位/);assert.match(value['invalid status'],/狀態不正確/);assert.match(value['invalid date'],/安裝日期格式不正確/);
assert.deepEqual(value['nothing changed by rejected calls'],{...value['batch saved'],[C]:{...value['batch saved'][C],notes:'由可修改角色填寫'}});
assert.deepEqual(value['batch delete'],{deleted:2});assert.deepEqual(value['delete keeps rows'],{active:1,marked:2,credentials:0,audit:2});
assert.deepEqual(value['number can be reused'],{inserted:1,updated:0,unchanged:0,replayed:false});assert.match(value['active number stays unique'],/此設備編號已存在/);
const [row,empty]=value['sync preview'];
assert.deepEqual([row.building_name,row.floor,row.installation_location,row.location,row.action],['行政大樓','2F','2F 走廊',row.location,'insert']);assert.deepEqual([empty.building_name,empty.floor,empty.installation_location],[null,null,null]);
assert.equal(value['sync write'].insert,2);
const synced=value['sync saved'][camera.code];assert.deepEqual([synced.building,synced.floor,synced.location,synced.notes],['行政大樓','2F','2F 走廊','高處']);assert.equal(value['sync saved'][blank.code].notes,null);
assert.deepEqual(value['sync fills blanks only'],['floor']);assert.deepEqual([value['sync keeps site value'][camera.code].building,value['sync keeps site value'][camera.code].floor],['案場填寫','2F']);
assert.match(value['sync does not recreate deleted'],/已刪除此編號的設備，不會重新建立/);
assert.equal(psql(fingerprint)[0],before,'Database changed after rollback');
console.log(JSON.stringify({templates:value['templates only appended'].templates,steps:out.length,rolledBack:true}));
console.log('site device location database verification passed (migration applied in transaction, rolled back).');
