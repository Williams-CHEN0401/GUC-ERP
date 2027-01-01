// 施工規劃清冊同步到案場承攬系統：網路線號與機櫃（只補空白）的資料庫驗證。
// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 RISER_DB_CONTAINER／RISER_DB_NAME 指定預演容器；拒絕正式資料庫容器）的同一個交易內：
// 1. 套用 20261213100000_roster_site_sync_cable_cabinet.sql（取代 sync_construction_roster_site_v1；已套用時同內容重建）。
//    已套用 20270102090000（自動編號與名稱來源）的資料庫使用目前的同步函式，不換回舊版，確認網路線號與機櫃的規則不變。
// 2. 在案場的施工規劃清冊加入驗證用設備（隨機編號）：交換器 3 台、攝影機 6 台、網路機櫃 1 台；設備規格（機櫃容量、交換器 A 安裝於機櫃）；
//    線路：攝影機 1～4 接 A（舊資料的線號＝設備編號、過去編號的線號、自訂線號）、B／C 上聯到 A、C 另上聯到 B、攝影機 5 接 B（自訂線號）、攝影機 6 直接接機櫃；
//    案場承攬系統已有攝影機 1（已填網路線號）與攝影機 2（已填機櫃）。
// 3. 預覽：全案每台設備的網路線號與昇位圖前端（riserCableNumbers）算出的線路編號相同；驗證設備的網路線號與機櫃依規則帶入；已填欄位不列入補空白。
// 4. 寫入後讀回案場設備：新增的設備寫入網路線號與機櫃，已填的值不被覆寫；再次預覽全部為「已同步」。
// 5. 結束一律 ROLLBACK，清冊、線路、設備規格、案場設備、編號異動與同步函式都與驗證前相同。
import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.RISER_DB_CONTAINER||'guc-test-supabase-db',database=process.env.RISER_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>{const run=spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:100e6});
  if(run.status!==0)throw Error(run.stderr||'psql failed');return run.stdout.trim().split('\n').filter(Boolean);};
const lit=v=>`'${String(v).replaceAll("'","''")}'`;
const migration=readFileSync(new URL('../supabase/migrations/20261213100000_roster_site_sync_cable_cabinet.sql',import.meta.url),'utf8')
  .replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'').replace(/^notify .*$/m,'');

// 案場：指定的工作內容，或客戶有監控承攬項目、可管理清冊的工作內容中線路最多者。
const [picked]=psql(`with a as (select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  candidates as (select p.id,p.customer_id,(select count(*) from public.construction_cable_links l where l.project_id=p.id and l.deleted_at is null) links
    from public.projects p join public.customer_contract_services c on c.customer_id=p.customer_id and c.is_active
    join public.contract_service_types t on t.id=c.service_type_id and t.code='surveillance' and t.is_active
    where p.deleted_at is null and exists(select from public.construction_plans cp where cp.project_id=p.id and cp.deleted_at is null))
  select jsonb_build_object('admin',(select id from a),'project',coalesce(nullif(${lit((process.env.RISER_PROJECT_ID||'').replace(/[^0-9a-f-]/gi,''))},''),(select id::text from candidates order by links desc,id limit 1)),
    'surveillance',(select id from public.contract_service_types where code='surveillance'));\n`);
const {admin,project,surveillance}=JSON.parse(picked);
assert(admin&&project&&surveillance,'Needs an active admin and a project whose customer has a surveillance contract');
const snapshotSql=`select jsonb_build_object('plans',(select coalesce(jsonb_agg(p),'[]') from jsonb_array_elements(public.construction_scope_v1('${admin}'::uuid,'${project}'::uuid)->'construction_plans') p where p->>'project_id'='${project}'),
  'riser',public.construction_riser_v1('${admin}'::uuid,'${project}'::uuid),'history',public.construction_equipment_code_changes_v1('${admin}'::uuid,'${project}'::uuid));\n`;
const {plans}=JSON.parse(psql(snapshotSql)[0]);
const plan=plans.filter(p=>p.can_manage!==false).sort((a,b)=>(b.drawing_points||[]).length-(a.drawing_points||[]).length||String(a.id).localeCompare(String(b.id)))[0];
assert(plan,'Needs a construction plan the admin can manage');

const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,state:{},canModule:()=>true});
for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(readFileSync(new URL(file,import.meta.url),'utf8'),c);

// 驗證用設備（隨機編號，不與既有設備或案場設備重複）。
const current=psql("select to_regclass('public.construction_equipment_types') is not null;")[0]==='t';
const tag=randomUUID().slice(0,6).toUpperCase(),point=(code,type,name)=>({id:randomUUID(),code:`${code}-${tag}`,name,type,building:'清冊同步驗證',floor:'1F'});
const [A,B,C]=['VSW1','VSW2','VSW3'].map(code=>point(code,'PoE 交換器','驗證交換器'));
const cams=[1,2,3,4,5,6].map(n=>point('VCAM'+n,'監視攝影機','驗證攝影機'));
const rack=point('VRK','網路機櫃','驗證機櫃'),added=[A,B,C,rack,...cams],[cam1,cam2,cam3,cam4,cam5,cam6]=cams;
plan.drawing_points=[...(plan.drawing_points||[]),...added];const devices=c.riserDevices(plans);
const link=(from,to,values={})=>c.riserLinkPayload({from_equipment_id:from.id,to_equipment_id:to.id,status:'pending'},
  {from_equipment_id:from.id,to_equipment_id:to.id,cable_type:'網路線',cable_spec:'CAT.6',quantity:'1',system:'網路系統',cable_no:'',...values},plans,devices);
