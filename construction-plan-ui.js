// Construction schedules extend existing projects, users and work logs.
// Permissions here control affordances only; Gateway + RPC enforce every write.
let activeConstructionLogPlanId="",constructionViewProjectId="";
const CONSTRUCTION_PLAN_STATUSES=[["pending","未開始"],["in_progress","施工中"],["completed","已完成"],["cancelled","取消"]];
function constructionProgress(plan){
 return constructionChecklistProgress(plan);
}
function projectContractFields(project={},options={}){
 return `<section class="span-2 construction-monitor-settings"><h3>履約期限</h3><p class="form-sync-hint">${options.planning?'共用此工作內容的履約日期；修改後所有施工規劃與報表一併更新。':'依日曆日期判斷履約期限，與實際施工天數分開計算。'}可留空。</p><div class="form-grid">${inputField('contractStartDate','履約開始日期','date',false,project.contractStartDate||'')}${inputField('contractEndDate','履約截止日期','date',false,project.contractEndDate||'')}</div></section>`;
}
function validateProjectContractDates(start,end){
 for(const value of [start,end])if(value&&(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value+'T00:00:00Z'))||new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value))throw new Error('請輸入有效的履約日期。');
 if(start&&end&&start>end)throw new Error('履約截止日期不可早於開始日期。');
}
function collectProjectContractChange(form,project,planning=false){
 const start=String(form.elements.contractStartDate?.value||''),end=String(form.elements.contractEndDate?.value||'');
 validateProjectContractDates(start,end);
 if(project&&start===(project.contractStartDate||'')&&end===(project.contractEndDate||''))return {};
 return {contract_start_date:start||null,contract_end_date:end||null,...(planning?{project_row_version:project?.rowVersion}:{} )};
}
function constructionWarningFields(plan){
 return `<section class="span-2 construction-monitor-settings"><h3>施工進度告警</h3><p class="form-sync-hint">累積達指定的實際施工天數，且施工項目完成度低於目標時提醒。兩欄同時留空即可停用。</p><div class="form-grid"><label>告警檢查天數<input name="warningWorkDays" type="number" min="1" max="3650" step="1" value="${esc(plan.warning_work_days??'')}" placeholder="例如 3"></label><label>最低完成度（%）<input name="warningMinProgress" type="number" min="0" max="100" step="0.1" value="${esc(plan.warning_min_progress??'')}" placeholder="例如 30"></label></div></section>`;
}
function collectConstructionWarning(form){
 const days=form.elements.warningWorkDays.value.trim(),minimum=form.elements.warningMinProgress.value.trim();
 if(!days&&!minimum)return {warning_work_days:null,warning_min_progress:null};
 if(!days||!minimum)throw new Error('請同時設定告警檢查天數與最低完成度，或兩欄皆留空。');
 if(!Number.isInteger(Number(days))||Number(days)<1||Number(days)>3650)throw new Error('告警檢查天數須為 1 至 3650 的整數。');
 if(!Number.isFinite(Number(minimum))||Number(minimum)<0||Number(minimum)>100)throw new Error('最低完成度須介於 0% 至 100%。');
 return {warning_work_days:Number(days),warning_min_progress:Number(minimum)};
}
let planningGeneration=0;
function planningControls(){return tableState.planning ||= {page:1,perPage:10,search:''};}
// 施工規劃列表的排序：預設依工作內容的建立日期（台北時區的日期）與工作內容編號，新的在前；同值時一律再依編號排列。
const PLANNING_SORT_DEFAULT='created:desc';
function planningSort(){
 const [key,direction]=String(document.querySelector('#planningSort')?.value||PLANNING_SORT_DEFAULT).split(':');
 return {key,sign:direction==='desc'?-1:1};
}
function sortPlanningPlans(plans,{key,sign}){
 const compare=key==='created'?(a,b)=>String(a.created_at||'').localeCompare(String(b.created_at||'')):(a,b)=>a.construction_date.localeCompare(b.construction_date);
 const direction=['created','construction'].includes(key)?sign:1;
 return [...plans].sort((a,b)=>(compare(a,b)||a.id.localeCompare(b.id))*direction);
}
function sortPlanningProjects(rows,plans,{key,sign}){
 const byCode=(a,b)=>String(a.code||'').localeCompare(String(b.code||''),'zh-Hant',{numeric:true});
 const values=new Map(),valueOf={
  created:project=>taipeiDate(project.createdAt),
  construction:project=>plans.find(plan=>plan.project_id===project.id)?.construction_date||'',
  name:project=>project.name,customer:project=>project.customer,status:project=>project.statusText,
 }[key];
 if(valueOf)for(const row of rows)values.set(row.id,String(valueOf(row)||''));
 return [...rows].sort((a,b)=>{
  const left=values.get(a.id)||'',right=values.get(b.id)||'';
  // 沒有資料的（例如還沒有施工規劃的工作內容，沒有施工日期）不論方向都排在最後。
  if(!left!==!right)return left?-1:1;
  return (left.localeCompare(right,'zh-Hant',{numeric:true})||byCode(a,b))*sign;
 });
}
function renderPlanningProjects(){
 syncCustomerFilterGroup('planningFilter');
 refreshFilterOptions('#planningFilterType',PROJECT_WORK_TYPES.filter(([code])=>['construction','repair'].includes(code)),'所有類型');
 const control=planningControls(),plans=state.constructionPlans||[];
 const order=planningSort(),orderedPlans=sortPlanningPlans(plans,order);
 const rows=sortPlanningProjects(state.projects.filter(p=>['construction','repair'].includes(p.rawType)).map(p=>({...p,customer:byId(state.customers,p.customerId)?.name||'',statusText:workLogStatusText(p.status).replace('已完成','已結案')})).filter(p=>projectFilterMatches(p,'planningFilter')&&matches([p.code,p.name,p.customer,p.type,p.status,p.statusText,p.owner],control.search)),orderedPlans,order);
 const hint=document.querySelector('#planningSortHint'),option=document.querySelector('#planningSort')?.selectedOptions?.[0];
 if(hint)hint.textContent=`目前依「${option?.textContent||'建立日期、編號（新到舊）'}」排列；可在「搜尋／篩選」的「排序依據」更改。`;
 const page=tablePage('planning',rows);
 document.querySelector('#constructionPlanningList').innerHTML=page.rows.map(project=>`<article class="panel"><h3>${esc(project.code)}｜${esc(project.name)}</h3><p>${esc(project.customer)} · ${esc(project.type)} · ${esc(project.owner||'未指派')}${project.createdAt?` · 建立日期 ${esc(taipeiDate(project.createdAt))}`:''}</p>${constructionPlanButton(project)}${projectDrawingsButton(project.id,orderedPlans)}${projectRosterButton(project.id,orderedPlans)}${orderedPlans.filter(p=>p.project_id===project.id).map(constructionPlanningCard).join('')||constructionPlanEntry(project)}</article>`).join('')||'<p class="dashboard-empty">沒有符合篩選的施工規劃。</p>';
 renderPagination('planning','planningPagination',page.total);
}
function constructionPlanningCard(plan){
 const project=byId(state.projects,plan.project_id),customer=byId(state.customers,project?.customerId);
 const logs=state.siteData.logs.filter(log=>log.construction_plan_id===plan.id&&!log.deleted_at).sort((a,b)=>a.log_date.localeCompare(b.log_date));
 return `<article class="construction-monitor-card ${plan.progress_alert||plan.contract_overdue?'is-warning':''}"><details class="construction-plan-card construction-plan-fold" data-planning-plan="${esc(plan.id)}"><summary><span>${esc(plan.content)}<small>${esc(plan.construction_date)}</small></span><small>預計${plan.planned_days||'未設定'}天完成｜已完成${Number(plan.completed_item_count||0)}項</small></summary><div class="construction-plan-body"><p>${esc(customer?.name||'')}｜${esc(project?.name||'')}</p>${constructionMonitorBadges(plan)}${constructionProgress(plan)}${constructionWarning(plan)}${constructionContractSummary(plan)}${constructionChecklist(plan)}${equipmentMatrix(plan)}${constructionGantt(plan)}<p>指派施工人員：${esc((plan.assignee_user_ids||[]).map(id=>byId(state.siteWorkers,id)?.displayName||'停用使用者').join('、')||'未指派')}${plan.subcontractor_count?'、代工 '+Number(plan.subcontractor_count)+' 人':''}</p>${plan.notes?`<p class="construction-content">備註：${esc(plan.notes)}</p>`:''}<div class="construction-plan-actions">${plan.can_manage?`<button type="button" class="outline" data-edit-construction-plan="${esc(plan.id)}">修改規劃</button>`:''}${(plan.can_delete??plan.can_manage)?`<button type="button" class="outline danger" data-delete-construction-plan="${esc(plan.id)}">刪除規劃</button>`:''}${plan.can_create_log?`<button type="button" class="primary" data-construction-log="${esc(plan.id)}">填寫工作日誌</button>`:''}</div><details class="construction-log-list"><summary>相關工作日誌（${logs.length}）</summary>${logs.map(log=>`<article><div><strong>${esc(log.log_date)} · ${esc(plan.items?.filter(i=>constructionItemIds(log).includes(i.id)).map(i=>i.title).join('、')||'原有未分類日誌')} · ${esc(byId(state.siteWorkers,log.access_creator_user_id)?.displayName||'原建立人')}</strong>${workLogHiddenBadge(log.id)}<p class="construction-content">${esc(log.summary||'—')}</p></div><div class="construction-plan-actions"><button type="button" class="outline" data-construction-open-log="${esc(log.id)}">${canWorkLog('UPDATE',log.id)?'修改日誌':'查看日誌'}</button>${canWorkLog('DELETE',log.id)?`<button type="button" class="outline danger" data-construction-delete-log="${esc(log.id)}">刪除日誌</button>`:''}</div></article>`).join('')||'<p>尚無可查看的工作日誌。</p>'}</details></div></details></article>`;
}
async function refreshConstructionPane(){
 const host=document.querySelector('#constructionPlanningList');if(!host)return;
 const generation=++planningGeneration;host.innerHTML='<p>載入施工規劃中…</p>';
 try{const data=await apiRequest({method:'GET',scope:'construction_plans'});if(generation!==planningGeneration)return;mergeConstructionContext(data);renderPlanningProjects();}
 catch(error){if(generation===planningGeneration)host.innerHTML=`<p role="alert">${esc(error.message)}</p>`;}
}
document.addEventListener('input',event=>{if(event.target.id==='planningSearch'){const control=planningControls();control.search=event.target.value;control.page=1;renderPlanningProjects();}});
document.addEventListener('change',event=>{if(event.target.id.startsWith('planningFilter')||event.target.id==='planningSort'){planningControls().page=1;renderPlanningProjects();}});
function renderConstructionDashboard(){
 let host=document.querySelector('#constructionProgressDashboard');if(!host){host=document.createElement('article');host.id='constructionProgressDashboard';host.className='panel';document.querySelector('#dashboard')?.append(host);}
 const expanded=new Set([...host.querySelectorAll('[data-dashboard-plan][open]')].map(row=>row.dataset.dashboardPlan));
 const plans=state.dashboard?.construction_progress||[];host.hidden=!plans.length;
 host.innerHTML='<h2>負責的施工規劃進度</h2>'+[...plans].sort((a,b)=>Number(b.progress_alert||b.contract_overdue)-Number(a.progress_alert||a.contract_overdue)).map(p=>`<article class="construction-monitor-card ${p.progress_alert||p.contract_overdue?'is-warning':''}"><header class="construction-monitor-heading"><div><h3>${esc(p.content)}</h3><p>${esc(p.project)} · ${esc(p.construction_date)}</p></div>${constructionMonitorBadges(p)}</header>${constructionProgress(p)}${constructionWarning(p)}${constructionContractSummary(p)}<details class="construction-plan-card construction-plan-fold" data-dashboard-plan="${esc(p.id)}"${expanded.has(p.id)?' open':''}><summary><span>施工規劃明細</span><small>預計${p.planned_days||'未設定'}天完成｜已完成${Number(p.completed_item_count||0)}項</small></summary><div class="construction-plan-body"><button type="button" class="outline" data-construction-project="${esc(p.project_id)}">查看施工規劃</button></div></details></article>`).join('');
 document.querySelector('#dashboardWorkContentCard')?.before(host);
}
async function refreshConstructionProgressViews(){
 invalidateSharedReports();
 loadedScopes.delete("dashboard");
 try{
  if(currentPage()==="dashboard")await loadScope("dashboard",{force:true,silent:true});
  if(document.querySelector("#constructionPlanningPane")?.hidden===false)await refreshConstructionPane();
 }catch{showToast("資料已儲存，施工進度讀取失敗，請按重新整理重試。");}
}
function constructionEligible(project){return project?.rawType==="construction"&&["small_purchase","tender"].includes(project.constructionCategory);}
function canManageConstruction(project,action='UPDATE'){
 if(action==='CREATE'&&typeof project?.canCreateConstructionPlan==='boolean')return project.canCreateConstructionPlan;
 const plan=(state.constructionPlans||[]).find(p=>p.project_id===project?.id);
 if(plan&&action==='UPDATE')return plan.can_manage===true;
 return canModule('projects')&&canModule('projects','UPDATE')&&(canAdmin()||(state.projectWorkers||[]).some(w=>w.projectId===project?.id&&w.userId===state.currentUser?.id));
}
function projectDrawingsButton(projectId,plans){
 return plans.some(plan=>plan.project_id===projectId) ? `<button type="button" class="outline" data-project-drawings="${esc(projectId)}" title="在新分頁開啟">工程圖</button>` : '';
}
// 施工規劃清冊入口放在「工作管理 > 施工規劃」各專案的「工程圖」按鈕旁。
function projectRosterButton(projectId,plans){
 return plans.some(plan=>plan.project_id===projectId) ? `<button type="button" class="outline" data-open-roster="${esc(projectId)}">施工規劃清冊</button><button type="button" class="outline" data-open-riser="${esc(projectId)}" title="在新分頁開啟">昇位圖／線路</button>` : '';
}
// 工作內容還沒有施工規劃時，在「工程圖」「施工規劃清冊」「昇位圖／線路」按鈕的位置說明要先建立施工規劃並帶出建立入口；
// 不能建立時說明原因（工作內容類型、工程施工分類或權限）。按鈕只是入口，實際寫入仍由 Gateway 與資料庫檢查。
const CONSTRUCTION_PLAN_UNLOCKS='工程圖、施工規劃清冊、昇位圖／線路都要先建立施工規劃，子項目可以之後再加。';
function constructionSelfAssignable(){
 const me=(state.siteWorkers||[]).find(worker=>worker.id===state.currentUser?.id);
 return !!me&&me.active!==false&&constructionWorkerSelectable(me);
}
function constructionPlanEntry(project){
 if(project.rawType!=='construction')return '<p>尚無施工規劃（施工規劃只適用工作內容類型「工程施工」的小額採購或標案）</p>';
 if(!constructionEligible(project))return `<div class="construction-plan-entry"><p>尚無施工規劃。${CONSTRUCTION_PLAN_UNLOCKS}</p><p class="form-sync-hint">此工作內容還沒設定工程施工分類，請先把分類改為「小額採購」或「標案」再建立施工規劃。${canModule('projects','UPDATE')?'':'請洽工作內容負責人或管理員修改。'}</p>${canModule('projects','UPDATE')?`<div class="construction-plan-actions"><button type="button" class="outline" data-construction-edit-project="${esc(project.id)}">修改工作內容</button></div>`:''}</div>`;
 if(!canConstructionPermission('construction_plans')||!canManageConstruction(project,'CREATE'))return `<div class="construction-plan-entry"><p>尚無施工規劃。${CONSTRUCTION_PLAN_UNLOCKS}</p><p class="form-sync-hint">你沒有此工作內容的施工規劃建立權限，請洽負責人（${esc(project.owner||'未指派')}）或管理員建立。</p></div>`;
 const self=constructionSelfAssignable();
 return `<div class="construction-plan-entry"><p><strong>先建立施工規劃</strong>：${CONSTRUCTION_PLAN_UNLOCKS}</p><div class="construction-plan-actions">${self?`<button type="button" class="primary" data-quick-construction-plan="${esc(project.id)}">快速建立施工規劃</button>`:''}<button type="button" class="${self?'outline':'primary'}" data-new-construction-plan-for="${esc(project.id)}">${self?'填寫後建立':'新增施工規劃'}</button></div><p class="form-sync-hint">${self?'快速建立以今天為施工日期、工作內容名稱為施工標題、你為施工人員，建立後可按「修改規劃」調整。':'你的帳號不在施工人員名單，請在表單選擇施工人員或填寫代工人數。'}上傳工程圖時，客戶需已啟用承攬內容。</p></div>`;
}
// 快速建立：今天（台北時間）、工作內容名稱為施工標題、目前使用者為施工人員、不含子項目；與「新增施工規劃」表單送出相同的欄位。
function quickConstructionPlanPayload(project){
 return {id:uid(),row_version:null,project_id:project.id,construction_date:workLogToday(),planned_days:null,content:String(project.name||'').trim()||'施工規劃',status:'pending',notes:'',assignee_user_ids:[state.currentUser.id],subcontractor_count:0,items:[],warning_work_days:null,warning_min_progress:null};
}
async function quickCreateConstructionPlan(projectId){
 if(PREVIEW_MODE)throw new Error("此預覽未連接隔離儲存服務，不能儲存施工規劃。");
 const project=byId(state.projects,projectId);
 if(!project||!constructionEligible(project)||!canManageConstruction(project,'CREATE'))throw new Error("沒有建立此工作內容施工規劃的權限，請重新整理後再試。");
 if(!constructionSelfAssignable())throw new Error("你的帳號不在施工人員名單，請改用「新增施工規劃」選擇施工人員。");
 // 建立前向伺服器確認此工作內容仍沒有施工規劃（不覆寫列表目前的資料），避免其他人剛建立時重複建立。
 const fresh=await apiRequest({method:"GET",scope:"construction_plans",projectId});
 if((fresh.construction_plans||[]).some(plan=>plan.project_id===projectId)){await refreshConstructionPane();throw new Error("此工作內容已有施工規劃，已重新讀取。");}
 const payload=quickConstructionPlanPayload(project);
 await apiRequest({operation:"save_construction_plan",payload});
 await refreshConstructionProgressViews();
 showToast(`已建立「${payload.content}」，現在可以使用工程圖、施工規劃清冊與昇位圖／線路。`,"施工規劃已建立");
}
// 工程圖、昇位圖／線路有圖面，在新的瀏覽器分頁開啟，方便與其他分頁對照。新分頁沿用目前的登入，依網址參數自動開啟視窗：
// 重新整理該分頁會再次開啟，關閉視窗後移除參數；分頁標題標示圖面與專案。瀏覽器不允許新分頁或預覽模式時，在目前頁面開啟。
const CONSTRUCTION_VIEWS={drawings:'工程圖',riser:'昇位圖／線路'};
let constructionViewLinkOpen=false;
const constructionViewValid=(view,projectId)=>Object.prototype.hasOwnProperty.call(CONSTRUCTION_VIEWS,view)&&/^[0-9a-f-]{36}$/i.test(projectId||'');
function constructionViewUrl(view,projectId){
 const target=new URL(location.href);target.search='';target.hash='';
 target.searchParams.set('page','projects');target.searchParams.set('construction_view',view);target.searchParams.set('construction_view_project',projectId);
 return target.pathname+target.search;
}
// 回傳 true 表示已在新分頁開啟；false 時由呼叫端在目前頁面開啟。
function openConstructionView(view,projectId){
 if((typeof PREVIEW_MODE!=='undefined'&&PREVIEW_MODE)||!constructionViewValid(view,projectId))return false;
 const tab=window.open(constructionViewUrl(view,projectId),'_blank');
 if(!tab){showToast(`瀏覽器未允許開啟新分頁，${CONSTRUCTION_VIEWS[view]}改在目前頁面開啟。`,'未開啟新分頁');return false;}
 try{tab.opener=null;}catch{}
 return true;
}
function clearConstructionViewUrl(){
 const target=new URL(location.href);target.searchParams.delete('construction_view');target.searchParams.delete('construction_view_project');
 history.replaceState(null,'',target.pathname+target.search);
}
// 工程圖視窗沿用共用的 #simpleModal，不論以哪種方式關閉（關閉鈕、Esc、登入變更），視窗不再顯示工程圖時即結束。
function watchConstructionDrawingClose(done){
 const modal=document.querySelector('#simpleModal'),showing=()=>modal.classList.contains('open')&&modal.dataset.type==='constructionDrawingModal';
 if(!showing()){done();return;}
 const observer=new MutationObserver(()=>{if(showing())return;observer.disconnect();done();});
 observer.observe(modal,{attributes:true,attributeFilter:['class','data-type']});
}
async function applyConstructionViewLink(params){
 const view=params.get('construction_view'),projectId=params.get('construction_view_project')||'';
 if(constructionViewLinkOpen)return;
 if(!constructionViewValid(view,projectId)){clearConstructionViewUrl();return;}
 const project=byId(state.projects||[],projectId),previousTitle=document.title;
 constructionViewLinkOpen=true;
 // 新分頁專門檢視圖面：視窗佔滿整個分頁（construction-monitor.css 的 html.construction-view-tab），關閉後恢復一般視窗。
 document.documentElement?.classList.add('construction-view-tab');
 // 視窗下方顯示「施工規劃」清單，關閉視窗後回到開啟前的位置。
 const planningTab=document.querySelector('[data-project-tab="planning"]');if(planningTab&&!planningTab.hidden)planningTab.click();
 document.title=`${CONSTRUCTION_VIEWS[view]}｜${[project?.code,project?.name].filter(Boolean).join(' ')||'施工規劃'}｜GUC ERP`;
 const done=()=>{if(!constructionViewLinkOpen)return;constructionViewLinkOpen=false;document.title=previousTitle;document.documentElement?.classList.remove('construction-view-tab');clearConstructionViewUrl();};
 try{
  if(view==='riser')await openConstructionRiser(projectId,{onClose:done});
  else{await openProjectDrawings(projectId);watchConstructionDrawingClose(done);}
 }catch(error){done();showToast(error.message,`無法開啟${CONSTRUCTION_VIEWS[view]}`);}
}
function constructionPlanButton(project){return constructionEligible(project)&&canConstructionPermission('construction_plans')?`<button type="button" class="outline" data-construction-project="${esc(project.id)}">施工規劃</button>`:"";}
function constructionPlanById(id){return (state.constructionPlans||[]).find(p=>p.id===id);}
function constructionLogDefaults(){const plan=constructionPlanById(activeConstructionLogPlanId);return plan?{projectId:plan.project_id,log_date:workLogToday(),work_type:"工程施工",status:"in_progress",pending_content:"",completed_content:"",summary:"",workerIds:[],subcontractor_count:plan.subcontractor_count||0}:{};}
// 按鈕所屬的施工規劃；列表是較早讀取的內容、規劃已不存在時（例如已在別處刪除），重新讀取列表並說明原因。
async function listedConstructionPlan(id){
 const plan=constructionPlanById(id);if(plan)return plan;
 await refreshConstructionPane();throw new Error("此施工規劃已刪除或權限已變更，已重新讀取。");
}
// projectId：只讀取單一工作內容時傳入，其他工作內容的施工規劃保留，施工規劃列表上的按鈕才找得到對應的規劃。
function mergeConstructionContext(data,projectId=""){
 if(invalidatePrivateCache(data)===false)throw new Error("權限已變更，請重新載入。");
 const merged={...data},projectIds=new Set((data.projects||[]).map(p=>p.id));
 const replacedLogs=new Set((lastSnapshot?.site_work_logs||[]).filter(l=>l.construction_plan_id&&projectIds.has(l.project_id)).map(l=>l.id));
 if(projectId&&data.construction_plans)merged.construction_plans=[...(lastSnapshot?.construction_plans||[]).filter(p=>p.project_id!==projectId),...data.construction_plans];
 for(const key of ["projects","customers","customer_departments","site_workers","project_workers","site_work_logs","site_work_log_workers"]){
  const keyOf=r=>r.id||`${r.project_id||r.work_log_id}:${r.user_id}`;
  let previous=lastSnapshot?.[key]||[];
  if(key==="site_work_logs")previous=previous.filter(l=>!replacedLogs.has(l.id));
  if(key==="site_work_log_workers")previous=previous.filter(w=>!replacedLogs.has(w.work_log_id));
  if(key==="project_workers")previous=previous.filter(w=>!projectIds.has(w.project_id));
  merged[key]=[...new Map([...previous,...(data[key]||[])].map(r=>[keyOf(r),r])).values()];
 }
 hydrateSnapshot(merged);
}
async function openConstructionPlans(projectId){
 const data=await apiRequest({method:"GET",scope:"construction_plans",projectId});
 const expanded=constructionViewProjectId===projectId?[...document.querySelectorAll('#simpleModal [data-planning-plan][open]')].map(row=>row.dataset.planningPlan):[];
 constructionViewProjectId=projectId;mergeConstructionContext(data,projectId);
 openModal("constructionPlanListModal",projectId);
 for(const row of document.querySelectorAll('#simpleModal [data-planning-plan]'))row.open=expanded.includes(row.dataset.planningPlan);
}
function constructionPlanListFields(){
 const project=byId(state.projects,constructionViewProjectId),plans=(state.constructionPlans||[]).filter(p=>p.project_id===constructionViewProjectId).sort((a,b)=>a.construction_date.localeCompare(b.construction_date)||a.id.localeCompare(b.id));
 const customer=byId(state.customers,project?.customerId);
 return `<section class="span-2 construction-plan-section"><div class="panel-head"><div><h3>${esc(project?.code)}｜${esc(project?.name)}</h3><p>${esc(customer?.name)} · 負責人：${esc(project?.owner||"未設定")}</p></div><div class="construction-plan-actions">${canManageConstruction(project,'CREATE')&&constructionEligible(project)?'<button type="button" class="primary" data-new-construction-plan>新增施工規劃</button>':""}</div></div>${constructionScheduleGantt(plans,{key:project.id,title:'工程排程甘特圖（主項目／子項目）'})}<p class="form-sync-hint">點選 ＋ 展開施工規劃，再按 − 收合。</p><div class="construction-plan-list">${plans.map(constructionPlanningCard).join("")||`<p class="dashboard-empty">尚未建立施工規劃。${CONSTRUCTION_PLAN_UNLOCKS}</p>`}</div></section>`;
}
function constructionPlanEditFields(id){
 const plan=constructionPlanById(id)||{},project=byId(state.projects,constructionViewProjectId);
 if(!(id?constructionPlanById(id)?.can_manage:canManageConstruction(project,'CREATE')))throw new Error("沒有管理施工規劃的權限。");
 return `<p class="span-2">${esc(project?.code)}｜${esc(project?.name)}</p>`+inputField("constructionDate","施工日期","date",true,plan.construction_date||today())+`<label>預計施工天數<input name="plannedDays" type="number" min="1" max="3650" step="1" value="${esc(plan.planned_days??"")}"></label>`+selectField("planStatus","施工狀態",CONSTRUCTION_PLAN_STATUSES,plan.status||"pending")+inputField("planContent","施工標題","textarea",true,plan.content||"","span-2")+projectContractFields(project,{planning:true})+constructionWarningFields(plan)+constructionChecklistEditor(plan)+workerPickerField(plan.assignee_user_ids||[],{name:"constructionAssignees",legend:"指派施工人員",description:"可指派一人或多人；移除人員仍保留其歷史日誌。"})+subcontractorFields(plan.subcontractor_count||0)+inputField("planNotes","備註","textarea",false,plan.notes||"","span-2")+`<div class="form-submit"><button type="button" class="outline" data-construction-project="${esc(constructionViewProjectId)}">返回規劃</button><button class="primary" type="submit">儲存施工規劃</button></div>`;
}
async function saveConstructionPlan(form,id){
 if(PREVIEW_MODE)throw new Error("此預覽未連接隔離儲存服務，不能儲存施工規劃。");
 const values=new FormData(form),plan=constructionPlanById(id),assignees=values.getAll("constructionAssignees");
 const first=!plan&&!(state.constructionPlans||[]).some(p=>p.project_id===constructionViewProjectId);
 if(!assignees.length&&!collectSubcontractorCount(form))throw new Error("請至少選擇一位施工人員。");
 const payload={id:plan?.id||form.dataset.planRequestId||uid(),row_version:plan?.row_version??null,project_id:constructionViewProjectId,construction_date:values.get("constructionDate"),planned_days:values.get("plannedDays")===""?null:Number(values.get("plannedDays")),content:String(values.get("planContent")||"").trim(),status:values.get("planStatus"),notes:String(values.get("planNotes")||"").trim(),assignee_user_ids:assignees,subcontractor_count:collectSubcontractorCount(form),items:collectConstructionItems(form),...collectConstructionWarning(form),...collectProjectContractChange(form,byId(state.projects,constructionViewProjectId),true)};
 form.dataset.planRequestId=payload.id;
 await apiRequest({operation:"save_construction_plan",payload});
 await refreshConstructionProgressViews();closeModal(true);await openConstructionPlans(payload.project_id);showToast(first?"施工規劃已建立，關閉視窗後即可使用工程圖、施工規劃清冊與昇位圖／線路。":"施工規劃已儲存並重新讀取");
}
function initializeConstructionLog(initial=false){
 const form=document.querySelector("#modalForm"),modal=document.querySelector("#simpleModal");
 if(modal.dataset.type!=="workLogModal")return;
 syncConstructionLogSelectors(initial);
 if(!activeConstructionLogPlanId)return;
 const plan=constructionPlanById(activeConstructionLogPlanId),project=byId(state.projects,plan?.project_id||byId(state.siteData.logs,modal.dataset.id)?.projectId);
 if(!project)return;
 // Preserve submitted values, but prevent accidental changing of plan identity.
 for(const [name,value] of Object.entries({customerId:project.customerId,departmentId:project.departmentId||"",projectName:project.name,workType:"工程施工"})){
  const field=form.elements[name];
  if(field){field.value=value;if(field.tagName==="SELECT")field.disabled=true;else field.readOnly=true;}
  else{const hidden=document.createElement("input");hidden.type="hidden";hidden.name=name;hidden.value=value;form.append(hidden);}
 }
 for(const field of form.querySelectorAll('[name="customerCategory"],[name="customerSelectorSearch"],#workLogProjectChoice'))field.disabled=true;
 const search=form.querySelector('[name="customerSelectorSearch"]');if(search)search.closest("label").hidden=true;
 if(!form.querySelector('[data-construction-context]')){const notice=document.createElement("p");notice.dataset.constructionContext="true";notice.className="span-2 form-sync-hint";notice.textContent=`施工規劃：${plan?.construction_date||""} ${plan?.content||""}。日誌儲存不會自動完成施工規劃。`;form.prepend(notice);}
}
// General and shortcut editors share the same authorized plan and item choices.
function syncConstructionLogSelectors(initial=false){
 const form=document.querySelector('#modalForm'),modal=document.querySelector('#simpleModal');
 if(modal?.dataset.type!=='workLogModal')return;
 const log=byId(state.siteData.logs,modal.dataset.id),lockedPlan=constructionPlanById(activeConstructionLogPlanId);
 const project=lockedPlan?byId(state.projects,lockedPlan.project_id):workLogChosenProject()||(!workLogContextChanged(workLogOriginalProject())?workLogOriginalProject():null);
 let host=form.querySelector('[data-construction-selectors]');
 if(!host){host=document.createElement('div');host.className='span-2 form-grid';host.dataset.constructionSelectors='true';}
 const title=form.querySelector('.work-log-title-picker')||form.elements.projectName?.closest('label');
 if(title)title.after(host);else form.append(host);
 const editable=!log||canWorkLog('UPDATE',log.id);
 const previous=initial?activeConstructionLogPlanId:form.elements.constructionPlanId?.value||'';
 const preferredItem=!initial && previous===form.dataset.constructionPlanId ? host.querySelector('[data-equipment-item]')?.value : null;
 const itemIds=initial?(log?constructionItemIds(log):[activeConstructionItemId]):[...host.querySelectorAll('[data-log-item]:checked')].map(box=>box.value);
 const entries=initial?(log?.equipment_progress||[]):previous===form.dataset.constructionPlanId?equipmentEntryValues(host):[];
 const plans=(state.constructionPlans||[]).filter(p=>p.project_id===project?.id&&(p.can_create_log||p.id===log?.construction_plan_id));
 const selected=plans.find(p=>p.id===previous),items=selected?.items||[];
 form.dataset.constructionPlanId=selected?.id||'';
 host.hidden=!plans.length;
 const required=!!log?.construction_plan_id,legacyUnclassified=!!log&&log.construction_plan_id===selected?.id&&!log.construction_item_id;
 // 設備進度不在日誌表單填報：儲存日誌後以「設備施工進度批次更新」視窗填報（可跨主項目）；既有日誌已填報的設備進度僅供檢視並原樣保留。
 const progressHint=selected?.drawing_points?.length&&items.length&&!entries.length?'<p class="form-sync-hint span-2">設備施工進度改在儲存日誌後填報：儲存後會詢問「是否勾選已完成的設備」，可一次設定本案各主項目、子項目的設備進度。</p>':'';
 host.innerHTML=`<label>施工規劃<select name="constructionPlanId" ${editable?'':'disabled'} ${required?'required':''}><option value="">${required?'請選擇施工規劃':'不指定施工規劃'}</option>${plans.map(p=>`<option value="${esc(p.id)}">${esc(p.construction_date)}｜${esc(p.content)}</option>`).join('')}</select></label>${items.length?`<fieldset data-items-required="${!legacyUnclassified}" class="span-2" ${editable?'':'disabled'}><legend>今日施作子項目（可複選）</legend>${items.map(i=>`<label class="construction-item-check"><input type="checkbox" data-log-item value="${esc(i.id)}" ${itemIds.includes(i.id)?'checked':''}>${esc(i.title)}${i.is_completed?'（已完成）':''}</label>`).join('')}</fieldset>`:''}${entries.length?equipmentEntriesEditor(selected):progressHint}`;
 initEquipmentEditor(host,selected,entries,false,preferredItem,{loggedAt:log&&selected?.id===log.construction_plan_id?log.created_at:null});
 form.elements.constructionPlanId.value=selected?.id||'';
}
document.addEventListener('change',event=>{
 if(!event.target.closest('#modalForm'))return;
 if(event.target.name==='constructionPlanId'){
  syncConstructionLogSelectors();
 }else if(['customerId','departmentId','projectName','workType','customerCategory'].includes(event.target.name)||event.target.id==='workLogProjectChoice')queueMicrotask(()=>syncConstructionLogSelectors());
});
document.addEventListener('input',event=>{if(event.target.name==='projectName'&&event.target.closest('#modalForm'))queueMicrotask(()=>syncConstructionLogSelectors());});
function constructionAssignmentAction(row,{readOnly=false,people=''}={}){
 return `<details class="construction-plan-card construction-plan-fold construction-assignment-fold" data-construction-assignment="${esc(row.construction_plan_id)}"><summary><span>${esc(row.project)}<small>${esc(row.instructions)} · ${esc(row.construction_date)}</small>${people}</span><small>完成 ${Number(row.completion_percent||0)}%</small></summary><div class="construction-plan-body"><p>${esc(row.project_code)}｜${esc(row.customer)}</p>${constructionProgress(row)}<div class="construction-plan-actions">${readOnly?'':`<button class="primary" type="button" data-construction-log="${esc(row.construction_plan_id)}">填寫工作日誌</button>`}<button class="outline" type="button" data-construction-project="${esc(row.project_id)}">查看施工規劃</button></div></div></details>`;
}
document.addEventListener("click",async event=>{
 const target=event.target.closest("[data-construction-project],[data-new-construction-plan],[data-new-construction-plan-for],[data-quick-construction-plan],[data-construction-edit-project],[data-edit-construction-plan],[data-delete-construction-plan],[data-construction-log],[data-construction-open-log],[data-construction-delete-log]");
 if(!target)return;
 if(document.querySelector("#simpleModal").dataset.type==="constructionDrawingModal"&&document.querySelector("#modalForm").classList.contains("busy")){event.preventDefault();showToast("工程圖仍在處理中，請等待完成。");return;}
 event.preventDefault();if(target.disabled)return;target.disabled=true;
 try{
  if(target.hasAttribute("data-construction-project"))await openConstructionPlans(target.dataset.constructionProject);
  if(target.hasAttribute("data-new-construction-plan"))openModal("constructionPlanEditModal");
  // 施工規劃列表的建立入口：直接開新增表單（「返回規劃」回到該工作內容的施工規劃）、快速建立，或先修改工作內容分類。
  if(target.hasAttribute("data-new-construction-plan-for")){await openConstructionPlans(target.dataset.newConstructionPlanFor);openModal("constructionPlanEditModal");}
  if(target.hasAttribute("data-quick-construction-plan"))await quickCreateConstructionPlan(target.dataset.quickConstructionPlan);
  if(target.hasAttribute("data-construction-edit-project"))await openProjectModal(target.dataset.constructionEditProject);
  if(target.hasAttribute("data-edit-construction-plan")){const plan=await listedConstructionPlan(target.dataset.editConstructionPlan);if(!plan.can_manage)throw new Error("沒有管理施工規劃的權限。");constructionViewProjectId=plan.project_id;openModal("constructionPlanEditModal",plan.id);}
  if(target.hasAttribute("data-delete-construction-plan")&&confirm("刪除此施工規劃？已有工作日誌時會保留並拒絕刪除，可改為取消。")){
   const plan=await listedConstructionPlan(target.dataset.deleteConstructionPlan);await apiRequest({operation:"delete_construction_plan",payload:{id:plan.id,row_version:plan.row_version}});await refreshConstructionProgressViews();await openConstructionPlans(plan.project_id);showToast("施工規劃已刪除");
  }
  if(target.hasAttribute("data-construction-log")){
   const planId=target.dataset.constructionLog;await loadScope("worklogs",{force:true,silent:true});
   // Re-read authorized plan context after generic work-log/reference loading.
   mergeConstructionContext(await apiRequest({method:"GET",scope:"construction_plans"}));
   const plan=constructionPlanById(planId);if(!plan?.can_create_log)throw new Error("施工指派或權限已變更，請重新查看規劃。");
   closeModal(true);await openWorkLogModal("",planId,target.dataset.constructionItem||"");
  }
  if(target.hasAttribute("data-construction-open-log"))await openWorkLogModal(target.dataset.constructionOpenLog);
  if(target.hasAttribute("data-construction-delete-log")&&confirm("封存此工作日誌？原施工規劃與歷史紀錄會保留。")){
   const log=byId(state.siteData.logs,target.dataset.constructionDeleteLog);await mutate("delete_standalone_work_log",{id:log.id,row_version:log.row_version,reason:"施工人員封存"},"",{reloadScope:"worklogs"});await refreshConstructionProgressViews();await openConstructionPlans(log.projectId);showToast("工作日誌已封存");
  }
 }catch(error){showToast(error.message,"操作未完成");}finally{target.disabled=false;}
});

async function applyConstructionReportLink(page){
 const params=new URLSearchParams(location.search);
 if(page==='projects'&&params.has('construction_view'))return applyConstructionViewLink(params);
 const key=page==='projects'?'construction_project_id':page==='worklogs'?'work_log_id':'';
 const id=key&&params.get(key);if(!id)return;
 const target=new URL(location.href);target.searchParams.delete(key);history.replaceState(null,'',target.pathname+target.search);
 if(!/^[0-9a-f-]{36}$/i.test(id))return;
 try{if(page==='projects')await openConstructionPlans(id);else await openWorkLogModal(id);}
 catch(error){showToast(error.message,'無法開啟原始資料');}
}
