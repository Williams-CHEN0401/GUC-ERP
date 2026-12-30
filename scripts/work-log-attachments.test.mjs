// 工作日誌附件的檢視與刪除：Gateway 權限與快照、NAS 原檔讀取、畫面顯示規則與 migration 安全設定。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {createNasMemoryFixture} from './nas-memory-fixture.mjs';
import nasApi,{attachmentMimeType,validAttachmentPath} from '../api/nas.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const gatewaySource=stripTypeScriptTypes(read('../supabase/functions/inventory-gateway/index.ts').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const id=n=>`50000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const permission=(module,...actions)=>({module,...Object.fromEntries(['view','create','update','delete'].map(action=>['can_'+action,actions.includes(action)]))});
const uploader=[permission('worklogs','view'),permission('site','view'),permission('equipment','view','create','update')];
function gateway(permissions,{role='custom_test',rpc,get}={}){
 let handler;const calls=[],user={id:id(1),username:'file_tester',role,is_active:true,permissions};
 const c=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,console:{...console,error(){}},Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gatewaySource,c);c.currentUser=withWebsiteAccess(async()=>user);const GatewayError=vm.runInContext('Error',c);
 c.db=async()=>Response.json([],{status:201});c.get=c.getAll=async path=>get?.(path)??[];
 c.rpc=async(name,args)=>{calls.push({name,args:JSON.parse(JSON.stringify(args))});try{return await rpc?.(name,args)??{ok:true};}catch(error){throw new GatewayError(error.message);}};
 const reply=async response=>({status:response.status,body:await response.json()});
 return {c,calls,files:()=>calls.filter(call=>/work_log_attachment/.test(call.name)),
  read:async query=>reply(await handler(new Request('https://example.test/inventory-gateway?'+query))),
  write:async payload=>reply(await handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation:'delete_work_log_attachment',payload})})))};
}

test('刪除沿用上傳附件的權限（設備新增），不需要設備刪除權限',async()=>{
 const g=gateway(uploader,{rpc:()=>({id:id(2),upload_status:'archived',row_version:4})});
 const saved=await g.write({id:id(2),row_version:3});
 assert.ok(saved.status<300,JSON.stringify(saved.body));assert.equal(saved.body.result.row_version,4);
 assert.deepEqual(g.files(),[{name:'delete_work_log_attachment_v1',args:{p_actor_user_id:id(1),p_asset_id:id(2),p_row_version:3}}]);
 const denied=gateway([permission('worklogs','view'),permission('site','view'),permission('equipment','view','delete')]);
 assert.equal((await denied.write({id:id(2),row_version:3})).status,403);assert.equal(denied.files().length,0);
 for(const payload of [{},{id:'x',row_version:1},{id:id(2)},{id:id(2),row_version:0},{id:id(2),row_version:'3'},{id:id(2),row_version:1.5}]){
  const bad=gateway(uploader);assert.equal((await bad.write(payload)).status,400,JSON.stringify(payload));assert.equal(bad.files().length,0);
 }
});

test('資料庫的拒絕原因轉成對應的狀態碼，版本衝突不會當成系統錯誤',async()=>{
 for(const [message,status] of [['沒有刪除此附件的權限，只有上傳者或管理員可以刪除。',403],['此附件已被其他使用者更新，請重新整理後再試。',409],['找不到工作日誌附件，或已刪除。',404]]){
  const g=gateway(uploader,{rpc:name=>{if(name==='delete_work_log_attachment_v1')throw Error(message);}});
  const result=await g.write({id:id(2),row_version:3});assert.equal(result.status,status,message);assert.equal(result.body.error,message);
 }
});

test('讀取原檔需要工作日誌查看權限，且不接受其他查詢參數',async()=>{
 const asset={id:id(2),work_log_id:id(3),nas_path:'/GUC-ERP/a/b.jpg'};
 const g=gateway([permission('worklogs','view')],{rpc:name=>name==='work_log_attachment_file_v1'?asset:undefined});
 const ok=await g.read(`scope=work_log_attachment_file&asset_id=${id(2)}`);assert.equal(ok.status,200);assert.deepEqual(ok.body.asset,asset);
 assert.deepEqual(g.files(),[{name:'work_log_attachment_file_v1',args:{p_actor_user_id:id(1),p_asset_id:id(2)}}]);
 assert.notEqual((await g.read('scope=work_log_attachment_file&asset_id=x')).status,200);
 assert.notEqual((await g.read(`scope=work_log_attachment_file&asset_id=${id(2)}&entity=site_assets`)).status,200);
 const denied=gateway([permission('site','view'),permission('equipment','view','create')]);
 assert.equal((await denied.read(`scope=work_log_attachment_file&asset_id=${id(2)}`)).status,403);assert.equal(denied.files().length,0);assert.equal(g.files().length,1);
});

test('已刪除的附件不出現在任何一般附件快照',async()=>{
 const g=gateway(uploader,{role:'admin'});
 const rows=[{id:id(2),upload_status:'uploaded'},{id:id(3),upload_status:'archived'},{id:id(4),upload_status:null},{id:id(5),upload_status:'uploaded',construction_plan_id:id(9)},{id:id(6),upload_status:'uploaded',drawing_kind:'drawing'}];
 const snapshot=await g.c.withMaintenanceRepairState({site_assets:rows});
 assert.deepEqual(Array.from(snapshot.site_assets,row=>row.id),[id(2),id(4)]);
});

