// 施工規劃清冊「自動編號、暫時名稱、刪除設置區域」與案場同步的資料庫驗證。
// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 SITE_DB_CONTAINER／SITE_DB_NAME 指定；拒絕正式資料庫容器）的同一個交易內：
// 1. 套用 20270102090000、20270102091000；確認既有設備的編號、名稱不變，昇位圖使用的建築物與樓層不變，設置區域有備份。
// 2. 流水號、暫時名稱、名稱來源、重複編號檢查、修改編號、跨主項目同步。
// 3. 同步到案場：新增、補空白、樓層變更只更新暫時名稱、案場或清冊的自訂名稱不變、案場改過的樓層不變、既有資料不變。
// 4. 案場系統：修改建築物或樓層、改寫名稱、Excel 匯入沒有編號與名稱的設備。
// 5. 縮寫表維護的允許與拒絕路徑。
// 6. 依序執行兩支還原 SQL，確認清冊、範本與函式回到套用前。結束一律 ROLLBACK。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.SITE_DB_CONTAINER||'guc-test-supabase-db',database=process.env.SITE_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>{const run=spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:200e6});
  if(run.status!==0)throw Error(run.stderr||'psql failed');return run.stdout.trim().split('\n').filter(Boolean);};
const lit=v=>v===null?'null':`'${String(v).replaceAll("'","''")}'`,json=v=>`${lit(JSON.stringify(v))}::jsonb`;
const file=path=>readFileSync(new URL('../supabase/'+path,import.meta.url),'utf8').replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'');
// 資料庫已套用時（套用 migration 後重跑）略過套用與還原，只驗證行為。
const applied=psql("select to_regclass('public.construction_equipment_types') is not null,to_regclass('public.roster_area_backup') is not null;")[0]==='t|t';

const picked=JSON.parse(psql(`select jsonb_build_object(
  'admin',(select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'viewer',(select id from public.app_users where role<>'admin' and is_active and not public.construction_permission_v1(id,'construction_plans','UPDATE') order by created_at,id limit 1),
  'worker',(select u.id from public.app_users u join public.app_roles r on r.code=u.role and r.project_scoped where u.is_active order by u.created_at,u.id limit 1),
  'service',(select id from public.contract_service_types where code='surveillance'),
  'project',(select p.id from public.projects p join public.customer_contract_services c on c.customer_id=p.customer_id and c.is_active and c.service_type_id=(select id from public.contract_service_types where code='surveillance')
    join public.construction_plans cp on cp.project_id=p.id and cp.deleted_at is null where p.deleted_at is null and p.project_type='construction' and p.construction_category in ('small_purchase','tender')
    and not exists(select from public.sites s join public.site_devices d on d.site_id=s.id where s.customer_id=p.customer_id) order by p.created_at,p.id limit 1));`)[0]);
