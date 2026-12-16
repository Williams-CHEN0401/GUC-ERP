// 同次多人工作指派整批修改：Gateway 只呼叫一次整批 RPC，並以受信任的操作者與正規化後的共同欄位送出。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const gateway=stripTypeScriptTypes(readFileSync(new URL('../supabase/functions/inventory-gateway/index.ts',import.meta.url),'utf8').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const ui=readFileSync(new URL('../assignment-management.js',import.meta.url),'utf8');
const actor='10000000-0000-4000-8000-000000000001',first='20000000-0000-4000-8000-000000000001',second='20000000-0000-4000-8000-000000000002',project='30000000-0000-4000-8000-000000000001',plan='40000000-0000-4000-8000-000000000001',item='50000000-0000-4000-8000-000000000001';
const payload={assignments:[{id:first,row_version:2},{id:second,row_version:3}],project_id:project,instructions:' 監控主機查修 ',status:null,construction_plan_id:null,construction_item_id:null,assigned_date:'2026-12-16',assigned_time:'09:30'};
function harness(){
 let handler;const calls=[];
 const context=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,console,Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gateway,context);
 context.currentUser=withWebsiteAccess(async()=>({id:actor,username:'fixture-admin',role:'admin',is_active:true}));
 context.rpc=async(name,args)=>{calls.push({name,args});return{assignments:[],count:2};};
 return{calls,write:p=>handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation:'update_work_assignment_group',payload:p})}))};
}
test('group edit sends one atomic RPC with the trusted actor and only the shared fields',async()=>{
 const h=harness();assert.equal((await h.write({...payload,assignee_user_id:first,assignee_user_ids:[first],actor:'forged',created_by_user_id:first})).status,201);
 assert.equal(h.calls.length,1);const {name,args}=h.calls[0];
 assert.equal(name,'update_work_assignment_group_v1');assert.equal(args.p_actor_user_id,actor);assert.equal(args.p_actor,'fixture-admin');
 assert.deepEqual(JSON.parse(JSON.stringify(args.p_payload)),{assignments:[{id:first,row_version:2},{id:second,row_version:3}],project_id:project,instructions:'監控主機查修',status:null,construction_plan_id:null,construction_item_id:null,assigned_date:'2026-12-16',assigned_time:'09:30'});
});
test('group edit keeps planning links and a chosen status',async()=>{
 const h=harness();assert.equal((await h.write({...payload,status:'in_progress',construction_plan_id:plan,construction_item_id:item,assigned_time:''})).status,201);
 const p=h.calls[0].args.p_payload;assert.equal(p.status,'in_progress');assert.equal(p.construction_plan_id,plan);assert.equal(p.construction_item_id,item);assert.equal(p.assigned_time,null);
});
test('group edit rejects malformed members and fields before calling the database',async()=>{
 const many=Array.from({length:31},(_,i)=>({id:`20000000-0000-4000-8000-${String(i).padStart(12,'0')}`,row_version:1}));
 for(const extra of [{assignments:[{id:first,row_version:2}]},{assignments:many},{assignments:[{id:first,row_version:2},{id:first,row_version:2}]},{assignments:[{id:'bad',row_version:1},{id:second,row_version:1}]},
  {assignments:[{id:first,row_version:0},{id:second,row_version:1}]},{assignments:'x'},{status:'completed'},{project_id:null},{instructions:' '},{instructions:'x'.repeat(2001)},
  {construction_item_id:item},{construction_plan_id:'bad'},{assigned_time:'25:00'},{assigned_date:'2026-02-30'},{assigned_date:'',assigned_time:'09:30'}]){
  const h=harness();assert.equal((await h.write({...payload,...extra})).status,400,JSON.stringify(extra));assert.equal(h.calls.length,0);
 }
});
test('management page offers one group edit for unfinished members and sends their versions together',()=>{
 assert.match(ui,/data-assignment-group-edit="\$\{esc\(open\[0\]\.id\)\}"/);
 assert.match(ui,/open\.length>1&&canAssignmentManage\('UPDATE'\)/);
 assert.match(ui,/operation:'update_work_assignment_group'/);
 assert.match(ui,/members\.map\(member=>\(\{id:member\.id,row_version:member\.row_version\}\)\)/);
 assert.match(ui,/status:status==='keep'\?null:status/);
});
