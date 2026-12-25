// 品項照片：gateway 權限／圖檔檢查／檔案與資料一致、讀取範圍、前端純函式與 migration 安全設定。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const gatewayTs=read('../supabase/functions/inventory-gateway/index.ts');
const gatewaySource=stripTypeScriptTypes(gatewayTs.replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const migration=read('../supabase/migrations/20261225150000_inventory_item_photos.sql');
const frontend=read('../item-photos.js'),storage=read('../inventory-storage.js'),app=read('../app.js'),html=read('../index.html');
const id=n=>`40000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const permission=(module,...actions)=>({module,...Object.fromEntries(['view','create','update','delete'].map(action=>['can_'+action,actions.includes(action)]))});
// 只有標頭的 JPEG：SOI、APP0、SOF0（高、寬）與填充。
function jpeg(width,height,size=200){
 const head=[0xff,0xd8,0xff,0xe0,0,4,0,0,0xff,0xc0,0,17,8,height>>8,height&255,width>>8,width&255,3,1,0x22,0,2,0x11,1,3,0x11,1];
 return Buffer.concat([Buffer.from(head),Buffer.alloc(Math.max(0,size-head.length))]);
}
const image=jpeg(1600,1200,5000),thumb=jpeg(240,180,300),good={inventory_item_id:id(5),kind:'label',caption:' 外箱側面 ',image:image.toString('base64'),thumb:thumb.toString('base64')};

function gateway(permissions,{fetchStatus={},rpc,get}={}){
 let handler;const calls=[];
 const user={id:id(1),username:'photo_tester',role:'custom_test',is_active:true,permissions};
 const c=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,crypto,atob,btoa,Uint8Array,console:{...console,error:(...args)=>calls.push({log:args[0]})},Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(gatewaySource,c);c.currentUser=withWebsiteAccess(async()=>user);
 const GatewayError=vm.runInContext('Error',c);// 與 gateway 同一個執行環境的 Error，instanceof 才會成立
 c.db=async()=>Response.json([],{status:201});
 c.get=c.getAll=async path=>get?.(path)??[];
 c.timedFetch=async(url,init={})=>{const method=init.method||'GET';calls.push({fetch:`${method} ${url.replace(/^.*\/storage\/v1\/object\//,'')}`,body:init.body,type:new Headers(init.headers).get('content-type')});return new Response(method==='GET'?image:'{}',{status:fetchStatus[method]||200});};
 c.rpc=async(name,args)=>{const call={rpc:name,args:JSON.parse(JSON.stringify(args))};calls.push(call);let custom;try{custom=await rpc?.(name,call.args);}catch(error){throw new GatewayError(error.message);}return custom??(name==='inventory_item_photos_read_v1'?{summary:[]}:{ok:true});};
 const send=async(operation,payload)=>{const r=await handler(new Request('https://example.test/inventory-gateway',{method:'POST',body:JSON.stringify({operation,payload})}));return {status:r.status,body:await r.json()};};
 const load=async(query,headers={})=>{const r=await handler(new Request('https://example.test/inventory-gateway?'+query,{headers}));return {status:r.status,body:await r.json()};};
 const photoCalls=()=>calls.filter(call=>call.fetch||/item_photo/.test(call.rpc||''));
 return {c,send,load,calls,photoCalls};
}
const manager=options=>gateway([permission('inventory','view','create','update','delete')],options);

test('照片操作沿用 inventory 的新增、修改、刪除權限；只有查看或只有取貨、進貨權限都不能寫入',async()=>{
 const g=manager();
 for(const [operation,action] of [['create_item_photo','CREATE'],['update_item_photo','UPDATE'],['delete_item_photo','DELETE']])assert.deepEqual({...g.c.operationPermission(operation,{id:id(2)})},{module:'inventory',action},operation);
 const payloads={create_item_photo:good,update_item_photo:{id:id(2),row_version:1,is_primary:true},delete_item_photo:{id:id(2),row_version:1}};
 for(const permissions of [[permission('inventory','view')],[permission('pickups','view','create','update','delete'),permission('purchases','view','create','update','delete')]]){
  const denied=gateway(permissions);for(const [operation,payload] of Object.entries(payloads))assert.equal((await denied.send(operation,payload)).status,403,operation);
  assert.deepEqual(denied.photoCalls(),[],'拒絕時不碰儲存空間與資料庫');
 }
 const updater=gateway([permission('inventory','view','update')]);
 assert.equal((await updater.send('create_item_photo',good)).status,403);assert.equal((await updater.send('delete_item_photo',payloads.delete_item_photo)).status,403);assert.equal((await updater.send('update_item_photo',payloads.update_item_photo)).status,201);
});

test('新增照片：先存檔案再寫資料，尺寸與雜湊由伺服器計算',async()=>{
 const g=manager(),result=await g.send('create_item_photo',{...good,width_px:9,sha256:'x',is_primary:true,storage_path:'evil'});
 assert.equal(result.status,201,JSON.stringify(result.body));
 const [upload,save]=g.photoCalls();
 assert.match(upload.fetch,new RegExp(`^POST inventory-item-photos/${id(5)}/[0-9a-f-]{36}\\.jpg$`));assert.equal(upload.type,'image/jpeg');assert.deepEqual(Buffer.from(upload.body),image);
 const {id:photoId,...payload}=save.args.p_payload;
 assert.equal(save.rpc,'add_inventory_item_photo_v1');assert.equal(save.args.p_actor,id(1));assert.ok(upload.fetch.endsWith(`${photoId}.jpg`));
 assert.deepEqual(payload,{kind:'label',caption:'外箱側面',inventory_item_id:id(5),file_size:5000,width_px:1600,height_px:1200,sha256:createHash('sha256').update(image).digest('hex'),thumb:good.thumb});
});

test('不是 JPEG、尺寸或大小不符、欄位不正確時，不存檔也不寫資料',async()=>{
 const g=manager(),b64=buffer=>buffer.toString('base64');
 const cases=[{image:b64(Buffer.from('<svg onload=alert(1)>'))},{image:b64(Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47]),Buffer.alloc(100)]))},{image:'data:image/jpeg;base64,AAAA'},{image:''},{image:null},
  {image:b64(jpeg(2001,100))},{image:b64(jpeg(1600,1200,1_000_001))},{image:b64(Buffer.from([0xff,0xd8,0xff,0xd9]))},{thumb:b64(jpeg(321,100))},{thumb:b64(jpeg(240,180,40_001))},{thumb:undefined},
  {kind:'selfie'},{kind:''},{caption:'字'.repeat(101)},{caption:5},{inventory_item_id:'1F'},{inventory_item_id:undefined}];
 for(const change of cases){const r=await g.send('create_item_photo',{...good,...change});assert.equal(r.status,400,JSON.stringify(change).slice(0,80));}
 for(const payload of [{id:'x',row_version:1},{id:id(2),row_version:0},{id:id(2)},{id:id(2),row_version:1,kind:'x'},{id:id(2),row_version:1,is_primary:'true'}])assert.equal((await g.send('update_item_photo',payload)).status,400,JSON.stringify(payload));
 assert.equal((await g.send('delete_item_photo',{id:id(2)})).status,400);
 assert.deepEqual(g.photoCalls(),[]);
});

