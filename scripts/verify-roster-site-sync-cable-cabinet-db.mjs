// 施工規劃清冊同步到案場承攬系統：網路線號與機櫃（只補空白）的資料庫驗證。
// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 RISER_DB_CONTAINER／RISER_DB_NAME 指定預演容器）的同一個交易內：
// 1. 套用 20261213100000_roster_site_sync_cable_cabinet.sql（取代 sync_construction_roster_site_v1）。
// 2. 準備資料：清冊加一台驗證用機櫃、設備規格（機櫃容量、交換器 A 安裝於機櫃）、線路（交換器上聯、一台交換器兩條上聯、自訂線號、
//    攝影機直接接機櫃、過去編號的線號），案場承攬系統已有兩台設備（一台已填網路線號、一台已填機櫃）。
// 3. 預覽：每台設備的網路線號與昇位圖前端（riserCableNumbers）算出的線路編號相同；機櫃依規則帶入；已填欄位不列入補空白。
// 4. 寫入後讀回案場設備：新增的設備寫入網路線號與機櫃，已填的值不被覆寫；再次預覽為「已同步」。
// 5. 結束一律 ROLLBACK，清冊、線路、設備規格、案場設備與同步函式都與驗證前相同。
import {readFileSync} from 'node:fs';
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

const [picked]=psql(`select jsonb_build_object('admin',(select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'project',coalesce(nullif(${lit((process.env.RISER_PROJECT_ID||'').replace(/[^0-9a-f-]/gi,''))},''),(select project_id::text from public.construction_cable_links where deleted_at is null group by project_id order by count(*) desc,project_id limit 1)));\n`);
const {admin,project}=JSON.parse(picked);
assert(admin&&project,'Needs an active admin and a project with cable links');
const snapshotSql=`select jsonb_build_object('plans',(select coalesce(jsonb_agg(p),'[]') from jsonb_array_elements(public.construction_scope_v1('${admin}'::uuid,'${project}'::uuid)->'construction_plans') p where p->>'project_id'='${project}'),
  'riser',public.construction_riser_v1('${admin}'::uuid,'${project}'::uuid),'history',public.construction_equipment_code_changes_v1('${admin}'::uuid,'${project}'::uuid));\n`;
const {plans,riser}=JSON.parse(psql(snapshotSql)[0]);
const [contextJson]=psql(`select jsonb_build_object('surveillance',(select id from public.contract_service_types where code='surveillance'),
  'site',(select s.id from public.sites s join public.contract_service_types t on t.id=s.contract_service_type_id where t.code='surveillance' and s.customer_id=(select customer_id from public.projects where id='${project}') limit 1));\n`);
const {surveillance,site}=JSON.parse(contextJson);
assert(surveillance&&site,'Needs a surveillance site for the project customer');

const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,state:{},canModule:()=>true});
for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(readFileSync(new URL(file,import.meta.url),'utf8'),c);

// 選設備：交換器 A（已有攝影機接入）、B、C；已接到 A 的攝影機 4 台；沒有線路的攝影機 2 台。
let devices=c.riserDevices(plans);
const fromIds=new Set(riser.links.map(l=>l.from_equipment_id)),order=(a,b)=>c.naturalCompare(a.code,b.code);
const switches=[...devices.values()].filter(d=>c.riserNodeRole(d.type)==='switch'&&!fromIds.has(d.id)).sort(order);
const incoming=id=>riser.links.filter(l=>l.to_equipment_id===id&&devices.get(l.from_equipment_id)&&!c.isWiringNodeType(devices.get(l.from_equipment_id).type));
const A=switches.find(s=>incoming(s.id).length>=4);assert(A,'Needs a switch with at least four end devices');
const [B,C]=switches.filter(s=>s.id!==A.id);assert(B&&C,'Needs two more switches without uplinks');
const linkedCams=incoming(A.id).map(l=>({link:l,device:devices.get(l.from_equipment_id)})).sort((a,b)=>order(a.device,b.device)).slice(0,4);
const freeCams=[...devices.values()].filter(d=>!c.isWiringNodeType(d.type)&&!fromIds.has(d.id)&&!riser.links.some(l=>l.to_equipment_id===d.id)&&/攝影/.test(d.type||'')).sort(order).slice(0,2);
assert.equal(freeCams.length,2,'Needs two cameras without lines');
const [cam1,cam2,cam3,cam4]=linkedCams,[free1,free2]=freeCams;
const plan=plans.find(p=>(p.drawing_points||[]).some(e=>e.id===A.id));
const rack={id:randomUUID(),code:'RKV-'+randomUUID().slice(0,6).toUpperCase(),name:'驗證用網路機櫃',type:'網路機櫃',location:'驗證機房',building:'驗證',floor:'1F'};
plan.drawing_points.push(rack);devices=c.riserDevices(plans);
const link=(from,to,values={})=>c.riserLinkPayload({from_equipment_id:from.id,to_equipment_id:to.id,status:'pending'},
  {from_equipment_id:from.id,to_equipment_id:to.id,cable_type:'網路線',cable_spec:'CAT.6',quantity:'1',system:'網路系統',cable_no:'',...values},plans,devices);