const {admin,viewer,service}=picked;
assert(admin&&service&&picked.project,'需要管理員、監控承攬與一個沒有案場設備的施工工作內容');
const project=randomUUID(),planA=randomUUID(),planB=randomUUID(),tag='V'+randomUUID().slice(0,4).replace(/[0-9]/g,'X').toUpperCase(),results=[];
const step=(name,sql)=>{results.push(name);return `select jsonb_build_object('step',${lit(name)},'value',(${sql}));\n`;};
const fails=(name,call)=>{results.push(name);return `do $f$ begin begin perform ${call}; raise exception 'NOT_REJECTED'; exception when others then perform set_config('verify.message',sqlerrm,true); end; end $f$;\nselect jsonb_build_object('step',${lit(name)},'value',current_setting('verify.message'));\n`;};
const versions=`(select jsonb_object_agg(id::text,row_version) from public.construction_plans where project_id='${project}')`;
const points=(plan)=>`(select drawing_points from public.construction_plans where id='${plan}')`;
const save=(plan,pointsSql,extra='{}')=>`public.save_construction_roster_v1('${admin}'::uuid,'${plan}'::uuid,jsonb_build_object('versions',${versions},'points',${pointsSql})||${typeof extra==='string'?`'${extra}'::jsonb`:json(extra)})`;
const batch=(plans,rows,extra={})=>`public.batch_construction_roster_v1('${admin}'::uuid,'${project}'::uuid,jsonb_build_object('plans',${json(plans)},'versions',${versions},'points',${json(rows)})||${json(extra)})`;
// 修改清冊中一台設備（以 patch 覆寫欄位）。
const edit=(plan,code,patch)=>save(plan,`(select jsonb_agg(case when p->>'code'=${lit(code)} then p||${json(patch)} else p end order by o) from jsonb_array_elements(${points(plan)}) with ordinality t(p,o))`);
const view=plan=>`(select jsonb_object_agg(p->>'code',jsonb_build_array(p->>'name',p->>'name_source',coalesce(p->>'building',''),coalesce(p->>'floor',''))) from jsonb_array_elements(${points(plan)}) p)`;
const sync=(dry,codes=null)=>`public.sync_construction_roster_site_v1('${admin}'::uuid,'${project}'::uuid,jsonb_build_object('dry_run',${dry},'mapping',${json({監視攝影機:service})}${codes?`,'codes',${json(codes)}`:''}))`;
const site=`(select s.id from public.sites s where s.customer_id=(select customer_id from public.projects where id='${project}') and s.contract_service_type_id='${service}')`;
const siteView=`(select jsonb_object_agg(d.device_no,jsonb_build_array(d.device_name,d.device_name_source,d.building_name,d.floor)) from public.site_devices d where d.site_id=${site} and d.deleted_at is null)`;
const rows=value=>`(select jsonb_object_agg(r->>'code',jsonb_build_array(r->>'action',r->'fields',r->'updates',r->>'name')) from jsonb_array_elements((${value})->'rows') r)`;
const siteUpdate=(no,set)=>`update public.site_devices set ${set},updated_by='verify' where site_id=${site} and device_no=${lit(no)};\n`;
const rename=(from,to)=>`public.rename_construction_equipment_v1('${admin}'::uuid,'${project}'::uuid,jsonb_build_object('from',${lit(from)},'to',${lit(to)},'versions',${versions}))`;
const type=(payload,actor=admin)=>`public.save_construction_equipment_type_v1('${actor}'::uuid,${json(payload)})`;
const importRows=list=>`public.import_site_spreadsheet_v1((select customer_id from public.projects where id='${project}'),'${service}'::uuid,'devices',null,'verify.xlsx','設備','${randomUUID().replaceAll('-','').repeat(2)}','${randomUUID()}'::uuid,${json(list.map((row,i)=>({source_row:i+2,...row})))},'${admin}'::uuid)`;
const camera={type:'監視攝影機'};
// 昇位圖使用的建築物、樓層：同一台設備取各主項目第一個有值的欄位，樓層空白時由設置區域辨識（與 riserDevices、equipmentFloor 相同）。
const placed=`(select coalesce(jsonb_object_agg(k,jsonb_build_array(name,building,coalesce(nullif(upper(floor),''),case when area='屋頂' then 'RF' when area ~ '^B[0-9]+$' then area||'F' else area end))),'{}'::jsonb) from (
  select c.project_id::text||(e->>'id') k,(array_agg(e->>'name' order by c.construction_date,c.created_at,c.id) filter (where coalesce(e->>'name','')<>''))[1] name,
    (array_agg(btrim(e->>'building') order by c.construction_date,c.created_at,c.id) filter (where btrim(coalesce(e->>'building',''))<>''))[1] building,
    (array_agg(btrim(e->>'floor') order by c.construction_date,c.created_at,c.id) filter (where btrim(coalesce(e->>'floor',''))<>''))[1] floor,
    (array_agg(substring(upper(normalize(e->>'location',NFKC)) from '(B\\d{1,2}F?|\\d{1,3}F|RF|屋頂)') order by c.construction_date,c.created_at,c.id) filter (where coalesce(e->>'location','')<>''))[1] area
  from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e where c.deleted_at is null and c.project_id<>'${project}' group by 1) x)`;