const jpg=Buffer.from([0xff,0xd8,0xff,0xe0,1,2,3,4]),pdf=Buffer.from('%PDF-1.4\nfixture'),docx=Buffer.from('PK\u0003\u0004 fixture');
test('附件格式依實際內容判斷；路徑只接受 ERP 附件資料夾內的允許格式',()=>{
 assert.equal(attachmentMimeType(jpg),'image/jpeg');assert.equal(attachmentMimeType(pdf),'application/pdf');
 for(const bytes of [docx,Buffer.from('<html><script>alert(1)</script>'),Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),Buffer.alloc(0)])assert.equal(attachmentMimeType(bytes),'application/octet-stream');
 assert.equal(validAttachmentPath('/GUC-ERP/客戶/承攬/工作/2026-12-29/照片.jpg'),true);
 for(const path of ['','/GUC-ERP/照片.jpg/','/GUC-ERP/../機密.jpg','/GUC-ERP/a/./b.jpg','/GUC-ERP/a//b.jpg','/GUC-ERP/a\\b/c.jpg','/GUC-ERP-other/a/b.jpg','/施工規劃圖/a/b.jpg','/GUC-ERP/a/b.exe','/GUC-ERP/a/b\n.jpg'])assert.equal(validAttachmentPath(path),false,path);
});

test('NAS 讀取附件：核對大小與雜湊值，圖片與 PDF 可顯示，其他格式只能下載',async()=>{
 const previousFetch=globalThis.fetch,savedEnv={...process.env},nas=createNasMemoryFixture(),path='/GUC-ERP/客戶/承攬/工作/2026-12-29/照片.jpg';
 Object.assign(process.env,{VERCEL_ENV:'production',NAS_WEBDAV_URL:'https://nas.invalid',NAS_WEBDAV_USERNAME:'fixture',NAS_WEBDAV_PASSWORD:'isolated-test-password',NAS_WEBDAV_ROOT:'/GUC-ERP'});
 // 沒有案場查看或設備權限的上傳者：權限由閘道決定，不套用上傳附件的檢查。
 nas.setRole('custom_test',[permission('worklogs','view')]);
 let asset,denied=null;
 globalThis.fetch=async(url,init)=>new URL(String(url)).searchParams.get('scope')==='work_log_attachment_file'?(denied?Response.json({error:denied.error},{status:denied.status}):Response.json({asset})):nas.fetch(url,init);
 const load=(extra='',assetId=id(2))=>nasApi.fetch(new Request(`https://erp.invalid/api/nas?mode=work_log_attachment&asset_id=${assetId}${extra}`,{headers:{Authorization:'Bearer synthetic-session'}}));
 const put=(bytes,name='現場照片.jpg')=>{nas.files.set(path,bytes);asset={id:id(2),work_log_id:id(3),storage_provider:'nas',nas_path:path,original_name:name,file_size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};};
 try{
  put(jpg);let response=await load();
  assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/jpeg');assert.match(response.headers.get('content-disposition'),/^inline; filename="attachment"; filename\*=UTF-8''%E7%8F%BE/);
  assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.match(response.headers.get('content-security-policy'),/sandbox/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),jpg);
  assert.match((await load('&download=1')).headers.get('content-disposition'),/^attachment/);
  put(docx,'報告.docx');response=await load();assert.equal(response.headers.get('content-type'),'application/octet-stream');assert.match(response.headers.get('content-disposition'),/^attachment/);
  // 副檔名是 jpg、內容是網頁：不可以用網頁或圖片格式回傳。
  put(Buffer.from('<html><script>alert(1)</script>'));response=await load();assert.equal(response.headers.get('content-type'),'application/octet-stream');
  put(jpg);nas.files.set(path,Buffer.from([0xff,0xd8,0xff,0xe0,9,9,9,9]));assert.equal((await load()).status,409,'NAS 內容被換過');
  put(jpg);nas.files.delete(path);assert.equal((await load()).status,404);
  put(jpg);asset.nas_path='/GUC-ERP/../secret/a.jpg';assert.equal((await load()).status,409);
  put(jpg);asset.id=id(8);assert.equal((await load()).status,404);
  assert.equal((await load('','not-a-uuid')).status,400);
  const reads=nas.calls.filter(call=>call.method==='GET').length;denied={status:403,error:'此工作日誌已由管理員隱藏，沒有查看或修改的權限。'};
  response=await load();assert.equal(response.status,403);assert.match(JSON.stringify(await response.json()),/已由管理員隱藏/);
  assert.equal(nas.calls.filter(call=>call.method==='GET').length,reads,'沒有權限時不讀取 NAS');
 }finally{globalThis.fetch=previousFetch;for(const key of Object.keys(process.env))if(!(key in savedEnv))delete process.env[key];Object.assign(process.env,savedEnv);}
});

