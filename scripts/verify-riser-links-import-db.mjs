// 線路清冊 Excel 匯入的資料庫驗證（不需 migration，沿用 save_construction_cable_links_v1）：
// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 RISER_DB_CONTAINER／RISER_DB_NAME 指定預演容器）以有線路的案場資料：
// 1. 以前端相同的函式匯出線路清冊再匯入，所有列都是「不變」（匯出後直接匯入不會產生變更）。
// 2. 修改一條線路的規格與備註、替一條依施工規劃清冊編號的線路改填自訂編號、新增一條線路，匯入預覽的動作正確；
//    以預覽產生的內容呼叫 save_construction_cable_links_v1（與確認匯入送出的內容相同），寫入結果正確（依清冊的編號存空白），結束一律 ROLLBACK。
// 3. 結束後線路資料與驗證前相同。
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
const [snapshot]=psql(`select jsonb_build_object('plans',(select coalesce(jsonb_agg(p),'[]') from jsonb_array_elements(public.construction_scope_v1('${admin}'::uuid,'${project}'::uuid)->'construction_plans') p where p->>'project_id'='${project}'),
  'riser',public.construction_riser_v1('${admin}'::uuid,'${project}'::uuid),'history',public.construction_equipment_code_changes_v1('${admin}'::uuid,'${project}'::uuid));\n`);
const {plans,riser,history}=JSON.parse(snapshot);
assert(riser.can_manage,'Admin can manage the project line list');assert(riser.links.length>0,'Project has cable links');

const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,state:{},canModule:()=>true});
for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(readFileSync(new URL(file,import.meta.url),'utf8'),c);
const columns=vm.runInContext('RISER_LINK_COLUMNS',c).map(([,label])=>label),at=label=>columns.indexOf(label);
const devices=c.riserDevices(plans),links=c.riserEffectiveLinks(riser.links,plans,devices,history);
// Excel 讀回的儲存格一律是文字。
const sheet=()=>[columns,...c.riserLinkSheetRows(links,devices,plans).map(row=>row.map(v=>String(v??'')))];
const importRows=rows=>c.riserImportLinks(rows,{links,devices,plans,history});

// 1. 匯出後直接匯入：全部不變（已從清冊移除端點的線路會標示錯誤，須排除）。
const removed=links.filter(l=>!devices.has(l.from_equipment_id)||!devices.has(l.to_equipment_id)).length;
const roundTrip=importRows(sheet());
const changed=roundTrip.filter(r=>r.action!=='不變');
assert.equal(roundTrip.length,links.length);
assert(changed.every(r=>r.errors.length&&r.errors.every(e=>e.includes('已從施工規劃清冊移除'))),'Round trip differences: '+JSON.stringify(changed.map(r=>[r.line,r.action,r.errors,r.changes])));
assert.equal(changed.length,removed,'Only lines whose devices were removed from the roster may differ');
console.log(`round trip: ${links.length} lines, ${roundTrip.filter(r=>r.action==='不變').length} unchanged${removed?`, ${removed} with removed devices`:''}`);