const state=`select jsonb_build_object('plans',(select md5(string_agg(c.id::text||coalesce((select jsonb_agg(case when p ? 'location' then p else p||'{"location":""}'::jsonb end order by o) from jsonb_array_elements(c.drawing_points) with ordinality t(p,o)),'[]')::text,',' order by c.id)) from public.construction_plans c),
  'templates',(select md5(string_agg(t.id::text||t.columns::text,',' order by t.id)) from public.site_spreadsheet_templates t),'devices',(select md5(string_agg(d.id::text||d.device_no||d.device_name||coalesce(d.building_name,'')||coalesce(d.floor,'')||coalesce(d.notes,'')||coalesce(d.installation_location,''),',' order by d.id)) from public.site_devices d),
  'functions',(select md5(string_agg(p.proname||regexp_replace(pg_get_functiondef(p.oid),'\\s+',' ','g')||coalesce(p.proacl::text,''),',' order by p.proname,pg_get_function_identity_arguments(p.oid))) from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'),'view',md5(pg_get_viewdef('public.erp_private_site_devices'::regclass)),
  'view_acl',(select relacl::text||pg_get_userbyid(relowner) from pg_class where oid='public.erp_private_site_devices'::regclass))`;
const has=(name,test)=>{const row=out.find(x=>x.step===name);assert(row,`缺少結果：${name}`);test(row.value);};

