// 設備施工進度批次更新：以設備為列，列出本案所有可填報主項目的子項目（同編號視為同一台設備），
// 可搜尋、全選、依主項目／子項目批次設定進度，也可逐格修改。
// 儲存時存為設備進度紀錄（save_construction_equipment_progress，同一交易），不建立工作日誌、不計入施工人數；
// 設備進度以施工日期最新的一筆（施工日誌或設備進度紀錄）為準，紀錄在工程圖的「設備進度紀錄」分頁查看。
// 入口：儲存工作日誌後的詢問、工程圖的設備註解與「更新本圖設備進度」。Excel 匯入設備施工進度表另由 import_construction_matrix 存為紀錄（來源 excel）。
const PROGRESS_BATCH_STATES={working:'施工中',done:'已完成',pending:'未開始',na:'不適用'};
const progressCellKey=(planId,itemId,code)=>planId+'|'+itemId+'|'+code;

// 可填報設備進度的主項目：需同時有填報日誌與完成子項目權限，且有設備與子項目。
function progressBatchPlans(plans){
  return (plans||[]).filter(p=>p.can_create_log&&p.can_complete_items&&p.drawing_points?.length&&p.items?.length);
}
// 設備列：codes（Set）有值時只列出這些設備。子項目已指派設備時只列指派的設備；已有進度紀錄的格子一定列出。
function equipmentProgressRows(plans,codes=null){
  const rows=new Map();
  for(const plan of progressBatchPlans(plans)){
    const state=new Map((plan.equipment_state||[]).map(e=>[progressCellKey(plan.id,e.item,e.code),e.status]));
    for(const point of plan.drawing_points){
      if(codes&&!codes.has(point.code))continue;
      const cells=plan.items.filter(item=>itemAppliesTo(item,point.code,plan)||state.has(progressCellKey(plan.id,item.id,point.code)))
        .map(item=>({key:progressCellKey(plan.id,item.id,point.code),plan:plan.id,planTitle:plan.content,item:item.id,itemTitle:item.title,code:point.code,before:state.get(progressCellKey(plan.id,item.id,point.code))||null}));
      if(!cells.length)continue;
      const row=rows.get(point.code)||{code:point.code,point,cells:[]};
      row.cells.push(...cells);rows.set(point.code,row);
    }
  }
  return [...rows.values()];
}
// 目前顯示的格子：主項目篩選時只顯示該主項目的子項目；子項目篩選時只顯示該子項目。
// 沒有顯示格子的設備（不屬於篩選的主項目／子項目）不列出。
function progressVisibleCells(row,planFilter,itemFilter=''){
  return row.cells.filter(cell=>(!planFilter||cell.plan===planFilter)&&(!itemFilter||cell.item===itemFilter));
}
// 各主項目、子項目所屬的設備數（供篩選選單顯示）。
function progressFilterCounts(rows){
  const plans=new Map(),items=new Map();
  for(const row of rows){
    for(const plan of new Set(row.cells.map(cell=>cell.plan)))plans.set(plan,(plans.get(plan)||0)+1);
    for(const item of new Set(row.cells.map(cell=>cell.item)))items.set(item,(items.get(item)||0)+1);
  }
  return {plans,items};
}
// 「套用到」選單：只列出這些設備所屬的子項目（依主項目分組），並顯示各子項目所屬的設備數；沒有子項目的主項目不列出。
function progressTargetGroups(plans,rows,planFilter=''){
  const counts=new Map();
  for(const row of rows)for(const item of new Set(progressVisibleCells(row,planFilter).map(cell=>cell.item)))counts.set(item,(counts.get(item)||0)+1);
  return plans.map(plan=>({plan,items:plan.items.filter(item=>counts.has(item.id)).map(item=>({item,count:counts.get(item.id)}))})).filter(group=>group.items.length);
}
// 批次套用：target 為 all、plan:<id> 或 item:<id>；只作用於勾選設備目前顯示的格子。回傳設定的格數。
function applyProgressBatch(rows,draft,codes,{target='all',status,planFilter='',itemFilter=''}){
  let count=0;
  for(const row of rows){
    if(!codes.has(row.code))continue;
    for(const cell of progressVisibleCells(row,planFilter,itemFilter)){
      if(target!=='all'&&target!=='plan:'+cell.plan&&target!=='item:'+cell.item)continue;
      draft.set(cell.key,status);count++;
    }
  }
  return count;
}
// 送出內容：只包含與目前進度不同的格子，依主項目分組；before 用於伺服器核對是否已被他人更新。
function equipmentProgressChanges(rows,draft){
  const plans=new Map();
  for(const row of rows)for(const cell of row.cells){
    const status=draft.get(cell.key);
    if(!status||status===cell.before)continue;
    if(!plans.has(cell.plan))plans.set(cell.plan,[]);
    plans.get(cell.plan).push({code:cell.code,item:cell.item,status,...(cell.before?{before:cell.before}:{})});
  }
  return [...plans].map(([plan_id,changes])=>({plan_id,changes}));
}
function progressRowMatches(row,keyword){
  if(!keyword)return true;
  const p=row.point;return [row.code,p.name,p.type,p.location,p.building,p.floor].some(v=>String(v||'').toLowerCase().includes(keyword));
}
function taipeiToday(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}

