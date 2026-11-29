import {withWebsiteAccess} from './website-access-test-helper.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {stripTypeScriptTypes} from 'node:module';import {AsyncLocalStorage} from 'node:async_hooks';
const source=fs.readFileSync(new URL('../supabase/functions/inventory-gateway/index.ts',import.meta.url),'utf8'),compiled=stripTypeScriptTypes(source.replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const id='10000000-0000-4000-8000-000000000001',user={id,username:'admin',display_name:'測試管理員',role:'admin',is_active:true,permissions:[]};
function harness(){let handler;const context=vm.createContext({Error,AsyncLocalStorage,performance,crypto,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,console:{error:()=>{}},Deno:{env:{get:()=>''},serve:fn=>handler=fn}});vm.runInContext(compiled,context);context.currentUser=withWebsiteAccess(async()=>user);context.get=async()=>[];return {context,handler};}
test('form outcome metadata keeps only identifiers, never submitted credentials or financial values',()=>{
 const {context:c}=harness(),result=c.auditOperation('update_account',{id,password:'private-pw',notes:'user-private-text',salary:98765,rows:[{customer_id:id,token:'bad'}]});
 assert.equal(result.entityType,'app_users');assert.equal(result.action,'update');assert.equal(result.target.id,id);assert(!/private-pw|user-private-text|98765|bad/.test(JSON.stringify(result)));
});
test('legacy audit projection keeps missing actor unknown and does not fabricate identity or snapshots',()=>{
 const {context:c}=harness(),row=c.auditProjection({id:1,actor:null,before_data:null,after_data:{name:'舊資料'}});assert.equal(row.actor_evidence,'unknown');assert.equal(row.event_kind,'legacy');assert.equal(row.outcome,'recorded');assert.equal(row.before_data,null);
 assert.equal(c.auditProjection({actor:'歷史文字'}).actor_evidence,'text');assert.equal(c.auditProjection({actor:'姓名',actor_user_id:id}).actor_evidence,'account');
});
test('metadata and history use the same permission gate and database read path',async()=>{
 const {context:c}=harness(),paths=[];c.db=async path=>{paths.push(path);return Response.json([],{headers:{'content-range':'*/0'}});};
 await c.auditRecords(new URLSearchParams({include_history:'1',event_kind:'request',outcome:'failed',request_id:id}),user);assert.equal(paths.length,2);assert(paths.every(p=>p.startsWith('audit_logs?')));const q=new URLSearchParams(paths[0].split('?')[1]);assert.equal(q.get('event_kind'),'eq.request');assert.equal(q.get('request_id'),'eq.'+id);assert.equal(q.get('outcome'),'eq.failed');
 paths.length=0;await assert.rejects(c.auditRecords(new URLSearchParams({include_history:'1'}),{...user,role:'viewer',permissions:[]}));assert.equal(paths.length,0);
 for(const params of [{event_kind:'bad'},{outcome:'bad'},{request_id:'x'},{entity_id:'x'},{actor_user_id:'x'}])await assert.rejects(c.auditRecords(new URLSearchParams(params),user));
});
test('hide_verification excludes only operator-less temporary qa/qah accounts, null-safe; off by default',async()=>{
 const {context:c}=harness(),paths=[];c.db=async path=>{paths.push(path);return Response.json([],{headers:{'content-range':'*/0'}});};
 await c.auditRecords(new URLSearchParams({hide_verification:'1',module:'accounts'}),user);
 const q=new URLSearchParams(paths[0].split('?')[1]),and=q.get('and');
 assert.equal(q.get('entity_type'),'in.(app_user,app_users,session,app_roles,role_permissions,project_access,erp_private_access)');
 assert.equal(and,'(or(entity_type.not.in.(app_users,app_user),actor.not.is.null,actor_user_id.not.is.null,and(or(after_data->>username.is.null,after_data->>username.not.match."^qah?[0-9a-f]{12}$"),or(before_data->>username.is.null,before_data->>username.not.match."^qah?[0-9a-f]{12}$"))))');
 const pattern=new RegExp('^qah?[0-9a-f]{12}$');for(const name of ['qa0123456789ab','qah474d38fee762'])assert(pattern.test(name));for(const name of ['qa_admin','qa0123456789abc','yu1113','QA0123456789AB'])assert(!pattern.test(name));
 paths.length=0;await c.auditRecords(new URLSearchParams({}),user);assert.equal(new URLSearchParams(paths[0].split('?')[1]).get('and'),null);
 paths.length=0;await c.auditRecords(new URLSearchParams({hide_verification:'0'}),user);assert.equal(new URLSearchParams(paths[0].split('?')[1]).get('and'),null);
});
test('same-request identifiers survive row writes and outcome recording; forged context is ignored',async()=>{
 const h=harness(),events=[];h.context.change=async()=>{events.push(vm.runInContext('({...auditContext.getStore()})',h.context));return{id};};h.context.insert=async(_table,row)=>{events.push({...row,context:vm.runInContext('({...auditContext.getStore()})',h.context)});return[row];};
 const response=await h.handler(new Request('https://test.invalid/inventory-gateway',{method:'POST',headers:{'x-guc-audit-context':'forged'},body:JSON.stringify({operation:'update_supplier',payload:{id}})}));assert.equal(response.status,201);assert.equal(events.length,2);assert.equal(events[1].event_kind,'request');assert.equal(events[1].outcome,'completed');assert.equal(events[1].context.actorId,user.id);assert.equal(events[0].requestId,events[1].context.requestId);assert.equal(events[1].context.operation,'update_supplier');
});
test('audit result write failure preserves completed business response and exposes warning without retry',async()=>{
 const h=harness();let writes=0;h.context.change=async()=>{writes++;return{id};};h.context.insert=async()=>{throw Error('unavailable');};
 const response=await h.handler(new Request('https://test.invalid/inventory-gateway',{method:'POST',body:JSON.stringify({operation:'update_supplier',payload:{id}})}));assert.equal(response.status,201);const result=await response.json();assert.equal(result.result.id,id);assert(result.audit_warning);assert.equal(writes,1);
});
test('actual mutation rejection produces failed outcome without retaining error details or payload',async()=>{
 const h=harness(),entries=[];h.context.change=async()=>{throw Error('沒有此私人資料的操作權限。');};h.context.insert=async(_table,row)=>{entries.push(row);return[row];};
 const response=await h.handler(new Request('https://test.invalid/inventory-gateway',{method:'POST',body:JSON.stringify({operation:'delete_supplier',payload:{id,password:'sensitive'}})}));assert.equal(response.status,403);assert.equal(entries[0].outcome,'failed');assert.equal(entries[0].after_data.http_status,403);assert(!JSON.stringify(entries).includes('sensitive'));assert(!JSON.stringify(entries).includes('私人資料'));
});
test('audit presentation distinguishes account/text/unknown actors and labels current ERP forms',()=>{
 const c=vm.createContext({});vm.runInContext(fs.readFileSync(new URL('../audit-ui.js',import.meta.url),'utf8'),c);const a=c.GUCAudit;
 assert.equal(a.auditEntityLabel('supplier_return_documents'),'供應商退貨單');assert.equal(a.auditEntityLabel('role_permissions'),'角色權限');assert.equal(a.auditEvidence({actor:'舊姓名'}),'僅原始操作者文字');assert.equal(a.auditEvidence({}),'操作者未記錄');assert.equal(a.auditOutcome({outcome:'failed'}),'送出失敗');assert.equal(a.auditModuleLabel({entity_type:'site_return_documents'}),'進貨、取貨與退貨');assert.equal(a.auditChanges({after_data:{password:'bad'}})[0].after,'[已遮蔽]');
 assert.equal(a.auditChanges({after_data:{name:'有效內容',notes:null,floor:''}}).length,1);
});

test('audit rows read as one Chinese phrase plus a short change summary; detail keeps every field',()=>{
 const c=vm.createContext({});vm.runInContext(fs.readFileSync(new URL('../audit-ui.js',import.meta.url),'utf8'),c);const a=c.GUCAudit;
 const receipt={action:'update',entity_type:'stock_receipt',actor:'yu1113',before_data:{quantity:5,notes:'舊',updated_at:'a',row_version:1},after_data:{quantity:8,notes:'舊',updated_at:'b',row_version:2}};
 assert.equal(a.auditHeadline(receipt),'修改進貨紀錄');assert.equal(a.auditChangeSummary(receipt),'數量由「5」改為「8」');assert.equal(a.auditSummary(receipt),'yu1113 修改進貨紀錄');
 // Many or long fields collapse to field names; full values stay in auditChanges for 查看詳細.
 const log={action:'update',entity_type:'site_work_logs',before_data:{summary:'a',pending_content:'x',completed_content:'y',status:'in_progress',time_period:'上午'},after_data:{summary:'b',pending_content:'z',completed_content:'w',status:'completed',time_period:'下午'}};
 assert.equal(a.auditChangeSummary(log),'修改了 工作摘要、待辦內容、完成內容、狀態 等 5 個欄位');assert.equal(a.auditChanges(log).find(x=>x.key==='status').after,'已完成');
 assert.equal(a.auditChangeSummary({action:'update',entity_type:'customers',before_data:{notes:'甲'.repeat(40)},after_data:{notes:'乙'}}),'修改了 備註');
 // Soft delete, batch, request results, login and bookkeeping-only updates.
 assert.equal(a.auditHeadline({action:'update',entity_type:'site_work_logs',before_data:{deleted_at:null},after_data:{deleted_at:'2026-11-01'}}),'刪除工作日誌');
 assert.equal(a.auditChangeSummary({action:'update',entity_type:'site_work_logs',before_data:{deleted_at:null,title:'日誌A'},after_data:{deleted_at:'2026-11-01',delete_reason:'使用者封存',title:'日誌A'}}),'刪除「日誌A」，原因：使用者封存');
 assert.equal(a.auditChangeSummary({action:'BATCH_UPDATE',entity_type:'phone_extensions',after_data:{count:10,patch:{floor:'2F'},entity_ids:['00000000-0000-4000-8000-000000000001']}}),'批次修改 10 筆：樓層');
 const failed={action:'update',event_kind:'request',outcome:'failed',operation:'create_pickup_batch',entity_type:'pickup_record',after_data:{http_status:409,operation:'create_pickup_batch'}};
 assert.equal(a.auditHeadline(failed),'送出「建立取貨單」');assert.match(a.auditChangeSummary(failed),/^送出失敗（回應 409）/);
 assert.equal(a.auditHeadline({action:'LOGIN',entity_type:'session'}),'登入系統');
 const technical=a.auditChanges({action:'update',entity_type:'work_assignments',before_data:{assignment_request_id:null},after_data:{assignment_request_id:'00000000-0000-4000-8000-000000000002'}});
 assert.equal(technical[0].technical,true);assert.equal(a.auditChangeSummary({action:'update',entity_type:'work_assignments',before_data:{assignment_request_id:null},after_data:{assignment_request_id:'00000000-0000-4000-8000-000000000002'}}),'只更新內部關聯或系統欄位，資料內容未變');
 // New records name the item and key facts; internal IDs never appear in the summary.
 const created=a.auditChangeSummary({action:'insert',entity_type:'inventory_items',record_label:'D005',after_data:{item_name:'六進六出傳訊模組',unit:'台',category_id:'00000000-0000-4000-8000-000000000003',created_at:'2026-11-28'}});
 assert.equal(created,'建立「六進六出傳訊模組」，單位 台');
 // A masked secret change is still reported as changed, without revealing either value.
 const secret=a.auditChanges({action:'update',entity_type:'app_users',before_data:{password:'old-secret'},after_data:{password:'new-secret'}});
 assert.equal(secret.length,1);assert.equal(secret[0].before,'[已遮蔽]');assert.equal(secret[0].after,'[已遮蔽]');assert.doesNotMatch(a.auditChangeSummary({action:'update',entity_type:'app_users',before_data:{password:'old-secret'},after_data:{password:'new-secret'}}),/secret/);
});
