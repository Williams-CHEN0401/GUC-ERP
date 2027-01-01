/* ---------- 工程圖、昇位圖、系統拓樸同步到案場承攬系統 ---------- */
// 同步只記錄「哪一份圖面給哪一個案場（客戶 × 承攬內容）」，不另外複製檔案：
// 工程圖沿用施工規劃上傳的同一份檔案與點位，昇位圖、系統拓樸沿用「圖面版本」保存的快照。
// 案場承攬系統可以修改顯示的名稱等資料、刪除或還原，都不會改動 ERP 的圖面；已在案場刪除的（removed）不預先勾選，重新勾選才會再同步。
// 送出時以畫面上的勾選為準，未勾選的會從該案場移除。權限由伺服器判斷（可管理此案清冊，且有案場承攬系統權限）。
const SITE_VIEW_KINDS={riser:'昇位圖',topology:'系統拓樸'};
const SITE_VIEW_RESULT={added:'新增',updated:'更換版本',removed:'已從案場移除',unchanged:'不變',none:'未同步'};

// 預設勾選：已同步過的承攬內容沿用目前同步的內容；尚未同步時預先勾選此承攬內容的工程圖，
// 以及昇位圖、系統拓樸最新的已核定版本（沒有核定版本時取最新版本）。
function siteViewsDefaults(data,serviceId){
  const published=(data?.published||[]).filter(p=>p.service_id===serviceId),drawings=data?.drawings||[],versions=data?.versions||[];
  // 案場把同步的圖面全部刪除後，也算已同步過，不能再自動全部勾選。
  const before=published.length>0||(data?.removed||[]).some(p=>p.service_id===serviceId);
  const known=new Set(drawings.map(d=>d.id));
  const pick=kind=>{
    const row=published.find(p=>p.view_type===kind);if(row)return row.riser_version_id;if(before)return '';
    const list=versions.filter(v=>v.view===kind);return (list.find(v=>v.status==='approved')||list[0])?.id||'';
  };
  return {first:!before,riser:pick('riser'),topology:pick('topology'),
    drawings:new Set(before?published.filter(p=>p.view_type==='drawing'&&known.has(p.drawing_asset_id)).map(p=>p.drawing_asset_id)
      :drawings.filter(d=>d.contract_service_type_id===serviceId).map(d=>d.id))};
}
// 與案場目前同步的內容比較：工程圖新增／移除張數，昇位圖、系統拓樸為 added／updated／removed／unchanged。
function siteViewsChanges(data,serviceId,draft){
  const published=(data?.published||[]).filter(p=>p.service_id===serviceId);
  const current=new Set(published.filter(p=>p.view_type==='drawing').map(p=>p.drawing_asset_id));
  const version=kind=>{const before=published.find(p=>p.view_type===kind)?.riser_version_id||'',after=draft[kind]||'';return before===after?'unchanged':!before?'added':!after?'removed':'updated';};
  const added=[...draft.drawings].filter(id=>!current.has(id)).length,removed=[...current].filter(id=>!draft.drawings.has(id)).length;
  const riser=version('riser'),topology=version('topology');
  return {added,removed,kept:draft.drawings.size-added,riser,topology,changed:Boolean(added||removed||riser!=='unchanged'||topology!=='unchanged')};
}
function siteViewsSummaryText(data,serviceId,draft){
  const change=siteViewsChanges(data,serviceId,draft),service=(data?.services||[]).find(s=>s.id===serviceId);
  if(!change.changed)return `與「${service?.name||''}」案場目前同步的內容相同。`;
  const versionLabel=kind=>{const v=(data?.versions||[]).find(x=>x.id===draft[kind]);return v?`v${v.version_no}（${SITE_VIEW_RESULT[change[kind]]}）`:change[kind]==='removed'?SITE_VIEW_RESULT.removed:'不同步';};
  return `將同步到「${service?.name||''}」：工程圖 ${draft.drawings.size} 張（新增 ${change.added}、移除 ${change.removed}）；${SITE_VIEW_KINDS.riser} ${versionLabel('riser')}；${SITE_VIEW_KINDS.topology} ${versionLabel('topology')}。`;
}