const customNo='F-'+randomUUID().slice(0,6).toUpperCase(),oldCode=`${cam3.device.code}-OLD`;
const newLinks=[link(B,A,{from_port:'SFP1'}),link(C,A),link(C,B),link(free1,B,{cable_no:customNo}),link(free2,{id:rack.id})];
const payload=JSON.stringify({links:newLinks,delete:[]});
assert(!payload.includes('$verify$'));

const codes=[A,B,C,rack,free1,free2,...linkedCams.map(x=>x.device)].map(d=>d.code);
const mapping=JSON.stringify(Object.fromEntries([...new Set([A,B,C,rack,free1,free2,cam1.device].map(d=>d.type))].map(t=>[t,surveillance])));
const sync=(dry,withCodes=true)=>`public.sync_construction_roster_site_v1('${admin}'::uuid,'${project}'::uuid,jsonb_build_object('dry_run',${dry},'mapping',${lit(mapping)}::jsonb${withCodes?`,'codes',${lit(JSON.stringify(codes))}::jsonb`:''}))`;
const fingerprintSql=`select md5(concat_ws('|',
  (select string_agg(to_jsonb(d)::text,',' order by d.id) from public.site_devices d where d.site_id='${site}'),
  (select string_agg(to_jsonb(l)::text,',' order by l.id) from public.construction_cable_links l where l.project_id='${project}'),
  (select string_agg(to_jsonb(s)::text,',' order by s.equipment_id) from public.construction_equipment_specs s where s.project_id='${project}'),
  (select string_agg(to_jsonb(p)::text,',' order by p.id) from public.construction_plans p where p.project_id='${project}'),
  (select count(*)::text from public.construction_equipment_code_changes where project_id='${project}'),
  md5(pg_get_functiondef('public.sync_construction_roster_site_v1(uuid,uuid,jsonb)'::regprocedure))));\n`;
const before=psql(fingerprintSql)[0];

const out=psql(`begin;
set local lock_timeout='5s';
${migration}
select public.save_construction_roster_v1('${admin}'::uuid,'${plan.id}'::uuid,jsonb_build_object(
  'points',(select drawing_points from public.construction_plans where id='${plan.id}')||${lit(JSON.stringify([rack]))}::jsonb,
  'versions',jsonb_build_object('${plan.id}',(select row_version from public.construction_plans where id='${plan.id}')))) is not null;
select public.save_construction_equipment_specs_v1('${admin}'::uuid,'${project}'::uuid,jsonb_build_object('specs',jsonb_build_array(
  jsonb_build_object('equipment_id','${rack.id}','rack_units','42'),
  jsonb_build_object('equipment_id','${A.id}','rack_equipment_id','${rack.id}','row_version',(select row_version from public.construction_equipment_specs where project_id='${project}' and equipment_id='${A.id}'))))) is not null;
select public.save_construction_cable_links_v1('${admin}'::uuid,'${project}'::uuid,$verify$${payload}$verify$::jsonb)-'links';
insert into public.construction_equipment_code_changes(project_id,equipment_id,old_code,new_code,actor_user_id,site_sync_status)
  values('${project}','${cam3.device.id}',${lit(oldCode)},${lit(cam3.device.code)},'${admin}','not_synced');
update public.construction_cable_links set cable_no=${lit(oldCode)} where id='${cam3.link.id}';
update public.construction_cable_links set cable_no=${lit(cam4.device.code+'-A')} where id='${cam4.link.id}';
insert into public.site_devices(site_id,device_no,device_name,device_type,network_cable_no,status,source,updated_by)
  values('${site}',${lit(cam1.device.code)},'案場已建檔','camera','X-99','installed','site_data','verify');
insert into public.site_devices(site_id,device_no,device_name,device_type,cabinet,status,source,updated_by)
  values('${site}',${lit(cam2.device.code)},'案場已建檔','camera','OLD-RACK','installed','site_data','verify');
select ${sync(true)};
select ${sync(true,false)};
select ${sync(false)}-'rows'-'services';
select coalesce(jsonb_object_agg(d.device_no,jsonb_build_object('cable',d.network_cable_no,'cabinet',d.cabinet,'status',d.status,'linked',d.construction_equipment_id is not null)),'{}')
  from public.site_devices d where d.site_id='${site}' and d.deleted_at is null and lower(d.device_no)=any(array(select lower(x) from jsonb_array_elements_text(${lit(JSON.stringify(codes))}::jsonb) x));
select ${sync(true)}->'summary';
${snapshotSql}rollback;
`).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
const [savedLinks,dry,dryAll,written,siteRows,again,after]=out;
assert.deepEqual(savedLinks,{saved:newLinks.length,deleted:0});
const row=(result,d)=>result.rows.find(r=>r.equipment_id===d.id);