// options：projectId（必填）、source（'work_log'|'drawing'）、sourceLog（{id,log_date,title}）、codes（陣列，限定設備）、
// title（副標題）、onSaved(result)、onClose()。
async function openEquipmentProgressBatch(options){
  const {projectId,source,sourceLog=null,codes=null,onSaved=null,onClose=null}=options;
  const data=options.data||await apiRequest({method:'GET',scope:'construction_plans',projectId});
  const plans=progressBatchPlans(data.construction_plans||[]);
  const rows=equipmentProgressRows(plans,codes?new Set(codes):null);
  if(!rows.length){showToast(plans.length?'這些設備沒有可填報進度的施工子項目。':'沒有可填報設備進度的施工主項目（需要填報日誌與完成子項目權限）。');onClose?.();return false;}
  // 篩選選單只列出有設備的主項目與子項目，並顯示所屬設備數。
  const counts=progressFilterCounts(rows),filterPlans=plans.filter(p=>counts.plans.has(p.id));
  const itemPlan=new Map(filterPlans.flatMap(p=>p.items.map(i=>[i.id,p.id])));
  const draft=new Map(),selected=new Set(codes&&codes.length===1?codes:[]);
  let saving=false,saved=false;
  const dialog=document.createElement('dialog');
  dialog.className='matrix-import-dialog roster-v2 progress-batch';
  dialog.setAttribute('aria-label','設備施工進度批次更新');
  const dateField=source==='work_log'
    ?`<label>施工日期<input type="date" value="${esc(sourceLog?.log_date||'')}" disabled data-progress-date></label>`
    :`<label>施工日期<input type="date" value="${taipeiToday()}" max="${taipeiToday()}" required data-progress-date></label>`;
  const subtitle=source==='work_log'
    ?`${esc(sourceLog?.log_date||'')} 工作日誌${sourceLog?.title?`「${esc(sourceLog.title)}」`:''}：勾選今天施作的設備，一次設定各主項目子項目的進度。`
    :'勾選設備，一次設定各主項目子項目的進度。';
  dialog.innerHTML=`<header class="roster-head"><div><h2>設備施工進度批次更新</h2><p>${subtitle}</p></div><button type="button" class="roster-close" data-progress-close aria-label="關閉">×</button></header>
    <div class="roster-scroll">
      <div class="roster-top progress-top">${dateField}
        <label>施工主項目<select data-progress-plan><option value="">全部主項目（${filterPlans.length}）</option>${filterPlans.map(p=>`<option value="${esc(p.id)}">${esc(p.content)}（${counts.plans.get(p.id)} 台）</option>`).join('')}</select></label>
        <label>子項目<select data-progress-item></select></label>
        <label>搜尋設備<input type="search" data-progress-search placeholder="編號、名稱、類型、區域、建築物"></label>
        <label>顯示<select data-progress-show><option value="">全部設備</option><option value="open">尚未全部完成</option><option value="changed">本次已修改</option></select></label></div>
      <div class="roster-selection progress-bulk">
        <label class="construction-item-check"><input type="checkbox" data-progress-all><span data-progress-all-label></span></label>
        <label>套用到<select data-progress-target></select></label>
        <label>進度<select data-progress-status>${Object.entries(PROGRESS_BATCH_STATES).map(([k,v])=>`<option value="${k}" ${k==='done'?'selected':''}>${v}</option>`).join('')}</select></label>
        <button type="button" class="primary" data-progress-apply>套用到已勾選設備</button>
      </div>
      <p class="form-sync-hint">儲存後只更新設備進度，記錄在工程圖的「設備進度紀錄」分頁（填報人為目前登入人員），不會新增工作日誌，也不計入施工人數。設備進度以施工日期最新的一筆為準。</p>
      <div class="roster-table-scroll"><table class="progress-table"><thead><tr><th scope="col"><span class="visually-hidden">勾選</span></th><th scope="col">設備</th><th scope="col">子項目進度</th></tr></thead><tbody data-progress-body></tbody></table></div>
    </div>
    <div class="progress-footer"><output data-progress-summary aria-live="polite"></output><button type="button" class="outline" data-progress-close>${source==='work_log'?'略過':'取消'}</button><button type="button" class="primary" data-progress-save>儲存設備進度</button></div>`;
  document.body.append(dialog);
  const $=selector=>dialog.querySelector(selector);
  const planFilter=()=>$('[data-progress-plan]').value;
  const itemFilter=()=>$('[data-progress-item]').value;
  const current=cell=>draft.get(cell.key)??cell.before;
  const listed=()=>{
    const keyword=$('[data-progress-search]').value.trim().toLowerCase(),show=$('[data-progress-show]').value,plan=planFilter(),item=itemFilter();
    return rows.filter(row=>{const cells=progressVisibleCells(row,plan,item);if(!cells.length||!progressRowMatches(row,keyword))return false;
      if(show==='open')return cells.some(cell=>!['done','na'].includes(current(cell)));
      if(show==='changed')return cells.some(cell=>draft.has(cell.key)&&draft.get(cell.key)!==cell.before);
      return true;});
  };
  // 子項目選單：選定主項目時只列該主項目的子項目，否則依主項目分組列出全部子項目。
  const renderItems=()=>{
    const plan=planFilter(),select=$('[data-progress-item]'),previous=select.value;
    const options=p=>p.items.filter(i=>counts.items.has(i.id)).map(i=>`<option value="${esc(i.id)}">${esc(i.title)}（${counts.items.get(i.id)} 台）</option>`).join('');
    select.innerHTML=`<option value="">全部子項目</option>${plan?options(filterPlans.find(p=>p.id===plan)||{items:[]})
      :filterPlans.map(p=>`<optgroup label="${esc(p.content)}">${options(p)}</optgroup>`).join('')}`;
    if([...select.options].some(o=>o.value===previous))select.value=previous;
  };
  // 套用到：只列出設備所屬的子項目；有勾選設備時依勾選的設備，否則依目前列出的設備。
  const renderTargets=()=>{
    const plan=planFilter(),item=itemFilter(),target=$('[data-progress-target]'),previous=target.value;
    if(item){target.innerHTML='<option value="all">勾選設備的此子項目</option>';return;}
    const basis=selected.size?rows.filter(row=>selected.has(row.code)):listed();
    const groups=progressTargetGroups(plans,basis,plan).map(({plan:p,items})=>`<optgroup label="${esc(p.content)}"><option value="plan:${esc(p.id)}">「${esc(p.content)}」全部子項目</option>${items.map(({item:i,count})=>`<option value="item:${esc(i.id)}">${esc(i.title)}（${count} 台）</option>`).join('')}</optgroup>`).join('');
    target.innerHTML=`<option value="all">勾選設備${plan?'在此主項目':''}的全部子項目</option>${groups}`;
    if([...target.options].some(o=>o.value===previous))target.value=previous;
  };
  const renderSummary=()=>{
    const changes=equipmentProgressChanges(rows,draft),cells=changes.reduce((sum,p)=>sum+p.changes.length,0);
    $('[data-progress-summary]').textContent=cells?`將更新 ${cells} 格設備進度（${changes.length} 個主項目，不新增工作日誌）。`:'尚未修改任何設備進度。';
    $('[data-progress-save]').disabled=!cells||saving;
  };
  const renderSelection=()=>{
    const list=listed(),checked=list.filter(row=>selected.has(row.code)).length,box=$('[data-progress-all]');
    box.checked=!!list.length&&checked===list.length;box.indeterminate=checked>0&&checked<list.length;
    $('[data-progress-all-label]').textContent=`全選列出的設備（已勾選 ${selected.size} 台，列出 ${list.length} 台）`;
    $('[data-progress-apply]').disabled=!selected.size;
    renderTargets();
  };
  const render=()=>{
    const plan=planFilter(),item=itemFilter(),list=listed();
    $('[data-progress-body]').innerHTML=list.map(row=>{
      const p=row.point,info=[p.name,p.type,p.location,p.building].filter(Boolean).join(' · ');
      const cells=progressVisibleCells(row,plan,item).map(cell=>{
        const value=current(cell),changed=draft.has(cell.key)&&draft.get(cell.key)!==cell.before;
        return `<label class="progress-cell${changed?' is-changed':''}" data-state="${esc(value||'none')}"><span>${plans.length>1&&!plan?`<small>${esc(cell.planTitle)}</small>`:''}${esc(cell.itemTitle)}</span>
          <select data-progress-cell="${esc(cell.key)}" aria-label="${esc(row.code+' '+cell.planTitle+' '+cell.itemTitle)} 進度">${value?'':'<option value="" selected>未填報</option>'}${Object.entries(PROGRESS_BATCH_STATES).map(([k,v])=>`<option value="${k}" ${k===value?'selected':''}>${v}</option>`).join('')}</select></label>`;
      }).join('');
      return `<tr class="${selected.has(row.code)?'is-selected':''}"><td><input type="checkbox" data-progress-row value="${esc(row.code)}" ${selected.has(row.code)?'checked':''} aria-label="勾選 ${esc(row.code)}"></td><td><strong>${esc(row.code)}</strong>${info?`<small>${esc(info)}</small>`:''}</td><td><div class="progress-cells">${cells}</div></td></tr>`;
    }).join('')||'<tr><td colspan="3">沒有符合條件的設備。</td></tr>';
    renderSelection();renderSummary();
  };
  const close=()=>{
    if(saving)return;
    if(equipmentProgressChanges(rows,draft).length&&!confirm('尚未儲存的設備進度會被捨棄，確定關閉？'))return;
    dialog.close();
  };
  // 儲存成功時，等進度重新讀取與 onSaved 完成後才呼叫 onClose（例如繼續詢問取貨）。
  dialog.addEventListener('close',()=>{dialog.remove();if(!saved)onClose?.();});
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('input',event=>{if(event.target.matches('[data-progress-search]'))render();});
  dialog.addEventListener('change',event=>{
    const t=event.target;
    // 切換主項目時子項目篩選回到「全部子項目」（子項目只屬於一個主項目）。
    // 「套用到」選單隨篩選與勾選重新產生（renderSelection）。
    if(t.matches('[data-progress-plan]')){$('[data-progress-item]').value='';renderItems();render();}
    else if(t.matches('[data-progress-item]')){
      // 未選主項目時直接選子項目：主項目跟著切換到該子項目所屬的主項目。
      if(t.value&&!planFilter()){const value=t.value;$('[data-progress-plan]').value=itemPlan.get(value)||'';renderItems();t.value=value;}
      render();
    }
    else if(t.matches('[data-progress-show]'))render();
    else if(t.matches('[data-progress-all]')){for(const row of listed()){if(t.checked)selected.add(row.code);else selected.delete(row.code);}render();}
    else if(t.matches('[data-progress-row]')){if(t.checked)selected.add(t.value);else selected.delete(t.value);t.closest('tr').classList.toggle('is-selected',t.checked);renderSelection();}
    else if(t.matches('[data-progress-cell]')){
      const cell=rows.flatMap(row=>row.cells).find(c=>c.key===t.dataset.progressCell);
      if(!cell)return;
      if(!t.value||t.value===cell.before)draft.delete(cell.key);else draft.set(cell.key,t.value);
      const label=t.closest('.progress-cell');label.classList.toggle('is-changed',draft.has(cell.key));label.dataset.state=t.value||'none';
      renderSummary();
    }
  });
  dialog.addEventListener('click',async event=>{
    if(event.target.closest('[data-progress-close]')){close();return;}
    if(event.target.closest('[data-progress-apply]')){
      const target=$('[data-progress-target]').value,status=$('[data-progress-status]').value;
      const count=applyProgressBatch(rows,draft,selected,{target,status,planFilter:planFilter(),itemFilter:itemFilter()});
      for(const row of rows)for(const cell of row.cells)if(draft.get(cell.key)===cell.before)draft.delete(cell.key);
      render();showToast(count?`已將 ${selected.size} 台設備的 ${count} 格設為「${PROGRESS_BATCH_STATES[status]}」，按「儲存設備進度」後生效。`:'勾選的設備沒有符合「套用到」的子項目。');
      return;
    }
    if(!event.target.closest('[data-progress-save]'))return;
    const plansPayload=equipmentProgressChanges(rows,draft);
    if(!plansPayload.length||saving)return;
    const logDate=$('[data-progress-date]').value;
    if(source==='drawing'&&!logDate){showToast('請選擇施工日期。');return;}
    saving=true;renderSummary();$('[data-progress-summary]').textContent='正在儲存設備進度…';
    try{
      const response=await apiRequest({operation:'save_construction_equipment_progress',payload:{project_id:projectId,request_id:crypto.randomUUID(),source,
        ...(source==='work_log'?{source_log_id:sourceLog.id}:{log_date:logDate}),plans:plansPayload}});
      const result=response.result||response;
      saving=false;saved=true;draft.clear();dialog.close();
      showToast(`已更新 ${result.cell_count} 格設備進度（${result.record_date||result.log_date}），可在工程圖「設備進度紀錄」分頁查看。`);
      try{
        await refreshConstructionProgressViews();
        await onSaved?.(result);
      }catch(error){showToast(`設備進度已儲存，但畫面更新失敗：${error.message}`,'請重新整理');}
      onClose?.();
    }catch(error){saving=false;renderSummary();$('[data-progress-summary]').textContent=error.message;showToast(error.message,'設備進度未儲存');}
  });
  renderItems();render();dialog.showModal();
  return true;
}