test('寫入資料失敗時移除檔案；逾時但其實已寫入時視為成功；無法確認時保留檔案',async()=>{
 const fail=async name=>{if(name==='add_inventory_item_photo_v1')throw Error('這張照片已經上傳過。');};
 const removed=manager({rpc:fail}),r=await removed.send('create_item_photo',good);
 assert.equal(r.status,400);assert.match(r.body.error,/已經上傳過/);
 const [upload,,cleanup]=removed.photoCalls();assert.equal(cleanup.fetch,'DELETE inventory-item-photos');assert.deepEqual(JSON.parse(cleanup.body),{prefixes:[upload.fetch.replace('POST inventory-item-photos/','')]});
 const saved=manager({rpc:fail,get:path=>path.startsWith('inventory_item_photos?id=eq.')?[{id:id(8),inventory_item_id:id(5),is_primary:true,row_version:1}]:[]});
 const ok=await saved.send('create_item_photo',good);assert.equal(ok.status,201);assert.equal(ok.body.result.id,id(8));assert.ok(!saved.photoCalls().some(call=>/^DELETE/.test(call.fetch||'')));
 const unknown=manager({rpc:fail,get:path=>{if(path.startsWith('inventory_item_photos?id=eq.'))throw Error('讀取資料失敗。');return [];}});
 assert.equal((await unknown.send('create_item_photo',good)).status,400);assert.ok(!unknown.photoCalls().some(call=>/^DELETE/.test(call.fetch||'')));
 const refused=manager({fetchStatus:{POST:500}}),error=await refused.send('create_item_photo',good);
 assert.equal(error.status,400);assert.match(error.body.error,/照片儲存失敗/);assert.ok(!refused.calls.some(call=>call.rpc==='add_inventory_item_photo_v1'));
});

