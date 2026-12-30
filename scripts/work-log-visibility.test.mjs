// 工作日誌查看權限與管理員隱藏：Gateway 的設定權限、回應過濾與寫入防護、畫面標示、「日誌附件」分頁，以及 migration 的安全設定。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const gatewaySource=stripTypeScriptTypes(read('../supabase/functions/inventory-gateway/index.ts').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const id=n=>`60000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const plain=value=>JSON.parse(JSON.stringify(value));
const permission=(module,...actions)=>({module,...Object.fromEntries(['view','create','update','delete'].map(action=>['can_'+action,actions.includes(action)]))});
function gateway({role='operator',permissions=[permission('worklogs','view','create','update','delete')],rpc}={}){
 let handler;const calls=[],user={id:id(1),username:'viewer',display_name:'檢視者',role,is_active:true,permissions};
 const c=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,console:{...console,error(){}},Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gatewaySource,c);c.currentUser=withWebsiteAccess(async()=>user);const GatewayError=vm.runInContext('Error',c);
 c.db=async()=>Response.json([],{status:201});c.get=c.getAll=async()=>[];
 c.rpc=async(name,args)=>{calls.push({name,args:plain(args)});try{return await rpc?.(name,args)??{ok:true};}catch(error){throw new GatewayError(error.message);}};
 const inScope=(scope,fn)=>vm.runInContext('privateContext',c).run(scope,fn);
 return {c,calls,inScope,write:async(operation,payload)=>{const response=await handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation,payload})}));return {status:response.status,body:await response.json()};}};
}

test('只有管理員可以隱藏或取消隱藏；一般人員即使有完整的日誌權限也會被拒',async()=>{
 const admin=gateway({role:'admin',rpc:(name,args)=>name==='set_work_log_hidden_v1'?{id:args.p_id,hidden:args.p_hidden,changed:true}:undefined});
 for(const hidden of [true,false]){const saved=await admin.write('set_work_log_hidden',{id:id(2),hidden});assert.ok(saved.status<300,JSON.stringify(saved.body));assert.equal(saved.body.result.hidden,hidden);}
 assert.deepEqual(admin.calls.filter(call=>call.name==='set_work_log_hidden_v1').map(call=>call.args),[true,false].map(hidden=>({p_actor_user_id:id(1),p_id:id(2),p_hidden:hidden})));
 for(const payload of [{},{id:'x',hidden:true},{id:id(2)},{id:id(2),hidden:'true'},{id:id(2),hidden:1}]){const bad=gateway({role:'admin'});assert.ok((await bad.write('set_work_log_hidden',payload)).status>=400,JSON.stringify(payload));assert.equal(bad.calls.some(call=>call.name==='set_work_log_hidden_v1'),false);}
 const worker=gateway();assert.equal((await worker.write('set_work_log_hidden',{id:id(2),hidden:true})).status,403);assert.equal(worker.calls.some(call=>call.name==='set_work_log_hidden_v1'),false);
});

test('隱藏的日誌、維修紀錄、附件與施工人員關聯不回傳；取貨單與已遮蔽的進度項目保留',()=>{
 const g=gateway(),log=id(10),event=id(11),asset=id(12),open=id(20);
 const body={current_user:{private_access:{hidden_logs:[{id:log}]}},site_work_logs:[{id:log,summary:'秘密'},{id:open,summary:'公開'}],site_work_log_workers:[{work_log_id:log,user_id:id(3)},{work_log_id:open,user_id:id(3)}],
  maintenance_events:[{id:event},{id:id(21),work_log_id:open}],maintenance_event_equipment:[{event_id:event,device_id:id(4)}],site_assets:[{id:asset,original_name:'秘密.jpg'}],
  pickups:[{id:id(30),work_log_id:log,quantity:3}],construction_plans:[{id:id(31),logs:[{id:log}],progress:[{can_open:false,log:{id:log}},{log:{id:log,can_open:false},percent:50}]}]};
 const shown=plain(g.inScope({hidden_ids:[log,event,asset]},()=>g.c.hiddenLogResponse(body)));
 assert.deepEqual(shown.site_work_logs.map(row=>row.id),[open]);assert.deepEqual(shown.site_work_log_workers.map(row=>row.work_log_id),[open]);assert.deepEqual(shown.maintenance_events.map(row=>row.id),[id(21)]);
 assert.deepEqual([shown.maintenance_event_equipment,shown.site_assets,shown.construction_plans[0].logs],[[],[],[]]);
 assert.equal(shown.pickups[0].quantity,3);assert.equal(shown.construction_plans[0].progress.length,2);assert.deepEqual(shown.current_user,body.current_user);assert.doesNotMatch(JSON.stringify(shown),/秘密/);
 for(const scope of [{hidden_ids:[]},{},{hidden_ids:[log],sharedResult:true}])assert.equal(g.inScope(scope,()=>g.c.hiddenLogResponse(body)),body);
});

