// 修改工作日誌：從右側選單改選另一個工作內容、選該工作內容的施工規劃與子項目，再按「儲存修改」。
// 先前日誌未完成項目的結清由 verify-construction-log-move.sql 在正式結構上逐字核對（此隔離環境的待辦函式為舊版）。
// 先以修正前的授權函式重現「日誌與施工規劃必須屬於同一工作內容。」，再套用 migration 20261214120000 的函式重做一次。
// 實際前端 + Gateway + PostgreSQL-WASM（合成資料、只監聽 127.0.0.1），不連正式資料庫。
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {constructionPermissionsServer} from './construction-permissions-fixture.mjs';
import {planUsers} from './construction-plan-fixture.mjs';
import {sql,definition} from './worklog-save-fixture.mjs';
import {callAsService} from './department-cross-system-fixture.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const f=await constructionPermissionsServer(),{db}=f,rpc=(name,args)=>callAsService(db,name,args);
const out=new URL('../tmp/construction-log-move/',import.meta.url);await mkdir(out,{recursive:true});
const checks=[],pass=s=>{checks.push(s);console.log('PASS '+checks.length+': '+s);};
// Bring the historical fixture's log writers up to the released work-log form path (same as verify-construction-equipment).
const assignments=await sql('20261016102818_worklog_plan_assignment.sql');
for(const name of ['save_construction_work_log_v1','preserve_construction_item_v1','preserve_construction_log_v1'])await db.exec(definition(assignments,name));
const workforce=await sql('20261015153853_worklog_workforce_pending_costs.sql');
await db.exec(workforce.slice(0,workforce.indexOf('-- Wages are project-specific')).replaceAll('add column ','add column if not exists '));
await db.exec('grant select,update on work_log_save_requests to service_role');
f.additionalRpcs.push('save_work_log_workforce_v1','pending_work_log_items_v1');
// Production baseline before the fix (last definition prior to 20261214120000).
await db.exec(definition(await sql('20261113101716_construction_log_relink_lock_order.sql'),'assert_construction_log_access_v1'));
const source=(await db.query('select * from projects where id=$1',[f.plan.project_id])).rows[0],target=(await db.query('select * from projects where id=$1',[f.planProjects.tender])).rows[0];
const targetItem=randomUUID(),targetPlan=await rpc('save_construction_plan_v1',[planUsers.owner,JSON.stringify({id:randomUUID(),project_id:target.id,construction_date:'2026-10-15',content:'二號大樓網路配線',status:'pending',planned_days:5,notes:'合成資料',assignee_user_ids:[planUsers.A,planUsers.B],items:[{id:targetItem,title:'網路配線',start_day:1,planned_days:2}]}),false]);
// Earlier log of the correct work content with an open item (shown as 「先前日誌未完成項目」).
const earlier=(await rpc('save_construction_work_log_v1',[planUsers.A,targetPlan.id,JSON.stringify({request_id:randomUUID(),id:null,row_version:null,construction_plan_id:targetPlan.id,construction_item_id:targetItem,project_id:target.id,customer_id:target.customer_id,department_id:target.department_id,project_name:target.name,log_date:'2026-10-18',work_type:'工程施工',time_period:'上午',status:'in_progress',summary:'網路配線完成\n二樓線路未放',completed_content:'網路配線完成',pending_content:'二樓線路未放',worker_user_ids:[planUsers.A],maintenance_events:[]})])).work_log;
// Today's log was filed under the wrong work content without a plan.
const post=async payload=>{const r=await f.gatewayHandler(new Request('http://isolated.invalid/inventory-gateway',{method:'POST',headers:{authorization:'Bearer isolated-plan-admin','Content-Type':'application/json'},body:JSON.stringify({operation:'upsert_customer_project_work_log',payload})}));const data=await r.json();assert.equal(r.status,201,JSON.stringify(data));return data.result.work_log;};
const regular=f.logPayload('admin','2026-10-20');for(const k of ['construction_plan_id','construction_item_id'])delete regular[k];
Object.assign(regular,{summary:'三樓配管完成',completed_content:'三樓配管完成',pending_content:''});
const misfiled=await post(regular);assert.equal(misfiled.construction_plan_id,null);assert.equal(misfiled.project_id,source.id);
const server=await new Promise(resolve=>{const s=f.server.listen(0,'127.0.0.1',()=>resolve(s));}),base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[],posts=[];
 await context.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.dismiss());page.setDefaultTimeout(15000);
 page.on('request',r=>{if(r.url().endsWith('/api/inventory')&&r.method()==='POST')posts.push(JSON.parse(r.postData()||'{}'));});
 const form=page.locator('#modalForm'),choice=form.locator('#workLogProjectChoice'),planSelect=form.locator('[name="constructionPlanId"]');
 const fillMove=async(resolvePending)=>{
  await page.goto(base+'/?page=worklogs&test_user=admin',{waitUntil:'networkidle'});
  await page.locator('#worklogTable tr').filter({hasText:misfiled.log_date}).filter({hasText:source.name}).locator('strong').first().dblclick();
  await page.locator('#simpleModal.open').waitFor();
  await choice.selectOption(target.id);
  assert.equal(await form.locator('[name="projectName"]').inputValue(),target.name);
  await page.waitForFunction(id=>[...document.querySelectorAll('#modalForm [name="constructionPlanId"] option')].some(o=>o.value===id),targetPlan.id);
  await planSelect.selectOption(targetPlan.id);
  await form.locator('[data-log-item]').first().check();
  const pending=form.locator('[data-pending-log-index]');await pending.first().waitFor();
  assert.match(await form.locator('[data-pending-work-log-items]').innerText(),/二樓線路未放/);
  if(resolvePending){await pending.first().check();assert.match(await form.locator('[name="completedContent"]').inputValue(),/二樓線路未放\(10-20已完成\)/);}
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/inventory')&&r.request().method()==='POST');
  await form.locator('button[type="submit"]').click();
  return saved;
 };
 // Before the fix: the reported failure.
 const failed=await fillMove(true);
 assert.equal(failed.status(),400);assert.match((await failed.json()).error,/日誌與施工規劃必須屬於同一工作內容/);
 await page.screenshot({path:fileURLToPath(new URL('before-fix.png',out)),fullPage:true});
 assert.equal((await db.query('select project_id,construction_plan_id from site_work_logs where id=$1',[misfiled.id])).rows[0].project_id,source.id);
 pass('before the fix the same form save is rejected with 「日誌與施工規劃必須屬於同一工作內容。」 and nothing changes');
 // Apply the migration's authorization function and repeat the identical steps.
 const move=await sql('20261214120000_construction_log_move_work_content.sql');
 await db.exec(definition(move,'assert_construction_log_access_v1'));
 const response=await fillMove(false);assert.equal(response.status(),201,await response.text());
 const sent=posts.at(-1).payload;
 assert.equal(sent.id,misfiled.id);assert.equal(sent.project_id,target.id);assert.equal(sent.project_name,target.name);assert.equal(sent.construction_plan_id,targetPlan.id);
 assert.deepEqual(sent.construction_item_ids,[targetItem]);assert.deepEqual(sent.resolved_pending_items,[]);
 await page.locator('#simpleModal').waitFor({state:'hidden'});
 const row=(await db.query('select * from site_work_logs where id=$1',[misfiled.id])).rows[0];
 assert.equal(row.project_id,target.id);assert.equal(row.construction_plan_id,targetPlan.id);assert.equal(row.construction_item_id,targetItem);assert.equal(row.title,target.name);
 assert.equal(row.completed_content,'三樓配管完成');assert.equal(row.summary,'三樓配管完成');
 assert.equal((await db.query('select pending_content from site_work_logs where id=$1',[earlier.id])).rows[0].pending_content,'二樓線路未放');
 assert.equal((await db.query('select count(*)::int n from site_work_logs where project_id=$1 and deleted_at is null',[source.id])).rows[0].n,f.logs.length);
 assert.equal((await db.query('select name from projects where id=$1',[source.id])).rows[0].name,source.name);
 pass('after the fix the same steps save (201): the log moves to the selected work content with its plan and subitem; content unchanged; the earlier pending item of the selected work content was listed');
 await page.reload({waitUntil:'networkidle'});
 assert.equal(await page.locator('#worklogTable tr').filter({hasText:misfiled.log_date}).filter({hasText:target.name}).count(),1);
 await page.locator('#worklogTable tr').filter({hasText:misfiled.log_date}).filter({hasText:target.name}).locator('strong').first().dblclick();
 await page.locator('#simpleModal.open').waitFor();
 assert.equal(await form.locator('[name="projectName"]').inputValue(),target.name);
 await page.screenshot({path:fileURLToPath(new URL('after-fix-desktop.png',out)),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:fileURLToPath(new URL('after-fix-mobile.png',out)),fullPage:true,animations:'disabled'});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
 pass('after reload the log is listed and reopens under the selected work content; 390px fits');
 assert.deepEqual(errors,[]);pass('no browser script errors');
 await writeFile(new URL('verification.json',out),JSON.stringify({passed:true,checks,errors,productionWrites:0,environment:'synthetic in-memory SQL',browser:'Chrome'},null,2));
 await context.close();
}finally{await browser.close();server.close();await db.close();}
