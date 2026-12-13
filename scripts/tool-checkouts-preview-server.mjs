// 工具領用單預覽：實際前端 → 實際 Gateway 程式（vm）→ 實際 SQL 函式（記憶體內 PGlite）。只監聽 127.0.0.1，
// 使用明確的測試帳號，不讀取正式密鑰、不連線正式或測試站資料庫。其他頁面資料回傳空白快照。
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
import {AsyncLocalStorage} from 'node:async_hooks';
import vm from 'node:vm';
import {toolCheckoutDatabase} from './tool-checkouts-fixture.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const TOOL_RPCS=new Set(['tool_checkout_read_v1','save_company_tool_v1','delete_company_tool_v1','save_company_vehicle_v1','delete_company_vehicle_v1','save_tool_checkout_v1','return_tool_checkout_v1','delete_tool_checkout_v1']);
const TOOL_OPERATIONS=new Set(['create_company_tool','update_company_tool','delete_company_tool','create_company_vehicle','update_company_vehicle','delete_company_vehicle','create_tool_checkout','update_tool_checkout','return_tool_checkout','delete_tool_checkout']);
const access={erp:{visible:true,login:true},accounting:{visible:false,login:false},site:{visible:false,login:false}};

export async function toolCheckoutServer(){
 const fixture=await toolCheckoutDatabase(),{db,ids}=fixture,calls=[],failures=[];
 const users={
  admin:{id:ids.admin,username:'fixture-admin',display_name:'測試管理員',role:'admin',is_active:true,website_access:access},
  reader:{id:ids.reader,username:'fixture-reader',display_name:'測試查看者',role:'tool_reader',is_active:true,website_access:access,role_name:'工具查看',
   permissions:[{module:'pickups',can_view:true,can_create:false,can_update:false,can_delete:false}]}
 };
 // 只認明確的測試權杖；沒有權杖時不給任何身分，避免把未登入誤當成管理員。
 const requestUser=headers=>{const token=String(headers.get?headers.get('authorization'):headers.authorization||'').replace(/^Bearer\s+/i,'');return token==='isolated-admin'?users.admin:token==='isolated-reader'?users.reader:null;};
 let handler;
 const source=stripTypeScriptTypes((await readFile(new URL('../supabase/functions/inventory-gateway/index.ts',import.meta.url),'utf8')).replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
 const context=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,DOMException,AbortController,setTimeout,clearTimeout,crypto,console,Deno:{env:{get:()=>''},serve:fn=>handler=fn}});
 vm.runInContext(source,context);
 const GatewayError=vm.runInContext('Error',context);
 context.currentUser=async request=>requestUser(request.headers);
 context.get=context.getAll=async()=>[];
 context.db=async(target,init={})=>{if(String(target).startsWith('audit_logs'))return new Response('[]',{status:201,headers:{'Content-Type':'application/json'}});throw Error('Isolated preview denies REST access: '+target);};
 context.rpc=async(name,args)=>{
  if(!TOOL_RPCS.has(name))throw Error('Isolated preview denies unrelated RPC: '+name);
  const keys=Object.keys(args);if(keys.some(key=>!/^p_[a-z][a-z0-9_]*$/.test(key)))throw Error('Invalid test argument');
  await db.exec('set role service_role');
  try{const result=(await db.query(`select to_jsonb(public.${name}(${keys.map((key,i)=>`${key}=>$${i+1}`).join(',')})) as result`,keys.map(key=>args[key]!==null&&typeof args[key]==='object'?JSON.stringify(args[key]):args[key]))).rows[0].result;calls.push({name,args,result});return result;}
  catch(error){
   failures.push({name,message:error.message});
   // 與正式 Gateway 的 rpc() 相同：PostgREST 錯誤碼 P0001 的中文訊息原樣顯示，其他錯誤換成通用訊息。錯誤物件需建立在 Gateway 的 vm 內。
   const code=error.code,message=code==='P0001'&&/[㐀-鿿]/.test(error.message)?error.message.slice(0,300):code==='23505'?'資料已存在，請確認後重試。':code==='23503'?'此資料仍被其他紀錄使用，請先解除關聯後再重試。':'資料處理失敗，請確認輸入內容後重試。';
   throw new GatewayError(message);
  }
  finally{await db.exec('reset role');}
 };
 const empty=user=>({current_user:user,customers:[],customer_departments:[],customer_categories:[],projects:[],sites:[],site_workers:[],site_work_logs:[],site_work_log_workers:[],maintenance_events:[],maintenance_event_equipment:[],maintenance_event_workers:[],repair_items:[],equipment_registry:[],contract_service_types:[],customer_contract_services:[],categories:[],items:[],pickups:[],receipts:[],suppliers:[],item_aliases:{aliases:[],permissions:{}},inventory_storage:{locations:[],categories:[],assignments:[],permissions:{manage:false}},errors:[]});
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');res.setHeader('Cache-Control','no-store');
  try{
   // app.js 在此設定檔之前讀取權杖，因此權杖不同時寫入後重新載入一次。
   if(url.pathname==='/api/public-config'){res.setHeader('Content-Type','application/javascript');res.end('globalThis.GUC_PUBLIC_CONFIG={};{const k="GUC_ERP_ACCESS_TOKEN",t=new URLSearchParams(location.search).get("test_user")==="reader"?"isolated-reader":"isolated-admin";if(sessionStorage.getItem(k)!==t){sessionStorage.setItem(k,t);location.reload();}}');return;}
   if(url.pathname==='/api/inventory'){
    res.setHeader('Content-Type','application/json');
    const user=requestUser(req.headers);
    if(!user){res.writeHead(401);res.end('{"error":"請先登入。"}');return;}
    if(req.method==='GET'&&url.searchParams.get('scope')!=='tool_checkouts'){res.end(JSON.stringify({scope:url.searchParams.get('scope')||'session',...empty(user)}));return;}
    let body='';if(req.method==='POST'){for await(const chunk of req){body+=chunk;if(body.length>1000000)throw Error('Too large');}
     if(!TOOL_OPERATIONS.has(JSON.parse(body).operation)){res.writeHead(403);res.end('{"error":"隔離預覽只允許工具領用單操作。"}');return;}}
    const result=await handler(new Request('http://127.0.0.1/inventory-gateway'+url.search,{method:req.method,headers:{authorization:req.headers.authorization||'','content-type':'application/json'},body:req.method==='POST'?body:undefined}));
    res.writeHead(result.status);res.end(await result.text());return;
   }
   if(url.pathname.startsWith('/api/')){res.writeHead(403,{'Content-Type':'application/json'});res.end('{"error":"隔離預覽不提供其他 API 或 NAS。"}');return;}
   const relative=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname),file=path.resolve(root,'.'+relative);
   if(!file.startsWith(root)||!(relative==='/index.html'||/^\/[\w-]+\.(js|css)$/.test(relative)||relative.startsWith('/assets/'))){res.writeHead(404);res.end();return;}
   let content=await readFile(file);
   if(relative==='/app.js')content=content.toString().replace('const PREVIEW_MODE = location.hostname !== PRODUCTION_HOST;','const PREVIEW_MODE = false; // Isolated in-memory DB, never production');
   res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(content);
  }catch(error){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.message}));}
 });
 return {...fixture,server,calls,failures,users};
}
if(process.argv[1]?.endsWith('tool-checkouts-preview-server.mjs')){
 const {server}=await toolCheckoutServer(),port=Number(process.env.TOOL_PREVIEW_PORT||4251);
 server.listen(port,'127.0.0.1',()=>console.log(`工具領用單隔離預覽：http://127.0.0.1:${port}/?page=transactions&tab=tools`));
}
