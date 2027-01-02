import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../construction-plan-ui.js',import.meta.url),'utf8');
function fixture(){
 const c=vm.createContext({document:{addEventListener(){}},state:{currentUser:{id:'A'},projectWorkers:[],constructionPlans:[],siteData:{logs:[]}},byId:(rows,id)=>rows.find(r=>r.id===id),canModule:()=>true,canAdmin:()=>false,workLogToday:()=> '2026-11-13',esc:String,invalidatePrivateCache:()=>true,lastSnapshot:{}});
 c.hydrateSnapshot=value=>c.merged=value;vm.runInContext(readFileSync(new URL('../construction-checklist.js',import.meta.url),'utf8'),c);vm.runInContext(source,c);return c;
}
test('item completion is separate from actual days and exceeding duration does not complete a plan',()=>{
 const c=fixture();
 const normal=c.constructionProgress({planned_days:7,worked_days:3,item_count:7,completed_item_count:1,completion_percent:14.3});
 assert.match(normal,/3 \/ 7 天/);assert.match(normal,/14.3%/);assert.match(normal,/1 \/ 7/);
 const over=c.constructionProgress({planned_days:7,worked_days:8,item_count:7,completed_item_count:1,completion_percent:14.3});
 assert.match(over,/value="14.3"/);assert.doesNotMatch(over,/100%/);assert.match(over,/超出預計施工天數 1 天/);
 assert.doesNotMatch(c.constructionProgress({}),/<progress/);
});
test('contract dates accept optional fields and reject impossible or inverted dates',()=>{
 const c=fixture();
 for(const pair of [['',''],['','2026-12-31'],['2026-10-01',''],['2026-10-01','2026-12-31']])assert.doesNotThrow(()=>c.validateProjectContractDates(...pair));
 for(const pair of [['2026-02-30',''],['2026-11-01','2026-10-31']])assert.throws(()=>c.validateProjectContractDates(...pair),/履約/);
 const form={elements:{contractStartDate:{value:'2026-10-01'},contractEndDate:{value:'2026-12-31'}}};
 const project={contractStartDate:'2026-10-01',contractEndDate:'2026-12-31',rowVersion:4};
 assert.deepEqual(JSON.parse(JSON.stringify(c.collectProjectContractChange(form,project,true))),{});
 form.elements.contractEndDate.value='2026-11-30';assert.equal(c.collectProjectContractChange(form,project,true).project_row_version,4);
});
test('warning input requires both valid fields or neither; zero-percent target is valid',()=>{
 const c=fixture(),form=(d,p)=>({elements:{warningWorkDays:{value:d},warningMinProgress:{value:p}}});
 assert.equal(c.collectConstructionWarning(form('','')).warning_work_days,null);
 assert.equal(c.collectConstructionWarning(form('3','0')).warning_min_progress,0);
 assert.equal(c.collectConstructionWarning(form('3','30')).warning_work_days,3);
 for(const [d,p]of [['3',''],['','30'],['0','30'],['1.5','30'],['3651','30'],['3','101'],['3','NaN']])assert.throws(()=>c.collectConstructionWarning(form(d,p)));
});
test('construction eligibility uses stable enums, not display text',()=>{
 const c=fixture();
 for(const category of ['small_purchase','tender'])assert.equal(c.constructionEligible({rawType:'construction',constructionCategory:category}),true);
 for(const p of [{rawType:'repair',constructionCategory:'tender'},{rawType:'construction',constructionCategory:''},{rawType:'工程施工',constructionCategory:'小額採購'}])assert.equal(c.constructionEligible(p),false);
 assert.equal(c.constructionPlanButton({rawType:'repair'}),'');
});
test('plan affordances require existing project owner and module permissions',()=>{
 const c=fixture(),project={id:'P'};assert.equal(c.canManageConstruction(project),false);
 c.state.projectWorkers=[{projectId:'P',userId:'A'}];assert.equal(c.canManageConstruction(project),true);
 c.canModule=(_module,action)=>action!=='UPDATE';assert.equal(c.canManageConstruction(project),false);
});
test('new plan logs use today and inherit project without prefilled notes or reporter attendance',()=>{
 const c=fixture();c.state.constructionPlans=[{id:'plan',project_id:'P',construction_date:'2026-10-10',content:'一樓配管'}];
 vm.runInContext('activeConstructionLogPlanId="plan"',c);
 assert.deepEqual(JSON.parse(JSON.stringify(c.constructionLogDefaults())),{projectId:'P',log_date:'2026-11-13',work_type:'工程施工',status:'in_progress',pending_content:'',completed_content:'',summary:'',workerIds:[],subcontractor_count:0});
});
test('projects without a plan show why the drawing tools are missing and how to create a plan',()=>{
 const c=fixture(),eligible={id:'P',name:'楠梓國小監視器工程',owner:'王主任',rawType:'construction',constructionCategory:'tender'};
 c.canConstructionPermission=()=>true;c.constructionWorkerSelectable=w=>w.canWorkOnSite!==false;
 c.state.siteWorkers=[{id:'A',displayName:'施工甲',active:true,canWorkOnSite:true}];
 // 可建立且自己是施工人員：快速建立＋填寫後建立，一句話說明建立後可使用的功能；其餘細節在操作說明。
 let html=c.constructionPlanEntry({...eligible,canCreateConstructionPlan:true});
 assert.match(html,/data-quick-construction-plan="P">快速建立施工規劃/);assert.match(html,/data-new-construction-plan-for="P">填寫後建立/);
 assert.match(html,/建立後即可使用工程圖、施工規劃清冊與昇位圖／線路/);assert.doesNotMatch(html,/form-sync-hint/);
 // 自己不在施工人員名單（不能到工地或已停用）：只提供表單。
 for(const me of [{id:'A',displayName:'施工甲',active:true,canWorkOnSite:false},{id:'A',displayName:'施工甲',active:false,canWorkOnSite:true}]){
  c.state.siteWorkers=[me];html=c.constructionPlanEntry({...eligible,canCreateConstructionPlan:true});
  assert.doesNotMatch(html,/data-quick-construction-plan/);assert.match(html,/class="primary" data-new-construction-plan-for="P">新增施工規劃/);assert.match(html,/不在施工人員名單/);
 }
 // 沒有建立權限：不顯示按鈕，說明找負責人或管理員。
 html=c.constructionPlanEntry({...eligible,canCreateConstructionPlan:false});
 assert.doesNotMatch(html,/<button/);assert.match(html,/沒有此工作內容的施工規劃建立權限，請洽負責人（王主任）或管理員/);
 // 工程施工但沒有分類：說明要改分類，有工作內容修改權限時提供「修改工作內容」。
 html=c.constructionPlanEntry({...eligible,constructionCategory:''});
 assert.match(html,/還沒設定工程施工分類，請先把分類改為「小額採購」或「標案」/);assert.match(html,/data-construction-edit-project="P">修改工作內容/);
 c.canModule=(_m,action)=>action!=='UPDATE';html=c.constructionPlanEntry({...eligible,constructionCategory:''});
 assert.doesNotMatch(html,/<button/);assert.match(html,/請洽工作內容負責人或管理員修改/);
 // 維修類：維持一行說明，不提供建立入口。
 html=c.constructionPlanEntry({...eligible,rawType:'repair'});
 assert.match(html,/^<p>尚無施工規劃（施工規劃只適用工作內容類型「工程施工」的小額採購或標案）<\/p>$/);
});
test('quick create sends the same plan fields as the form, re-checks the server and refreshes the planning list',async()=>{
 const c=fixture(),calls=[],toasts=[];let refreshed=0,existing=[];
 Object.assign(c,{PREVIEW_MODE:false,uid:()=>'new-plan',canConstructionPermission:()=>true,constructionWorkerSelectable:()=>true,showToast:(m,t)=>toasts.push([m,t])});
 c.state.siteWorkers=[{id:'A',displayName:'施工甲',active:true,canWorkOnSite:true}];
 c.state.projects=[{id:'P',name:' 楠梓國小監視器工程 ',rawType:'construction',constructionCategory:'small_purchase',canCreateConstructionPlan:true}];
 c.apiRequest=async request=>{calls.push(request);return request.method==='GET'?{construction_plans:existing}:{};};
 vm.runInContext('refreshConstructionProgressViews=async()=>{globalThis.__refreshed=(globalThis.__refreshed||0)+1;};refreshConstructionPane=async()=>{globalThis.__pane=(globalThis.__pane||0)+1;};',c);
 await c.quickCreateConstructionPlan('P');
 assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{method:'GET',scope:'construction_plans',projectId:'P'},{operation:'save_construction_plan',payload:{id:'new-plan',row_version:null,project_id:'P',construction_date:'2026-11-13',planned_days:null,content:'楠梓國小監視器工程',status:'pending',notes:'',assignee_user_ids:['A'],subcontractor_count:0,items:[],warning_work_days:null,warning_min_progress:null}}]);
 assert.equal(c.__refreshed,1);assert.equal(toasts[0][1],'施工規劃已建立');assert.match(toasts[0][0],/現在可以使用工程圖、施工規劃清冊與昇位圖／線路/);
 // 伺服器上已有施工規劃（例如其他人剛建立）：不送出，重新讀取列表。
 calls.length=0;existing=[{id:'x',project_id:'P'}];
 await assert.rejects(c.quickCreateConstructionPlan('P'),/已有施工規劃/);assert.equal(calls.length,1);assert.equal(c.__pane,1);
 // 預覽模式、沒有權限、不在施工人員名單：不送出。
 calls.length=0;existing=[];
 c.PREVIEW_MODE=true;await assert.rejects(c.quickCreateConstructionPlan('P'),/預覽/);c.PREVIEW_MODE=false;
 c.state.projects[0].canCreateConstructionPlan=false;await assert.rejects(c.quickCreateConstructionPlan('P'),/權限/);c.state.projects[0].canCreateConstructionPlan=true;
 c.constructionWorkerSelectable=()=>false;await assert.rejects(c.quickCreateConstructionPlan('P'),/施工人員名單/);
 assert.equal(calls.length,0);
 // 列表與入口的接線：沒有規劃時顯示入口；點擊事件涵蓋三個新按鈕。
 assert.match(source,/map\(constructionPlanningCard\)\.join\(''\)\|\|constructionPlanEntry\(project\)/);
 for(const attr of ['data-new-construction-plan-for','data-quick-construction-plan','data-construction-edit-project'])assert.match(source,new RegExp(`closest\\([^)]*\\[${attr}\\]`));
 assert.match(source,/openConstructionPlans\(target\.dataset\.newConstructionPlanFor\);openModal\("constructionPlanEditModal"\)/);
});
const PROJECT='16e2fa0f-55bc-405f-9b24-7b4e33379a3a';
function viewFixture(href=`https://erp.test/?page=crm&tab=projects`){
 const c=fixture(),opened=[],toasts=[],calls=[];
 const loc=new URL(href);
 c.location={get href(){return loc.href;},get search(){return loc.search;}};
 c.URL=URL;c.URLSearchParams=URLSearchParams;
 c.history={replaceState:(_s,_t,url)=>{const next=new URL(url,loc.href);loc.search=next.search;loc.hash='';}};
 c.window={open:(url,target)=>{const tab={opener:'parent'};opened.push({url,target,tab});return c.blockPopups?null:tab;}};
 c.showToast=(message)=>toasts.push(message);
 c.document.title='GUC ERP｜施工規劃';
 c.document.documentElement={classList:{set:new Set(),add(n){this.set.add(n);},remove(n){this.set.delete(n);},contains(n){return this.set.has(n);}}};
 c.state.projects=[{id:PROJECT,code:'P-001',name:'土庫國小'}];
 c.openConstructionRiser=async(id,options)=>{calls.push(['riser',id]);c.riserOptions=options;};
 const modal={classList:{set:new Set(),contains(name){return this.set.has(name);}},dataset:{}};
 c.document.querySelector=selector=>selector==='#simpleModal'?modal:null;
 c.openProjectDrawings=async id=>{calls.push(['drawings',id]);modal.classList.set.add('open');modal.dataset.type='constructionDrawingModal';};
 c.MutationObserver=class{constructor(callback){c.observerCallback=callback;}observe(){}disconnect(){c.observerCallback=null;}};
 return {c,opened,toasts,calls,modal,loc};
}
test('drawings and riser open in a new browser tab that reopens the view from the URL',()=>{
 const {c,opened,toasts}=viewFixture();c.PREVIEW_MODE=false;
 assert.equal(c.openConstructionView('riser',PROJECT),true);
 assert.equal(opened[0].url,`/?page=projects&construction_view=riser&construction_view_project=${PROJECT}`);
 assert.equal(opened[0].target,'_blank');assert.equal(opened[0].tab.opener,null);
 assert.equal(c.openConstructionView('drawings',PROJECT),true);assert.match(opened[1].url,/construction_view=drawings/);
 // 無效的圖面或專案、預覽模式、瀏覽器封鎖新分頁：回傳 false，由呼叫端在目前頁面開啟。
 assert.equal(c.openConstructionView('roster',PROJECT),false);assert.equal(c.openConstructionView('riser','x'),false);assert.equal(opened.length,2);
 c.PREVIEW_MODE=true;assert.equal(c.openConstructionView('riser',PROJECT),false);assert.equal(opened.length,2);
 c.PREVIEW_MODE=false;c.blockPopups=true;assert.equal(c.openConstructionView('riser',PROJECT),false);assert.match(toasts[0],/改在目前頁面開啟/);
 const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8'),drawings=readFileSync(new URL('../construction-drawings.js',import.meta.url),'utf8');
 assert.match(ui,/openConstructionView\('riser',button\.dataset\.openRiser\)\)return;\s*openConstructionRiser\(button\.dataset\.openRiser\)/);
 assert.match(drawings,/openConstructionView\('drawings',target\.dataset\.projectDrawings\)\) return;/);
 assert.match(ui,/dialog\.remove\(\);onClose\?\.\(\);/);
});
test('new tab opens the riser from the URL, titles the tab and clears the URL when closed',async()=>{
 const {c,calls,loc}=viewFixture(`https://erp.test/?page=projects&construction_view=riser&construction_view_project=${PROJECT}`);
 await c.applyConstructionReportLink('projects');
 assert.deepEqual(calls,[['riser',PROJECT]]);assert.equal(c.document.title,'昇位圖／線路｜P-001 土庫國小｜GUC ERP');
 assert.match(loc.search,/construction_view=riser/,'reload keeps reopening while the window is open');
 assert.equal(c.document.documentElement.classList.contains('construction-view-tab'),true,'window fills the tab');
 await c.applyConstructionReportLink('projects');assert.equal(calls.length,1,'a second page switch does not open another window');
 c.riserOptions.onClose();
 assert.equal(c.document.title,'GUC ERP｜施工規劃');assert.equal(loc.search,'?page=projects');
 assert.equal(c.document.documentElement.classList.contains('construction-view-tab'),false,'normal window size after closing');
 const css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
 assert.match(css,/html\.construction-view-tab \.matrix-import-dialog\.roster-v2\.riser-dialog \{ width:100%; max-width:100%; height:100%; max-height:100%; margin:0;/);
 assert.match(css,/html\.construction-view-tab #simpleModal\[data-type="constructionDrawingModal"\] \.modal-card \{ width:100%; max-width:none; height:100%; max-height:100%; margin:0;/);
});
test('new tab opens the drawings from the URL and clears the URL when the drawing window closes',async()=>{
 const {c,calls,modal,loc}=viewFixture(`https://erp.test/?page=projects&construction_view=drawings&construction_view_project=${PROJECT}`);
 await c.applyConstructionReportLink('projects');
 assert.deepEqual(calls,[['drawings',PROJECT]]);assert.equal(c.document.title,'工程圖｜P-001 土庫國小｜GUC ERP');
 c.observerCallback();assert.match(loc.search,/construction_view=drawings/,'still open');
 assert.equal(c.document.documentElement.classList.contains('construction-view-tab'),true);
 modal.classList.set.delete('open');c.observerCallback();
 assert.equal(c.document.title,'GUC ERP｜施工規劃');assert.equal(loc.search,'?page=projects');assert.equal(c.document.documentElement.classList.contains('construction-view-tab'),false);
 // 不正確的參數只移除，不開啟視窗；開啟失敗會提示並移除參數。
 const bad=viewFixture(`https://erp.test/?page=projects&construction_view=riser&construction_view_project=not-a-uuid`);
 await bad.c.applyConstructionReportLink('projects');assert.equal(bad.calls.length,0);assert.equal(bad.loc.search,'?page=projects');
 const failed=viewFixture(`https://erp.test/?page=projects&construction_view=drawings&construction_view_project=${PROJECT}`);
 failed.c.openProjectDrawings=async()=>{throw new Error('此案沒有可查看的施工規劃。');};
 await failed.c.applyConstructionReportLink('projects');
 assert.equal(failed.loc.search,'?page=projects');assert.equal(failed.c.document.title,'GUC ERP｜施工規劃');assert.match(failed.toasts[0],/沒有可查看/);
});
test('reread removes archived/unauthorized logs and obsolete owners from cached project',()=>{
 const c=fixture();c.lastSnapshot={site_work_logs:[{id:'old',project_id:'P',construction_plan_id:'plan'},{id:'ordinary',project_id:'P',construction_plan_id:null},{id:'other',project_id:'Q',construction_plan_id:'other-plan'}],site_work_log_workers:[{work_log_id:'old',user_id:'A'}],project_workers:[{project_id:'P',user_id:'former-owner'},{project_id:'Q',user_id:'B'}]};
 c.mergeConstructionContext({projects:[{id:'P'}],site_work_logs:[{id:'new',project_id:'P',construction_plan_id:'plan'}],site_work_log_workers:[{work_log_id:'new',user_id:'A'}],project_workers:[{project_id:'P',user_id:'owner'}]});
 assert.deepEqual(Array.from(c.merged.site_work_logs,r=>r.id),['ordinary','other','new']);
 assert.deepEqual(Array.from(c.merged.site_work_log_workers,r=>r.work_log_id),['new']);
 assert.deepEqual(Array.from(c.merged.project_workers,r=>r.user_id),['B','owner']);
 c.invalidatePrivateCache=()=>false;assert.throws(()=>c.mergeConstructionContext({}),/權限已變更/);
});
test('施工規劃列表預設依建立日期與編號由新到舊，並可改用其他排序依據',()=>{
 const c=fixture();vm.runInContext(readFileSync(new URL('../construction-v2.js',import.meta.url),'utf8').match(/function taipeiDate[^\n]*\n(?: [^\n]*\n|\}\n)*/)[0],c);
 const rows=[
  {id:'a',code:'P-2',createdAt:'2026-12-20T01:00:00Z',name:'乙',customer:'丙校',statusText:'進行中'},
  {id:'b',code:'P-10',createdAt:'2026-12-20T09:00:00Z',name:'甲',customer:'乙校',statusText:'已結案'},
  // 台北時間已是 12/21，要排在 12/20 的前面。
  {id:'c',code:'P-1',createdAt:'2026-12-20T17:00:00Z',name:'丁',customer:'甲校',statusText:'進行中'},
  {id:'d',code:'P-3',createdAt:'2026-12-01T00:00:00Z',name:'丙',customer:'丁校',statusText:'未開始'},
 ];
 const plans=[{id:'1',project_id:'a',construction_date:'2026-12-30',created_at:'2026-12-20T02:00:00Z'},{id:'2',project_id:'a',construction_date:'2026-12-10',created_at:'2026-12-21T02:00:00Z'},{id:'3',project_id:'d',construction_date:'2026-12-20',created_at:'2026-12-02T00:00:00Z'}];
 const order=value=>{
  c.document.querySelector=selector=>selector==='#planningSort'&&value?{value}:null;
  const sort=c.planningSort(),sorted=c.sortPlanningPlans(plans,sort);
  return {rows:c.sortPlanningProjects(rows,sorted,sort).map(row=>row.id).join(''),plans:sorted.filter(plan=>plan.project_id==='a').map(plan=>plan.id).join('')};
 };
 assert.deepEqual(order(''),{rows:'cbad',plans:'21'},'預設：建立日期新到舊，同一天再依編號大到小');
 assert.deepEqual(order('created:desc'),order(''));
 assert.deepEqual(order('created:asc'),{rows:'dabc',plans:'12'});
 assert.equal(order('code:asc').rows,'cadb','編號依數字大小，P-10 在 P-3 之後');assert.equal(order('code:desc').rows,'bdac');
 // 沒有施工規劃的工作內容（b、c）不論方向都排最後。
 assert.deepEqual(order('construction:asc'),{rows:'adcb',plans:'21'});assert.deepEqual(order('construction:desc'),{rows:'adbc',plans:'12'});
 assert.equal(order('status:asc').rows.length,4);assert.equal(rows.map(row=>row.id).join(''),'abcd','不改動原本的資料順序');
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.match(html,/排序依據<select id="planningSort"><option value="created:desc" selected>建立日期、編號（新到舊）/);assert.doesNotMatch(html,/planningDateOrder/);
});
// 施工規劃列表同時列出多個工作內容；開啟其中一個（施工規劃、清冊、昇位圖）只重新讀取那一個，其他規劃的按鈕仍要能用。
function listFixture(){
 const plans={A:{id:'plan-a',project_id:'A',content:'甲案',construction_date:'2026-12-24',row_version:7,can_manage:true},B:{id:'plan-b',project_id:'B',content:'乙案',construction_date:'2026-12-25',row_version:4,can_manage:true}};
 const calls=[],toasts=[],opened=[];let click;
 const c=vm.createContext({document:{addEventListener:(type,fn)=>{if(type==='click')click=fn;},querySelector:()=>({dataset:{},classList:{contains:()=>false}}),querySelectorAll:()=>[]},state:{constructionPlans:[],siteData:{logs:[]}},byId:(rows,id)=>rows.find(r=>r.id===id),esc:String,invalidatePrivateCache:()=>true,lastSnapshot:{}});vm.runInContext(source,c);
 Object.assign(c,{confirm:()=>true,showToast:(...a)=>toasts.push(a),openModal:(...a)=>opened.push(a),refreshConstructionProgressViews:async()=>{},
  hydrateSnapshot:value=>{c.lastSnapshot={...c.lastSnapshot,...value};if(value.construction_plans)c.state.constructionPlans=value.construction_plans;},
  refreshConstructionPane:async()=>{calls.push('reload');c.mergeConstructionContext({projects:[],construction_plans:Object.values(plans)});},
  apiRequest:async r=>{if(r.operation){calls.push(JSON.parse(JSON.stringify(r)));for(const k of Object.keys(plans))if(plans[k].id===r.payload.id)delete plans[k];return {};}return {projects:r.projectId?[{id:r.projectId}]:[{id:'A'},{id:'B'}],construction_plans:Object.values(plans).filter(p=>!r.projectId||p.project_id===r.projectId)};}});
 c.mergeConstructionContext({projects:[{id:'A'},{id:'B'}],construction_plans:Object.values(plans)});
 const press=async(name,id)=>{const target={disabled:false,dataset:{[name]:id},hasAttribute:a=>a==='data-'+name.replace(/[A-Z]/g,m=>'-'+m.toLowerCase())};await click({target:{closest:()=>target},preventDefault(){}});};
 return {c,plans,calls,toasts,opened,press,ids:()=>Array.from(c.state.constructionPlans,p=>p.id).sort()};
}
test('開啟一個工作內容的施工規劃後，列表上其他工作內容仍可刪除與修改規劃',async()=>{
 const f=listFixture();await f.c.openConstructionPlans('B');assert.deepEqual(f.ids(),['plan-a','plan-b']);
 await f.press('editConstructionPlan','plan-a');assert.deepEqual(f.toasts,[]);assert.deepEqual(f.opened.at(-1),['constructionPlanEditModal','plan-a']);
 await f.c.openConstructionPlans('B');await f.press('deleteConstructionPlan','plan-a');
 assert.deepEqual(f.calls,[{operation:'delete_construction_plan',payload:{id:'plan-a',row_version:7}}]);assert.deepEqual(f.toasts,[['施工規劃已刪除']]);
 // 刪除後重新讀取這個工作內容：刪掉的規劃不留在畫面資料裡，其他工作內容的仍在。
 assert.deepEqual(f.ids(),['plan-b']);
});
test('讀取全部工作內容時整份更新；清冊與昇位圖只更新自己的工作內容',()=>{
 const f=listFixture();f.c.mergeConstructionContext({projects:[{id:'A'}],construction_plans:[{id:'plan-a2',project_id:'A'}]},'A');assert.deepEqual(f.ids(),['plan-a2','plan-b']);
 f.c.mergeConstructionContext({projects:[{id:'B'}],construction_plans:[{id:'plan-b',project_id:'B'}]});assert.deepEqual(f.ids(),['plan-b'],'a full read replaces every plan');
 for(const file of ['construction-roster.js','construction-riser.js'])assert.match(readFileSync(new URL('../'+file,import.meta.url),'utf8'),/mergeConstructionContext\(data,projectId\)/,file);
});
test('列表是舊內容、規劃已在別處刪除時，重新讀取並說明原因，不送出刪除',async()=>{
 const f=listFixture();f.c.mergeConstructionContext({projects:[{id:'B'}],construction_plans:[f.plans.B]});
 for(const name of ['deleteConstructionPlan','editConstructionPlan']){f.calls.length=f.toasts.length=0;f.c.state.constructionPlans=[f.plans.B];await f.press(name,'plan-a');assert.deepEqual(f.calls,['reload'],name);assert.match(f.toasts[0][0],/施工規劃已刪除或權限已變更，已重新讀取/);assert.equal(f.toasts[0][1],'操作未完成');}
});
