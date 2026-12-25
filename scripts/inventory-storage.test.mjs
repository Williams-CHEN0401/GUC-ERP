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
const remnantMigration=read('../supabase/migrations/20261206200000_inventory_storage_remnant_placements.sql');
const STORAGE_RPCS=/^((generate_storage_layout|save_storage_location|delete_storage_location|set_storage_location_categories|save_storage_assignment|delete_storage_assignment|save_storage_remnant_placement|delete_storage_remnant_placement|save_storage_floor_plan|save_storage_shelf_type|delete_storage_shelf_type)_v1|inventory_storage_read_v3)$/;
const floorMigration=read('../supabase/migrations/20261214100000_inventory_storage_floor_plans.sql');

function gateway(permissions){
 let handler;const calls=[];
 const user={id:id(1),username:'storage_tester',role:'custom_test',is_active:true,permissions};
 const c=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,console,Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gatewaySource,c);c.currentUser=withWebsiteAccess(async()=>user);
 c.get=c.getAll=async()=>[];c.db=async()=>Response.json([],{status:201});
 c.rpc=async(name,args)=>{calls.push({name,args:JSON.parse(JSON.stringify(args))});return name==='inventory_storage_read_v3'?{locations:[],categories:[],assignments:[],permissions:{manage:true}}:{ok:true};};
 const send=async(operation,payload)=>{const r=await handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation,payload})}));return {status:r.status,body:await r.json()};};
 const get=async(query,headers={})=>{const r=await handler(new Request('https://example.test/inventory-gateway?'+query,{headers}));return {status:r.status,body:await r.json()};};
 return {c,send,get,storageCalls:()=>calls.filter(call=>STORAGE_RPCS.test(call.name))};
}
const manager=()=>gateway([permission('inventory','view','create','update','delete')]);

test('storage operations reuse inventory CREATE/UPDATE/DELETE and pass the acting user id to SQL',async()=>{
 const g=manager();
 for(const [operation,action] of [['create_storage_layout','CREATE'],['create_storage_location','CREATE'],['update_storage_location','UPDATE'],['delete_storage_location','DELETE'],['update_storage_location_categories','UPDATE'],['create_storage_assignment','CREATE'],['update_storage_assignment','UPDATE'],['delete_storage_assignment','DELETE'],['create_storage_remnant_placement','CREATE'],['update_storage_remnant_placement','UPDATE'],['delete_storage_remnant_placement','DELETE']])
  assert.deepEqual({...g.c.operationPermission(operation,{id:id(2)})},{module:'inventory',action},operation);
 const result=await g.send('create_storage_layout',{warehouse_code:' 1f ',warehouse_name:'1F 倉庫',row_codes:['a','b','c'],bays_per_row:3,tiers_per_bay:3});
 assert.equal(result.status,201,JSON.stringify(result.body));
 assert.deepEqual(g.storageCalls(),[{name:'generate_storage_layout_v1',args:{p_actor:id(1),p_payload:{warehouse_code:'1F',row_codes:['A','B','C'],bays_per_row:3,tiers_per_bay:3,warehouse_name:'1F 倉庫'}}}]);
});