// 儲存工作日誌後詢問：工程案場有可填報設備進度的主項目時才詢問。回傳是否已開啟視窗（關閉後呼叫 onClose）。
async function offerEquipmentProgressAfterLog(logId,onClose=null){
  const log=(state.siteData?.logs||[]).find(row=>row.id===logId),projectId=log?.project_id||log?.projectId;
  if(!log||!projectId||(log.work_type!=='工程施工'&&!log.construction_plan_id))return false;
  const project=(state.projects||[]).find(row=>row.id===projectId);
  if(project&&!constructionEligible(project))return false;
  let data;
  try{data=await apiRequest({method:'GET',scope:'construction_plans',projectId});}catch{return false;}
  if(!progressBatchPlans(data.construction_plans||[]).length)return false;
  if(!confirm('是否勾選已完成的設備？\n可一次設定本案各施工主項目、子項目的設備進度。'))return false;
  return openEquipmentProgressBatch({projectId,data,source:'work_log',sourceLog:{id:log.id,log_date:log.log_date,title:log.title||''},onClose});
}

// 工程圖「設備進度紀錄」分頁：設備進度紀錄（工程圖、工作日誌後填報，同一次儲存為一筆）與施工日誌填報的設備進度（每篇日誌一筆），由新到舊。
const PROGRESS_HISTORY_SOURCES={drawing:'工程圖',work_log:'工作日誌後填報',excel:'Excel 匯入',log:'施工日誌'};
// 篩選：來源、主項目與關鍵字（設備編號、主項目、子項目）；只保留符合的格子，沒有格子的紀錄不列出。
function progressHistoryRows(entries,{keyword='',source='',plan=''}={}){
  const word=String(keyword||'').trim().toLowerCase();
  return (entries||[]).filter(entry=>!source||entry.source===source)
    .map(entry=>({...entry,changes:(entry.changes||[]).filter(change=>(!plan||change.plan_id===plan)
      &&(!word||[change.code,change.plan,change.item].some(value=>String(value||'').toLowerCase().includes(word))))}))
    .filter(entry=>entry.changes.length);
}
function progressHistoryTime(value){
  const time=new Date(value);
  return Number.isNaN(time.getTime())?'':new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(time);
}
function progressHistoryEntryHtml(entry){
  const label=value=>PROGRESS_BATCH_STATES[value]||'未填報';
  const link=entry.kind==='log'?entry.log:entry.source_log;
  const origin=entry.source==='work_log'&&link?`<small>來源：${esc(link.date||'')} 工作日誌${link.title?`「${esc(link.title)}」`:''}</small>`:'';
  const open=link?.can_open?`<button type="button" class="outline" data-construction-open-log="${esc(link.id)}">開啟日誌</button>`:'';
  const shown=entry.changes.length,total=Number(entry.cell_count)||shown;
  const rows=entry.changes.map(change=>`<tr><th scope="row">${esc(change.code)}</th><td>${esc(change.plan||'')}<small>${esc(change.item||'（子項目已刪除）')}</small></td>`+
    `<td>${entry.kind==='record'?`<span class="progress-history-before">${esc(label(change.before))} → </span>`:''}<b class="progress-history-state" data-state="${esc(change.status)}">${esc(label(change.status))}</b></td></tr>`).join('');
  return `<article class="progress-history-entry" data-history-kind="${esc(entry.kind)}"><header><div><strong>${esc(entry.date)}</strong>`+
    `<span class="progress-history-source" data-source="${esc(entry.source)}">${esc(PROGRESS_HISTORY_SOURCES[entry.source]||entry.source)}</span>`+
    `${entry.actor?`<span>${esc(entry.actor)}</span>`:''}<small>${esc(progressHistoryTime(entry.created_at))} 填報・${shown===total?`${total} 格`:`符合 ${shown}／${total} 格`}</small>${origin}</div>${open}</header>`+
    `<div class="progress-history-scroll"><table class="progress-history-table"><thead><tr><th scope="col">設備</th><th scope="col">主項目／子項目</th><th scope="col">進度</th></tr></thead><tbody>${rows}</tbody></table></div></article>`;
}
