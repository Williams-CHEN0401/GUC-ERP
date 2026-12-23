/* 員工回報：員工把材料不足、工作回覆、現場或設備問題回報給管理者，管理者回覆、改狀態或轉成工作指派。
   權限沿用角色權限的「員工回報」模組（查看＝自己的回報、新增＝送出與補充、修改＝處理全部）；SQL 端再次檢查。回報不會改動庫存。 */
(()=>{
 const pageEl=document.getElementById('staffreports');if(!pageEl)return;
 const $=id=>document.getElementById(id),field=(form,name)=>form.elements.namedItem(name);
 const newDialog=$('staffReportDialog'),newForm=$('staffReportForm'),detailDialog=$('staffReportDetailDialog'),detailForm=$('staffReportDetailForm');
 const dialogs=[newDialog,detailDialog],PAGE_SIZE=15,OPEN=['submitted','read','in_progress'];
 const CATEGORY={material_shortage:'材料不足／需補貨',assignment_reply:'工作回覆',site_issue:'現場問題',equipment_issue:'設備問題',other:'其他'};
 const STATUS_TO={read:'已讀',in_progress:'處理中',resolved:'已完成',rejected:'退回'};
 let data=null,loading=false,loadError='',saving=false,view='',page=1,generation=0,detailId='',editor=null,conversion=null,dashboardSummary=null,summaryKey='';
 const HOME_LIMIT=6;
 const me=()=>state.currentUser?.id||'';
 const can=key=>data?.permissions?.[key]===true;
 const report=id=>data?.reports.find(r=>r.id===id)||null;
 const isOpen=r=>OPEN.includes(r.status);
 const own=r=>r.reporter_user_id===me();
 // 未讀：處理人員看他人的新回報或新補充；回報人看管理者的新回覆。
 const unread=r=>own(r)?r.reporter_unread===true:can('manage')&&r.manager_unread===true;
 const statusText=r=>r.status==='submitted'?(can('manage')&&!own(r)?'未讀':'已送出'):STATUS_TO[r.status]||r.status;
 const statusPill=r=>`<span class="staff-report-status staff-report-status-${esc(r.status)}">${esc(statusText(r))}</span>`;
 const urgentPill=r=>r.priority==='urgent'?'<span class="staff-report-urgent">緊急</span>':'';
 const itemsText=r=>(r.items||[]).map(i=>`${i.item_label} × ${Number(i.quantity_needed)}${i.unit?' '+i.unit:''}`).join('、');
 const assignmentText=a=>!a?'':a.private?'私人資料（沒有查看權限）':[a.project_code&&a.project_code!=='—'?a.project_code:'',a.project_name||'',a.customer_name?`（${a.customer_name}）`:''].filter(Boolean).join(' ')||'工作指派';
 const lastMessage=r=>(r.messages||[])[r.messages.length-1]||null;
 const setMessage=(text,error=false)=>{const el=pageEl.querySelector('[data-staff-report-message]');el.textContent=text;el.classList.toggle('staff-report-error',error);};

 async function load({silent=false}={}){
  if(loading||!accessToken||!canModule('staff_reports'))return;
  if(PREVIEW_MODE){setMessage('預覽模式不會連線正式資料庫，員工回報請在測試站或正式站操作。',true);return;}
  const version=++generation;loading=true;if(!silent&&!data)render();
  try{const next=await apiRequest({method:'GET',scope:'staff_reports'});if(version!==generation)return;data=next;loadError='';if(!view||!can('manage'))view=can('manage')?view||'todo':'mine';render();if(!silent)setMessage('');}
  catch(e){if(version===generation){loadError=e.message;setMessage(e.message,true);if(!data)render();}}
  finally{if(version===generation)loading=false;}
 }
 // 寫入後一律重新讀取，捨棄寫入前送出的背景讀取結果。
 async function reload(){generation++;loading=false;await load({silent:true});}
 function replaceReport(row){if(!data||!row?.id)return;const index=data.reports.findIndex(r=>r.id===row.id);if(index>=0)data.reports[index]=row;else data.reports.unshift(row);}

 // 清單
 // 待處理排序：未讀、緊急在前，再依回報時間由新到舊（清單「待處理」與首頁共用）。
 const todoOrder=(a,b)=>Number(unread(b))-Number(unread(a))||Number(b.priority==='urgent')-Number(a.priority==='urgent')||String(b.created_at).localeCompare(String(a.created_at));
 function visibleRows(){
  const q=$('staffReportSearch').value,status=$('staffReportStatus').value,category=$('staffReportCategory').value;
  return data.reports.filter(r=>(view==='mine'?own(r):view==='todo'?isOpen(r)||unread(r):true)
   &&(!status||(status==='unread'?unread(r):status==='open'?isOpen(r):r.status===status))&&(!category||r.category===category)
   &&matches([r.report_no,r.reporter_name,CATEGORY[r.category],statusText(r),r.content,itemsText(r),assignmentText(r.assignment),...(r.messages||[]).map(m=>m.body)],q))
   .sort((a,b)=>view==='todo'?todoOrder(a,b):String(b.created_at).localeCompare(String(a.created_at)));
 }
 function render(){
  const manage=can('manage'),tabs=pageEl.querySelector('[data-staff-report-views]');
  pageEl.querySelector('[data-staff-report-new]').hidden=!can('create');
  tabs.hidden=!manage;
  tabs.querySelectorAll('[data-staff-report-view]').forEach(b=>{const active=b.dataset.staffReportView===view;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
  pageEl.querySelector('[data-staff-report-unread-option]').textContent=manage?'未讀（新回報或新補充）':'有新回覆';
  updateBadges();
  if(!data){$('staffReportTable').innerHTML=emptyRow(8,!canModule('staff_reports')?'沒有員工回報查看權限':loadError?'無法載入員工回報，請稍後重新整理。':'載入中…');$('staffReportPagination').innerHTML='';return;}
  const rows=visibleRows(),pages=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));page=Math.min(page,pages);
  $('staffReportTable').innerHTML=rows.slice((page-1)*PAGE_SIZE,page*PAGE_SIZE).map(r=>{
   const last=lastMessage(r),summary=r.category==='material_shortage'&&r.items?.length?itemsText(r):r.content;
   return `<tr tabindex="0" class="${unread(r)?'staff-report-unread':''}" data-staff-report-row="${esc(r.id)}"><td><span class="staff-report-dot" ${unread(r)?'':'hidden'} aria-label="未讀"></span>${esc(r.report_no)}</td><td>${esc(formatDateTime(r.created_at))}</td><td>${esc(CATEGORY[r.category]||r.category)} ${urgentPill(r)}</td><td>${esc(r.reporter_name)}</td><td class="staff-report-summary">${esc(String(summary||'').slice(0,120))}${r.assignment?`<small>${esc(assignmentText(r.assignment))}</small>`:''}</td><td>${statusPill(r)}</td><td>${last?`${esc(last.author_name)}<small>${esc(formatDateTime(last.created_at))}</small>`:'—'}</td><td class="actions"><button type="button" class="outline" data-staff-report-open="${esc(r.id)}">查看</button></td></tr>`;
  }).join('')||emptyRow(8,data.reports.length?'查無符合資料':view==='mine'||!manage?'您還沒有送出回報。':'目前沒有員工回報。');
  $('staffReportPagination').innerHTML=`<div class="pagination"><span>共 ${rows.length} 筆 · 第 ${page}／${pages} 頁</span><button type="button" data-staff-report-page="-1" ${page<=1?'disabled':''}>上一頁</button><button type="button" data-staff-report-page="1" ${page>=pages?'disabled':''}>下一頁</button></div>`;
  if(detailDialog.open&&detailId)renderDetail();
 }
 // 「工作管理 → 員工回報」分頁標籤與首頁提醒。
 function counts(){
  if(data)return {manage:can('manage'),create:can('create'),manager_unread:Number(data.counts?.manager_unread||0),open:Number(data.counts?.open||0),urgent_open:data.reports.filter(r=>r.priority==='urgent'&&isOpen(r)).length,mine_unread:Number(data.counts?.mine_unread||0)};
  return dashboardSummary;
 }
 const isManager=()=>canModule('staff_reports')&&(data?can('manage'):dashboardSummary?.manage===true);
 function updateBadges(){
  const c=counts(),n=c?(c.manage?c.manager_unread:0)+c.mine_unread:0;
  document.querySelectorAll('[data-staff-report-badge]').forEach(el=>{el.hidden=!n;el.textContent=n>99?'99+':String(n);});
  renderHome(c);
  const host=$('staffReportDashboard');if(!host)return;
  if(!c||!canModule('staff_reports')){host.hidden=true;host.innerHTML='';return;}
  // 管理者的未讀與未結案數改在首頁「員工回報」區塊顯示；這裡只留回報人的新回覆與送出入口。
  host.hidden=false;
  host.innerHTML=(c.mine_unread?`<button type="button" class="staff-report-chip has-unread" data-staff-report-goto="mine">我的回報有 <b>${Number(c.mine_unread)}</b> 筆新回覆</button>`:'')
   +(c.create?'<button type="button" class="outline" data-staff-report-new>＋ 回報事項</button>':'');
  if(!host.innerHTML)host.hidden=true;
 }
 // 管理者首頁：直接列出未結案（含未讀）的回報，點一下開啟查看與處理。
 function homeItem(r){
  const summary=r.category==='material_shortage'&&r.items?.length?itemsText(r):r.content,isUnread=unread(r);
  return `<button type="button" class="staff-report-home-item${isUnread?' is-unread':''}" data-staff-report-home-open="${esc(r.id)}"><span class="staff-report-home-top"><span class="staff-report-dot" ${isUnread?'':'hidden'} aria-label="未讀"></span><b>${esc(CATEGORY[r.category]||r.category)}</b>${urgentPill(r)}${statusPill(r)}</span>`
   +`<span class="staff-report-home-text">${esc(String(summary||'').slice(0,120))||'（未填內容）'}</span>`
   +`<span class="staff-report-home-meta">${esc(r.reporter_name)}・${esc(formatDateTime(r.created_at))}・${esc(r.report_no)}${r.assignment?`<br>${esc(assignmentText(r.assignment))}`:''}</span></button>`;
 }
 function renderHome(c){
  const panel=$('staffReportHomePanel');if(!panel)return;
  if(!c||!isManager()){panel.hidden=true;$('staffReportHomeList').replaceChildren();return;}
  panel.hidden=false;
  $('staffReportHomeSummary').innerHTML=`未讀 <b>${Number(c.manager_unread||0)}</b>・未結案 ${Number(c.open||0)}${c.urgent_open?`・<span class="staff-report-urgent">緊急 ${Number(c.urgent_open)}</span>`:''}`;
  const list=$('staffReportHomeList');
  if(!data){list.innerHTML=`<p class="dashboard-empty">${loadError?'無法載入員工回報，請稍後重新整理。':'載入中…'}</p>`;return;}
  const rows=data.reports.filter(r=>isOpen(r)||unread(r)).sort(todoOrder),more=rows.length-HOME_LIMIT;
  list.innerHTML=rows.length?rows.slice(0,HOME_LIMIT).map(homeItem).join('')+(more>0?`<button type="button" class="text-button staff-report-home-more" data-staff-report-goto="todo">還有 ${more} 筆待處理，查看全部 →</button>`:''):'<p class="dashboard-empty">目前沒有未結案的員工回報</p>';
 }
 globalThis.renderStaffReportDashboard=summary=>{
  dashboardSummary=summary&&typeof summary==='object'?summary:null;updateBadges();
  // 首頁資料帶來的數字變了（例如有新回報）才重新讀取清單，避免每次重繪都連線。
  const key=dashboardSummary?[dashboardSummary.manager_unread,dashboardSummary.open,dashboardSummary.urgent_open].join('|'):'';
  if(isManager()&&(!data||key!==summaryKey)){summaryKey=key;refresh();}
 };

 // 送出回報
 function assignmentLabel(a){return [a.assigned_date||'',assignmentText(a),String(a.instructions||'').replace(/\s+/g,' ').slice(0,40)].filter(Boolean).join('｜');}
 const UNCATEGORIZED='未分類',itemCategory=i=>i.category||UNCATEGORIZED;
 function itemCategoryChoices(){
  const names=[...new Set((data.inventory_items||[]).map(itemCategory))].sort((a,b)=>(a===UNCATEGORIZED)-(b===UNCATEGORIZED)||a.localeCompare(b,'zh-Hant'));
  return '<option value="">所有種類</option>'+names.map(name=>`<option value="${esc(name)}">${esc(name)}</option>`).join('');
 }
 function itemOptions(search,selected,category=''){
  const items=(data.inventory_items||[]).filter(i=>!category||itemCategory(i)===category),chosen=items.find(i=>i.id===selected),list=items.filter(i=>i.id===selected||matches([i.code,i.name,i.brand,i.model,i.category],search));
  const shown=list.slice(0,300);if(chosen&&!shown.includes(chosen))shown.unshift(chosen);
  const label=i=>`${i.name}｜${[i.brand,i.model].filter(Boolean).join(' ')}${i.unit?`（${i.unit}）`:''}`;
  return `<option value="">${list.length?`請選擇品項（${list.length>300?'前 300 項，請輸入關鍵字縮小範圍':'共 '+list.length+' 項'}）`:'沒有符合的品項'}</option>`+shown.map(i=>`<option value="${esc(i.id)}" ${i.id===selected?'selected':''}>${esc(label(i))}</option>`).join('');
 }
 function addItemLine(){
  const row=document.createElement('div');row.className='batch-row transaction-batch-row staff-report-line';
  row.innerHTML='<span class="batch-sequence" aria-label="序號"></span>'
   +`<label>貨品種類<select data-staff-report-item-category>${itemCategoryChoices()}</select></label>`
   +'<label>搜尋品項<input type="search" data-staff-report-item-search placeholder="品名、廠牌或型號" autocomplete="off"></label>'
   +`<label class="staff-report-line-item">品項<select data-staff-report-item required>${itemOptions('','')}</select></label>`
   +'<label>需要數量<input type="number" data-staff-report-item-quantity min="0.01" max="99999" step="0.01" inputmode="decimal" required></label>'
   +'<label>備註<input data-staff-report-item-note maxlength="200" placeholder="選填"></label>'
   +'<button type="button" class="row-remove" data-staff-report-item-remove aria-label="刪除此列">刪除</button>';
  newForm.querySelector('[data-staff-report-items]').append(row);return row;
 }
 function syncCategory(){
  const category=field(newForm,'category').value,material=category==='material_shortage',reply=category==='assignment_reply';
  const section=newForm.querySelector('[data-staff-report-items-section]');section.hidden=!material;
  section.querySelectorAll('input,select,button').forEach(el=>el.disabled=!material);
  if(material&&!newForm.querySelector('.staff-report-line'))addItemLine();
  newForm.querySelector('[data-staff-report-content-label]').textContent=material?'補充說明（選填）':'回報內容';
  field(newForm,'content').placeholder=material?'例如：哪個案場、何時需要':reply?'回覆工作狀況，例如：今天無法完成、需要再約時間':'說明發生什麼事、在哪裡、需要管理者協助什麼';
  newForm.querySelector('[data-staff-report-assignment-hint]').textContent=reply?'工作回覆請選擇要回覆的工作。':'選填；只列出指派給您的工作。';
 }
 async function openNew({assignmentId='',category=''}={}){
  if(!canModule('staff_reports','CREATE'))return showToast('目前帳號沒有送出員工回報的權限。','權限不足');
  if(!data){await load();if(!data)return;}
  if(!can('create'))return showToast('目前帳號沒有送出員工回報的權限。','權限不足');
  editor={id:uid()};newForm.reset();newForm.querySelector('[data-staff-report-form-message]').textContent='';
  newForm.querySelector('[data-staff-report-items]').replaceChildren();
  const assignments=data.my_assignments||[];
  field(newForm,'assignment').innerHTML='<option value="">不關聯工作指派</option>'+assignments.map(a=>`<option value="${esc(a.id)}">${esc(assignmentLabel(a))}</option>`).join('');
  if(assignmentId){
   if(assignments.some(a=>a.id===assignmentId)){field(newForm,'assignment').value=assignmentId;field(newForm,'category').value='assignment_reply';}
   else showToast('找不到這筆工作指派，請重新整理首頁後再回覆。','無法帶入工作');
  }else if(category)field(newForm,'category').value=category;
  syncCategory();newDialog.showModal();
  (assignmentId?field(newForm,'content'):field(newForm,'category')).focus();
 }
 function refreshItemLine(row){const select=row.querySelector('[data-staff-report-item]');select.innerHTML=itemOptions(row.querySelector('[data-staff-report-item-search]').value,select.value,row.querySelector('[data-staff-report-item-category]').value);}
 newForm.addEventListener('change',e=>{if(e.target.name==='category')syncCategory();if(e.target.matches('[data-staff-report-item-category]'))refreshItemLine(e.target.closest('.staff-report-line'));});
 newForm.addEventListener('input',e=>{if(e.target.matches('[data-staff-report-item-search]'))refreshItemLine(e.target.closest('.staff-report-line'));});
 // 使用者修改內容後，清除上一次的檢查訊息。
 for(const type of ['input','change'])newForm.addEventListener(type,()=>{const output=newForm.querySelector('[data-staff-report-form-message]');if(!saving&&output.textContent)output.textContent='';});
 detailForm.addEventListener('input',()=>{const output=detailForm.querySelector('[data-staff-report-reply-message]');if(!saving&&output.textContent)output.textContent='';});
 newForm.addEventListener('keydown',e=>{if(e.target.matches('[data-staff-report-item-search]')&&e.key==='Enter'&&!e.isComposing)e.preventDefault();});
 newForm.addEventListener('click',e=>{if(saving)return;
  if(e.target.closest('[data-staff-report-item-add]')){if(newForm.querySelectorAll('.staff-report-line').length>=30)return showToast('一次最多 30 項材料。');addItemLine().querySelector('input').focus();}
  if(e.target.closest('[data-staff-report-item-remove]')){if(newForm.querySelectorAll('.staff-report-line').length>1)e.target.closest('.staff-report-line').remove();}
 });
 function busy(form,on){saving=on;form.querySelector('fieldset')?.toggleAttribute('disabled',on);form.querySelectorAll('button').forEach(b=>{if(!b.hasAttribute('data-staff-report-close'))b.disabled=on;});}
 newForm.addEventListener('submit',async e=>{e.preventDefault();if(saving||!editor)return;const output=newForm.querySelector('[data-staff-report-form-message]');output.textContent='';
  try{
   const category=field(newForm,'category').value,content=field(newForm,'content').value.trim(),assignment=field(newForm,'assignment').value;
   const items=category==='material_shortage'?[...newForm.querySelectorAll('.staff-report-line')].map(row=>({inventory_item_id:row.querySelector('[data-staff-report-item]').value,quantity:Number(row.querySelector('[data-staff-report-item-quantity]').value),note:row.querySelector('[data-staff-report-item-note]').value.trim()})):[];
   if(category==='material_shortage'){
    if(!items.length||items.some(i=>!i.inventory_item_id))throw Error('請為每一列選擇品項，或刪除空白列。');
    if(items.some(i=>!Number.isFinite(i.quantity)||i.quantity<=0||i.quantity>99999||Math.round(i.quantity*100)!==i.quantity*100))throw Error('需要數量須為 0.01–99999（最多兩位小數）。');
    if(new Set(items.map(i=>i.inventory_item_id)).size!==items.length)throw Error('同一品項請合併成一列。');
   }else if(!content)throw Error('請填寫回報內容。');
   if(category==='assignment_reply'&&!assignment)throw Error('工作回覆請選擇要回覆的工作指派。');
   busy(newForm,true);output.textContent='送出中…';
   const result=(await apiRequest({operation:'create_staff_report',payload:{id:editor.id,category,priority:field(newForm,'urgent').checked?'urgent':'normal',content,work_assignment_id:assignment||null,items}}))?.result;
   busy(newForm,false);newDialog.close();editor=null;replaceReport(result);
   showToast(`已送出回報 ${result?.report_no||''}，管理者處理後會在「我的回報」顯示回覆。`,'回報已送出');
   await reload();
  }catch(err){busy(newForm,false);output.textContent=err.message;}
 });

 // 查看與處理
 function renderDetail(){
  const r=report(detailId);if(!r){detailDialog.close();return;}
  const manage=can('manage'),mine=own(r),canComment=manage||(mine&&can('create')&&isOpen(r)),stock=r.items?.some(i=>i.current_stock!==null&&i.current_stock!==undefined);
  $('staffReportDetailTitle').textContent=`${r.report_no}｜${CATEGORY[r.category]||r.category}`;
  detailDialog.querySelector('[data-staff-report-detail-sub]').innerHTML=`${statusPill(r)} ${urgentPill(r)}`;
  const a=r.assignment;
  detailForm.querySelector('[data-staff-report-detail]').innerHTML=`<dl class="staff-report-meta"><div><dt>回報人</dt><dd>${esc(r.reporter_name)}</dd></div><div><dt>回報時間</dt><dd>${esc(formatDateTime(r.created_at))}</dd></div><div><dt>處理人</dt><dd>${esc(r.handled_by_name||'尚未處理')}${r.handled_at?`<small>${esc(formatDateTime(r.handled_at))}</small>`:''}</dd></div>${a?`<div class="staff-report-wide"><dt>相關工作指派</dt><dd>${esc(assignmentText(a))}${a.instructions?`<small>${esc(a.instructions)}</small>`:''}</dd></div>`:''}${r.linked_assignees?.length?`<div class="staff-report-wide"><dt>已轉成工作指派</dt><dd>指派給：${esc(r.linked_assignees.join('、'))}</dd></div>`:''}</dl>`
   +(r.content?`<section class="staff-report-block"><h3>${r.category==='material_shortage'?'補充說明':'回報內容'}</h3><p class="staff-report-text">${esc(r.content)}</p></section>`:'')
   +(r.items?.length?`<section class="staff-report-block"><h3>不足的材料</h3><div class="table-card flat"><table class="staff-report-items"><thead><tr><th>品項</th><th>需要數量</th>${manage?'<th>回報時庫存</th>':''}${stock?'<th>目前庫存</th>':''}<th>備註</th></tr></thead><tbody>${r.items.map(i=>`<tr><td>${esc(i.item_label)}</td><td>${esc(Number(i.quantity_needed))} ${esc(i.unit||'')}</td>${manage?`<td>${i.stock_snapshot===null||i.stock_snapshot===undefined?'—':esc(Number(i.stock_snapshot))}</td>`:''}${stock?`<td>${i.current_stock===null||i.current_stock===undefined?'—':esc(Number(i.current_stock))}</td>`:''}<td>${esc(i.note||'—')}</td></tr>`).join('')}</tbody></table></div><p class="staff-report-note">回報只記錄需求，不會改動庫存；補貨請沿用進貨管理。</p></section>`:'')
   +`<section class="staff-report-block"><h3>往來紀錄</h3>${r.messages?.length?`<ol class="staff-report-thread">${r.messages.map(m=>`<li class="${m.author_user_id===r.reporter_user_id?'from-reporter':'from-manager'}"><div class="staff-report-thread-head"><b>${esc(m.author_name)}</b>${m.kind==='status'?`<span class="staff-report-status staff-report-status-${esc(m.status_to)}">${esc(STATUS_TO[m.status_to]||m.status_to)}</span>`:''}<time>${esc(formatDateTime(m.created_at))}</time></div>${m.body?`<p>${esc(m.body)}</p>`:''}</li>`).join('')}</ol>`:'<p class="staff-report-note">尚無留言。</p>'}</section>`;
  const reply=detailForm.querySelector('[data-staff-report-reply]');reply.hidden=!canComment&&!manage;
  detailForm.querySelector('[data-staff-report-reply-label]').textContent=manage&&!mine?'回覆或處理說明（退回時必填）':'補充說明';
  field(detailForm,'body').disabled=!canComment&&!manage;
  const closed=!isOpen(r),convert=manage&&!closed&&typeof canAssignmentManage==='function'&&canAssignmentManage('CREATE')&&typeof openWorkAssignmentModal==='function';
  const buttons=[canComment?'<button type="button" class="primary" data-staff-report-act="comment">送出留言</button>':'',
   manage&&r.status!=='in_progress'?`<button type="button" class="secondary" data-staff-report-act="in_progress">${closed?'重新處理':'改為處理中'}</button>`:'',
   manage&&!closed?'<button type="button" class="secondary" data-staff-report-act="resolved">已完成</button>':'',
   manage&&!closed?'<button type="button" class="secondary" data-staff-report-act="rejected">退回</button>':'',
   convert?'<button type="button" class="outline" data-staff-report-act="convert">轉成工作指派</button>':''].filter(Boolean);
  detailForm.querySelector('[data-staff-report-actions]').innerHTML=buttons.join('')||'<span class="staff-report-note">此回報已結案；如有新狀況，請另外送出回報。</span>';
 }
 async function openDetail(id){
  const r=report(id);if(!r)return;detailId=id;field(detailForm,'body').value='';detailForm.querySelector('[data-staff-report-reply-message]').textContent='';
  renderDetail();detailDialog.showModal();
  const manageUnread=can('manage')&&!own(r)&&(r.manager_unread||r.status==='submitted'),ownUnread=own(r)&&r.reporter_unread;
  if(!manageUnread&&!ownUnread)return;
  try{const result=(await apiRequest({operation:'read_staff_report',payload:{id}}))?.result;replaceReport(result);if(data?.counts){if(manageUnread&&r.manager_unread)data.counts.manager_unread=Math.max(0,data.counts.manager_unread-1);if(ownUnread)data.counts.mine_unread=Math.max(0,data.counts.mine_unread-1);}render();}
  catch(e){detailForm.querySelector('[data-staff-report-reply-message]').textContent=`尚未標記為已讀：${e.message}`;}
 }
 async function act(action){
  const r=report(detailId);if(!r||saving)return;const output=detailForm.querySelector('[data-staff-report-reply-message]'),body=field(detailForm,'body').value.trim();output.textContent='';
  if(action==='convert')return convert(r);
  if(action==='comment'&&!body){output.textContent='請先輸入留言內容。';return;}
  if(action==='rejected'&&!body){output.textContent='退回時請在上方填寫原因。';field(detailForm,'body').focus();return;}
  busy(detailForm,true);output.textContent='儲存中…';
  try{
   const result=action==='comment'
    ?(await apiRequest({operation:'comment_staff_report',payload:{id:r.id,body}}))?.result
    :(await apiRequest({operation:'set_staff_report_status',payload:{id:r.id,row_version:r.row_version,status:action,note:body}}))?.result;
   replaceReport(result);field(detailForm,'body').value='';output.textContent='';busy(detailForm,false);render();
   showToast(action==='comment'?'留言已送出。':`${r.report_no} 已改為「${STATUS_TO[action]}」。`);
   await reload();
  }catch(e){busy(detailForm,false);output.textContent=e.message;renderDetail();}
 }
 // 轉成工作指派：沿用既有「建立工作指派」表單與權限；建立後再把回報關聯到該次指派並改為處理中。
 async function convert(r){
  detailDialog.close();conversion={id:r.id,report_no:r.report_no,requestId:''};
  await openWorkAssignmentModal();
  const modal=document.querySelector('#simpleModal'),form=document.querySelector('#modalForm');
  if(modal?.dataset.type!=='workAssignmentModal'||!modal.classList.contains('open')){conversion=null;return;}
  conversion.requestId=form.dataset.requestId||'';
  const lines=[`【員工回報 ${r.report_no}｜${CATEGORY[r.category]||r.category}｜${r.reporter_name}】`,r.content,...(r.items||[]).map(i=>`・${i.item_label} × ${Number(i.quantity_needed)}${i.unit?' '+i.unit:''}${i.note?`（${i.note}）`:''}`)].filter(Boolean);
  if(form.elements.instructions)form.elements.instructions.value=lines.join('\n').slice(0,2000);
  const projectId=r.assignment?.project_id,select=form.elements.assignmentProjectId;
  if(projectId&&select&&[...select.options].some(o=>o.value===projectId)){select.value=projectId;select.dispatchEvent(new Event('change',{bubbles:true}));}
  showToast('已帶入回報內容，請選擇指派人員與日期後建立；建立後回報會自動改為處理中。','轉成工作指派');
 }
 new MutationObserver(async()=>{
  const modal=document.querySelector('#simpleModal');if(!conversion||modal.classList.contains('open'))return;
  const pending=conversion;conversion=null;if(!pending.requestId)return;
  try{const result=(await apiRequest({operation:'link_staff_report_assignment',payload:{id:pending.id,assignment_request_id:pending.requestId}}))?.result;
   if(result?.linked){replaceReport(result.report);showToast(`${pending.report_no} 已轉成工作指派，狀態改為處理中。`);await reload();}}
  catch(e){showToast(`工作指派已建立，但回報尚未關聯：${e.message}`,'請手動更新回報狀態');}
 }).observe(document.querySelector('#simpleModal'),{attributes:true,attributeFilter:['class']});

 // 事件
 for(const dialog of dialogs){dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});dialog.querySelectorAll('[data-staff-report-close]').forEach(b=>b.addEventListener('click',()=>{if(!saving)dialog.close();}));}
 detailDialog.addEventListener('close',()=>{detailId='';});
 detailForm.addEventListener('submit',e=>{e.preventDefault();});
 detailForm.addEventListener('click',e=>{const b=e.target.closest('[data-staff-report-act]');if(b)void act(b.dataset.staffReportAct);});
 pageEl.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||saving)return;
  if(b.dataset.staffReportView){view=b.dataset.staffReportView;page=1;render();return;}
  if(b.dataset.staffReportPage){page+=Number(b.dataset.staffReportPage);render();return;}
  if(b.dataset.staffReportOpen)void openDetail(b.dataset.staffReportOpen);
 });
 const rowTarget=e=>{const row=e.target.closest('[data-staff-report-row]');if(row&&!e.target.closest('button'))void openDetail(row.dataset.staffReportRow);};
 pageEl.addEventListener('dblclick',rowTarget);
 pageEl.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches('[data-staff-report-row]'))rowTarget(e);});
 pageEl.addEventListener('input',e=>{if(e.target.id==='staffReportSearch'){page=1;render();}});
 pageEl.addEventListener('change',e=>{if(e.target.matches('#staffReportStatus,#staffReportCategory')){page=1;render();}});
 // 首頁、工作指派卡片與其他頁面的入口。
 document.addEventListener('click',async e=>{
  const target=e.target.closest('[data-staff-report-new],[data-staff-report-goto],[data-staff-report-reply],[data-staff-report-home-open]');if(!target||saving)return;
  if(target.hasAttribute('data-staff-report-home-open'))return void openDetail(target.dataset.staffReportHomeOpen);
  if(target.hasAttribute('data-staff-report-reply'))return void openNew({assignmentId:target.dataset.staffReportReply});
  if(target.hasAttribute('data-staff-report-new'))return void openNew();
  view=target.dataset.staffReportGoto||'';page=1;
  if(view==='mine'){$('staffReportStatus').value='';}
  await switchPage('staffreports');
 });
 // 員工回報分頁，以及管理者在首頁時，每 30 秒與回到視窗時重新讀取。
 const visible=()=>document.visibilityState==='visible'&&(currentPage()==='staffreports'||currentPage()==='dashboard'&&isManager());
 const refresh=()=>{if(visible()&&!saving&&!dialogs.some(d=>d.open))void load({silent:true});};
 new MutationObserver(()=>{if(pageEl.classList.contains('active')){if(data&&!can('manage'))view='mine';render();refresh();}}).observe(pageEl,{attributes:true,attributeFilter:['class']});
 const dashboardEl=$('dashboard');if(dashboardEl)new MutationObserver(()=>{if(dashboardEl.classList.contains('active'))refresh();}).observe(dashboardEl,{attributes:true,attributeFilter:['class']});
 window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);setInterval(refresh,30000);
 window.addEventListener('guc:session-changed',()=>{generation++;loading=false;data=null;view='';dashboardSummary=null;summaryKey='';conversion=null;for(const d of dialogs)if(d.open)d.close();$('staffReportTable').replaceChildren();render();refresh();});
 // 首頁可能在本檔載入前就已顯示：補上已載入的提醒數。
 render();globalThis.renderStaffReportDashboard(state.dashboard?.staff_reports);globalThis.GucStaffReports={refresh,render,openNew};
})();
