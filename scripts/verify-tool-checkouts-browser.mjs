// Chrome → 實際工具領用單畫面 → 實際 Gateway → 隔離 PGlite（本次 migration）。不連線正式或測試站。
// 需要 PGLITE_MODULE 與 PLAYWRIGHT_MODULE（或已安裝的套件）；截圖寫到 TOOL_SCREENSHOT_DIR（預設系統暫存資料夾）。
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {toolCheckoutServer} from './tool-checkouts-preview-server.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const shots=process.env.TOOL_SCREENSHOT_DIR||path.join(os.tmpdir(),'tool-checkout-screens');await mkdir(shots,{recursive:true});
const fixture=await toolCheckoutServer(),{server,db,ids,today,failures}=fixture;
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const errors=[],external=[],steps=[];
const rows=async sql=>(await db.query(sql)).rows;
const step=name=>{steps.push(name);console.log('✔',name);};
let browser;
try{
 browser=await chromium.launch({channel:'chrome',headless:true});
 const open=async({width=1440,height=1000,user=''}={})=>{
  const page=await browser.newPage({viewport:{width,height}});
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  page.on('dialog',dialog=>dialog.accept());
  await page.addInitScript(token=>sessionStorage.setItem('GUC_ERP_ACCESS_TOKEN',token),user==='reader'?'isolated-reader':'isolated-admin');
  await page.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){external.push(route.request().url());return route.abort();}return route.continue();});
  await page.goto(origin+'/?page=transactions'+(user?'&test_user='+user:''));
  await page.waitForFunction(()=>document.querySelector('[data-tabs=transaction] [data-tab=tools]')&&(document.querySelector('#systemChooser.open')||document.querySelector('#transactions.active')));
  if(await page.locator('#systemChooser').evaluate(node=>node.classList.contains('open')))await page.locator('[data-system-choice="erp"]').click();
  await page.locator('[data-tabs=transaction] [data-tab=tools]').click();
  await page.locator('#toolCheckoutTable [data-tool-checkout-row]').first().waitFor();
  return page;
 };
 const view=async(page,name)=>{await page.locator(`[data-tool-view="${name}"]`).click();await page.locator(`[data-tool-section="${name}"]`).waitFor();};
 const filter=async(page,section,id,value)=>{await page.locator(`[data-tool-section="${section}"] .search-panel-trigger`).click();await page.selectOption('#'+id,value);await page.locator(`[data-tool-section="${section}"] .search-panel-dismiss`).click();};
 const saveDialog=async(page,dialog,expectOk=true)=>{
  const response=page.waitForResponse(res=>res.url().includes('/api/inventory')&&res.request().method()==='POST');
  await page.locator(`#${dialog} [data-tool-save]`).click();const res=await response;
  if(expectOk){assert.equal(res.status(),201,await res.text());await page.locator(`#${dialog}`).waitFor({state:'hidden'});}
  return res;
 };

 // 1. 子頁籤位置與清單。
 const page=await open();
 assert.deepEqual(await page.locator('[data-tabs=transaction] button:not([hidden])').allTextContents(),['取貨','工具領用單','進貨','退貨','案場餘料入庫','品項名稱對照管理']);
 assert.equal(await page.locator('#toolCheckoutTable [data-tool-checkout-row]').count(),2);
 const firstRow=await page.locator('#toolCheckoutTable tr').first().innerText();
 assert.match(firstRow,/王小明、李大華|李大華、王小明/);assert.match(firstRow,/ABC-1234（1 號貨車）/);assert.match(firstRow,/充電式電鑽 ×1/);assert.match(firstRow,/領用中/);
 assert.match(await page.locator('#toolCheckoutTable tr').nth(1).innerText(),/已歸還/);
 assert.equal(await page.locator('[data-tool-new]').textContent(),'＋ 新增領用單');
 await page.screenshot({path:path.join(shots,'01-checkout-list.png'),fullPage:true});
 await filter(page,'checkouts','toolCheckoutStatus','returned');
 assert.equal(await page.locator('#toolCheckoutTable [data-tool-checkout-row]').count(),1);
 await filter(page,'checkouts','toolCheckoutStatus','');
 await page.locator('[data-tool-section="checkouts"] .search-panel-trigger').click();await page.fill('#toolCheckoutSearch','網路線測試器');await page.locator('[data-tool-section="checkouts"] .search-panel-dismiss').click();
 assert.equal(await page.locator('#toolCheckoutTable [data-tool-checkout-row]').count(),1);
 await page.evaluate(()=>{const input=document.getElementById('toolCheckoutSearch');input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));});
 step('子頁籤在「取貨」右邊，領用單清單、狀態篩選與工具搜尋正確');

 // 2. 工具清單：目前誰拿著、在哪台車。
 await view(page,'tools');
 assert.equal(await page.locator('[data-tool-new]').textContent(),'＋ 新增工具');
 const drillRow=await page.locator('#toolTable tr',{hasText:'充電式電鑽'}).innerText();
 assert.match(drillRow,/1／2/);assert.match(drillRow,/(王小明、李大華|李大華、王小明)｜ABC-1234（1 號貨車）｜1 件/);assert.match(drillRow,/部分領用中/);
 assert.match(await page.locator('#toolTable tr',{hasText:'三用電表'}).innerText(),/全部領用中/);
 await page.screenshot({path:path.join(shots,'02-tool-list.png'),fullPage:true});
 await filter(page,'tools','toolStatusFilter','out');
 assert.deepEqual((await page.locator('#toolTable tr td:nth-child(2)').allTextContents()).sort(),['三用電表','充電式電鑽']);
 await filter(page,'tools','toolStatusFilter','');
 step('工具清單顯示可領／持有數量與目前領用人、貨車');

 // 3. 新增工具（自動編號）與修改工具。
 await page.locator('[data-tool-new]').click();await page.locator('#companyToolDialog[open]').waitFor();
 await page.fill('#companyToolForm [name=name]','雷射水平儀');await page.fill('#companyToolForm [name=category]','量測儀器');await page.fill('#companyToolForm [name=brand]','Bosch');await page.fill('#companyToolForm [name=quantity]','2');
 await saveDialog(page,'companyToolDialog');
 const [laser]=await rows("select * from public.company_tools where name='雷射水平儀'");
 assert.match(laser.tool_code,/^T\d{4}$/);assert.equal(laser.quantity,2);assert.equal(laser.created_by_user_id,ids.admin);
 await page.locator('#toolTable tr',{hasText:'雷射水平儀'}).waitFor();
 await page.locator('#toolTable tr',{hasText:'剝線鉗'}).dblclick();await page.locator('#companyToolDialog[open]').waitFor();
 assert.match(await page.locator('#companyToolDialog [data-tool-history-list]').innerText(),/陳志強｜XYZ-5678（2 號貨車）｜2 件｜.* 已歸還/);
 await page.fill('#companyToolForm [name=code]','hand-01');await page.fill('#companyToolForm [name=quantity]','6');
 await saveDialog(page,'companyToolDialog');
 const [stripper]=await rows(`select * from public.company_tools where id='${ids.stripper}'`);
 assert.equal(stripper.tool_code,'HAND-01');assert.equal(stripper.quantity,6);assert.equal(stripper.row_version,2);
 step('新增工具自動編號、修改工具編號與數量，並可查看該工具的領用紀錄');

 // 4. 新增貨車。
 await view(page,'vehicles');
 assert.match(await page.locator('#toolVehicleTable tr',{hasText:'ABC-1234'}).innerText(),/充電式電鑽 ×1｜(王小明、李大華|李大華、王小明)/);
 await page.locator('[data-tool-new]').click();await page.locator('#companyVehicleDialog[open]').waitFor();
 await page.fill('#companyVehicleForm [name=plate]','rbc-9988');await page.fill('#companyVehicleForm [name=name]','3 號貨車');
 await saveDialog(page,'companyVehicleDialog');
 const [truck3]=await rows("select * from public.company_vehicles where plate_no='RBC-9988'");
 assert.equal(truck3.name,'3 號貨車');
 await page.screenshot({path:path.join(shots,'03-vehicle-list.png'),fullPage:true});
 step('貨車清單顯示車上工具與領用人；新增貨車車牌自動轉大寫');

 // 5. 新增領用單：多位領用人、選貨車、兩項工具；超過可領數量時顯示資料庫的錯誤。
 await view(page,'checkouts');
 await page.locator('[data-tool-new]').click();await page.locator('#toolCheckoutDialog[open]').waitFor();
 assert.equal(await page.inputValue('#toolCheckoutForm [name=date]'),today);
 assert.equal(await page.locator('#toolCheckoutForm [data-tool-borrowers] label',{hasText:'已離職人員'}).count(),0);
 await page.fill('#toolCheckoutForm [data-tool-borrower-search]','陳');
 assert.equal(await page.locator('#toolCheckoutForm [data-tool-borrowers] label').count(),1);
 await page.locator('#toolCheckoutForm [data-tool-borrowers] label',{hasText:'陳志強'}).click();
 await page.fill('#toolCheckoutForm [data-tool-borrower-search]','');
 await page.locator('#toolCheckoutForm [data-tool-borrowers] label',{hasText:'王小明'}).click();
 assert.equal(await page.locator('#toolCheckoutForm [data-tool-borrower-chosen]').textContent(),'已選 2 位：王小明、陳志強');
 await page.selectOption('#toolCheckoutForm [name=vehicle]',{label:'RBC-9988（3 號貨車）'});
 const line=n=>page.locator('#toolCheckoutForm .tool-line').nth(n);
 await line(0).locator('[data-tool-line-tool]').selectOption({label:'HAND-01｜剝線鉗'});
 assert.equal(await line(0).locator('[data-tool-line-hint]').textContent(),'可領 6／持有 6');
 await line(0).locator('[data-tool-line-quantity]').fill('3');
 await page.locator('#toolCheckoutForm [data-tool-line-add]').click();
 await line(1).locator('[data-tool-line-tool]').selectOption({label:'T0002｜三用電表 Fluke 117'});
 assert.equal(await line(1).locator('[data-tool-line-hint]').textContent(),'可領 0／持有 1');
 const rejected=await saveDialog(page,'toolCheckoutDialog',false);
 assert.equal(rejected.status(),400);
 assert.match(await page.locator('#toolCheckoutForm [data-tool-form-message]').textContent(),/工具數量不足：三用電表（可領 0，本單 1）/);
 await line(1).locator('[data-tool-line-tool]').selectOption({label:'T0004｜網路線測試器 Fluke MS2-100'});
 await line(1).locator('[data-tool-line-note]').fill('含遠端模組');
 await page.fill('#toolCheckoutForm [name=note]','雲林案場');
 await page.screenshot({path:path.join(shots,'04-new-checkout.png'),fullPage:true});
 await saveDialog(page,'toolCheckoutDialog');
 const [created]=await rows("select * from public.tool_checkout_documents where note='雲林案場'");
 assert.match(created.document_no,new RegExp('^TC'+today.slice(2).replaceAll('-','')+'-\\d{3}$'));assert.equal(created.vehicle_id,truck3.id);
 assert.deepEqual((await rows(`select user_id from public.tool_checkout_borrowers where document_id='${created.id}' order by user_id`)).map(r=>r.user_id),[ids.wang,ids.chen].sort());
 assert.deepEqual((await rows(`select tool_id,quantity,note,returned_on from public.tool_checkout_lines where document_id='${created.id}' order by sort_order`)).map(r=>[r.tool_id,r.quantity,r.note,r.returned_on]),[[ids.stripper,3,'',null],[ids.tester,1,'含遠端模組',null]]);
 await page.locator('#toolCheckoutTable tr',{hasText:created.document_no}).waitFor();
 assert.equal(fixture.calls.filter(c=>c.name==='save_tool_checkout_v1').length,1,'only the corrected checkout was saved');
 assert.equal(failures.filter(f=>f.name==='save_tool_checkout_v1').length,1,'the over-quantity checkout was rejected by SQL');
 step('新增領用單：多位領用人、選擇貨車、兩項工具；數量不足時顯示原因且未寫入');

 // 6. 修改：一項工具填歸還日期 → 部分歸還；清單「全部歸還」→ 已歸還。
 await page.locator('#toolCheckoutTable tr',{hasText:created.document_no}).dblclick();await page.locator('#toolCheckoutDialog[open]').waitFor();
 assert.equal(await page.inputValue('#toolCheckoutForm [name=number]'),created.document_no);
 await line(0).locator('[data-tool-line-returned]').fill(today);
 await saveDialog(page,'toolCheckoutDialog');
 assert.match(await page.locator('#toolCheckoutTable tr',{hasText:created.document_no}).innerText(),/部分歸還/);
 const [returnedLine]=await rows(`select returned_on::text as returned_on,returned_by_user_id from public.tool_checkout_lines where document_id='${created.id}' and tool_id='${ids.stripper}'`);
 assert.deepEqual(returnedLine,{returned_on:today,returned_by_user_id:ids.admin});
 await page.locator('#toolCheckoutTable tr',{hasText:created.document_no}).getByRole('button',{name:'全部歸還'}).click();
 await page.locator('#toolCheckoutTable tr',{hasText:created.document_no}).getByText('已歸還').waitFor();
 assert.equal((await rows(`select count(*)::int as n from public.tool_checkout_lines where document_id='${created.id}' and returned_on is null`))[0].n,0);
 step('修改領用單填寫單項歸還日期（部分歸還），清單「全部歸還」後狀態為已歸還');

 // 7. 刪除：領用單整張刪除；有紀錄的工具改為停用；沒有紀錄的貨車直接刪除。
 await page.locator('#toolCheckoutTable tr',{hasText:created.document_no}).getByRole('button',{name:'刪除'}).click();
 await page.locator('#toolCheckoutTable tr',{hasText:created.document_no}).waitFor({state:'detached'});
 assert.equal((await rows(`select count(*)::int as n from public.tool_checkout_documents where id='${created.id}'`))[0].n,0);
 const remove=async(table,text)=>{
  const response=page.waitForResponse(res=>res.url().includes('/api/inventory')&&res.request().method()==='POST');
  await page.locator(`#${table} tr`,{hasText:text}).getByRole('button',{name:'刪除'}).click();
  const res=await response;assert.equal(res.status(),201,`${text}: ${await res.text()}`);return (await res.json()).result;
 };
 await view(page,'tools');
 assert.equal((await remove('toolTable','網路線測試器')).deactivated,true);
 await page.locator('#toolTable tr',{hasText:'網路線測試器'}).getByText('已停用').waitFor();
 assert.equal((await remove('toolTable','雷射水平儀')).deleted,1);
 await page.locator('#toolTable tr',{hasText:'雷射水平儀'}).waitFor({state:'detached'});
 await view(page,'vehicles');
 assert.equal((await remove('toolVehicleTable','RBC-9988')).deleted,1);
 await page.locator('#toolVehicleTable tr',{hasText:'RBC-9988'}).waitFor({state:'detached'});
 assert.equal((await remove('toolVehicleTable','XYZ-5678')).deactivated,true);
 await page.locator('#toolVehicleTable tr',{hasText:'XYZ-5678'}).getByText('已停用').waitFor();
 assert.deepEqual((await rows("select plate_no,is_active from public.company_vehicles order by plate_no")).map(r=>[r.plate_no,r.is_active]),[['ABC-1234',true],['XYZ-5678',false]]);
 assert.ok((await rows("select count(*)::int as n from public.audit_logs where entity_type='tool_checkout_documents' and action='delete'"))[0].n>=1,'document delete audited');
 step('刪除領用單；有紀錄的工具／貨車改為停用，沒有紀錄的工具／貨車直接刪除');
 await page.close();

 // 8. 只有查看權限：看得到清單，沒有新增、修改、刪除按鈕，對話框唯讀。
 const readerPage=await open({user:'reader'});
 assert.equal(await readerPage.locator('[data-tool-new]').isHidden(),true);
 assert.equal(await readerPage.locator('#toolCheckoutTable button',{hasText:'刪除'}).count(),0);
 assert.equal(await readerPage.locator('#toolCheckoutTable button',{hasText:'全部歸還'}).count(),0);
 await readerPage.locator('#toolCheckoutTable [data-tool-checkout-row]').first().dblclick();await readerPage.locator('#toolCheckoutDialog[open]').waitFor();
 assert.equal(await readerPage.locator('#toolCheckoutDialog [data-tool-save]').isHidden(),true);
 assert.equal(await readerPage.locator('#toolCheckoutForm fieldset').evaluate(node=>node.disabled),true);
 assert.equal(await readerPage.locator('#toolCheckoutForm [name=date]').isDisabled(),true);
 assert.equal(await readerPage.locator('#toolCheckoutForm .tool-line [data-tool-line-tool]').first().isDisabled(),true);
 await readerPage.close();
 step('只有取貨查看權限：清單可看、沒有新增／修改／刪除，明細唯讀');

 // 9. 手機寬度不左右溢出。
 const phone=await open({width:390,height:844});
 for(const name of ['checkouts','tools','vehicles']){await view(phone,name);assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,name+' overflow');}
 await view(phone,'checkouts');await phone.locator('[data-tool-new]').click();await phone.locator('#toolCheckoutDialog[open]').waitFor();
 assert.equal(await phone.evaluate(()=>{const d=document.getElementById('toolCheckoutDialog');return d.scrollWidth<=d.clientWidth+1&&document.documentElement.scrollWidth<=window.innerWidth;}),true,'dialog overflow');
 await phone.screenshot({path:path.join(shots,'05-mobile-dialog.png'),fullPage:false});
 await phone.close();
 step('手機 390px 寬：三個清單與新增領用單對話框都不左右溢出');

 // Chrome 會把步驟 5 預期的數量不足（HTTP 400）記成一筆 console 錯誤；只允許這一筆，其餘一律視為失敗。
 const expected400=errors.filter(message=>message.includes('status of 400'));
 assert.equal(expected400.length,1,'only the expected over-quantity rejection returns 400');
 assert.deepEqual(errors.filter(message=>!message.includes('status of 400')),[],'browser errors');assert.deepEqual(external,[],'external requests');
 console.log(`tool checkout browser verification passed (${steps.length} steps). Screenshots: ${shots}`);
}finally{await browser?.close();server.close();}
if(failures.length)console.log('expected SQL rejections:',failures.map(f=>f.message).join(' | '));