test('一般人員不能用編號直接指定隱藏的日誌；既有的結清來源與取貨關聯仍可儲存',()=>{
 const g=gateway(),hidden=id(10),check=(payload,skip)=>()=>g.inScope({hidden_ids:[hidden]},()=>g.c.assertHiddenLogs(payload,skip));
 for(const payload of [{id:hidden},{work_log_id:hidden},{work_log_id:hidden.toUpperCase()},{rows:[{nested:{log_id:hidden}}]},{ids:[id(2),hidden]}])assert.throws(check(payload),/已由管理員隱藏/,JSON.stringify(payload));
 for(const payload of [{id:id(2)},{pending_completions:[{source_log_id:hidden},{source_event_id:hidden}]},{source_maintenance_event_id:hidden},{notes:'說明 '+hidden}])assert.doesNotThrow(check(payload),JSON.stringify(payload));
 assert.doesNotThrow(check({id:id(2),work_log_id:hidden},true),'取貨單保留原本的日誌');assert.throws(check({id:hidden},true),/已由管理員隱藏/);
 assert.doesNotThrow(()=>g.inScope({hidden_ids:[]},()=>g.c.assertHiddenLogs({id:hidden})));
});

test('資料庫沒有回傳隱藏範圍時拒絕載入；直接查表的條件也排除隱藏的日誌',async()=>{
 const g=gateway({rpc:name=>name==='erp_private_scope_v1'?{configured:false,filters:{},blocked_ids:[]}:undefined});
 const blocked=await g.write('set_work_log_hidden',{id:id(2),hidden:true});assert.ok(blocked.status>=400);
 await assert.rejects(g.inScope({},()=>g.c.initializePrivateAccess({id:id(1)})),/私人資料權限檢查失敗/);
 const path=g.inScope({configured:false,direct:false,filters:{site_work_logs:{id:[id(10)]}},hidden_ids:[id(10)]},()=>g.c.privateReadPath('site_work_logs?select=*'));
 assert.ok(decodeURIComponent(path).includes(`id.not.in.(${id(10)})`),path);
});

test('附件清單補上上傳者姓名；查不到時保留帳號，不影響日誌載入',async()=>{
 const g=gateway(),rows=[{id:id(1),work_log_id:id(2),uploaded_by:'a'},{id:id(3),work_log_id:id(2),uploaded_by:'gone'}];
 g.c.getAll=async()=>[{id:id(5),username:'a',display_name:'冠霖'}];
 assert.deepEqual(plain((await g.c.withUploaderNames({site_assets:rows})).site_assets).map(row=>row.uploaded_by_name??row.uploaded_by),['冠霖','gone']);
 g.c.getAll=async()=>{throw Error('offline');};assert.deepEqual((await g.c.withUploaderNames({site_assets:rows})).site_assets,rows);
});