// 2. 修改、編號、新增。
const rows=sheet(),index=new Map(links.map((l,i)=>[l.id,i+1])),usable=l=>devices.has(l.from_equipment_id)&&devices.has(l.to_equipment_id);
const target=links.find(l=>usable(l)&&l.cable_no)||links.find(usable);assert(target,'A line with roster devices exists');
rows[index.get(target.id)][at('線材規格')]='IMPORT-VERIFY';rows[index.get(target.id)][at('備註')]='Excel 匯入驗證';
const pairCount=l=>links.filter(x=>x.from_equipment_id===l.from_equipment_id&&x.to_equipment_id===l.to_equipment_id).length;
// 依施工規劃清冊編號的線路改填自訂編號（相當於先前替未編號的線路填上編號）。
const unnumbered=links.find(l=>usable(l)&&l.cable_no_source==='roster'&&l.id!==target.id&&pairCount(l)===1);
if(unnumbered)rows[index.get(unnumbered.id)][at('線路編號')]='IMPORT-VERIFY-NO';
// 新增：反方向的起點與終點（沒有既有線路，不會對應到依清冊編號的線路）。
const [addFrom,addTo]=[target.to_equipment_id,target.from_equipment_id];
assert(!links.some(l=>l.from_equipment_id===addFrom&&l.to_equipment_id===addTo),'The reverse pair has no line yet');
const added=Array(columns.length).fill('');
Object.assign(added,{[at('線路編號')]:'IMPORT-VERIFY-NEW',[at('起點設備')]:devices.get(addFrom).code,[at('終點設備')]:devices.get(addTo).code,[at('線材類型')]:'網路線',[at('數量')]:'2',[at('預估長度（公尺）')]:'12.345'});
rows.push(added);
const preview=importRows(rows),writes=preview.filter(r=>r.action==='新增'||r.action==='更新');
assert.deepEqual(plain(preview.filter(r=>r.errors.length&&!r.errors.every(e=>e.includes('已從施工規劃清冊移除'))).map(r=>r.errors)),[]);
const byLink=id=>preview.find(r=>r.link?.id===id);
assert.equal(byLink(target.id).action,'更新');assert.deepEqual(plain(byLink(target.id).changes.map(s=>s.split('：')[0])),['線材規格','備註']);
if(unnumbered){assert.equal(byLink(unnumbered.id).action,'更新');assert.deepEqual(plain(byLink(unnumbered.id).changes),[`線路編號：${unnumbered.cable_no} → IMPORT-VERIFY-NO`]);}
assert.equal(preview.at(-1).action,'新增');
assert.equal(writes.length,unnumbered?3:2);
// 有已移除端點的線路時預覽會擋下確認；此處只送出可寫入的列（與確認匯入的內容相同）。
const payload=JSON.stringify({links:writes.map(r=>r.payload),delete:[]});
assert(!payload.includes('$riser_import$'));

const before=fingerprint(project);
const out=psql(`begin;
set local lock_timeout='5s';
select public.save_construction_cable_links_v1('${admin}'::uuid,'${project}'::uuid,$riser_import$${payload}$riser_import$::jsonb)-'links';
select jsonb_build_object('spec',cable_spec,'note',note,'row_version',row_version,'items',construction_item_ids,'status',status,'cable_no',cable_no) from public.construction_cable_links where id='${target.id}';
select jsonb_build_object('cable_no',${unnumbered?`(select cable_no from public.construction_cable_links where id='${unnumbered.id}')`:'null'});
select jsonb_build_object('rows',count(*),'quantity',max(quantity),'length',max(estimated_length),'type',max(cable_type),'from',max(from_equipment_id::text),'to',max(to_equipment_id::text)) from public.construction_cable_links where project_id='${project}' and cable_no='IMPORT-VERIFY-NEW' and deleted_at is null;
select count(*) from public.construction_cable_links where project_id='${project}' and deleted_at is null;
rollback;
`).map(line=>line.startsWith('{')?JSON.parse(line):line);
const [result,updated,numbered,created,total]=out;
assert.deepEqual(result,{saved:writes.length,deleted:0});
assert.equal(updated.spec,'IMPORT-VERIFY');assert.equal(updated.note,'Excel 匯入驗證');assert.equal(updated.row_version,target.row_version+1);
assert.deepEqual([...updated.items].sort(),plain(byLink(target.id).payload.construction_item_ids).sort());assert.equal(updated.status,byLink(target.id).payload.status);
// 依施工規劃清冊的編號存空白（畫面仍顯示起點設備編號）；自訂編號照原值。
assert.equal(updated.cable_no,target.cable_no_source==='custom'?target.cable_no:null);
if(unnumbered)assert.equal(numbered.cable_no,'IMPORT-VERIFY-NO');
assert.deepEqual(created,{rows:1,quantity:2,length:12.35,type:'網路線',from:addFrom,to:addTo});
assert.equal(Number(total),riser.links.length+1);
assert.equal(fingerprint(project),before,'Rolled back: line list unchanged');
console.log(`import saved in one transaction: ${writes.length} lines (${unnumbered?'1 custom number, ':''}1 updated${target.cable_no_source==='roster'?` with roster number ${target.cable_no}`:''}, 1 added), rolled back; line list unchanged (${before.split(':')[0]} rows).`);
console.log('riser links import database verification passed.');