// 3. 網路線號：與昇位圖前端的線路編號相同（全部設備）。
const history=after.history,afterDevices=c.riserDevices(after.plans),numbers=c.riserCableNumbers(after.riser.links,afterDevices,history);
let compared=0;
for(const r of dryAll.rows.filter(r=>r.equipment_id)){
  const own=after.riser.links.filter(l=>l.from_equipment_id===r.equipment_id).map(l=>numbers.get(l));
  const suffix=n=>Number(String(n.no).match(/-(\d+)$/)?.[1]||0);
  const expected=[...own.filter(n=>n.source==='roster').sort((a,b)=>suffix(a)-suffix(b)),...own.filter(n=>n.source!=='roster').sort((a,b)=>a.no.toLowerCase()<b.no.toLowerCase()?-1:1)].map(n=>n.no).join('、')||null;
  assert.equal(r.network_cable_no,expected,`cable number of ${r.code}`);compared++;
}
const expect={
  [A.code]:{cable:null,cabinet:rack.code},[B.code]:{cable:B.code,cabinet:null},[C.code]:{cable:`${C.code}-1、${C.code}-2`,cabinet:null},[rack.code]:{cable:null,cabinet:null},
  [free1.code]:{cable:customNo,cabinet:null},[free2.code]:{cable:free2.code,cabinet:rack.code},
  [cam1.device.code]:{cable:cam1.device.code,cabinet:rack.code},[cam2.device.code]:{cable:cam2.device.code,cabinet:rack.code},
  [cam3.device.code]:{cable:cam3.device.code,cabinet:rack.code},[cam4.device.code]:{cable:`${cam4.device.code}-A`,cabinet:rack.code}};
for(const [code,value] of Object.entries(expect)){
  const r=dry.rows.find(x=>x.code===code);assert(r,`row ${code}`);
  assert.deepEqual({cable:r.network_cable_no,cabinet:r.cabinet},value,`preview ${code}`);
}
// 已填的欄位不補：cam1 已有網路線號（只補機櫃），cam2 已有機櫃（只補網路線號）；其他設備新增。
const cam1Row=row(dry,cam1.device),cam2Row=row(dry,cam2.device);
assert.equal(cam1Row.action,'fill');assert(cam1Row.fields.includes('cabinet')&&!cam1Row.fields.includes('network_cable_no'),JSON.stringify(cam1Row.fields));
assert.equal(cam2Row.action,'fill');assert(cam2Row.fields.includes('network_cable_no')&&!cam2Row.fields.includes('cabinet'),JSON.stringify(cam2Row.fields));
assert.deepEqual(dry.summary,{insert:codes.length-2,fill:2,unchanged:0,skipped:0,total:codes.length});

// 4. 寫入後讀回：新增的設備帶入網路線號與機櫃；案場已填的值保留。
assert.deepEqual(written.summary,dry.summary);assert.equal(written.committed,true);
for(const [code,value] of Object.entries(expect)){
  const saved=siteRows[code];assert(saved,`site device ${code}`);
  const keep=code===cam1.device.code?{cable:'X-99',cabinet:value.cabinet}:code===cam2.device.code?{cable:value.cable,cabinet:'OLD-RACK'}:value;
  assert.deepEqual({cable:saved.cable,cabinet:saved.cabinet},keep,`saved ${code}`);assert(saved.linked,`linked ${code}`);
}
assert.deepEqual(again,{insert:0,fill:0,unchanged:codes.length,skipped:0,total:codes.length});

// 5. ROLLBACK 後資料與函式都不變。
const finalPrint=psql(fingerprintSql)[0];
assert.equal(finalPrint,before,'Database changed after rollback');
// 選用：輸出整案的預覽結果（同一份準備資料），供畫面驗證使用。
if(process.env.SYNC_PREVIEW_OUT)(await import('node:fs')).writeFileSync(process.env.SYNC_PREVIEW_OUT,JSON.stringify({result:dryAll,expect,mapping:JSON.parse(mapping),rack:rack.code}));
console.log(JSON.stringify({project,switches:[A.code,B.code,C.code],rack:rack.code,devices:codes.length,comparedWithRiser:compared,preview:dry.summary,
  samples:Object.fromEntries([A,C,free1,free2,cam1.device,cam3.device,cam4.device].map(d=>[d.code,{cable:row(dry,d).network_cable_no,cabinet:row(dry,d).cabinet,action:row(dry,d).action,fields:row(dry,d).fields}])),
  saved:Object.fromEntries([cam1.device.code,cam2.device.code,C.code].map(code=>[code,siteRows[code]])),rerun:again,rolledBack:finalPrint===before},null,1));