const app=read('../app.js'),html=read('../index.html');
function page({admin=false,hidden=[]}={}){
 const elements=new Map(),element=key=>{if(!elements.has(key))elements.set(key,{value:'',innerHTML:'',disabled:false,addEventListener(){}});return elements.get(key);};
 const c=vm.createContext({document:{addEventListener(){},querySelector:key=>key==='#worklogfiles'?null:element(key)},window:{addEventListener(){}},matchMedia:()=>({matches:false}),
  state:{currentUser:{username:'me',private_access:{hidden_logs:hidden}},projects:[{id:'p1',code:'P1',name:'新營施工',customerId:'a',departmentId:'a1'},{id:'p2',code:'P2',name:'機房保養',customerId:'b',departmentId:''}],
   customers:[{id:'a',code:'C1',name:'甲校',category:'school'},{id:'b',code:'C2',name:'乙局',category:'government'}],customerCategories:[{code:'school',name:'學校機關'},{code:'government',name:'政府機關'}],customerDepartments:[{id:'a1',customerId:'a',name:'總務處'}],
   siteData:{logs:[{id:'l1',projectId:'p1',log_date:'2026-12-29',work_type:'工程施工',summary:'配管'},{id:'l2',projectId:'p2',log_date:'2026-12-20',work_type:'維護保養',summary:'巡檢'},{id:'l3',projectId:'p2',log_date:'2026-12-21',work_type:'維護保養'}],
    assets:[{id:'f1',work_log_id:'l1',upload_status:'uploaded',original_name:'完工照.jpg',mime_type:'image/jpeg',uploaded_by:'me',uploaded_by_name:'冠霖',uploaded_at:'2026-12-29T01:00:00Z'},{id:'f2',work_log_id:'l1',upload_status:'uploaded',original_name:'報告.pdf',mime_type:'application/pdf',uploaded_by:'other',uploaded_by_name:'世樺',uploaded_at:'2026-12-29T02:00:00Z'},
     {id:'f3',work_log_id:'l2',upload_status:'uploaded',original_name:'IMG.HEIC',mime_type:'image/heic',uploaded_by:'other',uploaded_by_name:'世樺',uploaded_at:'2026-12-20T02:00:00Z'},{id:'f4',work_log_id:'l3',upload_status:'archived',original_name:'誤傳.jpg',uploaded_by:'me'},{id:'f5',work_log_id:'not-visible',upload_status:'uploaded',original_name:'看不到.jpg',uploaded_by:'me'}]}},
  tableState:{worklogfile:{search:'',page:1,perPage:10,sortKey:'log_date',direction:'desc'}},canAdmin:()=>admin,canModule:()=>true,formatBytes:String,workLogWorkerLabels:()=>'柏翰',workLogDepartmentId:(log,project)=>project?.departmentId||'',
  workTypeLabel:value=>value,renderPagination(name,container,total,label){c.label=label;},rows:()=>[...element('#workLogFileTable').innerHTML.matchAll(/data-work-log-file-row="([^"]+)" data-first-file="([^"]+)"/g)].map(m=>m[1]+':'+m[2])});
 for(const name of ['esc','byId','valueText','matches','formatDate','formatDateTime','sortRows','tablePage','emptyRow','customerCategoryChoices','customerCategoryLabel','workLogHiddenInfo','workLogHiddenBadge'])vm.runInContext(app.split('\n').find(line=>line.startsWith('function '+name+'(')),c);
 vm.runInContext(app.split('\n').find(line=>line.startsWith('const PROJECT_WORK_TYPES')),c);
 const filters=read('../customer-appointments.js');vm.runInContext(filters.slice(filters.indexOf('function refreshFilterOptions('),filters.indexOf('function syncProjectFilters(')),c);
 vm.runInContext(read('../work-log-attachments.js'),c);vm.runInContext(read('../work-log-files.js'),c);
 const show=(values={},search='')=>{for(const key of ['Category','Customer','Department','Type','Kind','Uploader','From','To'])element('#workLogFileFilter'+key).value=values[key]||'';c.tableState.worklogfile.search=search;c.renderWorkLogFiles();return c.rows();};
 return {c,element,show};
}
test('日誌附件分頁：只列出看得到且有附件的日誌，篩選檔案時從第一個符合的檔案開啟',()=>{
 const {c,element,show}=page();
 assert.deepEqual(show(),['l1:f2','l2:f3'],'沒有附件、附件已刪除或看不到的日誌都不列出');assert.match(c.label,/共 2 筆工作日誌、3 個附件/);
 const table=element('#workLogFileTable').innerHTML;assert.match(table,/<strong>照片 1<\/strong><strong>PDF 1<\/strong>/);assert.match(table,/世樺、冠霖/);assert.match(table,/data-work-log-files="l1" data-first-file="f2">瀏覽附件/);assert.match(table,/data-edit-work-log="l1">查看日誌/);assert.doesNotMatch(table,/看不到|誤傳/);
 assert.deepEqual(show({Kind:'image'}),['l1:f1','l2:f3']);assert.match(element('#workLogFileTable').innerHTML,/符合條件 1 個/);assert.deepEqual(show({Kind:'other'}),[]);assert.match(element('#workLogFileTable').innerHTML,/沒有符合條件的日誌附件/);
 assert.deepEqual(show({Uploader:'me'}),['l1:f1']);assert.deepEqual(show({Type:'維護保養'}),['l2:f3']);assert.deepEqual(show({From:'2026-12-21'}),['l1:f2']);assert.deepEqual(show({To:'2026-12-20'}),['l2:f3']);
 assert.deepEqual(show({Category:'government'}),['l2:f3']);assert.deepEqual(show({Customer:'a'}),['l1:f2']);assert.deepEqual(show({Customer:'a',Department:'a1'}),['l1:f2']);
 assert.deepEqual(show({},'完工照'),['l1:f1'],'檔名');assert.deepEqual(show({},'新營'),['l1:f2'],'工作內容');assert.deepEqual(show({},'柏翰'),['l1:f2','l2:f3'],'施工人員');assert.deepEqual(show({},'冠霖'),['l1:f1'],'上傳者');
 for(const field of ['Category','Customer','Department','Type','Kind','Uploader','From','To'])assert.ok(html.includes(`id="workLogFileFilter${field}"`),field);
 assert.match(html,/<section class="page" id="worklogfiles" data-page="worklogfiles">/);assert.ok(html.indexOf('src="/work-log-files.js"')>html.indexOf('src="/work-log-attachments.js"'));
 assert.doesNotMatch(read('../work-log-files.js'),/\bfetch\s*\(|apiRequest|localStorage|sessionStorage/);
});
test('「已隱藏」只對管理員標示，並說明是誰在什麼時候隱藏',()=>{
 const hidden=[{id:'l1',hidden_by:'<b>老闆',hidden_at:'2026-12-29T03:00:00Z'}],admin=page({admin:true,hidden});
 assert.match(admin.c.workLogHiddenBadge('l1'),/已隱藏<\/span>$/);assert.doesNotMatch(admin.c.workLogHiddenBadge('l1'),/<b>/);assert.equal(admin.c.workLogHiddenBadge('l2'),'');admin.show();assert.match(admin.element('#workLogFileTable').innerHTML,/worklog-hidden-badge/);
 assert.equal(page({hidden}).c.workLogHiddenBadge('l1'),'');
 assert.match(app,/data-work-log-hide="\$\{log\.id\}">\$\{hidden\?"取消隱藏":"隱藏日誌"\}/);assert.match(app,/mutate\("set_work_log_hidden",\{id,hidden:hide\}/);assert.match(html,/id="worklogHiddenFilter"/);
 const audit=read('../audit-ui.js');assert.match(audit,/"hidden_work_logs":"日誌隱藏設定"/);assert.match(audit,/"set_work_log_hidden":/);
});

test('migration 不改既有資料，隱藏清單只開放給 service_role',()=>{
 const sql=read('../supabase/migrations/20261229200000_work_log_visibility.sql').replace(/\r\n/g,'\n');
 assert.match(sql,/^begin;\n/m);assert.match(sql,/notify pgrst,'reload schema';\ncommit;\s*$/);
 assert.doesNotMatch(sql,/\bdrop (table|function|policy|trigger)\b|\btruncate\b|disable row level|alter table public\.(?!hidden_work_logs)/i);
 assert.doesNotMatch(sql.replace(/create or replace function public\.delete_work_log_attachment_v1[\s\S]*?end \$function\$;/,''),/\bupdate public\.|insert into public\.(?!hidden_work_logs)|delete from public\.(?!hidden_work_logs)/i);
 assert.match(sql,/alter table public\.hidden_work_logs enable row level security;\nrevoke all on public\.hidden_work_logs from public, anon, authenticated, service_role;/);
 for(const name of ['work_log_hidden_from_v1(uuid,uuid)','erp_private_scope_v1(uuid)','set_work_log_hidden_v1(uuid,uuid,boolean)'])assert.equal(sql.split('public.'+name).length-1>=2,true,name);
});
