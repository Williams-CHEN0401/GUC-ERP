// 倉儲配置第一階段：gateway 權限／驗證、讀取範圍、前端純函式與 migration 安全設定。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const gatewayTs=read('../supabase/functions/inventory-gateway/index.ts');
const gatewaySource=stripTypeScriptTypes(gatewayTs.replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const migration=read('../supabase/migrations/20261206100000_inventory_storage_locations.sql');
const frontend=read('../inventory-storage.js');
const id=n=>`30000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const permission=(module,...actions)=>({module,...Object.fromEntries(['view','create','update','delete'].map(action=>['can_'+action,actions.includes(action)]))});
const STORAGE_RPCS=/^(generate_storage_layout|save_storage_location|delete_storage_location|set_storage_location_categories|save_storage_assignment|delete_storage_assignment|inventory_storage_read)_v1$/;

function gateway(permissions){
 let handler;const calls=[];
 const user={id:id(1),username:'storage_tester',role:'custom_test',is_active:true,permissions};
 const c=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,console,Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gatewaySource,c);c.currentUser=withWebsiteAccess(async()=>user);
 c.get=c.getAll=async()=>[];c.db=async()=>Response.json([],{status:201});
 c.rpc=async(name,args)=>{calls.push({name,args:JSON.parse(JSON.stringify(args))});return name==='inventory_storage_read_v1'?{locations:[],categories:[],assignments:[],permissions:{manage:true}}:{ok:true};};
 const send=async(operation,payload)=>{const r=await handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation,payload})}));return {status:r.status,body:await r.json()};};
 const get=async(query,headers={})=>{const r=await handler(new Request('https://example.test/inventory-gateway?'+query,{headers}));return {status:r.status,body:await r.json()};};
 return {c,send,get,storageCalls:()=>calls.filter(call=>STORAGE_RPCS.test(call.name))};
}
const manager=()=>gateway([permission('inventory','view','create','update','delete')]);

test('storage operations reuse inventory CREATE/UPDATE/DELETE and pass the acting user id to SQL',async()=>{
 const g=manager();
 for(const [operation,action] of [['create_storage_layout','CREATE'],['create_storage_location','CREATE'],['update_storage_location','UPDATE'],['delete_storage_location','DELETE'],['update_storage_location_categories','UPDATE'],['create_storage_assignment','CREATE'],['update_storage_assignment','UPDATE'],['delete_storage_assignment','DELETE']])
  assert.deepEqual({...g.c.operationPermission(operation,{id:id(2)})},{module:'inventory',action},operation);
 const result=await g.send('create_storage_layout',{warehouse_code:' 1f ',warehouse_name:'1F 倉庫',row_codes:['a','b','c'],bays_per_row:3,tiers_per_bay:3});
 assert.equal(result.status,201,JSON.stringify(result.body));
 assert.deepEqual(g.storageCalls(),[{name:'generate_storage_layout_v1',args:{p_actor:id(1),p_payload:{warehouse_code:'1F',row_codes:['A','B','C'],bays_per_row:3,tiers_per_bay:3,warehouse_name:'1F 倉庫'}}}]);
});

test('view-only inventory users and other modules cannot change storage',async()=>{
 const payloads={create_storage_layout:{warehouse_code:'1F',row_codes:['A'],bays_per_row:1,tiers_per_bay:1},create_storage_location:{kind:'warehouse',code:'1F'},update_storage_location:{id:id(2),row_version:1,name:'x'},delete_storage_location:{id:id(2),row_version:1},update_storage_location_categories:{location_ids:[id(2)],category_ids:[]},create_storage_assignment:{location_id:id(2),inventory_item_ids:[id(3)]},update_storage_assignment:{id:id(2),row_version:1,is_primary:true},delete_storage_assignment:{id:id(2),row_version:1}};
 for(const permissions of [[permission('inventory','view')],[permission('pickups','view','create','update','delete'),permission('purchases','view','create','update','delete')]]){
  const g=gateway(permissions);
  for(const [operation,payload] of Object.entries(payloads)){const r=await g.send(operation,payload);assert.equal(r.status,403,operation);}
  assert.deepEqual(g.storageCalls(),[]);
 }
 const updater=gateway([permission('inventory','view','update')]);
 assert.equal((await updater.send('delete_storage_assignment',payloads.delete_storage_assignment)).status,403);
 assert.equal((await updater.send('create_storage_assignment',payloads.create_storage_assignment)).status,403);
 assert.equal((await updater.send('update_storage_assignment',payloads.update_storage_assignment)).status,201);
});

test('malformed codes, ids, versions and oversized batches are rejected before SQL',async()=>{
 const many=n=>Array.from({length:n},(_,i)=>id(100+i));
 const cases=[
  ['create_storage_layout',{warehouse_code:'1F-2',row_codes:['A'],bays_per_row:1,tiers_per_bay:1}],
  ['create_storage_layout',{warehouse_code:'1F',row_codes:['A','a'],bays_per_row:1,tiers_per_bay:1}],
  ['create_storage_layout',{warehouse_code:'1F',row_codes:[],bays_per_row:1,tiers_per_bay:1}],
  ['create_storage_layout',{warehouse_code:'1F',row_codes:['A'],bays_per_row:0,tiers_per_bay:1}],
  ['create_storage_layout',{warehouse_code:'1F',row_codes:['A'],bays_per_row:3,tiers_per_bay:11}],
  ['create_storage_layout',{warehouse_code:'1F',row_codes:['A'],bays_per_row:1.5,tiers_per_bay:1}],
  ['create_storage_location',{kind:'shelf',code:'A'}],
  ['create_storage_location',{kind:'tier',code:'1'}],
  ['create_storage_location',{kind:'warehouse',code:'1F',parent_id:id(2)}],
  ['create_storage_location',{kind:'row',parent_id:id(2),code:'第一排'}],
  ['create_storage_location',{kind:'row',parent_id:id(2),code:'A',name:'名'.repeat(81)}],
  ['update_storage_location',{id:id(2),row_version:1,kind:'row'}],
  ['update_storage_location',{id:id(2),row_version:1,parent_id:id(3)}],
  ['update_storage_location',{id:id(2),row_version:0,name:'x'}],
  ['update_storage_location',{id:id(2),row_version:1,is_active:'false'}],
  ['update_storage_location',{id:id(2),row_version:1,sort_order:-1}],
  ['update_storage_location',{id:id(2),row_version:1,note:'備'.repeat(501)}],
  ['delete_storage_location',{id:'not-a-uuid',row_version:1}],
  ['update_storage_location_categories',{mode:'merge',location_ids:[id(2)],category_ids:[]}],
  ['update_storage_location_categories',{location_ids:[],category_ids:[]}],
  ['update_storage_location_categories',{location_ids:many(201),category_ids:[]}],
  ['update_storage_location_categories',{location_ids:[id(2)],category_ids:many(31)}],
  ['update_storage_location_categories',{mode:'add',location_ids:[id(2)],category_ids:[]}],
  ['create_storage_assignment',{location_id:id(2),inventory_item_ids:many(21)}],
  ['create_storage_assignment',{location_id:id(2),inventory_item_ids:['bad']}],
  ['create_storage_assignment',{location_id:'',inventory_item_ids:[id(3)]}],
  ['create_storage_assignment',{location_id:id(2),inventory_item_ids:[id(3)],note:'備'.repeat(201)}],
  ['create_storage_assignment',{location_id:id(2),inventory_item_ids:[id(3)],confirm_category_mismatch:'true'}],
  ['update_storage_assignment',{id:id(2),row_version:1,location_id:'1F-A-1-1'}],
  ['delete_storage_assignment',{id:id(2),row_version:'x'}]
 ];
 for(const [operation,payload] of cases){const g=manager(),r=await g.send(operation,payload);assert.ok([400,404].includes(r.status),`${operation} ${JSON.stringify(payload).slice(0,80)} → ${JSON.stringify(r.body)}`);assert.deepEqual(g.storageCalls(),[],operation);}
});

test('valid writes are normalized and only include fields the user sent',async()=>{
 const g=manager();
 assert.equal((await g.send('create_storage_location',{kind:'tier',parent_id:id(5),code:'4',sort_order:''})).status,201);
 assert.equal((await g.send('update_storage_location',{id:id(6),row_version:2,name:' 上層 ',is_active:false})).status,201);
 assert.equal((await g.send('update_storage_location_categories',{location_ids:[id(7),id(7),id(8)],category_ids:[]})).status,201);
 assert.equal((await g.send('create_storage_assignment',{location_id:id(7),inventory_item_ids:[id(9),id(9),id(10)],is_primary:true,note:' 上排 '})).status,201);
 assert.equal((await g.send('update_storage_assignment',{id:id(11),row_version:3,location_id:id(8),confirm_category_mismatch:true})).status,201);
 assert.equal((await g.send('delete_storage_assignment',{id:id(11),row_version:4})).status,201);
 assert.equal((await g.send('delete_storage_location',{id:id(6),row_version:3})).status,201);
 assert.deepEqual(g.storageCalls().map(call=>[call.name,call.args]),[
  ['save_storage_location_v1',{p_actor:id(1),p_payload:{kind:'tier',parent_id:id(5),code:'4'}}],
  ['save_storage_location_v1',{p_actor:id(1),p_payload:{id:id(6),row_version:2,is_active:false,name:'上層'}}],
  ['set_storage_location_categories_v1',{p_actor:id(1),p_payload:{mode:'replace',location_ids:[id(7),id(8)],category_ids:[]}}],
  ['save_storage_assignment_v1',{p_actor:id(1),p_payload:{confirm_category_mismatch:false,is_primary:true,note:'上排',location_id:id(7),inventory_item_ids:[id(9),id(10)]}}],
  ['save_storage_assignment_v1',{p_actor:id(1),p_payload:{confirm_category_mismatch:true,is_primary:false,id:id(11),row_version:3,location_id:id(8)}}],
  ['delete_storage_assignment_v1',{p_actor:id(1),p_id:id(11),p_row_version:4}],
  ['delete_storage_location_v1',{p_actor:id(1),p_id:id(6),p_row_version:3}]
 ]);
});

test('pickup and purchase viewers can read the map; history needs inventory; other modules are denied',async()=>{
 for(const module of ['pickups','purchases','inventory']){
  const g=gateway([permission(module,'view')]),r=await g.get('scope=inventory_storage');
  assert.equal(r.status,200,module);assert.deepEqual(g.storageCalls(),[{name:'inventory_storage_read_v1',args:{p_actor:id(1),p_filters:{}}}]);
  assert.ok(Array.isArray(r.body.inventory_storage.locations));
 }
 const pickup=gateway([permission('pickups','view')]);
 assert.equal((await pickup.get('scope=inventory_storage&history_id='+id(9))).status,403);assert.deepEqual(pickup.storageCalls(),[]);
 const inventory=gateway([permission('inventory','view')]);
 assert.equal((await inventory.get('scope=inventory_storage&history_id='+id(9))).status,200);
 assert.deepEqual(inventory.storageCalls()[0].args,{p_actor:id(1),p_filters:{history_id:id(9)}});
 assert.equal((await inventory.get('scope=inventory_storage&history_id=1F-A')).status,400);
 for(const permissions of [[permission('projects','view')],[permission('worklogs','view','create')]]){const g=gateway(permissions);assert.equal((await g.get('scope=inventory_storage')).status,403);assert.deepEqual(g.storageCalls(),[]);}
 const site=gateway([permission('inventory','view'),permission('site','view')]);
 assert.equal((await site.get('scope=inventory_storage',{'x-guc-system':'site'})).status,403);
});

test('inventory and transactions snapshots carry storage data from the same read RPC',async()=>{
 const g=gateway([permission('inventory','view')]),inventory=await g.get('scope=inventory');
 assert.equal(inventory.status,200);assert.deepEqual(inventory.body.inventory_storage.permissions,{manage:true});
 for(const module of ['pickups','purchases']){
  const p=gateway([permission(module,'view','create')]),transactions=await p.get('scope=transactions');
  assert.equal(transactions.status,200,module);assert.deepEqual(transactions.body.inventory_storage.permissions,{manage:true},module);
  assert.deepEqual(p.storageCalls(),[{name:'inventory_storage_read_v1',args:{p_actor:id(1),p_filters:{}}}],module);
  const options=gateway([permission(module,'view','create')]),choices=await options.get('scope=transactions&options_only=1');
  assert.equal(choices.status,200);assert.ok(!Object.hasOwn(choices.body,'inventory_storage'),'option refresh stays reference-only');assert.deepEqual(options.storageCalls(),[]);
 }
 const failing=gateway([permission('pickups','view')]);failing.c.rpc=async name=>{if(name==='inventory_storage_read_v1')throw Error('relation does not exist');return {};};
 const degraded=await failing.get('scope=transactions');assert.equal(degraded.status,200);assert.ok(degraded.body.errors.some(error=>error.dataset==='inventory_storage'));
});

test('audit grouping and labels cover the new tables without changing existing module lists',()=>{
 const g=manager();
 assert.equal(g.c.auditOperation('create_storage_assignment',{location_id:id(2)}).entityType,'inventory_storage_assignments');
 assert.equal(g.c.auditOperation('update_storage_location_categories',{}).entityType,'inventory_storage_location_categories');
 assert.equal(g.c.auditOperation('create_storage_layout',{}).entityType,'inventory_storage_locations');
 assert.equal(g.c.auditOperation('save_item_alias',{}).entityType,'supplier_item_aliases');
 const gatewayEntities=JSON.parse(gatewayTs.match(/const AUDIT_ENTITIES:Record<string,string\[\]>=(\{.*?\});/)[1]);
 const ui=read('../audit-ui.js'),uiModules=JSON.parse(ui.match(/exports\.AUDIT_MODULES = (\{.*?\});/)[1]);
 assert.deepEqual(uiModules,gatewayEntities);
 for(const table of ['inventory_storage_locations','inventory_storage_location_categories','inventory_storage_assignments'])assert.ok(gatewayEntities.inventory.includes(table));
 for(const label of ['倉儲位置','層規劃種類','品項上架位置','快速建立倉庫','移除品項位置'])assert.ok(ui.includes(label),label);
});

function frontendContext(inventoryStorage){
 const c=vm.createContext({console,state:{inventoryStorage,inventory:[],categories:[]},byId:(list,key)=>list.find(row=>row.id===key)});
 vm.runInContext(read('../app.js').split('\n').find(line=>line.startsWith('function esc(')),c);
 vm.runInContext(frontend.slice(0,frontend.indexOf('(()=>{')),c);
 return c;
}
const loc=(n,parent,kind,code,path,extra={})=>({id:id(n),parent_id:parent?id(parent):null,kind,code,name:null,path_code:path,sort_order:Number(code)||code.charCodeAt(0)-64,is_active:true,effective_active:true,row_version:1,...extra});
function sampleStorage(){
 return {locations:[loc(1,0,'warehouse','1F','1F',{sort_order:1}),loc(2,1,'row','A','1F-A'),loc(3,2,'bay','1','1F-A-1'),loc(5,3,'tier','2','1F-A-1-2'),loc(4,3,'tier','1','1F-A-1-1'),loc(6,1,'row','B','1F-B',{is_active:false,effective_active:false})],
  categories:[{location_id:id(4),category_id:'cam'}],
  assignments:[{id:id(40),location_id:id(5),inventory_item_id:'i1',is_primary:false,note:'',row_version:1},{id:id(41),location_id:id(4),inventory_item_id:'i1',is_primary:true,note:'',row_version:1}],
  permissions:{manage:true,create:true,update:true,delete:true}};
}

test('storage index orders children, lists the primary location first and flags category mismatch',()=>{
 const c=frontendContext(sampleStorage()),index=c.storageIndex(c.state.inventoryStorage);
 assert.deepEqual(Array.from(index.kids(id(3)).map(l=>l.code)),['1','2']);
 assert.deepEqual(Array.from(index.kids(id(1)).map(l=>l.code)),['A','B']);
 assert.deepEqual(Array.from(index.of('i1'),a=>a.location_id),[id(4),id(5)]);
 assert.deepEqual(Array.from(c.storageAncestors(index,id(5)),l=>l.code),['1F','A','1','2']);
 assert.deepEqual(Array.from(c.storageTiersUnder(index,id(1)),l=>l.path_code),['1F-A-1-1','1F-A-1-2']);
 assert.equal(c.storageIsMismatch(index,id(4),{categoryId:'net'}),true);
 assert.equal(c.storageIsMismatch(index,id(4),{categoryId:'cam'}),false);
 assert.equal(c.storageIsMismatch(index,id(5),{categoryId:'net'}),false,'unplanned tier accepts any category');
 assert.equal(c.storageActive(index.byId.get(id(6))),false);
 assert.equal(c.storageCountsText(c.storageKindCounts(c.storageSubtree(index,id(2)))),'1 排、1 組、2 層');
});

test('quick-create preview follows the SQL rules: only missing nodes, inactive rows skipped',()=>{
 const c=frontendContext({}),empty=c.storageIndex({});
 const request={warehouse_code:'1f',row_codes:['A','B','C'],bays_per_row:3,tiers_per_bay:3};
 assert.deepEqual({...c.storageLayoutPlan(empty,request)},{warehouse:1,row:3,bay:9,tier:27,skipped:0,inactiveWarehouse:false,first:'1F-A-1-1',last:'1F-C-3-3'});
 const partial=c.storageIndex(sampleStorage()),plan=c.storageLayoutPlan(partial,{...request,warehouse_code:'1F'});
 assert.equal(plan.warehouse,0);assert.equal(plan.row,1,'only C is new; B exists but is inactive');assert.equal(plan.skipped,1);
 assert.equal(plan.bay,2+3,'A-2, A-3 and C-1..3');assert.equal(plan.tier,1+6+9,'A-1-3, A-2/A-3 and all of C');
 assert.deepEqual([...c.storageParseRowCodes('3')],['A','B','C']);
 assert.deepEqual([...c.storageParseRowCodes(' a, b，c、d ')],['A','B','C','D']);
 assert.deepEqual([...c.storageParseRowCodes('27')],[]);
 assert.equal(c.storageNextCode([{code:'A'},{code:'B'}],'row'),'C');
 assert.equal(c.storageNextCode([{code:'1'},{code:'3'}],'tier'),'4');
 assert.equal(c.storageNextCode([],'bay'),'1');
});

test('search matches item text, aliases and location-code prefixes',()=>{
 const c=frontendContext(sampleStorage()),index=c.storageIndex(c.state.inventoryStorage);
 const items=[{id:'i1',code:'CM012',name:'攝影機 4MP',brand:'品牌A',model:'X-200'},{id:'i2',code:'NW004',name:'交換器',brand:'',model:''}];
 const byName=c.storageSearch(index,items,'攝影機');assert.equal(byName.results.length,1);assert.deepEqual([...byName.tiers].sort(),[id(4),id(5)].sort());
 const byAlias=c.storageSearch(index,items,'mifare',itemId=>itemId==='i1'?['Mifare Standard']:[]);assert.equal(byAlias.results.length,1);
 const byPath=c.storageSearch(index,items,'1f-a-1-2');assert.deepEqual([...byPath.tiers],[id(5)]);assert.deepEqual(Array.from(byPath.results[0].assignments,a=>a.id),[id(40)]);
 assert.equal(c.storageSearch(index,items,'').results.length,0);
 assert.equal(c.storageSearch(index,items,'交換器').results.length,0,'unassigned items are listed under 未上架 instead');
});

test('inventory column and transaction hints show the primary location and escape text',()=>{
 const storage=sampleStorage();storage.locations[4].path_code='1F-<b>';
 const c=frontendContext(storage);
 assert.equal(c.storageInventoryText('i1'),'1F-<b> +1');
 assert.equal(c.storageInventoryText('none'),'未上架');
 const cell=c.storageInventoryCell({id:'i1',stockStatus:'active'});
 assert.match(cell,/data-storage-jump="30000000-0000-4000-8000-000000000004"/);assert.ok(cell.includes('1F-&lt;b&gt;'));assert.ok(!cell.includes('<b>'));assert.ok(cell.includes('+1'));
 assert.match(c.storageInventoryCell({id:'none',stockStatus:'active'}),/data-storage-place="none"/);
 assert.doesNotMatch(c.storageInventoryCell({id:'none',stockStatus:'inactive'}),/data-storage-place/);
 const hint=c.storageHintHtml(c.storageCurrentIndex(),'i1','位置');assert.ok(hint.startsWith('<small class="storage-hint-line">位置：'));assert.ok(hint.includes('（主要位置）'));
 assert.ok(c.storageHintHtml(c.storageCurrentIndex(),'none','建議上架').includes('建議上架：尚未指定位置'));
 c.state.inventoryStorage=undefined;assert.ok(c.storageInventoryCell({id:'i1'}).includes('—'));
});

test('migration keeps the tables private to the gateway and never replaces existing functions',()=>{
 assert.doesNotMatch(migration,/create\s+or\s+replace/i);
 assert.doesNotMatch(migration,/security\s+definer/i);
 for(const table of ['inventory_storage_locations','inventory_storage_location_categories','inventory_storage_assignments']){
  assert.match(migration,new RegExp(`alter table public\\.${table} enable row level security`));
  assert.match(migration,new RegExp(`create trigger ${table}_form_audit after insert or update or delete on public\\.${table}`));
 }
 assert.match(migration,/revoke all on public\.inventory_storage_locations, public\.inventory_storage_location_categories, public\.inventory_storage_assignments from public, anon, authenticated;/);
 const functions=[...migration.matchAll(/create function (public\.[a-z0-9_]+)\(/g)].map(m=>m[1]);
 assert.ok(functions.length>=15);
 for(const block of migration.split(/(?=create function )/).slice(1)){const head=block.slice(0,block.indexOf('$$'));assert.match(head,/security invoker set search_path=''/,head.slice(0,80));}
 for(const name of functions.filter(name=>!/guard_/.test(name)))assert.ok(migration.includes(name.replace('public.','public.'))&&new RegExp(`grant execute on function[^;]*${name.replace('.','\\.')}\\(`).test(migration),name);
 assert.match(migration,/inventory_item_id uuid not null references public\.inventory_items\(id\) on delete cascade/);
 assert.match(migration,/create unique index inventory_storage_assignments_primary_uidx on public\.inventory_storage_assignments\(inventory_item_id\) where is_primary/);
});

test('ERP page wiring keeps the existing tabs and adds the storage tab, column and scripts',()=>{
 const html=read('../index.html'),app=read('../app.js');
 assert.match(html,/<button class="active" data-tab="stock">即時庫存<\/button><button data-tab="storage">倉儲配置<\/button><button data-tab="items">新增品項<\/button><button data-tab="categories">貨品種類<\/button><button data-tab="adjust">盤點校正<\/button>/);
 assert.match(html,/<div class="tab-pane" data-pane="storage" id="inventoryStoragePane"><\/div>/);
 assert.match(html,/data-key="quantity">目前庫存<\/th><th data-table-sort="inventory" data-key="storageLocation">存放位置<\/th><th data-table-sort="inventory" data-key="status">狀態<\/th>/);
 assert.ok(html.indexOf('/item-aliases.js')<html.indexOf('/inventory-storage.js'));assert.ok(html.includes('/inventory-storage.css'));
 assert.match(app,/if\(has\("inventory_storage"\)\)\{state\.inventoryStorage=snapshot\.inventory_storage\|\|\{\};/);
 assert.match(app,/storageInventoryCell\(i\):"—"\}<\/td><td>\$\{inventoryStatus\(i\.quantity\)\}<\/td>/);
 assert.match(app,/emptyRow\(9\);renderPagination\("inventory"/);
});

test('storage markup is CSP-safe: no style attributes, category colours come from CSS classes',()=>{
 // 網站的 Content-Security-Policy 是 style-src 'self'，HTML 內的 style 屬性會被瀏覽器擋下（測試站驗收時發現顏色與組排列失效）。
 const js=read('../inventory-storage.js'),css=read('../inventory-storage.css');
 assert.doesNotMatch(js,/style=/);
 assert.match(js,/el\.style\.setProperty\('--bays',el\.dataset\.bays\)/);
 const palette=JSON.parse(js.match(/const STORAGE_PALETTE=(\[[^\]]+\])/)[1].replaceAll("'",'"'));
 palette.forEach((color,i)=>assert.ok(css.includes(`.storage-tone-${i}{background:${color}}`),`missing .storage-tone-${i}`));
 assert.match(css,/repeat\(var\(--bays,3\),minmax\(150px,1fr\)\)/);
});