test('view-only inventory users and other modules cannot change storage',async()=>{
 const payloads={create_storage_layout:{warehouse_code:'1F',row_codes:['A'],bays_per_row:1,tiers_per_bay:1},create_storage_location:{kind:'warehouse',code:'1F'},update_storage_location:{id:id(2),row_version:1,name:'x'},delete_storage_location:{id:id(2),row_version:1},update_storage_location_categories:{location_ids:[id(2)],category_ids:[]},create_storage_assignment:{location_id:id(2),inventory_item_ids:[id(3)]},update_storage_assignment:{id:id(2),row_version:1,is_primary:true},delete_storage_assignment:{id:id(2),row_version:1},create_storage_remnant_placement:{remnant_line_id:id(3),location_id:id(2)},update_storage_remnant_placement:{id:id(2),row_version:1,location_id:id(4)},delete_storage_remnant_placement:{id:id(2),row_version:1}};
 for(const permissions of [[permission('inventory','view')],[permission('pickups','view','create','update','delete'),permission('purchases','view','create','update','delete')]]){
  const g=gateway(permissions);
  for(const [operation,payload] of Object.entries(payloads)){const r=await g.send(operation,payload);assert.equal(r.status,403,operation);}
  assert.deepEqual(g.storageCalls(),[]);
 }
 const updater=gateway([permission('inventory','view','update')]);
 assert.equal((await updater.send('delete_storage_assignment',payloads.delete_storage_assignment)).status,403);
 assert.equal((await updater.send('create_storage_assignment',payloads.create_storage_assignment)).status,403);
 assert.equal((await updater.send('update_storage_assignment',payloads.update_storage_assignment)).status,201);
 assert.equal((await updater.send('create_storage_remnant_placement',payloads.create_storage_remnant_placement)).status,403);
 assert.equal((await updater.send('delete_storage_remnant_placement',payloads.delete_storage_remnant_placement)).status,403);
 assert.equal((await updater.send('update_storage_remnant_placement',payloads.update_storage_remnant_placement)).status,201);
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
  ['delete_storage_assignment',{id:id(2),row_version:'x'}],
  ['create_storage_remnant_placement',{location_id:id(2)}],
  ['create_storage_remnant_placement',{remnant_line_id:'RET-20261204',location_id:id(2)}],
  ['create_storage_remnant_placement',{remnant_line_id:id(3),location_id:'1F-A-1-1'}],
  ['create_storage_remnant_placement',{remnant_line_id:id(3),location_id:id(2),note:'備'.repeat(201)}],
  ['create_storage_remnant_placement',{remnant_line_id:id(3),location_id:id(2),confirm_category_mismatch:1}],
  ['update_storage_remnant_placement',{id:id(2),row_version:0,location_id:id(4)}],
  ['update_storage_remnant_placement',{id:'bad',row_version:1}],
  ['update_storage_remnant_placement',{id:id(2),row_version:1,location_id:''}],
  ['delete_storage_remnant_placement',{id:id(2)}]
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

test('remnant box placements are normalized: one box per call, the line id cannot be changed, note only when sent',async()=>{
 const g=manager();
 assert.equal((await g.send('create_storage_remnant_placement',{remnant_line_id:id(20),location_id:id(7),note:' 左側 ',inventory_item_id:id(9)})).status,201);
 assert.equal((await g.send('update_storage_remnant_placement',{id:id(21),row_version:2,location_id:id(8),confirm_category_mismatch:true,remnant_line_id:id(99)})).status,201);
 assert.equal((await g.send('update_storage_remnant_placement',{id:id(21),row_version:3,note:''})).status,201);
 assert.equal((await g.send('delete_storage_remnant_placement',{id:id(21),row_version:4})).status,201);
 assert.deepEqual(g.storageCalls().map(call=>[call.name,call.args]),[
  ['save_storage_remnant_placement_v1',{p_actor:id(1),p_payload:{confirm_category_mismatch:false,note:'左側',remnant_line_id:id(20),location_id:id(7)}}],
  ['save_storage_remnant_placement_v1',{p_actor:id(1),p_payload:{confirm_category_mismatch:true,id:id(21),row_version:2,location_id:id(8)}}],
  ['save_storage_remnant_placement_v1',{p_actor:id(1),p_payload:{confirm_category_mismatch:false,note:'',id:id(21),row_version:3}}],
  ['delete_storage_remnant_placement_v1',{p_actor:id(1),p_id:id(21),p_row_version:4}]
 ]);
});

test('pickup and purchase viewers can read the map; history needs inventory; other modules are denied',async()=>{
 for(const module of ['pickups','purchases','inventory']){
  const g=gateway([permission(module,'view')]),r=await g.get('scope=inventory_storage');
  assert.equal(r.status,200,module);assert.deepEqual(g.storageCalls(),[{name:'inventory_storage_read_v3',args:{p_actor:id(1),p_filters:{}}}]);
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
  assert.deepEqual(p.storageCalls(),[{name:'inventory_storage_read_v3',args:{p_actor:id(1),p_filters:{}}}],module);
  const options=gateway([permission(module,'view','create')]),choices=await options.get('scope=transactions&options_only=1');
  assert.equal(choices.status,200);assert.ok(!Object.hasOwn(choices.body,'inventory_storage'),'option refresh stays reference-only');assert.deepEqual(options.storageCalls(),[]);
 }
 const failing=gateway([permission('pickups','view')]);failing.c.rpc=async name=>{if(name==='inventory_storage_read_v3')throw Error('relation does not exist');return {};};
 const degraded=await failing.get('scope=transactions');assert.equal(degraded.status,200);assert.ok(degraded.body.errors.some(error=>error.dataset==='inventory_storage'));
});

test('audit grouping and labels cover the new tables without changing existing module lists',()=>{
 const g=manager();
 assert.equal(g.c.auditOperation('create_storage_assignment',{location_id:id(2)}).entityType,'inventory_storage_assignments');
 assert.equal(g.c.auditOperation('update_storage_location_categories',{}).entityType,'inventory_storage_location_categories');
 assert.equal(g.c.auditOperation('create_storage_layout',{}).entityType,'inventory_storage_locations');
 assert.equal(g.c.auditOperation('save_item_alias',{}).entityType,'supplier_item_aliases');
 for(const operation of ['create_storage_remnant_placement','update_storage_remnant_placement','delete_storage_remnant_placement'])assert.equal(g.c.auditOperation(operation,{}).entityType,'inventory_storage_remnant_placements',operation);
 const gatewayEntities=JSON.parse(gatewayTs.match(/const AUDIT_ENTITIES:Record<string,string\[\]>=(\{.*?\});/)[1]);
 const ui=read('../audit-ui.js'),uiModules=JSON.parse(ui.match(/exports\.AUDIT_MODULES = (\{.*?\});/)[1]);
 assert.deepEqual(uiModules,gatewayEntities);
 for(const table of ['inventory_storage_locations','inventory_storage_location_categories','inventory_storage_assignments','inventory_storage_remnant_placements'])assert.ok(gatewayEntities.inventory.includes(table));
 for(const label of ['倉儲位置','層規劃種類','品項上架位置','快速建立倉庫','移除品項位置','餘料箱位置','指定餘料箱位置','修改餘料箱位置','移除餘料箱位置'])assert.ok(ui.includes(label),label);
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

const deliveryItems={i1:{id:'i1',code:'CM012',name:'攝影機 <4MP>',unit:'台',stockStatus:'active'},i2:{id:'i2',code:'CB001',name:'網路線',unit:'箱',stockStatus:'active'},i3:{id:'i3',code:'OLD9',name:'停用品',unit:'個',stockStatus:'inactive'}};
test('receipt delivery dialog lists each item once with its quantity and suggested shelves, or a place shortcut',()=>{
 const c=frontendContext(sampleStorage()),find=key=>deliveryItems[key];
 const lines=[{itemId:'i1',quantity:2,quantityUnit:'package'},{itemId:'i2',quantity:1,quantityUnit:'package'},{itemId:'i1',quantity:3,quantityUnit:'package'},{itemId:'i2',quantity:30.5,quantityUnit:'meter'},{itemId:'i3',quantity:1,quantityUnit:'package'},{itemId:'',quantity:9}];
 const html=c.storageReceiptDeliveryHtml(c.storageCurrentIndex(),lines,find);
 assert.equal(html.match(/<li>/g).length,3,'one row per item, duplicate lines merged');
 assert.ok(html.includes('攝影機 &lt;4MP&gt;')&&!html.includes('<4MP>'),'item text is escaped');
 assert.ok(html.includes('<span class="storage-delivery-qty">5 台</span>'));
 assert.ok(html.includes('<span class="storage-delivery-qty">1 箱＋30.5 米</span>'),'cable metres are summed separately');
 assert.ok(html.includes(`建議上架：<button type="button" class="storage-link" data-storage-open="${id(4)}">1F-A-1-1</button>（主要位置）、<button type="button" class="storage-link" data-storage-open="${id(5)}">1F-A-1-2</button>`),'same hint as the receipt lines, primary first');
 assert.ok(html.includes('建議上架：尚未指定位置　<button type="button" class="storage-link" data-storage-place="i2">指定位置</button>'));
 assert.doesNotMatch(html,/data-storage-place="i3"/,'inactive items get no shortcut');
 assert.ok(html.includes('2 個品項尚未指定位置'));
 assert.equal(c.storageReceiptDeliveryHtml(c.storageCurrentIndex(),[{itemId:'i1',quantity:1}],find).includes('1 個品項都已指定位置'),true);
 assert.equal(c.storageReceiptDeliveryHtml(c.storageCurrentIndex(),[],find),'');
 const viewer=sampleStorage();viewer.permissions={manage:false};c.state.inventoryStorage=viewer;
 assert.doesNotMatch(c.storageReceiptDeliveryHtml(c.storageCurrentIndex(),lines,find),/data-storage-place/,'purchasers without inventory CREATE only see the hint');
 c.state.inventoryStorage={...sampleStorage(),locations:[],assignments:[]};
 assert.doesNotMatch(c.storageReceiptDeliveryHtml(c.storageCurrentIndex(),lines,find),/data-storage-place/,'no shortcut before any warehouse exists');
});

test('item detail lists every location with the primary mark, notes and inactive warnings',()=>{
 const storage=sampleStorage();
 storage.locations.push(loc(7,6,'bay','1','1F-B-1',{effective_active:false}),loc(8,7,'tier','1','1F-B-1-1',{effective_active:false}));
 storage.assignments[0].note='靠走道';storage.assignments.push({id:id(42),location_id:id(8),inventory_item_id:'i1',is_primary:false,note:'上層 <紙箱>',row_version:1});
 const c=frontendContext(storage),index=c.storageCurrentIndex(),html=c.storageItemDetailHtml(index,{id:'i1',stockStatus:'active'});
 assert.deepEqual([...html.matchAll(/data-storage-jump="([^"]+)"[^>]*>([^<]+)</g)].map(m=>[m[1],m[2]]),[[id(4),'1F-A-1-1'],[id(5),'1F-A-1-2'],[id(8),'1F-B-1-1']]);
 assert.ok(html.includes('存放位置（3）'));
 const rows=html.split('<li>').slice(1);
 assert.ok(rows[0].includes('★主要位置')&&!rows[1].includes('★主要位置')&&!rows[2].includes('★主要位置'),'only the primary location is marked, and it comes first');
 assert.ok(rows[0].includes('<small>1F 倉庫 › A 排 › 第 1 組 › 第 1 層</small>'));
 assert.ok(rows[1].includes('備註：靠走道'));assert.ok(rows[2].includes('備註：上層 &lt;紙箱&gt;'));
 assert.ok(rows[2].includes('位置已停用，請移架')&&!rows[0].includes('位置已停用'));
 assert.doesNotMatch(html,/<(input|select|textarea)\b|\bname=|type="submit"|style=/,'the block adds no form fields, so the item save payload is unchanged');
 const none=c.storageItemDetailHtml(index,{id:'none',stockStatus:'active'});
 assert.ok(none.includes('存放位置（0）')&&none.includes('尚未指定位置（未上架）'));assert.match(none,/data-storage-place="none"/);
 assert.doesNotMatch(c.storageItemDetailHtml(index,{id:'none',stockStatus:'inactive'}),/data-storage-place/);
});

test('storage stock text adds cable loose metres, and the empty-shelf hint needs both units at zero',()=>{
 const c=frontendContext(sampleStorage());
 assert.equal(c.storageStockText({quantity:5,unit:'台'}),'5 台');
 assert.equal(c.storageStockText({quantity:5,unit:'台',looseMeters:0}),'5 台','items without loose metres read the same as before');
 assert.equal(c.storageStockText({quantity:0,unit:'箱',looseMeters:120}),'0 箱＋散料 120 米');
 assert.equal(c.storageStockText({quantity:2,unit:'箱',looseMeters:12.25}),'2 箱＋散料 12.25 米');
 assert.equal(c.storageStockText({quantity:3,unit:''}),'3');
 assert.equal(c.storageOutOfStock({quantity:0,unit:'台'}),true);
 assert.equal(c.storageOutOfStock({quantity:0,unit:'箱',looseMeters:0}),true);
 assert.equal(c.storageOutOfStock({quantity:0,unit:'箱',looseMeters:120}),false,'a cable with only loose metres left is still on the shelf');
 assert.equal(c.storageOutOfStock({quantity:1,unit:'箱'}),false);
 assert.equal(c.storageOutOfStock(undefined),false);
 for(const pattern of [/｜庫存 \$\{esc\(storageStockText\(i\)\)\}<\/small><\/span>\$\{canPlace\?/,/｜庫存 \$\{esc\(storageStockText\(i\)\)\}\$\{where\?/,/<div class="storage-item-qty">\$\{it\?esc\(storageStockText\(it\)\):''\}<\/div>/,/\$\{storageOutOfStock\(it\)\?'<span class="storage-tag is-inactive">架上應已無貨，可移除位置<\/span>':''\}/])assert.match(frontend,pattern);
 assert.doesNotMatch(frontend,/esc\(i\.quantity\)|esc\(it\.quantity\)|Number\(it\.quantity\)===0/,'unassigned list, tier panel and assign dialog all use the shared stock text');
});

function fakeNode(extra={}){const node={dataset:{},attributes:{},innerHTML:'',hidden:false,setAttribute(name,value){this.attributes[name]=value;},...extra};return node;}
test('delivery dialog and item modal blocks are inserted once, refreshed in place and hidden without data',()=>{
 const c=frontendContext(sampleStorage()),receiptSource=read('../receipt-documents.js');
 for(const name of ['receiptSourceRows','receiptDocumentRows','validReceiptLine'])vm.runInContext(receiptSource.split('\n').find(line=>line.startsWith(`function ${name}(`)),c);
 c.state.inventory=Object.values(deliveryItems);
 c.state.receipts=[{id:'r2',documentId:'d1',lineNo:2,itemId:'i2',quantity:4,quantityUnit:'package'},{id:'r1',documentId:'d1',lineNo:1,itemId:'i1',quantity:2,quantityUnit:'package'},{id:'r3',documentId:'d2',lineNo:1,itemId:'i3',quantity:1},{id:'r4',documentId:'d1',lineNo:3,itemId:'i1',quantity:0}];
 let inserted=null,submitInserted=null;
 const form=fakeNode({before(node){inserted=node;}}),dialog=fakeNode({querySelector:s=>s==='[data-delivery-storage]'?inserted:s==='form'?form:null});dialog.dataset.documentId='d1';
 const submit=fakeNode({before(node){submitInserted=node;}}),modal=fakeNode({dataset:{type:'itemModal',id:'i1'}});
 const modalForm=fakeNode({values:[['name','攝影機']],querySelector:s=>s==='[data-item-storage]'?submitInserted:s===':scope > .form-submit'?submit:null});
 c.document={querySelector:s=>({'#receiptDeliveryDialog':dialog,'#simpleModal':modal,'#modalForm':modalForm})[s]||null,createElement:()=>fakeNode()};
 c.FormData=class{constructor(f){return f.values;}};c.URLSearchParams=URLSearchParams;
 c.refreshReceiptDeliveryStorage();
 assert.equal(inserted.className,'receipt-delivery-storage');assert.equal(inserted.hidden,false);
 assert.deepEqual(inserted.innerHTML.match(/storage-code">[^<]+/g),['storage-code">CM012','storage-code">CB001'],'only lines of this receipt, in line order, zero-quantity lines skipped');
 assert.ok(inserted.innerHTML.includes('<span class="storage-delivery-qty">2 台</span>'));
 dialog.dataset.documentId='d2';c.refreshReceiptDeliveryStorage();assert.ok(inserted.innerHTML.includes('OLD9'),'reopening for another receipt refreshes the same block');
 c.state.inventoryStorage=undefined;c.refreshReceiptDeliveryStorage();assert.equal(inserted.hidden,true,'hidden when storage data is unavailable');
 c.state.inventoryStorage=sampleStorage();c.refreshItemModalStorage();
 assert.equal(submitInserted.className,'span-2 storage-item-detail');assert.ok(submitInserted.innerHTML.includes('存放位置（2）'));assert.equal(modalForm._storageBaseline,'name=%E6%94%9D%E5%BD%B1%E6%A9%9F');
 modalForm.values=[['name','改過']];c.refreshItemModalStorage();assert.equal(modalForm._storageBaseline,'name=%E6%94%9D%E5%BD%B1%E6%A9%9F','baseline is taken once, when the block is first inserted');
 modal.dataset.type='pickupModal';c.refreshItemModalStorage();assert.equal(submitInserted.hidden,true,'other modals never show the block');
});

test('delivery dialog and item detail wiring reuses the storage links and leaves forms, receipts and the gateway untouched',()=>{
 const delivery=read('../receipt-delivery.js');
 assert.match(delivery,/if\(typeof refreshReceiptDeliveryStorage==='function'\)refreshReceiptDeliveryStorage\(\);\r?\n if\(site\.open\)site\.close\(\);if\(!first\.open\)first\.showModal\(\);/);
 assert.match(frontend,/refreshTransactionStorageLabels\(\);refreshAdjustStorageHint\(\);refreshReceiptDeliveryStorage\(\);refreshItemModalStorage\(\);/,'storage reloads refresh both blocks');
 assert.match(frontend,/\[data-transaction-storage\],\[data-transaction-alias\],\[data-item-storage\]/,'the modal observer ignores its own block');
 assert.match(frontend,/if\(place\.closest\('dialog'\)\|\|!onInventoryPage\(\)\)\{openPlaceDialog\(mainView,place\.dataset\.storagePlace\);return;\}/,'a place shortcut inside the delivery dialog opens the dropdown picker on top');
 assert.match(frontend,/if\(onInventoryPage\(\)&&!jump\.closest\('dialog'\)\)\{if\(!leaveItemModal\(jump\)\)return;showMainTab\(\);selectTier\(mainView,jump\.dataset\.storageJump\);\}else openReadonlyMap\(jump\.dataset\.storageJump\);/);
 assert.match(frontend,/confirm\('品項資料尚未儲存，切到倉儲配置後修改內容不會保留。確定前往？'\)/);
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
 for(const rule of ['.storage-badge.is-remnant{','.storage-tag.is-remnant{','.storage-boxes{','.storage-item-detail-boxes{'])assert.ok(css.includes(rule),rule);
});

// 餘料箱：案場餘料入庫的散料，每列一箱（read_v2 的 remnants），逐箱指定放置的層。
const remnantBox=(n,extra={})=>({id:id(n),inventory_item_id:'i2',label:`RET-20261204／第${n-60}箱`,document_id:id(90),document_no:'RET-20261204',return_date:'2026-12-04',line_no:n-60,status:'active',received_meters:100,remaining_meters:80,placement:null,...extra});
function remnantStorage(){
 const s=sampleStorage();
 s.remnants=[remnantBox(61),remnantBox(62,{remaining_meters:35.5,placement:{id:id(71),location_id:id(5),note:'靠牆 <箱>',row_version:2}}),remnantBox(63,{remaining_meters:0,placement:{id:id(72),location_id:id(4),note:'',row_version:1}}),remnantBox(64,{status:'cancelled',placement:{id:id(73),location_id:id(5),note:'',row_version:1}}),remnantBox(65,{remaining_meters:0})];
 return s;
}
const cable={id:'i2',code:'CB001',name:'Cat6 網路線',brand:'',model:'',stockStatus:'active'};

test('remnant boxes are indexed per tier and per item; only active boxes with metres left are unplaced',()=>{
 const c=frontendContext(remnantStorage()),index=c.storageCurrentIndex();
 assert.equal(index.box(id(62)).label,'RET-20261204／第2箱');
 assert.deepEqual(Array.from(index.boxesAt(id(5)),r=>r.id),[id(62),id(64)]);
 assert.deepEqual(Array.from(index.boxesAt(id(4)),r=>r.id),[id(63)]);
 assert.equal(index.boxesOf('i2').length,5);
 assert.deepEqual(Array.from(index.unplacedBoxes(),r=>r.id),[id(61)],'used-up, cancelled and already placed boxes are not offered');
 assert.equal(c.storageRemnantText(index.box(id(62))),'RET-20261204／第2箱｜剩 35.5 米');
 assert.equal(c.storageRemnantState(index.box(id(62))),'');
 assert.equal(c.storageRemnantState(index.box(id(63))),'已用完，可移除位置');
 assert.equal(c.storageRemnantState(index.box(id(64))),'入庫單已取消，可移除位置');
 assert.equal(c.storageCanPlaceBox(index,index.box(id(61))),true);
 assert.equal(c.storageCanPlaceBox(index,index.box(id(62))),false,'placed boxes are moved, not placed again');
 const viewer=remnantStorage();viewer.permissions={manage:false};
 assert.equal(c.storageCanPlaceBox(c.storageIndex(viewer),index.box(id(61))),false,'needs inventory CREATE');
 assert.equal(c.storageIndex(sampleStorage()).unplacedBoxes().length,0,'read_v1 data without remnants still works');
});

test('search finds placed remnant boxes by item, receipt number, box label or tier code',()=>{
 const c=frontendContext(remnantStorage()),index=c.storageCurrentIndex(),items=[{id:'i1',code:'CM012',name:'攝影機',brand:'',model:''},cable];
 const byDoc=c.storageSearch(index,items,'ret-20261204');
 assert.equal(byDoc.results.length,1);assert.equal(byDoc.results[0].item.id,'i2');
 assert.deepEqual(Array.from(byDoc.results[0].boxes,r=>r.id),[id(62),id(63),id(64)],'unplaced boxes are listed under 未上架 instead');
 assert.deepEqual([...byDoc.tiers].sort(),[id(4),id(5)].sort());
 const byLabel=c.storageSearch(index,items,'RET-20261204/第2箱');assert.deepEqual(Array.from(byLabel.results[0].boxes,r=>r.id),[id(62)],'full-width slash matches after NFKC');
 const byItem=c.storageSearch(index,items,'cat6');assert.equal(byItem.results[0].boxes.length,3);assert.equal(byItem.results[0].assignments.length,0);
 const byPath=c.storageSearch(index,items,'1F-A-1-2');assert.deepEqual(Array.from(byPath.results,r=>[r.item.id,Array.from(r.assignments,a=>a.id),Array.from(r.boxes,b=>b.id)]),[['i2',[],[id(62),id(64)]],['i1',[id(40)],[]]],'sorted by item code (CB001, CM012)');
});

test('item detail and site-return lines show each box with its shelf, remaining metres and a place shortcut',()=>{
 const c=frontendContext(remnantStorage()),index=c.storageCurrentIndex(),html=c.storageItemDetailHtml(index,cable);
 assert.ok(html.includes('餘料箱（5）'));
 assert.ok(html.includes(`<button type="button" class="storage-link" data-storage-place-box="${id(61)}">指定位置</button>`));
 assert.equal(html.match(/data-storage-place-box=/g).length,1,'only the unplaced box with metres left gets a shortcut');
 assert.ok(html.includes(`data-storage-jump="${id(5)}"`)&&html.includes(`data-storage-jump="${id(4)}"`));
 assert.ok(html.includes('RET-20261204／第2箱｜剩 35.5 米｜2026-12-04 入庫'));assert.ok(html.includes('備註：靠牆 &lt;箱&gt;'));assert.ok(!html.includes('<箱>'));
 assert.ok(html.includes('已用完，可移除位置')&&html.includes('入庫單已取消，可移除位置'));
 assert.doesNotMatch(html,/<(input|select|textarea)\b|\bname=|type="submit"|style=/);
 assert.ok(!c.storageItemDetailHtml(index,{id:'i1',stockStatus:'active'}).includes('餘料箱'),'items without boxes look the same as before');
 assert.equal(c.storageSiteReturnHintHtml(index,index.box(id(62))),`<small class="storage-hint-line">放置位置：<button type="button" class="storage-link" data-storage-open="${id(5)}">1F-A-1-2</button>（RET-20261204／第2箱｜剩 35.5 米）　備註：靠牆 &lt;箱&gt;</small>`);
 assert.equal(c.storageSiteReturnHintHtml(index,index.box(id(61))),`<small class="storage-hint-line">放置位置：尚未指定（RET-20261204／第1箱｜剩 80 米）　<button type="button" class="storage-link" data-storage-place-box="${id(61)}">指定位置</button></small>`);
 assert.ok(c.storageSiteReturnHintHtml(index,index.box(id(63))).includes('；已用完，可移除位置'));
});

test('site-return dialog rows get a placement line only for saved meter boxes of the same item',()=>{
 const c=frontendContext(remnantStorage());
 const row=(lineId,mode,itemId,originalMode)=>{const fields={'[data-return-mode]':{value:mode},'[data-return-item]':{value:itemId}},node=fakeNode({dataset:{lineId,originalMode},output:null});node.append=child=>{node.output=child;};node.querySelector=s=>s==='[data-return-storage]'?node.output:fields[s]||null;return node;};
 const rows=[row(id(62),'meter','i2','meter'),row(id(62),'meter','i1','meter'),row('new-1','meter','i2',''),row('new-2','package','i2',''),row(id(66),'meter','i2','meter'),row(id(61),'package','i2','meter')];
 const dialog=fakeNode({querySelectorAll:s=>s==='.site-return-line'?rows:[]});
 c.document={querySelector:s=>s==='#siteReturnDialog'?dialog:null,createElement:()=>fakeNode()};
 c.refreshSiteReturnStorage();
 assert.equal(rows[0].output.className,'transaction-storage return-storage span-2');assert.ok(rows[0].output.innerHTML.includes('放置位置：<button')&&rows[0].output.innerHTML.includes('1F-A-1-2'));
 assert.equal(rows[1].output,null,'changing the item makes a new box on save, so the old shelf is not shown');
 assert.equal(rows[2].output.innerHTML,'<small class="storage-hint-line">放置位置：儲存後可逐箱指定</small>');
 assert.equal(rows[3].output,null,'package rows are placed with the item, not per box');
 assert.equal(rows[4].output,null,'legacy or fully used boxes without a shelf show nothing');
 assert.equal(rows[5].output,null,'switching a box back to package units hides its line');
 rows[0].dataset.lineId=id(61);c.state.inventoryStorage=remnantStorage();c.refreshSiteReturnStorage();
 assert.ok(rows[0].output.innerHTML.includes(`data-storage-place-box="${id(61)}"`),'the same block is refreshed in place');
 c.state.inventoryStorage=undefined;c.refreshSiteReturnStorage();assert.equal(rows[0].output.hidden,true);assert.equal(rows[2].output.hidden,true,'nothing is shown before storage data loads');
});

test('remnant placement wiring reuses the storage shortcuts and the site-return dialog only gains a refresh call',()=>{
 const siteReturns=read('../site-returns.js');
 assert.match(siteReturns,/for\(const l of d\?\.lines\|\|\[\{\}\]\)addLine\(l\);\r?\n  if\(typeof refreshSiteReturnStorage==='function'\)refreshSiteReturnStorage\(\);\r?\n/);
 assert.match(siteReturns,/is_remnant_box:quantity_unit==='meter'&&!legacy/,'each saved meter row is still its own box');
 assert.match(frontend,/refreshReceiptDeliveryStorage\(\);refreshItemModalStorage\(\);refreshSiteReturnStorage\(\);/);
 assert.match(frontend,/if\(placeBox\.closest\('dialog'\)\|\|!onInventoryPage\(\)\)\{openBoxPlaceDialog\(mainView,placeBox\.dataset\.storagePlaceBox\);return;\}/,'a shortcut inside the return dialog opens the dropdown picker on top');
 assert.match(frontend,/event\.target\.closest\('#siteReturnForm \.site-return-line'\)\)queueMicrotask\(refreshSiteReturnStorage\)/);
 assert.match(frontend,/await write\('create_storage_remnant_placement',\{remnant_line_id:/);
});

// 未上架清單勾選多筆，一次指定到同一層：品項一次送出（gateway 每次最多 20 筆），餘料箱逐箱送出。
test('ticked items and boxes are summarised, pruned after reload and checked per tier like single placement',()=>{
 const c=frontendContext(remnantStorage()),index=c.storageCurrentIndex(),limit=vm.runInContext('STORAGE_SELECT_LIMIT',c);
 assert.equal(limit,20);
 assert.equal(Number(gatewayTs.match(/storageIds\(payload\.inventory_item_ids,1,(\d+),"品項"\)/)[1]),limit,'the selection limit matches the gateway batch limit');
 assert.equal(c.storageSelectionText(3,2),'3 個品項、2 箱餘料');assert.equal(c.storageSelectionText(1,0),'1 個品項');assert.equal(c.storageSelectionText(0,4),'4 箱餘料');assert.equal(c.storageSelectionText(0,0),'');
 const items=[{id:'i1',stockStatus:'active'},{id:'i3',stockStatus:'active'},{id:'i4',stockStatus:'inactive'}];
 const selected={items:new Set(['i1','i3','i4','gone']),boxes:new Set([id(61),id(62),id(65),'missing'])};
 c.storagePruneSelection(index,items,selected);
 assert.deepEqual([...selected.items],['i3'],'placed, inactive and deleted items drop out');
 assert.deepEqual([...selected.boxes],[id(61)],'placed, used-up and missing boxes drop out');
 assert.equal(c.storageTierPlaceState(index,id(4),[],['cam']),'suggested');
 assert.equal(c.storageTierPlaceState(index,id(4),['i3'],['cam','net']),'placeable','one mismatching category still allows placing after a warning');
 assert.equal(c.storageTierPlaceState(index,id(5),[],['net']),'suggested','unplanned tier accepts any category');
 assert.equal(c.storageTierPlaceState(index,id(5),['i3','i1'],['cam']),'blocked','a tier that already holds one of the items is blocked');
 assert.equal(c.storageTierPlaceState(index,id(6),[],[]),'blocked','inactive locations are blocked');
});

test('unplaced lists get checkboxes, a select-all and one batch placement path shared with the dropdown picker',()=>{
 assert.match(frontend,/const check=\(kind,id\)=>canPlace\?`<label class="storage-select"><input type="checkbox" data-st-select="\$\{kind\}"/,'checkboxes only with the place permission');
 assert.match(frontend,/<li>\$\{photo\(i\.id\)\}\$\{check\('items',i\.id\)\}/);assert.match(frontend,/<li>\$\{it\?photo\(it\.id\):''\}\$\{it\?check\('boxes',r\.id\):''\}/);
 assert.match(frontend,/data-st-select-all="items"/);assert.match(frontend,/data-st-select-all="boxes"/);
 assert.match(frontend,/<div class="storage-select-scope"><label class="storage-select-all"[^`]*<div class="storage-select-bar" data-st-select-bar hidden>[^`]*<\/div><\/div><\/section>/,'the sticky action bar only covers the lists, never the section title or filters');
 assert.match(frontend,/if\(set\.size>=STORAGE_SELECT_LIMIT\)\{input\.checked=false;limitToast\(kind\);return;\}/,'ticking past the limit is refused');
 assert.match(frontend,/await write\('create_storage_assignment',\{location_id:tierId,inventory_item_ids:pl\.items,confirm_category_mismatch:mismatch\}\)/,'items go in one call (one transaction)');
 assert.match(frontend,/for\(const id of pl\.boxes\)\{await write\('create_storage_remnant_placement',\{remnant_line_id:id,location_id:tierId,confirm_category_mismatch:mismatch\}\);done\.boxes\+\+;view\.selected\.boxes\.delete\(id\);\}/,'boxes one by one; placed boxes leave the selection');
 assert.match(frontend,/if\(!done\.items&&!done\.boxes\)throw failure;/,'nothing written keeps the picker open with the error');
 assert.match(frontend,/function openPlaceDialog\(view,itemId\)\{openSelectionDialog\(view,\{items:\[itemId\],boxes:\[\]\}\);\}/);
 assert.match(frontend,/function openBoxPlaceDialog\(view,boxId\)\{openSelectionDialog\(view,\{items:\[\],boxes:\[boxId\]\}\);\}/);
 assert.match(frontend,/if\(action==='select-place'\)\{const placing=selectionPlacing\(view\);if\(placing\)startSelection\(view,placing\);\}/);
 assert.doesNotMatch(frontend,/remnantId|placing\.itemId/,'single placements use the same items/boxes shape');
});

test('storage form controls follow the site form styles (fields, focus ring, 20px green checkboxes, selected rows)',()=>{
 const css=read('../inventory-storage.css');
 assert.match(css,/\.storage-form input:not\(\[type=checkbox\]\):not\(\[type=radio\]\),\.storage-form select,\.storage-form textarea\{[^}]*min-height:46px;padding:9px 11px;border:1px solid #cdd2c3;border-radius:5px;/);
 assert.match(css,/\.storage-form :is\(input:not\(\[type=checkbox\]\):not\(\[type=radio\]\),select,textarea\):focus\{border-color:#849573;box-shadow:0 0 0 3px #e7ecdd\}/);
 assert.match(css,/\.storage-view input\[type=checkbox\],\.storage-dialog :is\(input\[type=checkbox\],input\[type=radio\]\)\{[^}]*width:20px;height:20px;[^}]*accent-color:var\(--green-800,#4b6047\)/);
 assert.match(css,/\.storage-unassigned-filters select\{[^}]*border:1px solid #cdd2c3;border-radius:5px;/);
 assert.match(css,/\.storage-unassigned-list li:has\(input:checked\),\.storage-pick:has\(input:checked\)\{background:#eaf0e1\}/);
 assert.doesNotMatch(css,/#cfd5c6|\{width:auto\}/,'no leftover browser-default sizing or off-palette borders');
 assert.match(frontend,/<label class="search storage-unassigned-search">⌕<input type="search" data-st-unassigned-q/,'the unplaced search uses the site search field');
});

test('remnant migration adds one private placement table and new functions without replacing existing ones',()=>{
 assert.doesNotMatch(remnantMigration,/create\s+or\s+replace|security\s+definer|drop\s+(table|function)|alter\s+table\s+public\.(site_return|inventory_items|inventory_storage_(locations|assignments))/i);
 assert.match(remnantMigration,/remnant_line_id uuid not null references public\.site_return_lines\(id\) on delete cascade/);
 assert.match(remnantMigration,/constraint inventory_storage_remnant_placements_line_key unique \(remnant_line_id\)/);
 assert.match(remnantMigration,/alter table public\.inventory_storage_remnant_placements enable row level security;\r?\nrevoke all on public\.inventory_storage_remnant_placements from public, anon, authenticated;\r?\ngrant select, insert, update, delete on public\.inventory_storage_remnant_placements to service_role;/);
 assert.match(remnantMigration,/create trigger inventory_storage_remnant_placements_form_audit after insert or update or delete on public\.inventory_storage_remnant_placements\r?\n for each row execute function audit_internal\.capture_form\('id'\);/);
 const functions=[...remnantMigration.matchAll(/create function (public\.[a-z0-9_]+)\(/g)].map(m=>m[1]);
 assert.deepEqual(functions,['public.guard_inventory_storage_remnant_placement_v1','public.inventory_storage_read_v2','public.save_storage_remnant_placement_v1','public.delete_storage_remnant_placement_v1']);
 for(const block of remnantMigration.split(/(?=create function )/).slice(1)){const head=block.slice(0,block.indexOf('$$'));assert.match(head,/security invoker set search_path=''/,head.slice(0,80));}
 assert.match(remnantMigration,/grant execute on function public\.inventory_storage_read_v2\(uuid,jsonb\), public\.save_storage_remnant_placement_v1\(uuid,jsonb\),\r?\n public\.delete_storage_remnant_placement_v1\(uuid,uuid,integer\)\r?\n to service_role;/);
 assert.match(remnantMigration,/perform public\.inventory_storage_actor_v1\(p_actor, case when v_id is null then 'CREATE' else 'UPDATE' end\);/);
 assert.match(remnantMigration,/perform public\.inventory_storage_actor_v1\(p_actor,'DELETE'\);/);
 assert.match(remnantMigration,/v_base jsonb := public\.inventory_storage_read_v1\(p_actor, p_filters\)/,'read permissions come from read_v1');
 assert.match(remnantMigration,/raise exception '種類不符：% 不在 % 的規劃種類內，請確認後再放入。'/,'the front end reuses the same confirm-and-retry flow');
 assert.ok(!/inventory_storage_read_v[12]\b/.test(gatewayTs),'the gateway reads through v3 everywhere');
});

// 倉庫平面圖：每個倉庫一張，圖塊＝貨架（對應排）、走道、區域標示；貨架種類＝名稱＋顏色。
const shelfBlock=(n,extra={})=>({kind:'shelf',location_id:id(n),x_cm:250,y_cm:130,width_cm:300,depth_cm:60,rotation:0,...extra});
const floorPayload=(blocks,extra={})=>({warehouse_id:id(1),width_cm:2000,depth_cm:1200,grid_cm:50,blocks,...extra});

test('floor plan and shelf type operations reuse inventory permissions and reach SQL as validated payloads',async()=>{
 const g=manager();
 for(const [operation,payload,action] of [['save_storage_floor_plan',floorPayload([]),'CREATE'],['save_storage_floor_plan',floorPayload([],{row_version:3}),'UPDATE'],['save_storage_shelf_type',{name:'重型貨架',color:'#3274B9'},'CREATE'],['save_storage_shelf_type',{id:id(5),row_version:1,is_active:false},'UPDATE'],['delete_storage_shelf_type',{id:id(5),row_version:1},'DELETE']])
  assert.deepEqual({...g.c.operationPermission(operation,payload)},{module:'inventory',action},operation);
 const blocks=[shelfBlock(2,{id:id(20),shelf_type_id:id(5),label:'  '}),{kind:'aisle',label:' 主走道 ',x_cm:1000,y_cm:300,width_cm:2000,depth_cm:150,rotation:90},{kind:'zone',x_cm:1900,y_cm:1100,width_cm:200,depth_cm:200,rotation:345}];
 assert.equal((await g.send('save_storage_floor_plan',floorPayload(blocks,{row_version:2,grid_cm:25}))).status,201);
 assert.equal((await g.send('save_storage_shelf_type',{name:' 線材架 ',color:'#B7791F',note:'網路線'})).status,201);
 assert.equal((await g.send('delete_storage_shelf_type',{id:id(5),row_version:4})).status,201);
 assert.deepEqual(g.storageCalls(),[
  {name:'save_storage_floor_plan_v1',args:{p_actor:id(1),p_payload:{warehouse_id:id(1),width_cm:2000,depth_cm:1200,grid_cm:25,row_version:2,blocks:[
   {kind:'shelf',x_cm:250,y_cm:130,width_cm:300,depth_cm:60,rotation:0,id:id(20),location_id:id(2),shelf_type_id:id(5),label:''},
   {kind:'aisle',x_cm:1000,y_cm:300,width_cm:2000,depth_cm:150,rotation:90,label:'主走道'},
   {kind:'zone',x_cm:1900,y_cm:1100,width_cm:200,depth_cm:200,rotation:345}]}}},
  {name:'save_storage_shelf_type_v1',args:{p_actor:id(1),p_payload:{name:'線材架',color:'#b7791f',note:'網路線'}}},
  {name:'delete_storage_shelf_type_v1',args:{p_actor:id(1),p_id:id(5),p_row_version:4}}]);
 const viewer=gateway([permission('inventory','view')]),picker=gateway([permission('pickups','view','create','update','delete')]),updater=gateway([permission('inventory','view','update')]);
 for(const h of [viewer,picker]){
  for(const [operation,payload] of [['save_storage_floor_plan',floorPayload([])],['save_storage_shelf_type',{name:'A',color:'#000000'}],['delete_storage_shelf_type',{id:id(5),row_version:1}]])assert.equal((await h.send(operation,payload)).status,403,operation);
  assert.deepEqual(h.storageCalls(),[]);
 }
 assert.equal((await updater.send('save_storage_floor_plan',floorPayload([]))).status,403,'creating the first plan needs CREATE');
 assert.equal((await updater.send('save_storage_floor_plan',floorPayload([],{row_version:1}))).status,201,'changing a plan needs UPDATE');
});

test('malformed floor plans and shelf types are rejected before SQL',async()=>{
 const g=manager(),many=Array.from({length:501},(_,i)=>({kind:'zone',x_cm:100,y_cm:100,width_cm:50,depth_cm:50,rotation:0,label:String(i)}));
 for(const [operation,payload] of [
  ['save_storage_floor_plan',{...floorPayload([]),warehouse_id:'1F'}],
  ['save_storage_floor_plan',floorPayload([],{width_cm:99})],
  ['save_storage_floor_plan',floorPayload([],{depth_cm:'1200'})],
  ['save_storage_floor_plan',floorPayload([],{grid_cm:20})],
  ['save_storage_floor_plan',floorPayload([],{row_version:0})],
  ['save_storage_floor_plan',floorPayload('[]')],
  ['save_storage_floor_plan',floorPayload(many)],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{kind:'door'})])],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{rotation:10})])],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{rotation:360})])],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{width_cm:9})])],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{x_cm:10.5})])],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{location_id:'A'})])],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{shelf_type_id:'重型'})])],
  ['save_storage_floor_plan',floorPayload([shelfBlock(2,{id:'block-1'})])],
  ['save_storage_floor_plan',floorPayload([{kind:'aisle',location_id:id(2),x_cm:100,y_cm:100,width_cm:100,depth_cm:100,rotation:0}])],
  ['save_storage_floor_plan',floorPayload([{kind:'zone',x_cm:100,y_cm:100,width_cm:100,depth_cm:100,rotation:0,label:'區'.repeat(41)}])],
  ['save_storage_shelf_type',{name:'',color:'#000000'}],
  ['save_storage_shelf_type',{name:'名'.repeat(41),color:'#000000'}],
  ['save_storage_shelf_type',{name:'重型',color:'red'}],
  ['save_storage_shelf_type',{name:'重型',color:'#00000'}],
  ['save_storage_shelf_type',{name:'重型',color:'#000000',note:'備'.repeat(201)}],
  ['save_storage_shelf_type',{id:id(5),row_version:0,name:'重型'}],
  ['save_storage_shelf_type',{id:id(5),row_version:1,is_active:'false'}],
  ['delete_storage_shelf_type',{id:'x',row_version:1}],
 ]){const r=await g.send(operation,payload);assert.equal(r.status,400,`${operation} ${JSON.stringify(payload).slice(0,120)}`);}
 assert.deepEqual(g.storageCalls(),[]);
});

test('audit groups the floor plan and shelf type writes under their own tables',()=>{
 const g=manager();
 assert.equal(g.c.auditOperation('save_storage_floor_plan',floorPayload([])).entityType,'inventory_storage_floor_plans');
 for(const operation of ['save_storage_shelf_type','delete_storage_shelf_type'])assert.equal(g.c.auditOperation(operation,{id:id(5)}).entityType,'inventory_storage_shelf_types',operation);
 const gatewayEntities=JSON.parse(gatewayTs.match(/const AUDIT_ENTITIES:Record<string,string\[\]>=(\{.*?\});/)[1]),ui=read('../audit-ui.js');
 for(const table of ['inventory_storage_shelf_types','inventory_storage_floor_plans','inventory_storage_floor_blocks'])assert.ok(gatewayEntities.inventory.includes(table),table);
 for(const label of ['貨架種類','倉庫平面圖','平面圖圖塊','儲存倉庫平面圖','儲存貨架種類','刪除貨架種類'])assert.ok(ui.includes(label),label);
});

function floorStorage(){
 const s=sampleStorage();
 s.locations.push(loc(7,1,'row','C','1F-C'),loc(8,7,'bay','1','1F-C-1'),loc(9,7,'bay','2','1F-C-2'),loc(10,8,'tier','1','1F-C-1-1'));
 s.shelf_types=[{id:id(50),name:'重型貨架',color:'#3274b9',sort_order:1,is_active:true,row_version:1},{id:id(51),name:'線材架',color:'#f0c36d',sort_order:2,is_active:false,row_version:1}];
 s.floor_plans=[{warehouse_id:id(1),width_cm:2000,depth_cm:1200,grid_cm:50,row_version:3,blocks:[{id:id(60),...shelfBlock(2,{shelf_type_id:id(50)})}]}];
 return s;
}

test('floor geometry: rotated extents, floor bounds, overlap and grid snapping match the database rules',()=>{
 const c=frontendContext(floorStorage()),near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} ≈ ${b}`);
 const e90=c.storageBlockExtents({width_cm:300,depth_cm:60,rotation:90});near(e90.hx,30);near(e90.hy,150);
 const e45=c.storageBlockExtents({width_cm:300,depth_cm:60,rotation:45});near(e45.hx,360/2*Math.SQRT1_2);
 assert.equal(c.storageBlockInside({x_cm:150,y_cm:30,width_cm:300,depth_cm:60,rotation:0},2000,1200),true,'touching the walls is inside');
 assert.equal(c.storageBlockInside({x_cm:1990,y_cm:600,width_cm:300,depth_cm:60,rotation:0},2000,1200),false,'same case as the SQL "超出地板範圍" check');
 assert.equal(c.storageBlockInside({x_cm:30,y_cm:150,width_cm:300,depth_cm:60,rotation:90},2000,1200),true,'a shelf turned 90° uses its rotated outline');
 const a={kind:'shelf',x_cm:250,y_cm:130,width_cm:300,depth_cm:60,rotation:0};
 assert.equal(c.storageBlocksOverlap(a,{...a,y_cm:190}),false,'edge to edge is not an overlap');
 assert.equal(c.storageBlocksOverlap(a,{...a,y_cm:180}),true);
 assert.equal(c.storageBlocksOverlap(a,{...a,x_cm:450,y_cm:130,rotation:90}),false,'separated along the long axis');
 assert.equal(c.storageBlocksOverlap(a,{...a,x_cm:360,y_cm:180,rotation:45}),true,'a 45° shelf crossing the corner overlaps');
 const zone={kind:'zone',x_cm:250,y_cm:130,width_cm:400,depth_cm:400,rotation:0};
 assert.equal(c.storageFloorOverlaps([a,{...a,y_cm:180},zone]).length,1,'zones may cover shelves; shelves and aisles may not overlap');
 assert.deepEqual({...c.storageFloorPlace(a,263,141,2000,1200,50)},{x_cm:250,y_cm:130},'the outline corner snaps to the grid');
 assert.deepEqual({...c.storageFloorPlace(a,-500,5000,2000,1200,50)},{x_cm:150,y_cm:1170},'dragging stops at the walls');
 assert.equal(c.storageTextColor('#3274b9'),'#ffffff');assert.equal(c.storageTextColor('#f0c36d'),'#26302a');assert.equal(c.storageColor('red'),'#9a9584');
 assert.match(c.storageSwatchSvg('#3274B9'),/<rect width="12" height="12" rx="3" fill="#3274b9"\/>/,'colours are SVG fill attributes, not style attributes');
});

test('auto layout, appended shelves and the save payload follow the plan rules',()=>{
 const c=frontendContext(floorStorage()),index=c.storageCurrentIndex();
 assert.equal(index.plan(id(1)).row_version,3);assert.equal(index.plan(id(9)),null);assert.equal(index.shelfType(id(50)).name,'重型貨架');
 const auto=c.storageFloorAuto(index,id(1));
 assert.deepEqual([...auto.blocks].map(b=>`${b.kind}:${b.location_id||b.label}@${b.x_cm},${b.y_cm} ${b.width_cm}x${b.depth_cm}`),[`shelf:${id(2)}@150,130 100x60`,'aisle:走道@300,235 400x150',`shelf:${id(6)}@150,340 100x60`,'aisle:走道@300,445 400x150',`shelf:${id(7)}@200,550 200x60`],'rows top to bottom with an aisle between; 100 cm per bay');
 assert.equal(auto.width_cm,600);assert.equal(auto.depth_cm,700);
 assert.ok(auto.blocks.every(b=>c.storageBlockInside(b,auto.width_cm,auto.depth_cm)));
 assert.equal(c.storageFloorOverlaps(auto.blocks).length,0);
 const draft={warehouse_id:id(1),width_cm:600,depth_cm:400,grid_cm:50,row_version:3,blocks:[{key:'a',id:id(60),...shelfBlock(2)}]};
 const added=c.storageFloorAppend(draft,{key:'n',kind:'shelf',location_id:id(7),shelf_type_id:null,label:'',width_cm:200,depth_cm:60,rotation:0});
 assert.deepEqual([added.x_cm,added.y_cm,draft.depth_cm],[200,340,500],'a new shelf goes one aisle below and the floor grows to fit');
 draft.blocks.push(added,{key:'z',kind:'zone',location_id:null,shelf_type_id:id(50),label:' 出入口 ',x_cm:500.4,y_cm:100,width_cm:100,depth_cm:100,rotation:15});
 assert.deepEqual(JSON.parse(JSON.stringify(c.storageFloorPayload(draft))),{warehouse_id:id(1),width_cm:600,depth_cm:500,grid_cm:50,row_version:3,blocks:[
  {kind:'shelf',label:'',x_cm:250,y_cm:130,width_cm:300,depth_cm:60,rotation:0,id:id(60),location_id:id(2)},
  {kind:'shelf',label:'',x_cm:200,y_cm:340,width_cm:200,depth_cm:60,rotation:0,location_id:id(7)},
  {kind:'zone',label:'出入口',x_cm:500,y_cm:100,width_cm:100,depth_cm:100,rotation:15}]},'no keys, no type on zones, ids only for saved blocks');
 const firstSave=c.storageFloorPayload({...draft,row_version:null});assert.ok(!('row_version' in firstSave),'the first save creates the plan');
 assert.equal(c.storageShelfPlaceState(index,id(2),[],['cam']),'suggested','A has a tier planned for the category');
 assert.equal(c.storageShelfPlaceState(index,id(7),[],['cam']),'suggested','an unplanned tier accepts any category');
 assert.equal(c.storageShelfPlaceState(index,id(6),[],[]),'blocked','inactive rows are blocked');
 assert.equal(c.storageRowCount(index,id(2)),2);
});

test('the inventory page draws an SVG floor plan with shelf colours, a shelf elevation and a desktop-only designer',()=>{
 const css=read('../inventory-storage.css');
 assert.match(frontend,/data-st-mode="floor"[^`]*>平面圖<\/button>[^`]*data-st-mode="list"[^`]*>清單<\/button>/,'view switch between the floor plan and the list');
 assert.match(frontend,/if\(view\.mode==='floor'\)\{renderFloor\(view,wh\);return;\}/,'the list view and its structure editing stay as they were');
 assert.match(frontend,/fill="\$\{fill\}"/,'shelf colour is an SVG fill attribute');
 assert.match(frontend,/<g transform="rotate\(\$\{Number\(b\.rotation\)\|\|0\}\)">/,'blocks rotate around their centre');
 assert.match(frontend,/data-st-shelf="\$\{esc\(b\.location_id\)\}" tabindex="0" role="button"/,'shelves are keyboard reachable');
 assert.match(frontend,/tierHtml\(view,t,\{items:true\}\)/,'the elevation lists items per tier and reuses the tier buttons');
 assert.match(frontend,/canDesign=floor&&!view\.readonly&&!!wh&&!mobile\(\)&&!!\(index\.plan\(view\.warehouseId\)\?p\.update:p\.create\)/,'designing needs CREATE for the first plan, UPDATE afterwards, and a desktop screen');
 assert.match(frontend,/await write\('save_storage_floor_plan',storageFloorPayload\(d\)\)/);
 assert.match(frontend,/if\(view\.design\.dirty&&!confirm\('平面圖尚未儲存，確定放棄這次的修改？'\)\)return false;/,'unsaved designs are not dropped silently');
 assert.match(frontend,/await write\('save_storage_shelf_type',cur\?\{\.\.\.payload,id:cur\.id,row_version:cur\.row_version\}:payload\)/);
 assert.match(frontend,/plan\.querySelectorAll\('\.storage-bays\[data-bays\]'\)\.forEach\(el=>el\.style\.setProperty\('--bays',el\.dataset\.bays\)\);\r?\n \}\r?\n \/\/ 設計中只重畫/,'the elevation sets the bay count through CSSOM as well');
 for(const rule of ['.storage-fp-body{','.storage-fp-front{','.storage-fp-block.is-selected .storage-fp-body{','.storage-fp-block.is-suggested .storage-fp-body{','.storage-fp-block.is-overlap .storage-fp-body,','.storage-elevation{','.storage-tier-items{','.storage-fp-bar{','.storage-type-list{'])assert.ok(css.includes(rule),rule);
 assert.match(css,/vector-effect:non-scaling-stroke/,'outlines keep their width at any zoom');
});

test('floor plan migration adds three private tables and new functions without touching existing ones',()=>{
 assert.doesNotMatch(floorMigration,/create\s+or\s+replace|security\s+definer|drop\s+(table|function)|alter\s+table\s+public\.inventory_storage_(locations|location_categories|assignments|remnant_placements)\b/i);
 const tables=['inventory_storage_shelf_types','inventory_storage_floor_plans','inventory_storage_floor_blocks'];
 for(const table of tables){
  assert.match(floorMigration,new RegExp(`alter table public\\.${table} enable row level security;`));
  assert.match(floorMigration,new RegExp(`create trigger ${table}_form_audit after insert or update or delete on public\\.${table}`));
  assert.match(floorMigration,new RegExp(`create trigger ${table}_increment_row_version before update on public\\.${table}`));
 }
 assert.match(floorMigration,/revoke all on public\.inventory_storage_shelf_types, public\.inventory_storage_floor_plans, public\.inventory_storage_floor_blocks from public, anon, authenticated;/);
 assert.match(floorMigration,/warehouse_id uuid primary key references public\.inventory_storage_locations\(id\) on delete cascade/);
 assert.match(floorMigration,/location_id uuid references public\.inventory_storage_locations\(id\) on delete cascade/,'deleting a row removes its shelf from the plan');
 assert.match(floorMigration,/shelf_type_id uuid references public\.inventory_storage_shelf_types\(id\) on delete restrict/,'a shelf type in use cannot be deleted');
 assert.match(floorMigration,/rotation integer not null default 0 check \(rotation between 0 and 345 and rotation % 15 = 0\)/);
 assert.match(floorMigration,/constraint inventory_storage_floor_blocks_location_key unique \(location_id\) deferrable initially deferred/);
 const functions=[...floorMigration.matchAll(/create function (public\.[a-z0-9_]+)\(/g)].map(m=>m[1]);
 assert.deepEqual(functions,['public.guard_inventory_storage_floor_plan_v1','public.guard_inventory_storage_floor_block_v1','public.inventory_storage_read_v3','public.save_storage_floor_plan_v1','public.save_storage_shelf_type_v1','public.delete_storage_shelf_type_v1']);
 for(const block of floorMigration.split(/(?=create function )/).slice(1)){const head=block.slice(0,block.indexOf('$$'));assert.match(head,/security invoker set search_path=''/,head.slice(0,80));}
 assert.match(floorMigration,/grant execute on function public\.inventory_storage_read_v3\(uuid,jsonb\), public\.save_storage_floor_plan_v1\(uuid,jsonb\),\r?\n public\.save_storage_shelf_type_v1\(uuid,jsonb\), public\.delete_storage_shelf_type_v1\(uuid,uuid,integer\)\r?\n to service_role;/);
 assert.match(floorMigration,/v_base jsonb := public\.inventory_storage_read_v2\(p_actor, p_filters\)/,'read permissions, remnants and history come from read_v2');
 assert.match(floorMigration,/perform public\.inventory_storage_actor_v1\(p_actor, case when v_version is null then 'CREATE' else 'UPDATE' end\);/);
 assert.match(floorMigration,/perform public\.inventory_storage_actor_v1\(p_actor,'DELETE'\);/);
 assert.match(floorMigration,/raise exception '此平面圖已被其他使用者更新，請重新載入。'/,'row_version protects concurrent edits');
});