test('刪除照片後移除檔案且不回傳路徑；檔案移除失敗不影響結果',async()=>{
 const rpc=async name=>name==='delete_inventory_item_photo_v1'?{deleted:1,inventory_item_id:id(5),storage_path:`${id(5)}/${id(2)}.jpg`,primary_id:null}:undefined;
 for(const fetchStatus of [{},{DELETE:500}]){
  const g=manager({rpc,fetchStatus}),r=await g.send('delete_item_photo',{id:id(2),row_version:3});
  assert.equal(r.status,201);assert.ok(!JSON.stringify(r.body).includes('storage_path'));
  assert.deepEqual(g.photoCalls()[0],{rpc:'delete_inventory_item_photo_v1',args:{p_actor:id(1),p_id:id(2),p_row_version:3}});
  assert.deepEqual(JSON.parse(g.photoCalls()[1].body),{prefixes:[`${id(5)}/${id(2)}.jpg`]});
  assert.equal(g.calls.some(call=>call.log==='ITEM_PHOTO_FILE_NOT_REMOVED'),!!fetchStatus.DELETE);
 }
});

test('刪除品項成功才移除照片檔案；品項沒有照片時不呼叫儲存空間',async()=>{
 const get=path=>path.startsWith('inventory_item_photos?inventory_item_id=eq.')?[{storage_path:'a/1.jpg'},{storage_path:'a/2.jpg'}]:[];
 const g=manager({get});assert.equal((await g.send('delete_inventory_item',{id:id(5),row_version:1})).status,201);
 assert.deepEqual(JSON.parse(g.photoCalls().at(-1).body),{prefixes:['a/1.jpg','a/2.jpg']});
 const blocked=manager({get,rpc:async name=>{if(name==='delete_inventory_item')throw Error('此品項已有取貨紀錄。');}});
 assert.equal((await blocked.send('delete_inventory_item',{id:id(5),row_version:1})).status,400);assert.deepEqual(blocked.photoCalls(),[]);
 const none=manager();assert.equal((await none.send('delete_inventory_item',{id:id(5),row_version:1})).status,201);assert.deepEqual(none.photoCalls(),[]);
});

test('有庫存、進貨或取貨查看權限的人可以看照片；其他模組與案場系統不行',async()=>{
 const rpc=async(name,args)=>name==='inventory_item_photos_read_v1'&&args.p_filters.photo_id?{photo:{id:args.p_filters.photo_id,storage_path:`${id(5)}/${id(2)}.jpg`,mime_type:'image/jpeg'}}:undefined;
 for(const module of ['inventory','purchases','pickups']){
  const g=gateway([permission(module,'view')],{rpc});
  for(const [query,filters] of [['',{}],['&inventory_item_id='+id(5),{inventory_item_id:id(5)}],[`&photo_ids=${id(2)},${id(3)},${id(2)}`,{photo_ids:[id(2),id(3)]}]]){
   assert.equal((await g.load('scope=item_photos'+query)).status,200,module+query);assert.deepEqual(g.photoCalls().at(-1),{rpc:'inventory_item_photos_read_v1',args:{p_actor:id(1),p_filters:filters}});
  }
  const full=await g.load('scope=item_photos&photo_id='+id(2));
  assert.equal(full.status,200);assert.deepEqual(full.body.item_photos,{photo:{id:id(2),mime_type:'image/jpeg',data:image.toString('base64')}});assert.equal(g.photoCalls().at(-1).fetch,`GET authenticated/inventory-item-photos/${id(5)}/${id(2)}.jpg`);
 }
 const g=manager();
 for(const query of ['&photo_ids=x','&photo_ids=','&photo_id=1','&inventory_item_id=1','&photo_ids='+Array.from({length:61},(_,i)=>id(100+i)).join(','),'&entity=customers'])assert.equal((await g.load('scope=item_photos'+query)).status,400,query);
 assert.deepEqual(g.photoCalls(),[]);
 for(const [permissions,headers] of [[[permission('projects','view')]],[[permission('worklogs','view','create')]],[[permission('inventory','view'),permission('site','view')],{'x-guc-system':'site'}]]){const denied=gateway(permissions);assert.equal((await denied.load('scope=item_photos',headers)).status,403);assert.deepEqual(denied.photoCalls(),[]);}
});

