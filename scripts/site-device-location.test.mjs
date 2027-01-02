// 案場承攬系統「設備清冊補齊」：建築物、樓層（設置區域已停用）與監控以外承攬內容的批次作業。
import {withWebsiteAccess} from './website-access-test-helper.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const code=stripTypeScriptTypes(read('../supabase/functions/inventory-gateway/index.ts').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`,plain=value=>JSON.parse(JSON.stringify(value));
function harness(role='admin'){
  let handler;const calls=[],reads=[];
  const context=vm.createContext({AsyncLocalStorage,performance,URL,URLSearchParams,Request,Response,Headers,AbortController,setTimeout,clearTimeout,console,crypto,Deno:{env:{get:()=>''},serve:fn=>{handler=fn;}}});
  vm.runInContext(code,context);
  context.currentUser=withWebsiteAccess(async()=>role?{id:id(1),username:'tester',role,is_active:true}:null);
  context.get=async path=>{
    reads.push(path);if(Number(new URL('http://fixture/'+path).searchParams.get('offset'))>0)return[];
    if(path.startsWith('contract_service_types?'))return[{id:id(3)}];if(path.startsWith('customer_contract_services?'))return[{customer_id:id(2)}];
    if(path.startsWith('sites?'))return[{id:id(4),customer_id:id(2),contract_service_type_id:id(3),site_name:'測試案場'}];return[];
  };
  context.getPage=async path=>{reads.push(path);return{records:[],total:0};};
  context.rpc=async(name,args)=>{calls.push({name,args:plain(args)});return{updated:args.p_rows?.length||1,deleted:args.p_rows?.length||1};};
  const send=async(operation,payload,preview=false)=>{const r=await handler(new Request('https://example.test/inventory-gateway'+(preview?'-preview':''),{method:'POST',headers:{'Content-Type':'application/json','x-guc-system':'site'},body:JSON.stringify({operation,payload})}));return{status:r.status,body:await r.json()};};
  const list=async query=>{const r=await handler(new Request('https://example.test/inventory-gateway?entity=monitoring_devices&customer_id='+id(2)+query,{headers:{'x-guc-system':'site'}}));return{status:r.status,body:await r.json(),path:reads.find(path=>path.startsWith('site_devices?'))};};
  return{context,calls,reads,send,list};
}
const rows=[{id:id(10),row_version:2},{id:id(11),row_version:3}],scope={customer_id:id(2),contract_service_type_id:id(5)};