async function openConstructionSiteViews(projectId,{serviceId=''}={}){
  const dialog=document.createElement('dialog');
  dialog.className='matrix-import-dialog roster-v2 site-views-dialog';dialog.setAttribute('aria-label','同步圖面到案場承攬系統');
  dialog.innerHTML=`<header class="roster-head"><div><h2>同步圖面到案場承攬系統</h2><p>選擇要在案場承攬系統顯示的工程圖、昇位圖與系統拓樸。案場承攬系統的修改與刪除只影響案場的顯示，不會複製或改動 ERP 的圖面。</p></div><button type="button" class="roster-close" data-site-views-close aria-label="關閉">×</button></header>
    <div class="roster-scroll"><div data-site-views-body><p role="status">正在讀取此案的圖面…</p></div></div><output class="roster-status" role="status" aria-live="polite"></output>`;
  document.body.append(dialog);dialog.showModal();
  const body=dialog.querySelector('[data-site-views-body]'),status=dialog.querySelector('output'),project=byId(state.projects||[],projectId);
  let data=null,service=serviceId,draft=null,busy=false;
  const time=value=>value?new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'';
  const services=()=>data?.services||[];
  const editable=()=>Boolean(data?.can_manage&&!services().find(s=>s.id===service)?.site_closed&&!busy);
  function chooseService(){
    const list=services();if(list.some(s=>s.id===service))return;
    // 預設：已同步過的承攬內容，其次是有工程圖的承攬內容。
    service=(list.find(s=>(data.published||[]).some(p=>p.service_id===s.id))||list.find(s=>(data.drawings||[]).some(d=>d.contract_service_type_id===s.id))||list[0])?.id||'';
  }
  function versionSelect(kind,published){
    const list=(data.versions||[]).filter(v=>v.view===kind),current=published.find(p=>p.view_type===kind)?.riser_version_id;
    return `<label>${SITE_VIEW_KINDS[kind]}<select data-site-view-version="${kind}" ${editable()?'':'disabled'}><option value="">不同步</option>${list.map(v=>`<option value="${esc(v.id)}" ${draft[kind]===v.id?'selected':''}>v${v.version_no} ${esc(v.title)}（${v.status==='approved'?'已核定':'草稿'}）${current===v.id?'｜目前同步':''}</option>`).join('')}</select></label>`;
  }
  function render(){
    const list=services();
    if(!list.length){body.innerHTML='<p class="form-sync-hint">此客戶尚未啟用承攬內容（電話系統除外），請先在「客戶與供應商」為此客戶設定承攬內容後再同步。</p>';return;}
    const svc=list.find(s=>s.id===service),published=(data.published||[]).filter(p=>p.service_id===service),on=new Set(published.filter(p=>p.view_type==='drawing').map(p=>p.drawing_asset_id));
    const removed=(data.removed||[]).filter(p=>p.service_id===service),off=new Map(removed.filter(p=>p.view_type==='drawing').map(p=>[p.drawing_asset_id,p]));
    const offVersions=removed.filter(p=>p.view_type!=='drawing').map(p=>SITE_VIEW_KINDS[p.view_type]);
    const serviceName=id=>list.find(s=>s.id===id)?.name||'未指定承攬內容',count=id=>(data.published||[]).filter(p=>p.service_id===id).length;
    const latest=published.reduce((a,p)=>!a||String(p.synced_at)>String(a.synced_at)?p:a,null),can=editable();
    // 此承攬內容的工程圖排在前面，其他承攬內容的工程圖也可勾選（例如同一張平面圖兩個系統共用）。
    const drawings=[...(data.drawings||[])].sort((a,b)=>Number(a.contract_service_type_id!==service)-Number(b.contract_service_type_id!==service));
    const rows=drawings.map(d=>{const ext=String(d.original_name||'').includes('.')?String(d.original_name).split('.').pop().toUpperCase():'—';
      return `<tr><td data-label="選取"><input type="checkbox" data-site-view-drawing="${esc(d.id)}" ${draft.drawings.has(d.id)?'checked':''} ${can?'':'disabled'} aria-label="同步工程圖 ${esc(d.title)}"></td>
        <th scope="row" data-label="工程圖">${esc(d.title)}<small>${esc([d.plan_date,d.plan_content].filter(Boolean).join('｜'))}</small></th>
        <td data-label="承攬內容">${esc(serviceName(d.contract_service_type_id))}</td><td data-label="點位">${Number(d.marker_count||0)} 個</td>
        <td data-label="格式">${esc(ext)}<small>${esc(formatBytes(d.file_size))}</small></td>
        <td data-label="案場">${on.has(d.id)?'<span class="riser-check ok">已同步</span>':off.has(d.id)?`<span class="riser-check unknown">已在案場刪除</span><small>${esc([time(off.get(d.id).removed_at),off.get(d.id).removed_by].filter(Boolean).join(' '))}</small>`:'<span class="riser-check unknown">未同步</span>'}</td></tr>`;}).join('');
    const notice=!data.can_view_site?'<p class="danger-text" role="alert">您的帳號沒有案場承攬系統權限，只能查看同步狀態。</p>'
      :!data.can_manage?'<p class="form-sync-hint">只有可管理此案設備清冊的帳號可以同步；目前只能查看同步狀態。</p>':'';
    const change=siteViewsChanges(data,service,draft);
    body.innerHTML=`<p class="roster-total">客戶 <b>${esc(data.customer?.name||'')}</b>｜工作內容 ${esc(project?.name||'')}</p>${notice}
      <div class="roster-top"><label>同步到承攬內容<select data-site-view-service ${busy?'disabled':''}>${list.map(s=>`<option value="${esc(s.id)}" ${s.id===service?'selected':''}>${esc(s.name)}${s.site_closed?'（案場已結案）':count(s.id)?`（已同步 ${count(s.id)} 項）`:''}</option>`).join('')}</select></label></div>
      ${svc?.site_closed?'<p class="danger-text" role="alert">此承攬內容的案場已結案，無法同步圖面。</p>':''}
      <p class="form-sync-hint">${latest?`最後同步：${esc(time(latest.synced_at))} ${esc(latest.synced_by||'')}`:removed.length?'之前同步的圖面都已在案場承攬系統刪除。需要再顯示時，請重新勾選後同步。':'此承攬內容尚未同步圖面。已預先勾選此承攬內容的工程圖，與昇位圖、系統拓樸最新的核定版本（沒有核定版本時為最新版本）；確認後按「同步到案場承攬系統」。'}</p>
      <details class="roster-panel" open><summary>工程圖（${draft.drawings.size}／${drawings.length} 張）</summary>
        <p class="form-sync-hint">案場承攬系統讀取 ERP 的同一份工程圖與點位：JPG、PNG、WebP 可直接檢視並標示設備點位，PDF 等格式提供開啟或下載原檔。在 ERP 封存的工程圖不會在案場承攬系統顯示。</p>
        ${drawings.length?`<div class="construction-plan-actions"><button type="button" class="outline" data-site-view-all="service" ${can?'':'disabled'}>勾選此承攬內容的工程圖</button><button type="button" class="outline" data-site-view-all="none" ${can?'':'disabled'}>全部取消</button></div>
          <div class="roster-table-scroll"><table class="roster-table site-views-table"><thead><tr><th>同步</th><th>工程圖</th><th>承攬內容</th><th>點位</th><th>格式</th><th>案場</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p>此案尚未上傳工程圖。</p>'}</details>
      <details class="roster-panel" open><summary>昇位圖與系統拓樸</summary>
        <p class="form-sync-hint">同步「昇位圖／線路」的「圖面版本」所保存的快照，建議先核定。要更新案場的圖面，請儲存新版本後再同步一次。${offVersions.length?`${esc(offVersions.join('、'))}已在案場刪除，重新選擇版本並同步後才會再顯示。`:''}</p>
        ${(data.versions||[]).length?`<div class="roster-top">${versionSelect('riser',published)}${versionSelect('topology',published)}</div>`:'<p>尚未儲存圖面版本。請先到「昇位圖／線路」的「圖面版本」分頁儲存昇位圖與系統拓樸。</p>'}</details>
      <p class="roster-total" data-site-views-summary>${esc(siteViewsSummaryText(data,service,draft))}</p>
      <div class="construction-plan-actions"><button type="button" class="primary" data-site-views-submit ${can&&change.changed?'':'disabled'}>${busy?'正在同步…':'同步到案場承攬系統'}</button><button type="button" class="outline" data-site-views-reset ${can&&!busy?'':'disabled'}>還原為目前同步的內容</button></div>`;
  }
  // 勾選或切換版本時只更新摘要與按鈕，保留表格捲動位置。
  function refreshSummary(){
    const change=siteViewsChanges(data,service,draft);
    const summary=body.querySelector('[data-site-views-summary]');if(summary)summary.textContent=siteViewsSummaryText(data,service,draft);
    const submit=body.querySelector('[data-site-views-submit]');if(submit)submit.disabled=!(editable()&&change.changed);
    const head=body.querySelector('details.roster-panel > summary');if(head)head.textContent=`工程圖（${draft.drawings.size}／${(data.drawings||[]).length} 張）`;
  }
  async function load(){
    data=await apiRequest({method:'GET',scope:'construction_site_views',projectId});
    if(!dialog.open)return;
    chooseService();draft=siteViewsDefaults(data,service);render();
  }
  async function submit(){
    if(busy||!data)return;
    const change=siteViewsChanges(data,service,draft),name=services().find(s=>s.id===service)?.name||'';
    if(!change.changed)return;
    const removals=[change.removed?`${change.removed} 張工程圖`:'',change.riser==='removed'?SITE_VIEW_KINDS.riser:'',change.topology==='removed'?SITE_VIEW_KINDS.topology:''].filter(Boolean);
    if(removals.length&&!confirm(`將從「${name}」的案場移除 ${removals.join('、')}（ERP 的圖面不受影響），確定要同步嗎？`))return;
    busy=true;status.textContent='正在同步到案場承攬系統…';render();
    try{
      const response=await apiRequest({operation:'sync_construction_site_views',payload:{project_id:projectId,service_id:service,drawings:[...draft.drawings],
        riser_version_id:draft.riser||null,topology_version_id:draft.topology||null}});
      const result=response?.result??response,summary=result?.summary||{};
      if(result?.state)data=result.state;
      status.textContent=`已同步到「${name}」：工程圖新增 ${Number(summary.added||0)} 張、移除 ${Number(summary.removed||0)} 張、保留 ${Number(summary.kept||0)} 張；${SITE_VIEW_KINDS.riser}${SITE_VIEW_RESULT[summary.riser]||''}；${SITE_VIEW_KINDS.topology}${SITE_VIEW_RESULT[summary.topology]||''}。`;
    }catch(error){status.textContent=error.message||'同步失敗，請稍後再試。';}
    finally{busy=false;if(data){draft=siteViewsDefaults(data,service);render();}}
  }
  dialog.addEventListener('click',event=>{
    if(event.target.closest('[data-site-views-close]')){if(!busy)dialog.close();return;}
    if(!data||!draft)return;
    const all=event.target.closest('[data-site-view-all]');
    if(all&&editable()){draft.drawings=new Set(all.dataset.siteViewAll==='service'?(data.drawings||[]).filter(d=>d.contract_service_type_id===service).map(d=>d.id):[]);render();return;}
    if(event.target.closest('[data-site-views-reset]')&&!busy){draft=siteViewsDefaults(data,service);status.textContent='';render();return;}
    if(event.target.closest('[data-site-views-submit]'))submit();
  });
  dialog.addEventListener('change',event=>{
    if(!data||!draft)return;
    if(event.target.matches('[data-site-view-service]')){service=event.target.value;draft=siteViewsDefaults(data,service);status.textContent='';render();return;}
    const drawing=event.target.closest('[data-site-view-drawing]');
    if(drawing){const id=drawing.dataset.siteViewDrawing;if(drawing.checked)draft.drawings.add(id);else draft.drawings.delete(id);refreshSummary();return;}
    const version=event.target.closest('[data-site-view-version]');
    if(version){draft[version.dataset.siteViewVersion]=version.value;refreshSummary();}
  });
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>dialog.remove());
  try{await load();}catch(error){if(dialog.open)body.innerHTML=`<p class="danger-text" role="alert">${esc(error.message||'無法讀取此案的圖面。')}</p>`;}
}

// 入口：施工規劃清冊「同步到案場承攬系統」、昇位圖「圖面版本」、工程圖視窗的按鈕（data-site-views-project）。
document.addEventListener('click',event=>{
  const button=event.target.closest?.('[data-site-views-project]');if(!button||!button.dataset.siteViewsProject)return;
  event.preventDefault();
  openConstructionSiteViews(button.dataset.siteViewsProject).catch(error=>{const status=button.closest('dialog,form')?.querySelector('[role="status"]');if(status)status.textContent=error.message;});
});
