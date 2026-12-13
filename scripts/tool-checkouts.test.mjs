// 工具領用單：Gateway 權限（沿用 pickups 模組）、輸入檢查與轉交 SQL 的參數，以及前端與 migration 的關鍵標記。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const gatewaySource=stripTypeScriptTypes(read('../supabase/functions/inventory-gateway/index.ts').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const migration=read('../supabase/migrations/20261213110000_tool_checkouts.sql');
const frontend=read('../tool-checkouts.js'),html=read('../index.html'),permissionsUi=read('../permissions-ui.js'),auditUi=read('../audit-ui.js');
const id=n=>`40000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const permission=(module,...actions)=>({module,...Object.fromEntries(['view','create','update','delete'].map(action=>['can_'+action,actions.includes(action)]))});
const TOOL_RPCS=/^(tool_checkout_read_v1|save_company_tool_v1|delete_company_tool_v1|save_company_vehicle_v1|delete_company_vehicle_v1|save_tool_checkout_v1|return_tool_checkout_v1|delete_tool_checkout_v1)$/;

function gateway(permissions){
 let handler;const calls=[];
 const user={id:id(1),username:'tool_tester',role:'custom_test',is_active:true,permissions};
 const c=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,console,Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gatewaySource,c);c.currentUser=withWebsiteAccess(async()=>user);
 c.get=c.getAll=async()=>[];c.db=async()=>Response.json([],{status:201});
 c.rpc=async(name,args)=>{calls.push({name,args:JSON.parse(JSON.stringify(args))});return name==='tool_checkout_read_v1'?{tools:[],vehicles:[],documents:[],users:[],today:'2026-12-13',permissions:{create:true,update:true,delete:true}}:{ok:true};};
 const send=async(operation,payload)=>{const r=await handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation,payload})}));return {status:r.status,body:await r.json()};};
 const get=async(query,headers={})=>{const r=await handler(new Request('https://example.test/inventory-gateway?'+query,{headers}));return {status:r.status,body:await r.json()};};
 return {c,send,get,toolCalls:()=>calls.filter(call=>TOOL_RPCS.test(call.name))};
}
const manager=()=>gateway([permission('pickups','view','create','update','delete')]);
const checkout=(extra={})=>({id:id(10),checkout_date:'2026-12-13',vehicle_id:id(20),borrower_ids:[id(30),id(31)],lines:[{tool_id:id(40),quantity:2,note:' 含電池 '},{tool_id:id(41),quantity:1,returned_on:'2026-12-13'}],note:' 備註 ',...extra});

test('tool operations reuse pickups CREATE/UPDATE/DELETE; return counts as UPDATE',()=>{
 const g=manager();
 for(const [operation,action] of [['create_company_tool','CREATE'],['update_company_tool','UPDATE'],['delete_company_tool','DELETE'],['create_company_vehicle','CREATE'],['update_company_vehicle','UPDATE'],['delete_company_vehicle','DELETE'],['create_tool_checkout','CREATE'],['update_tool_checkout','UPDATE'],['return_tool_checkout','UPDATE'],['delete_tool_checkout','DELETE']])
  assert.deepEqual({...g.c.operationPermission(operation,{id:id(2)})},{module:'pickups',action},operation);
});

test('writes are normalized and forwarded with the acting user id',async()=>{
 const g=manager();
 assert.equal((await g.send('create_company_tool',{tool_code:' zz-01 ',name:' 電鑽 ',category:'電動工具',brand:'Makita',model:'DF333',serial_no:'SN1',quantity:2,note:'',is_active:true})).status,201);
 assert.equal((await g.send('update_company_vehicle',{id:id(20),row_version:3,plate_no:' abc-1234 ',name:'1 號貨車',note:'',is_active:false})).status,201);
 assert.equal((await g.send('create_tool_checkout',checkout())).status,201);
 assert.equal((await g.send('update_tool_checkout',checkout({row_version:4,vehicle_id:null}))).status,201);
 assert.equal((await g.send('return_tool_checkout',{id:id(10),row_version:5,returned_on:'2026-12-13'})).status,201);
 assert.equal((await g.send('delete_company_tool',{id:id(40),row_version:2})).status,201);
 assert.deepEqual(g.toolCalls(),[
  {name:'save_company_tool_v1',args:{p_actor:id(1),p_payload:{tool_code:'ZZ-01',name:'電鑽',category:'電動工具',brand:'Makita',model:'DF333',serial_no:'SN1',note:'',quantity:2,is_active:true}}},
  {name:'save_company_vehicle_v1',args:{p_actor:id(1),p_payload:{id:id(20),row_version:3,plate_no:'ABC-1234',name:'1 號貨車',note:'',is_active:false}}},
  {name:'save_tool_checkout_v1',args:{p_actor:id(1),p_action:'create',p_payload:{id:id(10),checkout_date:'2026-12-13',vehicle_id:id(20),borrower_ids:[id(30),id(31)],lines:[{tool_id:id(40),quantity:2,returned_on:null,note:'含電池'},{tool_id:id(41),quantity:1,returned_on:'2026-12-13',note:''}],note:'備註'}}},
  {name:'save_tool_checkout_v1',args:{p_actor:id(1),p_action:'update',p_payload:{id:id(10),row_version:4,checkout_date:'2026-12-13',vehicle_id:null,borrower_ids:[id(30),id(31)],lines:[{tool_id:id(40),quantity:2,returned_on:null,note:'含電池'},{tool_id:id(41),quantity:1,returned_on:'2026-12-13',note:''}],note:'備註'}}},
  {name:'return_tool_checkout_v1',args:{p_actor:id(1),p_id:id(10),p_row_version:5,p_returned_on:'2026-12-13'}},
  {name:'delete_company_tool_v1',args:{p_actor:id(1),p_id:id(40),p_row_version:2}}
 ]);
});

test('view-only pickups users, other modules and missing actions cannot write tools',async()=>{
 const payloads={create_company_tool:{name:'x',quantity:1},update_company_tool:{id:id(2),row_version:1,name:'x',quantity:1},delete_company_tool:{id:id(2),row_version:1},create_company_vehicle:{plate_no:'AB-1'},update_company_vehicle:{id:id(2),row_version:1,plate_no:'AB-1'},delete_company_vehicle:{id:id(2),row_version:1},create_tool_checkout:checkout(),update_tool_checkout:checkout({row_version:1}),return_tool_checkout:{id:id(2),row_version:1,returned_on:'2026-12-13'},delete_tool_checkout:{id:id(2),row_version:1}};
 for(const permissions of [[permission('pickups','view')],[permission('inventory','view','create','update','delete'),permission('purchases','view','create','update','delete')]]){
  const g=gateway(permissions);
  for(const [operation,payload] of Object.entries(payloads))assert.equal((await g.send(operation,payload)).status,403,operation);
  assert.deepEqual(g.toolCalls(),[]);
 }
 const creator=gateway([permission('pickups','view','create')]);
 assert.equal((await creator.send('create_tool_checkout',checkout())).status,201);
 for(const operation of ['update_tool_checkout','return_tool_checkout','delete_tool_checkout','update_company_tool','delete_company_vehicle'])assert.equal((await creator.send(operation,payloads[operation])).status,403,operation);
});

test('malformed tool, vehicle and checkout input is rejected before SQL',async()=>{
 const cases=[
  ['create_company_tool',{name:'',quantity:1}],['create_company_tool',{name:'x',quantity:0}],['create_company_tool',{name:'x',quantity:1.5}],['create_company_tool',{name:'x',quantity:'2'}],
  ['create_company_tool',{name:'x',quantity:1,tool_code:'電鑽'}],['create_company_tool',{name:'x'.repeat(81),quantity:1}],['create_company_tool',{name:'x',quantity:1,is_active:'false'}],
  ['update_company_tool',{id:id(2),row_version:0,name:'x',quantity:1}],['update_company_tool',{id:'bad',row_version:1,name:'x',quantity:1}],
  ['create_company_vehicle',{plate_no:'A'}],['create_company_vehicle',{plate_no:'車-123'}],['create_company_vehicle',{plate_no:'AB-1',name:'x'.repeat(41)}],
  ['create_tool_checkout',checkout({id:'bad'})],['create_tool_checkout',checkout({checkout_date:'2026/12/13'})],['create_tool_checkout',checkout({vehicle_id:'truck-1'})],
  ['create_tool_checkout',checkout({borrower_ids:[]})],['create_tool_checkout',checkout({borrower_ids:['bad']})],['create_tool_checkout',checkout({lines:[]})],
  ['create_tool_checkout',checkout({lines:[{tool_id:id(40),quantity:0}]})],['create_tool_checkout',checkout({lines:[{tool_id:id(40),quantity:1},{tool_id:id(40),quantity:2}]})],
  ['create_tool_checkout',checkout({lines:[{tool_id:id(40),quantity:1,returned_on:'yesterday'}]})],['create_tool_checkout',checkout({note:'x'.repeat(501)})],
  ['update_tool_checkout',checkout()],['return_tool_checkout',{id:id(2),row_version:1}],['delete_tool_checkout',{id:id(2)}]
 ];
 for(const [operation,payload] of cases){const g=manager(),r=await g.send(operation,payload);assert.ok([400,404].includes(r.status),`${operation} ${JSON.stringify(payload).slice(0,90)} → ${r.status} ${JSON.stringify(r.body)}`);assert.deepEqual(g.toolCalls(),[],operation);}
});

test('the tool_checkouts read scope needs pickups VIEW and only serves the ERP',async()=>{
 const g=gateway([permission('pickups','view')]),r=await g.get('scope=tool_checkouts');
 assert.equal(r.status,200,JSON.stringify(r.body));assert.deepEqual(g.toolCalls(),[{name:'tool_checkout_read_v1',args:{p_actor:id(1)}}]);
 for(const permissions of [[permission('inventory','view')],[permission('purchases','view','create')]]){const other=gateway(permissions);assert.equal((await other.get('scope=tool_checkouts')).status,403);assert.deepEqual(other.toolCalls(),[]);}
 const site=gateway([permission('pickups','view'),permission('site','view')]);
 assert.notEqual((await site.get('scope=tool_checkouts',{'x-guc-system':'site'})).status,200);assert.deepEqual(site.toolCalls(),[]);
 assert.notEqual((await g.get('scope=tool_checkouts&entity=company_tools')).status,200);
});

test('migration reuses app_users, pickups permissions and form audit without touching existing objects',()=>{
 assert.match(migration,/has_app_permission_v1\(p_actor,'pickups',p_action\)/);
 assert.match(migration,/website_access_v1\(p_actor,'erp','LOGIN'\)/);
 assert.match(migration,/references public\.app_users\(id\)/);
 for(const table of ['company_vehicles','company_tools','tool_checkout_documents','tool_checkout_borrowers','tool_checkout_lines']){
  assert.match(migration,new RegExp(`create table public\\.${table} \\(`),table);
  assert.match(migration,new RegExp(`alter table public\\.${table} enable row level security`),table);
  assert.match(migration,new RegExp(`create trigger ${table}_form_audit after insert or update or delete on public\\.${table}`),table);
 }
 assert.doesNotMatch(migration,/\b(alter|drop)\s+(table|function)\s+public\.(?!company_|tool_checkout)/i);
 assert.doesNotMatch(migration,/create or replace function/i);
 assert.match(migration,/from public, anon, authenticated;/);
 // PostgreSQL 17 以 23503、18 以 23001 回報 ON DELETE RESTRICT；刪除轉停用必須兩者都接住。
 assert.equal((migration.match(/exception when foreign_key_violation or restrict_violation then/g)||[]).length,2);
 assert.doesNotMatch(migration,/exception when foreign_key_violation then/);
});

test('front end adds the 工具領用單 sub-tab under 取貨 with the pickups permission',()=>{
 assert.match(html,/data-tab="pickups">取貨<\/button><button data-tab="tools">工具領用單<\/button>/);
 assert.match(html,/<div class="tab-pane" data-pane="tools" id="toolCheckoutPane">/);
 for(const marker of ['id="toolCheckoutDialog"','id="companyToolDialog"','id="companyVehicleDialog"','href="/tool-checkouts.css"','src="/tool-checkouts.js"'])assert.ok(html.includes(marker),marker);
 assert.doesNotMatch(html.slice(html.indexOf('id="toolCheckoutPane"'),html.indexOf('data-pane="returns"')),/style="/);
 assert.match(permissionsUi,/transactions:\{pickups:'pickups',tools:'pickups',/);
 assert.match(frontend,/scope:'tool_checkouts'/);
 for(const operation of ['create_tool_checkout','update_tool_checkout','return_tool_checkout','delete_tool_checkout','create_company_tool','update_company_tool','delete_company_tool','create_company_vehicle','update_company_vehicle','delete_company_vehicle'])assert.ok(frontend.includes(operation),operation);
 assert.match(auditUi,/"company_tools":"公司工具"/);
});
