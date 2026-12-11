// 昇位圖「交換器連接」與「線路編號依施工規劃清冊」的資料庫驗證（不需 migration，沿用 save_construction_cable_links_v1）：
// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 RISER_DB_CONTAINER／RISER_DB_NAME 指定預演容器）以有線路與交換器的案場資料：
// 1. 以前端相同的函式（riserLinkPayload、riserCustomCableNo）組出「交換器 A 上聯到交換器 B」的新線路（連接埠、光纖、芯數、長度），
//    並修改一條依清冊編號的既有線路，同一次呼叫 save_construction_cable_links_v1。
// 2. 驗證寫入的欄位：新線路的端點與連接埠方向正確、依清冊編號的線路編號存空白；重新讀取後依清冊顯示 A 的設備編號，系統拓樸 B 在 A 的上一層。
// 3. 結束一律 ROLLBACK，線路資料與驗證前相同。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const plain=value=>JSON.parse(JSON.stringify(value));

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.RISER_DB_CONTAINER||'guc-test-supabase-db',database=process.env.RISER_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>{const run=spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:100e6});
  if(run.status!==0)throw Error(run.stderr||'psql failed');return run.stdout.trim().split('\n').filter(Boolean);};
const fingerprint=project=>psql(`select count(*)||':'||md5(coalesce(string_agg(to_jsonb(l)::text,'|' order by l.id),'')) from public.construction_cable_links l where l.project_id='${project}';\n`)[0];

const [picked]=psql(`select jsonb_build_object('admin',(select id from public.app_users where role='admin' and is_active order by created_at,id limit 1),
  'project',coalesce(nullif('${(process.env.RISER_PROJECT_ID||'').replace(/[^0-9a-f-]/gi,'')}',''),(select project_id::text from public.construction_cable_links where deleted_at is null group by project_id order by count(*) desc,project_id limit 1)));\n`);
const {admin,project}=JSON.parse(picked);
assert(admin&&project,'Needs an active admin and a project with cable links');
const snapshotSql=`select jsonb_build_object('plans',(select coalesce(jsonb_agg(p),'[]') from jsonb_array_elements(public.construction_scope_v1('${admin}'::uuid,'${project}'::uuid)->'construction_plans') p where p->>'project_id'='${project}'),
  'riser',public.construction_riser_v1('${admin}'::uuid,'${project}'::uuid),'history',public.construction_equipment_code_changes_v1('${admin}'::uuid,'${project}'::uuid));\n`;
const {plans,riser,history}=JSON.parse(psql(snapshotSql)[0]);
assert(riser.can_manage,'Admin can manage the project line list');

const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,state:{},canModule:()=>true});
for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(readFileSync(new URL(file,import.meta.url),'utf8'),c);
const devices=c.riserDevices(plans),links=c.riserEffectiveLinks(riser.links,plans,devices,history);

// 1. 兩台沒有直接線路的交換器：A 上聯到 B（與圖面「本機上聯到（上游）」相同：起點 A、終點 B）。
const switches=[...devices.values()].filter(d=>c.riserNodeRole(d.type)==='switch').sort((a,b)=>c.naturalCompare(a.code,b.code));
const linked=(a,b)=>links.some(l=>l.from_equipment_id===a.id&&l.to_equipment_id===b.id||l.from_equipment_id===b.id&&l.to_equipment_id===a.id);
const pair=switches.flatMap(a=>switches.filter(b=>b.id!==a.id&&!linked(a,b)&&!links.some(l=>l.from_equipment_id===a.id)).map(b=>[a,b]))[0];
assert(pair,'Needs two switches without a line between them');
const [A,B]=pair;
const uplink=c.riserLinkPayload({from_equipment_id:A.id,to_equipment_id:B.id,status:'pending'},{from_equipment_id:A.id,to_equipment_id:B.id,from_port:'SFP1',to_port:'G24',cable_type:'光纖',cable_spec:'單模',
  fiber_cores:'12',quantity:'1',system:'網路系統',cable_no:c.riserCustomCableNo('',A,history),estimated_length:'85.5'},plans,devices);