// 舊資料：線號存成設備編號（cam1）或過去的編號（cam3）時依清冊編號；cam4、cam5 為自訂線號。
const oldCode=`${cam3.code}-OLD`,custom4=`${cam4.code}-A`,custom5=`F-${tag}`;
const newLinks=[link(cam1,A,{cable_no:cam1.code}),link(cam2,A),link(cam3,A,{cable_no:oldCode}),link(cam4,A,{cable_no:custom4}),
  link(B,A,{from_port:'SFP1'}),link(C,A),link(C,B),link(cam5,B,{cable_no:custom5}),link(cam6,rack)];
const payload=JSON.stringify({links:newLinks,delete:[]});
assert(!payload.includes('$verify$'));

const codes=added.map(d=>d.code);
const mapping=JSON.stringify(Object.fromEntries([...new Set(added.map(d=>d.type))].map(t=>[t,surveillance])));
const sync=(dry,withCodes=true)=>`public.sync_construction_roster_site_v1('${admin}'::uuid,'${project}'::uuid,jsonb_build_object('dry_run',${dry},'mapping',${lit(mapping)}::jsonb${withCodes?`,'codes',${lit(JSON.stringify(codes))}::jsonb`:''}))`;
const siteSql=`(select s.id from public.sites s where s.customer_id=(select customer_id from public.projects where id='${project}') and s.contract_service_type_id='${surveillance}' limit 1)`;
const fingerprintSql=`select md5(concat_ws('|',
  (select string_agg(to_jsonb(d)::text,',' order by d.id) from public.site_devices d join public.sites s on s.id=d.site_id where s.customer_id=(select customer_id from public.projects where id='${project}')),
  (select count(*)::text from public.sites s where s.customer_id=(select customer_id from public.projects where id='${project}')),
  (select string_agg(to_jsonb(l)::text,',' order by l.id) from public.construction_cable_links l where l.project_id='${project}'),
  (select string_agg(to_jsonb(s)::text,',' order by s.equipment_id) from public.construction_equipment_specs s where s.project_id='${project}'),
  (select string_agg(to_jsonb(p)::text,',' order by p.id) from public.construction_plans p where p.project_id='${project}'),
  (select count(*)::text from public.construction_equipment_code_changes where project_id='${project}'),
  md5(pg_get_functiondef('public.sync_construction_roster_site_v1(uuid,uuid,jsonb)'::regprocedure))));\n`;
const before=psql(fingerprintSql)[0];

const out=psql(`begin;
set local lock_timeout='5s';
${current?'':migration}
select public.save_construction_roster_v1('${admin}'::uuid,'${plan.id}'::uuid,jsonb_build_object(
  'points',(select drawing_points from public.construction_plans where id='${plan.id}')||${lit(JSON.stringify(added))}::jsonb,
  'versions',jsonb_build_object('${plan.id}',(select row_version from public.construction_plans where id='${plan.id}')))) is not null;
select public.save_construction_equipment_specs_v1('${admin}'::uuid,'${project}'::uuid,jsonb_build_object('specs',jsonb_build_array(
  jsonb_build_object('equipment_id','${rack.id}','rack_units','42'),jsonb_build_object('equipment_id','${A.id}','rack_equipment_id','${rack.id}')))) is not null;
select public.save_construction_cable_links_v1('${admin}'::uuid,'${project}'::uuid,$verify$${payload}$verify$::jsonb)-'links';
insert into public.construction_equipment_code_changes(project_id,equipment_id,old_code,new_code,actor_user_id,site_sync_status)
  values('${project}','${cam3.id}',${lit(oldCode)},${lit(cam3.code)},'${admin}','not_synced');
select 1 from (select public.ensure_customer_contract_site_v1((select customer_id from public.projects where id='${project}'),'${surveillance}','verify')) site;
insert into public.site_devices(site_id,device_no,device_name,device_type,network_cable_no,status,source,updated_by)
  values(${siteSql},${lit(cam1.code)},'案場已建檔','camera','X-99','installed','site_data','verify');
insert into public.site_devices(site_id,device_no,device_name,device_type,cabinet,status,source,updated_by)
  values(${siteSql},${lit(cam2.code)},'案場已建檔','camera','OLD-RACK','installed','site_data','verify');
select ${sync(true)};
select ${sync(true,false)};
select ${sync(false)}-'rows'-'services';
select coalesce(jsonb_object_agg(d.device_no,jsonb_build_object('cable',d.network_cable_no,'cabinet',d.cabinet,'status',d.status,'linked',d.construction_equipment_id is not null)),'{}')
  from public.site_devices d where d.site_id=${siteSql} and d.deleted_at is null and d.device_no=any(array(select jsonb_array_elements_text(${lit(JSON.stringify(codes))}::jsonb)));
select ${sync(true)}->'summary';
${snapshotSql}rollback;
`).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
const [savedLinks,dry,dryAll,written,siteRows,again,after]=out;
assert.deepEqual(savedLinks,{saved:newLinks.length,deleted:0});
const row=(result,d)=>result.rows.find(r=>r.equipment_id===d.id);