test('庫存與進出貨資料附上照片摘要；選項更新不附；讀取失敗只列入 errors',async()=>{
 for(const [module,scope] of [['inventory','inventory'],['pickups','transactions'],['purchases','transactions']]){
  const g=gateway([permission(module,'view')]),r=await g.load('scope='+scope);assert.equal(r.status,200,module);assert.deepEqual(r.body.item_photos,{summary:[]},module);
  const broken=gateway([permission(module,'view')],{rpc:async name=>{if(name==='inventory_item_photos_read_v1')throw Error('relation does not exist');return {};}}),degraded=await broken.load('scope='+scope);
  assert.equal(degraded.status,200,module);assert.ok(degraded.body.errors.some(error=>error.dataset==='item_photos'));assert.ok(degraded.body.inventory_storage,'照片讀取失敗不影響倉儲配置');
 }
 const options=gateway([permission('pickups','view')]);assert.ok(!Object.hasOwn((await options.load('scope=transactions&options_only=1')).body,'item_photos'));
});

test('稽核日誌可辨識照片操作，且不記錄圖片內容',()=>{
 const g=manager(),ui=read('../audit-ui.js');
 for(const operation of ['create_item_photo','update_item_photo','delete_item_photo']){const meta=g.c.auditOperation(operation,{id:id(2),...good});assert.equal(meta.entityType,'inventory_item_photos');assert.ok(!JSON.stringify(meta).includes(good.image.slice(0,40)));}
 for(const label of ['品項照片','新增品項照片','修改品項照片','刪除品項照片','外箱','型號標籤','實物'])assert.ok(ui.includes(`"${label}"`),label);
 assert.match(migration,/create trigger inventory_item_photos_form_audit /);assert.doesNotMatch(migration,/create trigger inventory_item_photo_thumbs/);
});