const out=psql(`begin;
set local lock_timeout='5s';
${applied?'':`create temp table verify_before on commit drop as select ${placed} placed,(${state}) state;
${file('migrations/20270102090000_equipment_type_codes_name_source.sql')}
-- 設置區域搬移用的資料：三台設備、兩個主項目，直接寫入（不經欄位檢查），模擬既有資料。`}
insert into public.projects select (jsonb_populate_record(p,jsonb_build_object('id','${project}','project_code',${lit(tag+'-PRJ')},'name',${lit(tag+' 驗證案場')}))).* from public.projects p where p.id='${picked.project}';
insert into public.construction_plans select (jsonb_populate_record(null::public.construction_plans,to_jsonb(c)||jsonb_build_object('id',v.id,'project_id','${project}','content',v.content,'drawing_points','[]'::jsonb,'row_version',1,'construction_date',v.day))).*
  from (select * from public.construction_plans where project_id='${picked.project}' and deleted_at is null limit 1) c cross join (values ('${planA}',${lit(tag+' 配管')},'2027-01-02'),('${planB}',${lit(tag+' 安裝')},'2027-01-03')) v(id,content,day);
${applied?'':`update public.construction_plans set drawing_points=${json([{id:'00000000-0000-4000-8000-0000000000a1',code:'OLD01',name:'自訂甲',location:'東棟2F 機房旁',type:'監視攝影機'},
  {id:'00000000-0000-4000-8000-0000000000a2',code:'OLD02',name:'',location:'3F',building:'西棟',floor:'1F',note:'舊備註'},{id:'00000000-0000-4000-8000-0000000000a3',code:'OLD03',name:'自訂丙',location:'西棟 1F',building:'西棟',floor:'1F'}])} where id='${planA}';
update public.construction_plans set drawing_points=${json([{id:'00000000-0000-4000-8000-0000000000a1',code:'OLD01',name:'自訂甲',location:'東棟 2F',type:'監視攝影機'}])} where id='${planB}';
${file('migrations/20270102091000_retire_roster_area.sql')}
${step('既有設備的名稱與昇位圖建築物、樓層不變',`select count(*) from jsonb_each((select placed from verify_before)) b where not (
   coalesce((${placed})->b.key->>0,'')=coalesce(b.value->>0,'') and coalesce((${placed})->b.key->>2,'')=coalesce(b.value->>2,'') and (coalesce(b.value->>1,'')='' or (${placed})->b.key->>1=b.value->>1))`)}
${step('設置區域搬移',`select jsonb_object_agg(p->>'code',p-'id'-'type') from jsonb_array_elements(${points(planA)}) p`)}
${step('設置區域備份',`select jsonb_object_agg(code||':'||case source_id when '${planA}' then 'A' else 'B' end,jsonb_build_array(area,outcome)) from public.roster_area_backup where source_id in ('${planA}','${planB}')`)}
${step('清冊沒有殘留設置區域',`select count(*) from public.construction_plans c,jsonb_array_elements(c.drawing_points) e where c.deleted_at is null and btrim(coalesce(e->>'location',''))<>''`)}
${step('範本移除設置區域',`select count(*) from public.site_spreadsheet_templates where columns @> '[{"key":"installation_location"}]'`)}
savepoint behavior;`}
update public.construction_plans set drawing_points='[]' where project_id='${project}';
${step('暫時名稱格式',`select jsonb_build_array(public.construction_temp_name_v1('采菊樓','1F','CAM01'),public.construction_temp_name_v1(' 采菊樓 ','','CAM01'),public.construction_temp_name_v1(null,'１f','CAM01'),public.construction_temp_name_v1('','','CAM01'),
  char_length(public.construction_temp_name_v1(repeat('樓',160),'12F','CAM100')),right(public.construction_temp_name_v1(repeat('樓',160),'12F','CAM100'),10))`)}
${step('編號位數',`select jsonb_build_array(public.construction_equipment_code_v1('CAM',1),public.construction_equipment_code_v1('CAM',99),public.construction_equipment_code_v1('CAM',100),public.construction_equipment_code_v1('CAM',31,3))`)}
${step('批次建立',batch([planA,planB],[{code:`${tag}01`,...camera,building:'采菊樓',floor:'1F',name_source:'auto'},{code:`${tag}02`,...camera,building:'采菊樓',name_source:'auto'},{code:`${tag}03`,...camera,name:'校門口',name_source:'custom',building:'采菊樓',floor:'1F'},{code:`${tag}04`,...camera}],{new_codes:[1,2,3,4].map(n=>`${tag}0${n}`)}))}
${step('批次建立的名稱',view(planA))}
${step('兩個主項目相同',`select ${view(planA)}=${view(planB)}`)}
${fails('新編號已被使用時拒絕',batch([planA],[{code:`${tag.toLowerCase()}01`,...camera}],{new_codes:[`${tag.toLowerCase()}01`]}))}
${fails('單筆儲存的新編號已被使用時拒絕',save(planB,`${points(planB)}||'[]'::jsonb`,{new_codes:[`${tag}02`]}))}
${step('流水號接最大號',`select public.construction_equipment_types_v1('${admin}'::uuid,'${project}'::uuid)->'sequences'->${lit(tag)}`)}
${step('變更樓層',edit(planA,`${tag}01`,{floor:'3f'}))}
${step('變更樓層後',`select jsonb_build_array(${view(planA)},${view(planB)})`)}
${step('自訂名稱的設備變更樓層',edit(planA,`${tag}03`,{floor:'5F',building:'日善樓'}))}
${step('沒有標記來源時改寫名稱視為自訂',edit(planA,`${tag}02`,{name:'舊畫面改的名稱'}))}
${step('改寫與變更後',view(planB))}
${step('清除自訂名稱回到暫時名稱',edit(planB,`${tag}02`,{name:'',name_source:'auto'}))}
${step('其他主項目沒有標記來源的既有設備',`select 1 from (select set_config('app.plan_drawing_points','',true)) x`)}
update public.construction_plans set drawing_points=drawing_points||${json([{id:'00000000-0000-4000-8000-0000000000b1',code:'LEGACY01',name:'既有名稱',type:'監視攝影機'}])} where id='${planA}';
${step('名稱空白加入既有設備',save(planB,`${points(planB)}||${json([{code:'LEGACY01',name:''}])}`))}
${step('名稱空白加入後',`select jsonb_build_array(${view(planA)}->'LEGACY01',${view(planB)}->'LEGACY01')`)}
update public.construction_plans set drawing_points=(select jsonb_agg(p order by o) from jsonb_array_elements(drawing_points) with ordinality t(p,o) where p->>'code'<>'LEGACY01') where project_id='${project}';
${step('刪除最大號以外的設備',save(planB,`(select jsonb_agg(p order by o) from jsonb_array_elements(${points(planB)}) with ordinality t(p,o) where p->>'code'<>${lit(tag+'02')})`))}
${step('刪除後不重排',`select jsonb_build_array((select jsonb_agg(p->>'code' order by o) from jsonb_array_elements(${points(planB)}) with ordinality t(p,o)),public.construction_equipment_types_v1('${admin}'::uuid,'${project}'::uuid)->'sequences'->${lit(tag)}->'number')`)}
${fails('設置區域已停用',edit(planA,`${tag}01`,{location:'走廊'}))}
${step('空白的設置區域可接受並移除',edit(planA,`${tag}01`,{location:'',model:'M1'}))}
${step('空白的設置區域移除後',`select count(*) from jsonb_array_elements(${points(planA)}) p where p ? 'location'`)}
${fails('名稱來源只接受兩種值',edit(planA,`${tag}04`,{name:'x',name_source:'other'}).replace("'points',","'points',"))}
${step('同步預覽',rows(sync(true)))}
${step('同步新增',rows(sync(false)))}
${step('案場設備',siteView)}
${step('再次同步沒有變更',`select (${sync(true)})->'summary'`)}
${step('清冊改樓層',edit(planA,`${tag}01`,{floor:'2F'}))}
${step('清冊改自訂名稱設備的樓層',edit(planA,`${tag}03`,{floor:'6F'}))}
${step('同步樓層變更預覽',rows(sync(true)))}
${step('同步樓層變更',`select (${sync(false)})->'summary'`)}
${step('案場樓層變更後',siteView)}
-- 案場自行改寫名稱與樓層：之後不再被清冊覆寫。
${siteUpdate(`${tag}01`,"device_name='案場自訂名稱'")}${siteUpdate(`${tag}02`,"floor='B1F'")}
${step('案場改寫後',siteView)}
${step('清冊再改建築物',edit(planA,`${tag}01`,{building:'遠芳樓'}))}
${step('清冊再改樓層',edit(planA,`${tag}02`,{floor:'7F'}))}
${step('案場改寫後再同步',`select (${sync(false)})->'summary'`)}
${step('案場改寫後再同步的結果',siteView)}
${step('修改編號',rename(`${tag}02`,`${tag}88`))}
${step('修改編號後清冊',view(planA))}
${step('修改編號後案場',siteView)}
${step('清冊改為自訂名稱',edit(planA,`${tag}88`,{name:'機房門口',name_source:'custom'}))}
${step('清冊自訂名稱同步到案場暫時名稱',rows(sync(false,[`${tag}88`])))}
${step('清冊自訂名稱同步後',siteView)}
${step('匯入前流水號',`select coalesce((public.construction_equipment_types_v1('${admin}'::uuid,'${project}'::uuid)->'sequences'->'CAM'->>'number')::integer,0)`)}
${step('案場匯入沒有編號與名稱',importRows([{device_type:'camera',building_name:'采菊樓',floor:'2F'},{device_type:'camera',device_name:'匯入自訂',building_name:'采菊樓'}]))}
${step('案場匯入後',`select jsonb_agg(jsonb_build_array(d.device_no,d.device_name,d.device_name_source) order by d.device_no) from public.site_devices d where d.site_id=${site} and d.source='site_data'`)}
${step('新編號避開案場既有編號',`select public.construction_equipment_types_v1('${admin}'::uuid,'${project}'::uuid)->'sequences'->'CAM'`)}
${step('縮寫表數量',`select jsonb_build_array(jsonb_array_length(t->'types'),t->'can_manage') from public.construction_equipment_types_v1('${admin}'::uuid) t`)}
${step('新增設備類型',type({name:`${tag} 測試類型`,code_prefix:'qrs-',basis:'驗證'}))}
${step('修改設備類型',`select public.save_construction_equipment_type_v1('${admin}'::uuid,jsonb_build_object('id',t.id,'row_version',t.row_version,'name',t.name,'code_prefix','QRT','is_active',false)) from public.construction_equipment_types t where t.name=${lit(tag+' 測試類型')}`)}
${fails('設備類型重複',type({name:' poe交換器 ',code_prefix:'PSW'}))}
${fails('縮寫不可數字結尾',type({name:`${tag} 乙`,code_prefix:'CAM1'}))}
${fails('縮寫不可中文',type({name:`${tag} 丙`,code_prefix:'攝影機'}))}
${fails('版本不符',`public.save_construction_equipment_type_v1('${admin}'::uuid,jsonb_build_object('id',(select id from public.construction_equipment_types order by sort_order limit 1),'row_version',99,'name','x','code_prefix','X'))`)}
${viewer?fails('沒有權限不可維護縮寫',type({name:`${tag} 丁`,code_prefix:'X'},viewer)):''}
${picked.worker?fails('限定工作內容的角色不可維護縮寫',type({name:`${tag} 戊`,code_prefix:'X'},picked.worker)):''}
${step('只有 service_role 可執行',`select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('construction_equipment_types_v1','save_construction_equipment_type_v1','construction_code_sequences_v1','next_site_device_no_v1','construction_roster_points_v1','construction_temp_name_v1') and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))`)}
${step('新資料表不開放一般角色',`select count(*) from (values ('construction_equipment_types'),('roster_area_backup')) t(n) where has_table_privilege('anon','public.'||n,'select') or has_table_privilege('authenticated','public.'||n,'select') or not (select relrowsecurity from pg_class where oid=('public.'||n)::regclass)`)}
${applied?'':`rollback to savepoint behavior;
-- 還原：移除驗證用的工作內容後，所有清冊、範本、設備與函式須回到套用前。
${file('rollback/20270102091000_retire_roster_area.sql')}
${step('還原後的驗證資料',`select jsonb_object_agg(p->>'code',p-'id'-'type') from jsonb_array_elements(${points(planA)}) p`)}
${file('rollback/20270102090000_equipment_type_codes_name_source.sql')}
delete from public.construction_plans where project_id='${project}';delete from public.projects where id='${project}';
${step('還原後與套用前相同',`select jsonb_object_agg(k.key,k.value=(select state from verify_before)->k.key) from jsonb_each((${state})) k`)}`}
rollback;
`).filter(line=>line.startsWith('{"step"')||line.startsWith('{"value"')).map(line=>JSON.parse(line));