test('batch update of other contracted services normalizes the fields and sends one scoped RPC',async()=>{
  const h=harness('operator'),r=await h.send('batch_update_site_devices',{...scope,rows,patch:{building_name:'  行政  大樓 ',floor:'２f',equipment_type:'吸頂喇叭',status:'active',installed_on:'2024-05-01'},actor_user_id:id(99)});
  assert.equal(r.status,201,JSON.stringify(r.body));assert.equal(h.calls.length,1);
  assert.deepEqual(h.calls[0],{name:'batch_update_site_devices_v1',args:{p_customer_id:id(2),p_service_id:id(5),p_rows:rows,p_patch:{building_name:'行政 大樓',floor:'2F',equipment_type:'吸頂喇叭',installed_on:'2024-05-01',status:'active'},p_actor_user_id:id(1)}});
});
test('batch delete sends the selected versions only',async()=>{
  const h=harness(),r=await h.send('batch_delete_site_devices',{...scope,rows:rows.map(row=>({...row,extra:'ignored'}))});
  assert.equal(r.status,201,JSON.stringify(r.body));assert.deepEqual(h.calls,[{name:'batch_delete_site_devices_v1',args:{p_customer_id:id(2),p_service_id:id(5),p_rows:rows,p_actor_user_id:id(1)}}]);
});
test('invalid batch requests are rejected before any write',async()=>{
  const update={...scope,rows,patch:{floor:'2F'}};
  for(const [operation,payload]of[...[{...update,rows:[]},{...update,rows:[null]},{...update,rows:Array.from({length:201},(_,i)=>({id:id(100+i),row_version:1}))},{...update,rows:[rows[0],rows[0]]},{...update,rows:[{id:id(10),row_version:0}]},{...update,customer_id:'x'},{...update,contract_service_type_id:null},
    ...[null,[],{},{device_no:'X'},{device_name:'X'},{login_password:'x'},{status:'broken'},{floor:'F'.repeat(41)},{installation_location:'走廊'},{building_name:7},{installed_on:'2024/5/1'}].map(patch=>({...update,patch}))].map(payload=>['batch_update_site_devices',payload]),['batch_delete_site_devices',{...scope,rows:[]}],['batch_delete_site_devices',{rows}]]){
    const h=harness(),r=await h.send(operation,payload);assert.ok(r.status>=400,JSON.stringify(payload));assert.equal(h.calls.length,0);
  }
});
test('viewers, operators without DELETE, signed-out users and the preview gateway cannot write',async()=>{
  for(const [role,operation,preview]of[['viewer','batch_update_site_devices',false],['viewer','batch_delete_site_devices',false],['operator','batch_delete_site_devices',false],[null,'batch_update_site_devices',false],['admin','batch_update_site_devices',true],['admin','batch_delete_site_devices',true]]){
    const h=harness(role),r=await h.send(operation,{...scope,rows,patch:{floor:'2F'}},preview);assert.ok(r.status>=400,`${role} ${operation}`);assert.equal(h.calls.length,0);
  }
  const c=harness().context,permission=c.operationPermission;
  assert.deepEqual(plain(permission('batch_update_site_devices',{})),{module:'equipment',action:'UPDATE'});assert.deepEqual(plain(permission('batch_delete_site_devices',{})),{module:'equipment',action:'DELETE'});
});
test('monitoring devices accept the location fields in single and batch saves, only when they are sent',async()=>{
  const device={customer_id:id(2),device_name:'Camera',device_type:'camera',device_brand:'Test',device_model:'Cam'};
  const h=harness('operator');assert.equal((await h.send('upsert_monitoring_device',{...device,building_name:'體育館',floor:'b1f',installation_location:''})).status,201);
  assert.deepEqual(['building_name','floor','installation_location'].map(key=>h.calls[0].args.p_values[key]),['體育館','B1F',undefined]);
  // 設置區域已停用：舊畫面仍送出內容時拒絕，不會無聲丟棄。
  const retired=harness('operator'),answer=await retired.send('upsert_monitoring_device',{...device,installation_location:'走廊'});assert.ok(answer.status>=400);assert.match(answer.body.error,/「設置區域」已停用/);assert.equal(retired.calls.length,0);
  const old=harness('operator');assert.equal((await old.send('upsert_monitoring_device',device)).status,201);assert.ok(!('building_name'in old.calls[0].args.p_values)&&!('floor'in old.calls[0].args.p_values));
  const batch=harness('operator');assert.equal((await batch.send('batch_update_monitoring_devices',{customer_id:id(2),rows,patch:{floor:'３f',building_name:''}})).status,201);assert.deepEqual(batch.calls[0].args.p_patch,{building_name:null,floor:'3F'});
});
test('monitoring saves accept every status the table allows and never replace it silently',async()=>{
  const device={customer_id:id(2),device_name:'Camera',device_type:'camera',device_brand:'Test',device_model:'Cam'};
  for(const status of ['planned','installed','tested','active','inactive','maintenance']){
    const h=harness('operator');assert.equal((await h.send('upsert_monitoring_device',{...device,id:id(10),row_version:2,status})).status,201,status);assert.equal(h.calls[0].args.p_values.status,status);
    const batch=harness('operator');assert.equal((await batch.send('batch_update_monitoring_devices',{customer_id:id(2),rows,patch:{status}})).status,201,status);assert.deepEqual(batch.calls[0].args.p_patch,{status});
  }
  const added=harness('operator');await added.send('upsert_monitoring_device',device);assert.equal(added.calls[0].args.p_values.status,'active');
  for(const operation of ['upsert_monitoring_device','batch_update_monitoring_devices']){const h=harness('operator'),r=await h.send(operation,{...device,rows,status:'broken',patch:{status:'broken'}});assert.ok(r.status>=400);assert.equal(h.calls.length,0);}
});
test('monitoring list filters, searches and sorts by building and floor',async()=>{
  const filtered=await harness().list('&building='+encodeURIComponent('行政大樓')+'&floor=2F&search='+encodeURIComponent('走廊')+'&sort=building&direction=desc');
  assert.equal(filtered.status,200,JSON.stringify(filtered.body));const query=decodeURIComponent(filtered.path);
  assert.match(query,/&building_name=eq\.行政大樓&floor=eq\.2F/);assert.match(query,/building_name\.ilike\.\*走廊\*,floor\.ilike\.\*走廊\*\)/);
  assert.match(query,/order=building_name\.desc\.nullslast,floor_order\.asc\.nullslast,device_no\.asc,id\.asc/);assert.match(query,/select=[^&]*device_name_source,[^&]*building_name,floor,device_brand/);assert.doesNotMatch(query,/installation_location/);
  assert.equal(filtered.body.query.building,'行政大樓');assert.equal(filtered.body.query.floor,'2F');
  const blank=await harness().list('&building=__blank__&floor=__blank__&sort=floor&direction=asc');
  assert.match(blank.path,/&building_name=is\.null&floor=is\.null/);assert.match(blank.path,/order=floor_order\.asc\.nullslast,device_no\.asc,id\.asc/);
  const plainSort=await harness().list('&sort=name&direction=asc');assert.match(plainSort.path,/order=device_name\.asc,id\.asc/);assert.doesNotMatch(plainSort.path,/&(building_name|floor)=/);
});
test('spreadsheet rows keep the location and the free-text equipment type',async()=>{
  const {siteSpreadsheetRow,spreadsheetColumns}=await import('../supabase/functions/inventory-gateway/site-spreadsheet.ts');
  const row=siteSpreadsheetRow({source_row:2,device_no:'SPK01',equipment_type:'吸頂喇叭',building_name:'行政大樓',floor:'2F',spreadsheet_fields:{設置區域:'大廳'}},'devices');
  assert.deepEqual([row.equipment_type,row.building_name,row.floor,plain(row.spreadsheet_fields)],['吸頂喇叭','行政大樓','2F',{設置區域:'大廳'}]);assert.ok(!('installation_location'in row));
  assert.throws(()=>siteSpreadsheetRow({source_row:2,installation_location:'大廳',spreadsheet_fields:{}},'devices'),/「設置區域」已停用/);
  assert.throws(()=>siteSpreadsheetRow({source_row:2,equipment_type:'x'.repeat(161),spreadsheet_fields:{}},'devices'));
  const columns=[{key:'building_name',label:'建築物'},{key:'floor',label:'樓層'}];
  assert.equal(spreadsheetColumns('devices',columns).length,2);assert.throws(()=>spreadsheetColumns('devices',[...columns,{key:'installation_location',label:'設置區域'}]));assert.equal(spreadsheetColumns('devices',[...columns,{key:'custom:設置區域',label:'設置區域'}]).length,3);assert.throws(()=>spreadsheetColumns('devices',[{key:'equipment_type',label:'設備類型'}]));
});
test('roster sync shows and counts the location fields it will write',()=>{
  const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc:String,state:{},canModule:()=>true});
  for(const file of ['../construction-v2.js','../construction-equipment.js','../construction-roster.js'])vm.runInContext(read(file),c);
  const labels=vm.runInContext('SITE_SYNC_FIELDS',c);assert.deepEqual([labels.building_name,labels.floor,labels.installation_location],['建築物','樓層',undefined]);
  const devices=[{code:'A',action:'insert',building_name:'行政大樓',floor:null},{code:'B',action:'insert',building_name:null,floor:null},
    {code:'C',action:'fill',building_name:'行政大樓',floor:'2F',fields:['floor','device_name'],updates:['floor','device_name']},{code:'D',action:'fill',building_name:'行政大樓',floor:'2F',fields:['cabinet']},{code:'E',action:'unchanged',building_name:'行政大樓',fields:[]}];
  assert.equal(c.siteSyncSelection(devices,new Set()).place,2);assert.equal(c.siteSyncSelection(devices,new Set(['a'])).place,1);assert.equal(c.siteSyncSelection(devices,new Set()).update,1);
  // 以實際的畫面函式產生同步視窗內容，核對提示文字與台數。
  const source=read('../construction-roster.js'),body=source.slice(source.indexOf('  function siteSyncBody(){'),source.indexOf('  // 選擇要同步的設備：小視窗內'));
  c.siteSync={loading:false,error:'',mapping:{},excluded:new Set(),data:{customer:{name:'測試學校'},services:[],types:[],summary:{total:5,insert:2,fill:2,unchanged:1},rows:devices}};
  const html=vm.runInContext(`${body};siteSyncBody()`,c);
  assert.match(html,/依昇位圖帶入：網路線號 0 台、機櫃 1 台。依清冊帶入：建築物或樓層 2 台。/);assert.match(html,/其中更新暫時名稱或位置 1/);assert.match(html,/確認同步 4 台/);assert.doesNotMatch(html,/undefined|NaN/);
});
test('migration extends site_devices in place and keeps every function service-role only',()=>{
  const sql=read('../supabase/migrations/20261224180000_site_device_location.sql');
  assert.doesNotMatch(sql,/create table|drop (table|column|function|view)|delete from public\.site_devices|disable row level security/i);
  const created=[...sql.matchAll(/^create function public\.(\w+)\(/gmi)].map(match=>match[1]);
  assert.deepEqual(created,['site_device_location_v1','floor_order','site_device_batch_scope_v1','batch_update_site_devices_v1','batch_delete_site_devices_v1']);
  for(const name of created){assert.match(sql,new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public,anon,authenticated;`));assert.match(sql,new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role;`));}
  // 監控存檔接受六種狀態；資料庫既有的寫入函式只替換狀態檢查，版本不符時中止。
  assert.match(sql,/baseline changed; review before replacing/);assert.doesNotMatch(sql,/coalesce\(p_values->>'status',''\) not in \('active','inactive','maintenance'\)/);
  assert.match(sql,/with \(security_invoker=true\)/);assert.doesNotMatch(sql,/security definer/i);
});