function view({permissions=['VIEW'],summary=[]}={}){
 const c=vm.createContext({console,Map,Set,state:{inventory:[{id:id(5),name:'交換器<b>"24"</b>'}],itemPhotos:summary===null?undefined:{summary}},byId:(list,key)=>list.find(row=>row.id===key),canModule:(module,action='VIEW')=>module==='inventory'&&permissions.includes(action)});
 vm.runInContext(app.split('\n').find(line=>line.startsWith('function esc(')),c);
 vm.runInContext(frontend.slice(0,frontend.indexOf('\n(()=>{')),c);return c;
}
test('縮圖依權限與照片狀態顯示，名稱會跳脫；放在按鈕或勾選列內時不會產生巢狀按鈕',()=>{
 const summary=[{inventory_item_id:id(5),photo_id:id(2),count:3}],viewer=view({summary});
 const thumbHtml=viewer.itemPhotoThumb(id(5));
 assert.match(thumbHtml,/^<button type="button" class="item-photo-thumb"/);assert.match(thumbHtml,/aria-label="查看「交換器&lt;b&gt;/);assert.doesNotMatch(thumbHtml,/<b>/);assert.match(thumbHtml,new RegExp(`data-photo-thumb="${id(2)}"`));assert.match(thumbHtml,/item-photo-count" aria-hidden="true">3</);
 assert.match(viewer.itemPhotoThumb(id(5),{link:false}),/^<span class="item-photo-thumb"/);assert.doesNotMatch(viewer.itemPhotoThumb(id(5),{link:false,small:true}),/<button|item-photo-count/);
 assert.match(view().itemPhotoThumb(id(5)),/^<span class="item-photo-thumb is-empty is-static"[^>]*>無<wbr>照片</);
 assert.match(view({permissions:['VIEW','CREATE']}).itemPhotoThumb(id(5)),/^<button [^>]*is-empty[^>]*>＋<wbr>照片</);
 assert.match(view({permissions:['VIEW','CREATE']}).itemPhotoThumb(id(5),{link:false,empty:false}),/^<span hidden /);
 assert.match(view({summary:null}).itemPhotoThumb(id(5)),/^<span hidden /);assert.equal(view().itemPhotoThumb(''),'');
 assert.equal(view({summary:null}).itemPhotoCell(id(5),'名稱'),'名稱');assert.match(viewer.itemPhotoCell(id(5),'名稱'),/^<div class="item-photo-cell"><button [\s\S]*<div>名稱<\/div><\/div>$/);
 // 勾選列（label）與結果按鈕（button）裡只能放不可點的縮圖。
 assert.match(storage,/<label class="storage-pick">[^`]*\$\{photo\(i\.id,\{link:false,empty:false\}\)\}/);assert.match(storage,/storage-tier-item\\?">\$\{photo\(id,\{link:false,small:true,empty:false\}\)\}/);
 assert.match(app,/-search-item="\$\{esc\(item\.id\)\}">\$\{typeof itemPhotoThumb==="function"\?itemPhotoThumb\(item\.id,\{link:false,empty:false\}\):""\}/);
});

test('縮小尺寸、檔案大小與預設內容的計算',()=>{
 const c=view(),plain=value=>JSON.parse(JSON.stringify(value));
 assert.deepEqual(plain(c.itemPhotoSize(4032,3024,1600)),{width:1600,height:1200});assert.deepEqual(plain(c.itemPhotoSize(3024,4032,240)),{width:180,height:240});
 assert.deepEqual(plain(c.itemPhotoSize(800,600,1600)),{width:800,height:600},'不放大小圖');assert.deepEqual(plain(c.itemPhotoSize(5000,1,240)),{width:240,height:1});
 const bytes=vm.runInContext('itemPhotoBase64Bytes',c),next=vm.runInContext('itemPhotoNextKind',c);
 for(const length of [1,2,3,1000,1001])assert.equal(bytes(Buffer.alloc(length).toString('base64')),length);
 assert.equal(next([]),'box');assert.equal(next([{kind:'box'}]),'label');assert.equal(next([{kind:'box'},{kind:'label'},{kind:'product'}]),'other');
 const limits=vm.runInContext('ITEM_PHOTO',c);
 assert.ok(limits.side<=2000&&limits.bytes<1_000_000&&limits.thumbSide<=320&&limits.thumbBytes<40_000&&limits.batch<=60,'前端上限不超過伺服器');
 assert.ok((limits.bytes+limits.thumbBytes)*4/3+1000<2_000_000,'整個請求小於代理的 2 MB 上限');
});

test('頁面載入順序與網站安全政策',()=>{
 assert.ok(html.includes('/item-photos.css'));assert.ok(html.indexOf('/app.js')<html.indexOf('/item-photos.js')&&html.indexOf('/item-photos.js')<html.indexOf('/inventory-storage.js'));
 assert.doesNotMatch(frontend,/\bstyle="|createObjectURL|blob:/,'CSP 不允許 HTML style 屬性與 blob: 圖片');
 assert.match(frontend,/addEventListener\('cancel',event=>\{if\(saving\)event\.preventDefault\(\);\}\)/,'讀取中可以關閉，上傳或儲存中不可關閉');assert.match(frontend,/\},false\);\n \}\n window\.openItemPhotos/);
 assert.match(app,/if\(has\("item_photos"\)\)\{state\.itemPhotos=/);
 assert.match(storage,/if\(output\._html!==html\)\{output\._html=html;output\.innerHTML=html;\}/,'縮圖載入後不會反覆重畫取貨、進貨明細');
});

test('即時庫存名稱欄：縮圖旁的文字至少 8 個字寬，平板與手機的欄寬上限加上縮圖寬度，不蓋到下一欄',()=>{
 const css=read('../item-photos.css').replaceAll('\r\n','\n'),rwd=read('../typography-rwd.css');
 assert.ok(css.includes('.item-photo-cell{display:flex;align-items:center;gap:10px}\n.item-photo-cell>div{min-width:8em}'));
 for(const [media,limit] of [['(pointer:coarse) and (min-width:700px)','16em'],['(max-width:699px)','11em']]){
  assert.ok(css.includes(`@media${media}{.table-card #inventoryTable td:has(>.item-photo-cell){max-width:calc(${limit} + 58px)}}`),media);
  assert.ok(rwd.includes(`max-width: ${limit}; }`),'清單欄寬上限改變時，名稱欄要一起調整');
 }
});

test('migration 只新增物件：私有儲存桶、RLS、只授權 service_role、函式固定 search_path',()=>{
 for(const table of ['inventory_item_photos','inventory_item_photo_thumbs'])assert.match(migration,new RegExp(`alter table public\\.${table} enable row level security`));
 assert.match(migration,/revoke all on public\.inventory_item_photos, public\.inventory_item_photo_thumbs from public, anon, authenticated;/);
 assert.match(migration,/values \('inventory-item-photos', 'inventory-item-photos', false, 1000000, array\['image\/jpeg'\]\)/);
 assert.doesNotMatch(migration,/create policy|security definer|drop |alter table public\.(?!inventory_item_photo)/i);
 const functions=[...migration.matchAll(/create function (public\.\w+)\([^)]*\)[^$]*\$\$/g)];
 assert.equal(functions.length,5);for(const [definition,name] of functions){assert.match(definition,/security invoker set search_path=''/,name);assert.ok(migration.slice(migration.indexOf('revoke all on function')).includes(name),name);}
 assert.match(migration,/^begin;\nset local lock_timeout='5s';/);assert.match(migration.trim(),/notify pgrst,'reload schema';\ncommit;$/);
});