const eq=(name,expected)=>has(name,value=>assert.deepEqual(value,expected,name)),match=(name,pattern)=>has(name,value=>assert.match(String(value),pattern,name));
const c=n=>`${tag}${n}`;
if(!applied){
  eq('既有設備的名稱與昇位圖建築物、樓層不變',0);
  eq('設置區域搬移',{OLD01:{code:'OLD01',name:'自訂甲',building:'東棟',floor:'2F',note:'原設置區域：東棟2F 機房旁'},OLD02:{code:'OLD02',name:'',building:'西棟',floor:'1F',note:'舊備註'},OLD03:{code:'OLD03',name:'自訂丙',building:'西棟',floor:'1F'}});
  eq('設置區域備份',{'OLD01:A':['東棟2F 機房旁','moved_to_note'],'OLD01:B':['東棟 2F','moved_to_note'],'OLD02:A':['3F','floor_conflict'],'OLD03:A':['西棟 1F','replaced']});
  eq('清冊沒有殘留設置區域',0);eq('範本移除設置區域',0);
  has('還原後的驗證資料',v=>{assert.equal(v.OLD01.location,'東棟2F 機房旁');assert.equal(v.OLD01.building,undefined);assert.equal(v.OLD01.floor,undefined);assert.equal(v.OLD01.note,undefined);assert.equal(v.OLD02.location,'3F');assert.equal(v.OLD02.note,'舊備註');assert.equal(v.OLD03.location,'西棟 1F');});
  eq('還原後與套用前相同',{plans:true,templates:true,devices:true,functions:true,view:true,view_acl:true});
}
eq('暫時名稱格式',['采菊樓1F-CAM01','采菊樓-CAM01','1F-CAM01','CAM01',160,'12F-CAM100']);
eq('編號位數',['CAM01','CAM99','CAM100','CAM031']);
eq('批次建立',{plan_count:2,point_count:4});
eq('批次建立的名稱',{[c('01')]:[`采菊樓1F-${c('01')}`,'auto','采菊樓','1F'],[c('02')]:[`采菊樓-${c('02')}`,'auto','采菊樓',''],[c('03')]:['校門口','custom','采菊樓','1F'],[c('04')]:[c('04'),'auto','','']});
eq('兩個主項目相同',true);
match('新編號已被使用時拒絕',/已被使用，請重新開啟清冊/);match('單筆儲存的新編號已被使用時拒絕',/已被使用，請重新開啟清冊/);
eq('流水號接最大號',{number:4,width:2,source:'roster'});
has('變更樓層後',([a,b])=>{assert.equal(a[c('01')][0],`采菊樓3F-${c('01')}`);assert.deepEqual(a,b);});
eq('名稱空白加入後',[['既有名稱',null,'',''],['既有名稱',null,'','']]);
has('名稱空白加入既有設備',v=>assert.equal(v.plan_count,1));
has('改寫與變更後',v=>{assert.deepEqual(v[c('03')],['校門口','custom','日善樓','5F']);assert.deepEqual(v[c('02')].slice(0,2),['舊畫面改的名稱','custom']);});
eq('刪除後不重排',[[c('01'),c('03'),c('04')],4]);
match('設置區域已停用',/「設置區域」已停用/);eq('空白的設置區域移除後',0);match('名稱來源只接受兩種值',/格式錯誤/);
has('同步預覽',v=>{assert.deepEqual(Object.values(v).map(r=>r[0]),['insert','insert','insert','insert']);assert.equal(v[c('02')][3],`采菊樓-${c('02')}`);});
eq('案場設備',{[c('01')]:[`采菊樓3F-${c('01')}`,'auto','采菊樓','3F'],[c('02')]:[`采菊樓-${c('02')}`,'auto','采菊樓',null],[c('03')]:['校門口','custom','日善樓','5F'],[c('04')]:[c('04'),'auto',null,null]});
eq('再次同步沒有變更',{insert:0,fill:0,unchanged:4,skipped:0,total:4});
has('同步樓層變更預覽',v=>{assert.deepEqual(v[c('01')],['fill',['floor','device_name'],['floor','device_name'],`采菊樓2F-${c('01')}`]);assert.deepEqual(v[c('03')].slice(0,3),['fill',['floor'],['floor']]);assert.equal(v[c('02')][0],'unchanged');});
has('案場樓層變更後',v=>{assert.deepEqual(v[c('01')],[`采菊樓2F-${c('01')}`,'auto','采菊樓','2F']);assert.deepEqual(v[c('03')],['校門口','custom','日善樓','6F']);});
has('案場改寫後',v=>{assert.deepEqual(v[c('01')].slice(0,2),['案場自訂名稱','custom']);assert.deepEqual(v[c('02')],[`采菊樓B1F-${c('02')}`,'auto','采菊樓','B1F']);});
has('案場改寫後再同步的結果',v=>{assert.deepEqual(v[c('01')],['案場自訂名稱','custom','遠芳樓','2F']);assert.deepEqual(v[c('02')],[`采菊樓B1F-${c('02')}`,'auto','采菊樓','B1F']);});
has('修改編號後清冊',v=>{assert.equal(v[c('88')][0],`采菊樓7F-${c('88')}`);assert.equal(v[c('03')][0],'校門口');});
has('修改編號後案場',v=>{assert.equal(v[c('88')][0],`采菊樓B1F-${c('88')}`);assert.equal(v[c('02')],undefined);});
has('清冊自訂名稱同步後',v=>assert.deepEqual(v[c('88')].slice(0,2),['機房門口','custom']));
// 接在同一客戶清冊與案場的最大號之後（其他工作內容的編號也算），避免之後同步時對應到別台設備。
const last=out.find(x=>x.step==='匯入前流水號').value,next=[1,2].map(n=>'CAM'+String(last+n).padStart(2,'0'));
eq('案場匯入後',[[next[0],`采菊樓2F-${next[0]}`,'auto'],[next[1],'匯入自訂','custom']]);
eq('新編號避開案場既有編號',{number:last+2,width:2,source:'site'});
has('縮寫表數量',([n,manage])=>{assert(n>=38);assert.equal(manage,true);});
has('新增設備類型',v=>assert.equal(v.code_prefix,'QRS-'));has('修改設備類型',v=>{assert.equal(v.code_prefix,'QRT');assert.equal(v.is_active,false);assert.equal(v.row_version,2);});
match('設備類型重複',/已存在/);match('縮寫不可數字結尾',/不可用數字結尾/);match('縮寫不可中文',/以英文字母開頭/);match('版本不符',/已被其他使用者更新/);
if(viewer)match('沒有權限不可維護縮寫',/沒有維護設備類型縮寫的權限/);if(picked.worker)match('限定工作內容的角色不可維護縮寫',/沒有維護設備類型縮寫的權限/);
eq('只有 service_role 可執行',0);eq('新資料表不開放一般角色',0);
assert.equal(out.length,results.length,'每一步都要有結果');
console.log(`設備自動編號、暫時名稱與設置區域停用：${results.length} 步驗證通過（${applied?'已套用，只驗證行為':'含套用與還原'}，${container}/${database}，已回復）`);
