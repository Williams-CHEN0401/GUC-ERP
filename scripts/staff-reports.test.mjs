// 員工回報：Gateway 權限（新模組 staff_reports）、輸入整理與轉交 SQL 的參數、私人客戶遮蔽，以及前端與 migration 的關鍵標記。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const gatewaySource=stripTypeScriptTypes(read('../supabase/functions/inventory-gateway/index.ts').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const migration=read('../supabase/migrations/20261220090000_staff_reports.sql');
const frontend=read('../staff-reports.js'),html=read('../index.html'),permissionsUi=read('../permissions-ui.js'),auditUi=read('../audit-ui.js'),assignmentUi=read('../assignment-ui.js'),app=read('../app.js');
const id=n=>`50000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const permission=(module,...actions)=>({module,...Object.fromEntries(['view','create','update','delete'].map(action=>['can_'+action,actions.includes(action)]))});
const STAFF_RPCS=/^(staff_reports_read_v1|staff_report_summary_v1|create_staff_report_v1|read_staff_report_v1|comment_staff_report_v1|set_staff_report_status_v1|link_staff_report_assignment_v1)$/;

function gateway(permissions,{result=null}={}){
 let handler;const calls=[];
 const user={id:id(1),username:'staff_tester',role:'custom_test',is_active:true,permissions};
 const c=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,console,Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gatewaySource,c);c.currentUser=withWebsiteAccess(async()=>user);
 c.get=c.getAll=async()=>[];c.db=async()=>Response.json([],{status:201});
 c.rpc=async(name,args)=>{calls.push({name,args:JSON.parse(JSON.stringify(args))});
  if(name==='staff_reports_read_v1')return result||{reports:[],inventory_items:[],my_assignments:[],counts:{manager_unread:0,open:0,mine_unread:0},permissions:{create:true,manage:false,stock:false},today:'2026-12-20'};
  return result||{id:id(10),report_no:'SR261220-001'};};
 const send=async(operation,payload)=>{const r=await handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation,payload})}));return {status:r.status,body:await r.json()};};
 const get=async(query,headers={})=>{const r=await handler(new Request('https://example.test/inventory-gateway?'+query,{headers}));return {status:r.status,body:await r.json()};};
 return {c,send,get,staffCalls:()=>calls.filter(call=>STAFF_RPCS.test(call.name))};
}
const reporter=()=>gateway([permission('staff_reports','view','create')]);
const manager=()=>gateway([permission('staff_reports','view','create','update')]);
const material=(extra={})=>({id:id(10),category:'material_shortage',priority:'urgent',content:' 明天要用 ',work_assignment_id:'',items:[{inventory_item_id:id(40),quantity:2.5,note:' 5 米 '},{inventory_item_id:id(41),quantity:'3',note:7}],...extra});

test('staff report operations map to the new staff_reports module: send=CREATE, open/comment=VIEW, handle=UPDATE',()=>{
 const g=manager();
 for(const [operation,action] of [['create_staff_report','CREATE'],['read_staff_report','VIEW'],['comment_staff_report','VIEW'],['set_staff_report_status','UPDATE'],['link_staff_report_assignment','UPDATE']])
  assert.deepEqual({...g.c.operationPermission(operation,{id:id(2)})},{module:'staff_reports',action},operation);
 assert.ok(vm.runInContext('PERMISSION_MODULES',g.c).includes('staff_reports'));
});

test('writes are normalized and forwarded with the acting user id; the client never chooses the reporter',async()=>{
 const g=manager();
 assert.equal((await g.send('create_staff_report',material({reporter_user_id:id(99)}))).status,201);
 assert.equal((await g.send('create_staff_report',{id:id(11),category:'assignment_reply',content:'今天無法完成',work_assignment_id:id(50)})).status,201);
 assert.equal((await g.send('read_staff_report',{id:id(10)})).status,201);
 assert.equal((await g.send('comment_staff_report',{id:id(10),body:'已收到'})).status,201);
 assert.equal((await g.send('set_staff_report_status',{id:id(10),row_version:3,status:'rejected',note:'重複回報'})).status,201);
 assert.equal((await g.send('link_staff_report_assignment',{id:id(10),assignment_request_id:id(60)})).status,201);
 assert.deepEqual(g.staffCalls(),[
  {name:'create_staff_report_v1',args:{p_actor:id(1),p_payload:{id:id(10),category:'material_shortage',priority:'urgent',content:' 明天要用 ',work_assignment_id:null,items:[{inventory_item_id:id(40),quantity:2.5,note:' 5 米 '},{inventory_item_id:id(41),quantity:null,note:''}]}}},
  {name:'create_staff_report_v1',args:{p_actor:id(1),p_payload:{id:id(11),category:'assignment_reply',priority:'normal',content:'今天無法完成',work_assignment_id:id(50),items:[]}}},
  {name:'read_staff_report_v1',args:{p_actor:id(1),p_id:id(10)}},
  {name:'comment_staff_report_v1',args:{p_actor:id(1),p_id:id(10),p_body:'已收到'}},
  {name:'set_staff_report_status_v1',args:{p_actor:id(1),p_id:id(10),p_row_version:3,p_status:'rejected',p_note:'重複回報'}},
  {name:'link_staff_report_assignment_v1',args:{p_actor:id(1),p_id:id(10),p_request_id:id(60)}}
 ]);
});

test('reporters cannot handle reports; view-only and other modules cannot send; nothing reaches SQL',async()=>{
 const handle={set_staff_report_status:{id:id(2),row_version:1,status:'resolved'},link_staff_report_assignment:{id:id(2),assignment_request_id:id(3)}};
 const r=reporter();
 for(const [operation,payload] of Object.entries(handle))assert.equal((await r.send(operation,payload)).status,403,operation);
 assert.deepEqual(r.staffCalls(),[]);
 const viewer=gateway([permission('staff_reports','view')]);
 assert.equal((await viewer.send('create_staff_report',material())).status,403);
 assert.equal((await viewer.send('read_staff_report',{id:id(2)})).status,201,'VIEW may open (SQL limits it to own reports)');
 for(const permissions of [[permission('projects','view','create','update','delete')],[permission('inventory','view','create','update','delete'),permission('worklogs','view','create','update','delete')]]){
  const other=gateway(permissions);
  for(const operation of ['create_staff_report','read_staff_report','comment_staff_report','set_staff_report_status','link_staff_report_assignment'])
   assert.equal((await other.send(operation,{...material(),...handle.set_staff_report_status,...handle.link_staff_report_assignment})).status,403,operation);
  assert.equal((await other.get('scope=staff_reports')).status,403);
  assert.deepEqual(other.staffCalls(),[]);
 }
});

test('malformed ids, versions and item lists are rejected before SQL',async()=>{
 const cases=[
  ['create_staff_report',material({id:'bad'})],['create_staff_report',material({id:''})],['create_staff_report',material({work_assignment_id:'job-1'})],
  ['create_staff_report',material({items:Array.from({length:31},(_,n)=>({inventory_item_id:id(100+n),quantity:1}))})],
  ['read_staff_report',{id:'x'}],['comment_staff_report',{}],
  ['set_staff_report_status',{id:id(2),row_version:0,status:'resolved'}],['set_staff_report_status',{id:id(2),row_version:'1.5',status:'resolved'}],['set_staff_report_status',{id:id(2),status:'resolved'}],
  ['link_staff_report_assignment',{id:id(2)}],['link_staff_report_assignment',{id:id(2),assignment_request_id:'request'}]
 ];
 for(const [operation,payload] of cases){const g=manager(),r=await g.send(operation,payload);assert.ok([400,404].includes(r.status),`${operation} ${JSON.stringify(payload).slice(0,90)} → ${r.status} ${JSON.stringify(r.body)}`);assert.deepEqual(g.staffCalls(),[],operation);}
});

test('the staff_reports read scope needs the module and only serves the ERP',async()=>{
 const g=reporter(),r=await g.get('scope=staff_reports');
 assert.equal(r.status,200,JSON.stringify(r.body));assert.deepEqual(g.staffCalls(),[{name:'staff_reports_read_v1',args:{p_actor:id(1)}}]);
 assert.equal(r.body.permissions.create,true);assert.equal(r.body.current_user.id,id(1));
 const site=gateway([permission('staff_reports','view'),permission('site','view')]);
 assert.notEqual((await site.get('scope=staff_reports',{'x-guc-system':'site'})).status,200);assert.deepEqual(site.staffCalls(),[]);
 assert.notEqual((await g.get('scope=staff_reports&entity=staff_reports')).status,200);
});

test('reports linked to a private customer keep the report but hide the assignment, project and customer',()=>{
 const g=manager(),pc=vm.runInContext('privateContext',g.c),blocked=new Set([id(70)]),plain=value=>JSON.parse(JSON.stringify(value));
 const report={id:id(10),report_no:'SR1',work_assignment_id:id(50),assignment:{id:id(50),project_id:id(60),customer_id:id(70),customer_name:'私人客戶'},items:[]};
 assert.deepEqual(plain(g.c.redactStaffReport(report,blocked)),{...report,work_assignment_id:null,assignment:{private:true}});
 assert.equal(g.c.redactStaffReport({...report,assignment:{...report.assignment,customer_id:id(71)}},blocked).assignment.customer_name,'私人客戶');
 assert.equal(g.c.redactStaffReport(report,null),report);
 const result=pc.run({configured:true,direct:false,blocked_ids:[id(70)]},()=>g.c.redactStaffReportResult({reports:[report],my_assignments:[{id:id(50),customer_id:id(70)},{id:id(51),customer_id:id(72)}]}));
 assert.deepEqual(plain(result.reports[0].assignment),{private:true});assert.deepEqual(plain(result.my_assignments.map(a=>a.id)),[id(51)]);
 const linked=pc.run({configured:true,direct:false,blocked_ids:[id(60)]},()=>g.c.redactStaffReportResult({linked:true,report}));
 assert.deepEqual(plain(linked.report.assignment),{private:true});
 const direct=pc.run({configured:true,direct:true,blocked_ids:[id(70)]},()=>g.c.redactStaffReportResult({reports:[report]}));
 assert.equal(direct.reports[0].assignment.customer_name,'私人客戶');
});

test('migration adds one permission module and keeps reports behind RLS, the Gateway and form audit',()=>{
 assert.match(migration,/or module = ''staff_reports''/);
 assert.match(migration,/where r\.code in \('worker','operator'\)\s+on conflict \(role_code,module\) do nothing/);
 assert.match(migration,/website_access_v1\(p_actor,'erp','LOGIN'\)/);
 assert.match(migration,/has_app_permission_v1\(p_actor,'staff_reports'/);
 for(const table of ['staff_reports','staff_report_items','staff_report_messages']){
  assert.match(migration,new RegExp(`create table public\\.${table} \\(`),table);
  assert.match(migration,new RegExp(`alter table public\\.${table} enable row level security`),table);
  assert.match(migration,new RegExp(`create trigger ${table}_form_audit after insert or update or delete on public\\.${table}`),table);
 }
 assert.match(migration,/references public\.work_assignments\(id\) on delete set null/);
 assert.match(migration,/references public\.inventory_items\(id\) on delete set null/);
 // 回報只記錄需求，不寫入庫存或工作指派。
 assert.doesNotMatch(migration,/\b(insert into|update|delete from)\s+public\.(inventory_|stock_|work_assignments\b|purchase|pickup)/i);
 assert.doesNotMatch(migration,/\b(alter|drop)\s+(table|function)\s+public\.(?!staff_report|role_permissions\b)/i);
 assert.doesNotMatch(migration,/create or replace function/i);
 assert.match(migration,/from public, anon, authenticated;/);
});

test('front end: 工作管理 tab, dashboard entry, assignment reply button, permissions and audit labels',()=>{
 const tabs=html.match(/<nav id="workManagementTabs"[\s\S]*?<\/nav>/)[0];
 assert.match(tabs,/data-page="staffreports" href="\/\?page=staffreports" aria-controls="staffreports">員工回報<span class="staff-report-tab-badge" data-staff-report-badge hidden><\/span>/);
 for(const marker of ['id="staffreports" data-page="staffreports"','id="staffReportDialog"','id="staffReportDetailDialog"','id="staffReportDashboard"','href="/staff-reports.css"','src="/staff-reports.js"'])assert.ok(html.includes(marker),marker);
 assert.doesNotMatch(html.slice(html.indexOf('id="staffreports"'),html.indexOf('id="materials"')),/style="/);
 assert.match(app,/staffreports:"session"/);assert.match(app,/WORK_MANAGEMENT_PAGES = \["worklogs", "projects", "materials", "staffreports"\]/);
 assert.match(app,/renderStaffReportDashboard\(data\.staff_reports\)/);
 assert.match(permissionsUi,/staffreports:\['staff_reports'\]/);assert.match(permissionsUi,/'worklogs','staff_reports',/);
 assert.match(frontend,/scope:'staff_reports'/);
 for(const operation of ['create_staff_report','read_staff_report','comment_staff_report','set_staff_report_status','link_staff_report_assignment'])assert.ok(frontend.includes(operation),operation);
 assert.match(frontend,/openWorkAssignmentModal\(\)/);assert.match(frontend,/dataset\.requestId/);
 assert.doesNotMatch(frontend,/localStorage|sessionStorage|\bfetch\s*\(/);
 assert.match(assignmentUi,/data-staff-report-reply="\$\{esc\(ownAssignment\.id\)\}"/);
 assert.match(auditUi,/staff_reports:"員工回報"|"staff_reports":"員工回報"/);
 assert.match(auditUi,/"create_staff_report":"送出員工回報"/);
});

test('assignment cards add 回覆 only for the assignee who may send staff reports',()=>{
 const context=vm.createContext({state:{currentUser:{id:'me',role:'custom'},dashboard:{assignments:{pending:[],completed:[]}}},document:{querySelector:()=>({addEventListener(){},closest(){return {};},label:{}}),addEventListener(){}},window:{addEventListener(){}},setInterval(){},
  canAdmin:()=>false,esc:v=>String(v),assignmentPlanningSummary:()=>'',appointmentTypeLabel:()=>'',constructionAssignmentAction:()=>''});
 vm.runInContext(assignmentUi,context);
 const row={id:'a1',status:'pending',assignment_type:'general',assignee_user_id:'me',assignee:'甲',project:'工作',instructions:'查修'};
 assert.doesNotMatch(context.assignmentPendingCard(row),/data-staff-report-reply/,'no canModule → no reply button');
 context.canModule=(module,action)=>module==='staff_reports'&&action==='CREATE';
 const html=context.assignmentPendingCard(row);
 assert.match(html,/<div class="assignment-card-actions"><button class="outline" type="button" data-staff-report-reply="a1">回覆<\/button><button class="primary" type="button" data-complete-assignment="a1">完成<\/button><\/div>/);
 assert.doesNotMatch(context.assignmentPendingCard({...row,assignee_user_id:'other'}),/data-staff-report-reply/);
 context.canModule=()=>false;
 assert.doesNotMatch(context.assignmentPendingCard(row),/data-staff-report-reply|assignment-card-actions/);
});