// 3. 網路線號：全案每台設備都與昇位圖前端的線路編號相同。
const afterDevices=c.riserDevices(after.plans),numbers=c.riserCableNumbers(after.riser.links,afterDevices,after.history);
let compared=0,withCable=0;
for(const r of dryAll.rows.filter(r=>r.equipment_id)){
  const own=after.riser.links.filter(l=>l.from_equipment_id===r.equipment_id).map(l=>numbers.get(l));
  const suffix=n=>Number(String(n.no).match(/-(\d+)$/)?.[1]||0);
  const expected=[...own.filter(n=>n.source==='roster').sort((a,b)=>suffix(a)-suffix(b)),...own.filter(n=>n.source!=='roster').sort((a,b)=>a.no.toLowerCase()<b.no.toLowerCase()?-1:1)].map(n=>n.no).join('、')||null;
  assert.equal(r.network_cable_no,expected,`cable number of ${r.code}`);compared++;if(expected)withCable++;
}
const expect={
  [A.code]:{cable:null,cabinet:rack.code},[B.code]:{cable:B.code,cabinet:null},[C.code]:{cable:`${C.code}-1、${C.code}-2`,cabinet:null},[rack.code]:{cable:null,cabinet:null},
  [cam1.code]:{cable:cam1.code,cabinet:rack.code},[cam2.code]:{cable:cam2.code,cabinet:rack.code},[cam3.code]:{cable:cam3.code,cabinet:rack.code},
  [cam4.code]:{cable:custom4,cabinet:rack.code},[cam5.code]:{cable:custom5,cabinet:null},[cam6.code]:{cable:cam6.code,cabinet:rack.code}};
for(const [code,value] of Object.entries(expect)){
  const r=dry.rows.find(x=>x.code===code);assert(r,`row ${code}`);
  assert.deepEqual({cable:r.network_cable_no,cabinet:r.cabinet},value,`preview ${code}`);
}
// 已填的欄位不補：cam1 已有網路線號（只補機櫃），cam2 已有機櫃（只補網路線號）；其他設備新增。
const cam1Row=row(dry,cam1),cam2Row=row(dry,cam2);
assert.equal(cam1Row.action,'fill');assert(cam1Row.fields.includes('cabinet')&&!cam1Row.fields.includes('network_cable_no'),JSON.stringify(cam1Row.fields));
assert.equal(cam2Row.action,'fill');assert(cam2Row.fields.includes('network_cable_no')&&!cam2Row.fields.includes('cabinet'),JSON.stringify(cam2Row.fields));
assert.deepEqual(dry.summary,{insert:codes.length-2,fill:2,unchanged:0,skipped:0,total:codes.length});

// 4. 寫入後讀回：新增的設備帶入網路線號與機櫃；案場已填的值保留。
assert.deepEqual(written.summary,dry.summary);assert.equal(written.committed,true);
for(const [code,value] of Object.entries(expect)){
  const saved=siteRows[code];assert(saved,`site device ${code}`);
  const keep=code===cam1.code?{cable:'X-99',cabinet:value.cabinet}:code===cam2.code?{cable:value.cable,cabinet:'OLD-RACK'}:value;
  assert.deepEqual({cable:saved.cable,cabinet:saved.cabinet},keep,`saved ${code}`);assert(saved.linked,`linked ${code}`);
}
assert.deepEqual(again,{insert:0,fill:0,unchanged:codes.length,skipped:0,total:codes.length});

// 5. ROLLBACK 後資料與函式都不變。
const finalPrint=psql(fingerprintSql)[0];
assert.equal(finalPrint,before,'Database changed after rollback');
// 選用：輸出整案的預覽結果（同一份準備資料），供畫面驗證使用。
if(process.env.SYNC_PREVIEW_OUT)writeFileSync(process.env.SYNC_PREVIEW_OUT,JSON.stringify({result:dryAll,expect,mapping:JSON.parse(mapping),rack:rack.code}));
const short=code=>code.replaceAll(`-${tag}`,'');
console.log(JSON.stringify({project,plan:plan.id,tag,devices:codes.length,comparedWithRiser:compared,withCableNumber:withCable,preview:dry.summary,
  samples:Object.fromEntries(Object.entries(expect).map(([code,value])=>[short(code),{cable:value.cable&&short(value.cable),cabinet:value.cabinet&&short(value.cabinet),action:dry.rows.find(x=>x.code===code).action}])),
  kept:{[short(cam1.code)]:siteRows[cam1.code],[short(cam2.code)]:siteRows[cam2.code]},rerun:again,rolledBack:finalPrint===before},null,1));
console.log('roster site sync cable/cabinet database verification passed (migration applied in transaction, rolled back).');
