// 設備自動編號、暫時名稱、設備類型縮寫表與「設置區域」停用。
// 資料庫規則（交易內套用、同步到案場、還原）由 scripts/verify-equipment-numbering-db.mjs 驗證。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8'),plain=value=>JSON.parse(JSON.stringify(value));
function load(){
  const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc:v=>String(v??''),state:{},canModule:()=>true});
  for(const file of ['../construction-v2.js','../construction-equipment.js','../construction-roster.js'])vm.runInContext(read(file),c);
  return c;
}
const types=[{name:'監視攝影機',code_prefix:'CAM',is_active:true},{name:'網路攝影機',code_prefix:'CAM',is_active:true},{name:'PoE 交換器',code_prefix:'SW',is_active:true},{name:'舊類型',code_prefix:'OLD',is_active:false}];
const line=(type,count,building='',floor='',extra={})=>({type,count:String(count),building,floor,prefix:'',start:'',...extra});

test('temporary names follow 建築物＋樓層-編號 and drop the missing parts',()=>{
  const c=load();
  assert.equal(c.equipmentTempName('采菊樓','1F','CAM01'),'采菊樓1F-CAM01');assert.equal(c.equipmentTempName('采菊樓','3f','SW01'),'采菊樓3F-SW01');
  assert.equal(c.equipmentTempName('采菊樓','','CAM01'),'采菊樓-CAM01');assert.equal(c.equipmentTempName('','１Ｆ','CAM01'),'1F-CAM01');assert.equal(c.equipmentTempName(null,undefined,'CAM01'),'CAM01');
  const long=c.equipmentTempName('樓'.repeat(160),'12F','CAM100');assert.equal([...long].length,160);assert.match(long,/樓12F-CAM100$/);
});
test('numbers continue from the largest one in the whole site, two digits first and never reused or re-ordered',()=>{
  const c=load(),next=(sequences,codes,prefix='CAM',count=1,start=null)=>plain(c.equipmentCodeAllocator(sequences,codes).take(prefix,count,start));
  const ten=next({},[],'CAM',10);assert.equal(ten[0],'CAM01');assert.equal(ten.at(-1),'CAM10');
  assert.deepEqual(next({},['CAM98'],'CAM',3),['CAM99','CAM100','CAM101']);
  // 刪除 CAM02 後，新設備仍接在最大號之後，不填補空號。
  assert.deepEqual(next({},['CAM01','CAM03']),['CAM04']);
  // 伺服器提供的最大號（案場設備、舊編號、同客戶其他工作內容）與清冊一起計算；補零三位的既有編號沿用位數。
  assert.deepEqual(next({CAM:{number:60,width:2,source:'site'}},['CAM30'],'cam'),['cam61']);
  assert.deepEqual(next({},['CAM005']),['CAM006']);
  // 開頭結尾的「-」視為同一組；SPK-C 與 SPK 是不同開頭；過長的數字不是流水號。
  assert.deepEqual(next({},['SPK-08'],'SPK'),['SPK09']);assert.deepEqual(next({},['SPK08'],'SPK-'),['SPK-09']);
  assert.deepEqual(next({},['SPK-C-20','SPK-02'],'SPK'),['SPK03']);assert.deepEqual(next({},['MON-000012']),['CAM01']);
  assert.equal(c.equipmentCodeParts('CAM123456'),null);assert.equal(c.equipmentCodeParts('行政大樓東側-1F'),null);
  // 手動指定起始編號：已使用的編號拒絕。
  assert.deepEqual(next({},['CAM01'],'CAM',2,5),['CAM05','CAM06']);assert.throws(()=>next({},['CAM05'],'CAM',2,4),/CAM05 已在此案清冊/);
  assert.throws(()=>next({CAM:{number:99999,width:5}},[]),/最多到 99999/);assert.throws(()=>next({},[],'CAM',0),/1 至 1000/);
});
test('the browser and the database split codes with the same rule',()=>{
  const sql=read('../supabase/migrations/20270102090000_equipment_type_codes_name_source.sql'),js=read('../construction-v2.js');
  const rule='^(.*[^0-9-]|.*[0-9](?=-))-*([0-9]{1,5})$';assert.ok(sql.includes(rule));assert.ok(js.includes(rule));
  for(const name of types.slice(0,3).map(t=>t.name))assert.match(sql,new RegExp(`'${name}','${types.find(t=>t.name===name).code_prefix}'`));
});
test('every suggested equipment type has an abbreviation with its basis in the maintained table',()=>{
  const c=load(),sql=read('../supabase/migrations/20270102090000_equipment_type_codes_name_source.sql');
  const rows=[...sql.matchAll(/^ {2}\(\d+,'([^']+)','([^']+)',(true|false),'([^']+)'\)[,;]$/gm)].map(m=>({name:m[1],code_prefix:m[2],is_standard:m[3]==='true',basis:m[4]}));
  assert.equal(rows.length,38);
  for(const name of vm.runInContext('EQUIPMENT_TYPE_SUGGESTIONS',c))assert.ok(c.equipmentTypePrefix(rows,name),`${name} 沒有縮寫`);
  for(const row of rows){assert.match(row.code_prefix,/^[A-Z][A-Z0-9-]{0,19}$/);assert.doesNotMatch(row.code_prefix,/[0-9]$/);assert.ok(row.basis);if(!row.is_standard)assert.match(row.basis,/^建議值/,row.name);}
  assert.equal(c.equipmentTypePrefix(types,' poe交換器 '),'SW');assert.equal(c.equipmentTypePrefix(types,'舊類型'),'');assert.equal(c.equipmentTypePrefix(types,'未知'),'');
});
test('one batch creates several types, buildings and floors with numbers and temporary names',()=>{
  const c=load(),r=c.rosterBatchPlan([line('監視攝影機',2,'采菊樓','1f'),line('PoE 交換器',1,'采菊樓','3F'),line('網路攝影機',1)],{types,codes:['CAM30']});
  assert.equal(r.errors,0);assert.deepEqual(plain(r.codes),['CAM31','CAM32','SW01','CAM33']);
  assert.deepEqual(plain(r.points[0]),{code:'CAM31',type:'監視攝影機',building:'采菊樓',floor:'1F',name:'采菊樓1F-CAM31',name_source:'auto'});
  assert.deepEqual(plain(r.points.slice(2).map(p=>p.name)),['采菊樓3F-SW01','CAM33']);assert.equal(r.rows[0].after.number,30);
  const named=c.rosterBatchPlan([line('監視攝影機',1)],{types,name:'校門口',model:'IPC-1'});assert.deepEqual(plain(named.points[0]),{code:'CAM01',type:'監視攝影機',model:'IPC-1',name:'校門口',name_source:'custom'});
  const unknown=c.rosterBatchPlan([line('新設備',1),line('新設備',1,'','',{prefix:'NEW-'})],{types});assert.match(unknown.rows[0].error,/尚未設定編號縮寫/);assert.deepEqual(plain(unknown.rows[1].codes),['NEW-01']);
  assert.match(c.rosterBatchPlan([line('監視攝影機',600),line('監視攝影機',600)],{types}).rows[1].error,/最多建立 1000 台/);
});
test('floors typed in different ways are stored the same way; untouched values stay as they are',()=>{
  const c=load();assert.equal(c.rosterPointFrom({code:'A',floor:'２f'}).floor,'2F');assert.equal(c.rosterPointFrom({code:'A',floor:'2f'},{code:'A',floor:'2f'}).floor,'2f');
});
test('names keep their source: temporary names follow the place, custom and existing names never change',()=>{
  const c=load(),named=(point,existing,temp,source)=>plain(c.rosterNamedPoint({code:'CAM01',...point},existing?{code:'CAM01',...existing}:{},temp,source));
  assert.deepEqual(named({},null,'T'),{code:'CAM01',name:'T',name_source:'auto'});assert.equal(named({name:'門口'},null,'T').name_source,'custom');
  assert.equal(named({name:'舊暫時',name_source:'auto'},{name:'舊暫時',name_source:'auto'},'新暫時').name,'新暫時');
  assert.deepEqual(named({name:'門口',name_source:'auto'},{name:'舊暫時',name_source:'auto'},'新暫時'),{code:'CAM01',name:'門口',name_source:'custom'});
  assert.deepEqual(named({name:'既有名稱'},{name:'既有名稱'},'T'),{code:'CAM01',name:'既有名稱'},'沒有標記的既有名稱維持原狀');
  assert.equal(named({name:'既有名稱'},{name:'既有名稱'},'T','auto').name,'T','使用者指定改回暫時名稱');
  assert.equal(named({name:'',name_source:'custom'},{name:'門口',name_source:'custom'},'T').name_source,'auto','清空自訂名稱改回暫時名稱');
  const plan={id:'p',drawing_points:[{code:'CAM01',name:'',building:'采菊樓',floor:'1F'},{code:'CAM02',name:'CAM02'},{code:'CAM03',name:'校門口'},{code:'CAM04',name:'x',name_source:'auto'}]};
  const filled=c.rosterFillTempNames([plan],plan,['cam01','CAM02','CAM03','CAM04']);
  assert.deepEqual([filled.changed,filled.kept,plain(filled.points.map(p=>p.name))],[2,1,['采菊樓1F-CAM01','CAM02','校門口','x']]);
});
test('Excel import numbers blank codes, names blank names and keeps the retired area as floor or note',()=>{
  const c=load(),plan={id:'p',content:'設備安裝',can_manage:true,drawing_points:[{code:'CAM01',name:'校門口',type:'監視攝影機'},{code:'CAM02',name:'采菊樓1F-CAM02',name_source:'auto',type:'監視攝影機',building:'采菊樓',floor:'1F'}],items:[]};
  const run=(rows,options={})=>c.validateRosterImport(rows,{plans:[plan],current:plan,types,sequences:{CAM:{number:7,width:2,source:'site'}},...options});
  // 沒有設備編號欄：以設備類型自動編號；同一檔案內已填的編號先保留。
  const auto=run([['設備類型','所屬建築物','所屬樓層'],['監視攝影機','采菊樓','2F'],['PoE 交換器','','']]);
  assert.deepEqual(plain(auto.map(r=>[r.point.code,r.point.name,r.point.name_source,r.generated,r.action])),[['CAM08','采菊樓2F-CAM08','auto',true,'新增'],['SW01','SW01','auto',true,'新增']]);
  const mixed=run([['設備編號','設備類型'],['','監視攝影機'],['CAM20','監視攝影機'],['','未知類型'],['','']]);
  assert.equal(mixed[0].point.code,'CAM21');assert.match(mixed[2].errors[0],/尚未設定編號縮寫/);assert.equal(mixed.length,3);
  // 既有設備：自訂名稱不變；暫時名稱隨樓層更新；沒有變更就不寫入。
  const update=run([['設備編號','設備名稱','名稱來源','所屬樓層'],['CAM01','校門口','自訂名稱','3F'],['CAM02','采菊樓1F-CAM02','暫時名稱','3F']]);
  assert.deepEqual(plain(update.map(r=>[r.point.name,r.point.name_source||'',r.action])),[['校門口','','更新'],['采菊樓3F-CAM02','auto','更新']]);
  assert.equal(run([['設備編號','設備名稱','名稱來源'],['CAM01','校門口','自訂名稱']])[0].action,'不變');
  // 舊檔案的設置區域。
  const old=run([['設備編號','設備類型','設置區域','所屬建築物'],['CAM30','監視攝影機','2F 走廊',''],['CAM31','監視攝影機','采菊樓2F','采菊樓']]);
  assert.deepEqual(plain(old.map(r=>[r.point.floor,r.point.note||''])),[['2F','原設置區域：2F 走廊'],['2F','']]);assert.ok(old.every(r=>!('location'in r.point)));
  assert.throws(()=>run([['備註'],['x']]),/「設備編號」或「設備類型」/);
});
test('the roster window, template and lists no longer offer 設置區域 and show the name source',()=>{
  const c=load(),ui=read('../construction-roster.js');
  assert.deepEqual([...vm.runInContext('ROSTER_TEMPLATE_HEADERS',c)],['設備編號','設備名稱','名稱來源','設備類型','設備型號','所屬建築物','所屬樓層','對應施工主項目','對應施工子項目','對應工程圖','備註']);
  assert.ok(!vm.runInContext('ROSTER_FIELDS',c).some(([key])=>key==='location'));assert.doesNotMatch(ui,/name="location"|data-label="設置區域"/);
  assert.match(ui,/operation:'batch_construction_roster',payload:\{[^}]*new_codes:result\.codes/);assert.match(ui,/created\.length\?\{new_codes:created\}:\{\}/);
  assert.equal(c.equipmentLabel({code:'CAM01',name:'采菊樓1F-CAM01',name_source:'auto',type:'監視攝影機',building:'采菊樓',floor:'1F'}),'CAM01 · 監視攝影機 · 采菊樓 1F');
  assert.equal(c.equipmentLabel({code:'CAM01',name:'校門口',type:'監視攝影機'}),'CAM01 · 校門口 · 監視攝影機');
});

/* ---------- Gateway ---------- */
const code=stripTypeScriptTypes(read('../supabase/functions/inventory-gateway/index.ts').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'}),id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function gateway(role='admin'){
  let handler;const calls=[];
  const context=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,console,crypto,Deno:{env:{get:()=>''},serve:fn=>{handler=fn;}}});
  vm.runInContext(code,context);context.currentUser=withWebsiteAccess(async()=>role?{id:id(1),username:'tester',role,is_active:true}:null);
  context.get=async()=>[];context.rpc=async(name,args)=>{calls.push({name,args:plain(args)});return{types:[],sequences:{},can_manage:true};};
  return {calls,async send(operation,payload){const r=await handler(new Request('https://example.test/inventory-gateway',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,payload})}));return{status:r.status,body:await r.json()};},
    async read(query){const r=await handler(new Request('https://example.test/inventory-gateway?'+query));return{status:r.status,body:await r.json()};}};
}
test('the gateway reads the abbreviation table with the site sequences and validates changes',async()=>{
  const g=gateway(),r=await g.read('scope=construction_equipment_types&project_id='+id(5));
  assert.equal(r.status,200,JSON.stringify(r.body));assert.deepEqual(g.calls[0],{name:'construction_equipment_types_v1',args:{p_actor_user_id:id(1),p_project_id:id(5)}});
  assert.ok((await gateway().read('scope=construction_equipment_types&project_id=x')).status>=400);assert.ok((await gateway(null).read('scope=construction_equipment_types')).status>=400);
  const save=gateway(),done=await save.send('save_construction_equipment_type',{name:' 監視攝影機 ',code_prefix:'CAM',basis:'',is_standard:true,is_active:true,extra:1});
  assert.ok(done.status<300,JSON.stringify(done.body));assert.deepEqual(save.calls.at(-1),{name:'save_construction_equipment_type_v1',args:{p_actor_user_id:id(1),p_payload:{name:'監視攝影機',code_prefix:'CAM',basis:'',is_standard:true,is_active:true}}});
  for(const [role,payload] of [['viewer',{name:'x',code_prefix:'X'}],[null,{name:'x',code_prefix:'X'}],['admin',{id:'x',row_version:1,name:'x',code_prefix:'X'}],['admin',{id:id(3),name:'x',code_prefix:'X'}]]){const h=gateway(role),bad=await h.send('save_construction_equipment_type',payload);assert.ok(bad.status>=400,role);assert.ok(!h.calls.some(call=>call.name==='save_construction_equipment_type_v1'));}
});
test('migrations back up the retired area before moving it and every new function stays service-role only',()=>{
  const codes=read('../supabase/migrations/20270102090000_equipment_type_codes_name_source.sql'),area=read('../supabase/migrations/20270102091000_retire_roster_area.sql');
  // 唯一的刪除是既有流程：使用者選擇連同施工紀錄刪除設備時，移除該設備的進度紀錄。
  for(const sql of [codes,area])assert.doesNotMatch(sql.replace('delete from public.construction_equipment_progress r where r.construction_plan_id=p_plan_id',''),/drop (table|column)|delete from public\.|disable row level security|disable trigger|truncate/i);
  for(const match of codes.matchAll(/^create function public\.(\w+)\(/gm)){assert.match(codes,new RegExp(`revoke all on function public\\.${match[1]}\\(`),match[1]);assert.match(codes,new RegExp(`grant execute on function public\\.${match[1]}\\([^)]*\\) to service_role;`),match[1]);}
  for(const [sql,table] of [[codes,'construction_equipment_types'],[area,'roster_area_backup']]){assert.match(sql,new RegExp(`alter table public\\.${table} enable row level security;`));assert.match(sql,new RegExp(`revoke all on table public\\.${table} from public,anon,authenticated;`));}
  assert.ok(area.indexOf('insert into public.roster_area_backup')<area.indexOf('update public.construction_plans set drawing_points'));assert.match(area,/「設置區域」已停用/);
  for(const name of ['20270102090000_equipment_type_codes_name_source','20270102091000_retire_roster_area'])assert.match(read(`../supabase/rollback/${name}.sql`),/^begin;[\s\S]*^commit;\s*$/m);
});