assert.equal(uplink.cable_no,'');assert.equal(uplink.id,undefined);
// 依清冊編號的既有線路（若有）：修改所屬系統，編號存空白。
const roster=links.find(l=>l.cable_no_source==='roster'&&devices.has(l.from_equipment_id)&&devices.has(l.to_equipment_id));
const edited=roster?c.riserLinkPayload(roster,{system:roster.system||'網路系統'},plans,devices):null;
if(edited)assert.equal(edited.cable_no,'');
const payload=JSON.stringify({links:[uplink,...(edited?[edited]:[])],delete:[]});
assert(!payload.includes('$riser_switch$'));

const before=fingerprint(project);
const out=psql(`begin;
set local lock_timeout='5s';
select public.save_construction_cable_links_v1('${admin}'::uuid,'${project}'::uuid,$riser_switch$${payload}$riser_switch$::jsonb)-'links';
select jsonb_build_object('rows',count(*),'from_port',max(from_port),'to_port',max(to_port),'type',max(cable_type),'spec',max(cable_spec),'cores',max(fiber_cores),'length',max(estimated_length),'system',max(system),'no',max(cable_no))
  from public.construction_cable_links where project_id='${project}' and from_equipment_id='${A.id}' and to_equipment_id='${B.id}' and deleted_at is null;
select jsonb_build_object('cable_no',${edited?`(select cable_no from public.construction_cable_links where id='${roster.id}')`:'null'},'stored_before',${edited?`'${String(roster.stored_cable_no??'').replace(/'/g,"''")}'`:'null'});
${snapshotSql}rollback;
`).map(line=>line.startsWith('{')?JSON.parse(line):line);
const [result,created,editedRow,after]=out;
assert.deepEqual(result,{saved:edited?2:1,deleted:0});
assert.deepEqual(created,{rows:1,from_port:'SFP1',to_port:'G24',type:'光纖',spec:'單模',cores:12,length:85.5,system:'網路系統',no:null});
if(edited)assert.equal(editedRow.cable_no,null);

// 2. 重新讀取（交易內）：新線路依清冊顯示 A 的設備編號；系統拓樸 B 在 A 的上一層；修改過的線路編號不變。
const devicesAfter=c.riserDevices(after.plans),linksAfter=c.riserEffectiveLinks(after.riser.links,after.plans,devicesAfter,after.history);
const fresh=linksAfter.find(l=>l.from_equipment_id===A.id&&l.to_equipment_id===B.id);
assert.deepEqual(plain([fresh.cable_no,fresh.cable_no_source]),[A.code,'roster']);
if(edited)assert.equal(linksAfter.find(l=>l.id===roster.id).cable_no,roster.cable_no);
const topology=c.riserTopology(devicesAfter,linksAfter),boxA=topology.boxes.get(A.id),boxB=topology.boxes.get(B.id);
assert(boxA&&boxB&&boxB.y<boxA.y,'Upstream switch is drawn one layer above');
assert.ok(topology.edges.some(e=>e.kind==='trunk'&&e.links[0].id===fresh.id&&e.ports.some(p=>p.text==='SFP1')&&e.ports.some(p=>p.text==='G24')),'Topology shows both ports');
assert.equal(after.riser.links.length,riser.links.length+1);
assert.equal(fingerprint(project),before,'Rolled back: line list unchanged');
console.log(`switch uplink ${A.code} → ${B.code} saved with ports SFP1/G24, numbered ${fresh.cable_no} from the roster${edited?`; ${roster.cable_no} kept its roster number (stored ${roster.stored_cable_no??'null'} → null)`:''}; rolled back, line list unchanged (${before.split(':')[0]} rows).`);
console.log('riser switch links database verification passed.');