function ui({username='worker',admin=false,create=true}={}){
 const listeners={},c=vm.createContext({document:{addEventListener(){},querySelector:()=>null},window:{addEventListener:(type,fn)=>{listeners[type]=fn;}},HTMLDialogElement:class{},
  state:{currentUser:{username},siteData:{assets:[]}},canAdmin:()=>admin,canModule:(module,action='VIEW')=>module==='site'||(module==='equipment'&&action==='CREATE'&&create),
  esc:value=>String(value??'').replace(/[&<>"]/g,char=>`&#${char.charCodeAt(0)};`),formatBytes:value=>value+' B',formatDateTime:value=>value});
 vm.runInContext(read('../work-log-attachments.js'),c);c.listeners=listeners;return c;
}
const row=(n,extra={})=>({id:id(n),work_log_id:id(3),upload_status:'uploaded',original_name:`檔案${n}.jpg`,uploaded_by:'worker',uploaded_at:`2026-12-29T0${n%10}:00:00Z`,file_size:10,row_version:1,...extra});
test('清單只列出此日誌目前的附件；看得到日誌的人都能檢視，只有上傳者或管理員有刪除按鈕',()=>{
 const c=ui();c.state.siteData.assets=[row(1),row(2,{uploaded_by:'other'}),row(4,{work_log_id:id(9)}),row(5,{upload_status:'archived'}),row(6,{original_name:'<b>.jpg'})];
 const html=c.workLogAttachmentSection(id(3));
 assert.match(html,/已上傳的附件（3）/);assert.ok(html.indexOf(id(6))<html.indexOf(id(1)),'新的在前');assert.doesNotMatch(html,/<b>\.jpg/);
 assert.deepEqual([...html.matchAll(/data-attachment-view="([^"]+)"/g)].map(m=>m[1]),[id(6),id(2),id(1)]);assert.equal([...html.matchAll(/data-attachment-remove=/g)].length,2);
 assert.match(html,/只有上傳者或管理員可以刪除/);assert.match(html,/您上傳/);assert.match(html,/other/);
 const manager=ui({username:'boss',admin:true});manager.state.siteData.assets=c.state.siteData.assets;assert.equal([...manager.workLogAttachmentSection(id(3)).matchAll(/data-attachment-remove=/g)].length,3);
 const readOnly=ui({create:false});readOnly.state.siteData.assets=c.state.siteData.assets;const limited=readOnly.workLogAttachmentSection(id(3));assert.match(limited,/data-attachment-view/);assert.doesNotMatch(limited,/data-attachment-remove/);
 assert.match(ui().workLogAttachmentSection(id(3)),/還沒有附件/);
});
test('上傳後立即列出並標示；刪除後過期的快照不會讓附件再出現，同名覆蓋的新版本會',()=>{
 const c=ui();c.state.siteData.assets=[row(1)];
 c.rememberWorkLogAttachments([{...row(2),site_id:id(7),project_id:id(8)}]);
 assert.deepEqual(Array.from(c.workLogAttachments(id(3)),item=>item.id),[id(2),id(1)]);assert.equal(c.state.siteData.assets[0].projectId,id(8));
 assert.match(c.workLogAttachmentSection(id(3)),/剛上傳 1 個檔案/);
 vm.runInContext(`removedWorkLogAttachments.set('${id(2)}',2)`,c);assert.deepEqual(Array.from(c.workLogAttachments(id(3)),item=>item.id),[id(1)]);
 c.rememberWorkLogAttachments([row(2,{row_version:3})]);assert.equal(c.workLogAttachments(id(3)).length,2);
 c.listeners['guc:session-changed']();assert.doesNotMatch(c.workLogAttachmentSection(id(3)),/剛上傳/);
 assert.doesNotThrow(()=>c.rememberWorkLogAttachments(undefined));
});

test('migration 只新增三個函式並改一個條件，不改資料也不開放前端直接執行',()=>{
 const sql=read('../supabase/migrations/20261229100000_work_log_attachment_review.sql').replace(/\r\n/g,'\n');
 assert.match(sql,/^begin;\n/m);assert.match(sql,/notify pgrst,'reload schema';\ncommit;\s*$/);
 assert.doesNotMatch(sql,/\b(create|alter|drop) (table|policy|trigger|type|index)\b|\bdelete from\b|\btruncate\b|disable row level|security definer/i);
 assert.equal([...sql.matchAll(/create function/g)].length,3);assert.equal([...sql.matchAll(/set search_path to ''/g)].length,3);
 assert.equal([...sql.matchAll(/revoke all on function .* from public,anon,authenticated;/g)].length,3);assert.equal([...sql.matchAll(/grant execute on function .* to service_role;/g)].length,3);
 assert.match(sql,/e7f597763902f802bc2893933737a5d5/);
 const app=read('../app.js'),html=read('../index.html');
 assert.match(app,/if\(modal\.dataset\.workLogId\)\{finishWorkLogAttachmentUpload\(form\);return;\}/);assert.match(html,/<script src="\/work-log-attachments\.js" defer><\/script>/);
 assert.match(read('../audit-ui.js'),/"delete_work_log_attachment":"刪除工作日誌附件"/);
});
