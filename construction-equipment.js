// The plan's checklist supplies the columns. Equipment numbers identify drawing points within this plan.
const equipmentStates = {pending:'○ 未開始', working:'◐ 施工中', done:'✓ 已完成', na:'— 不適用'};
function constructionItemIds(log) {
  return log?.construction_item_ids ?? (log?.construction_item_id ? [log.construction_item_id] : []);
}
function parseDrawingPoints(text) {
  const points = [], seen = new Set();
  for (const [index, raw] of text.replace(/^\uFEFF/,'').split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    let columns;
    if (raw.includes('\t')) columns = raw.split('\t').map(s=>s.trim());
    else {
      const match = raw.match(/^\s*("(?:[^"]|"")*"|[^",]*)(?:,\s*("(?:[^"]|"")*"|[^",]*))?(?:,\s*("(?:[^"]|"")*"|[^",]*))?\s*$/);
      if (!match) throw Error(`第 ${index+1} 列格式錯誤，請使用「設備編號,位置,設備名稱」。`);
      columns = match.slice(1).filter(value=>value!==undefined).map(s=>(s||'').trim().replace(/^"(.*)"$/,'$1').replace(/""/g,'"'));
    }
    const [code, location='', name] = columns;
    if (!points.length && code==='設備編號' && (!location||location==='位置')) continue;
    if (!code || code.length>80 || location.length>160 || (name||'').length>160 || columns.length>3 || seen.has(code.toLowerCase()))
      throw Error(`第 ${index+1} 列的設備編號重複、空白或欄位格式錯誤。`);
    seen.add(code.toLowerCase());
    points.push(name===undefined?{code,location}:{code,location,name});
  }
  if (points.length>1000) throw Error('每筆施工規劃最多 1000 個點位。');
  return points;
}
function pointsText(points) {
  return points.map(p=>[p.code,p.location,...(p.name===undefined?[]:[p.name])].map(s=>'"'+s.replaceAll('"','""')+'"').join(',')).join('\n');
}
function mergeImportedPoints(points, imported) {
  const merged=new Map(points.map(p=>[p.code.toLowerCase(),p]));
  for(const point of imported){
    const key=point.code.toLowerCase(),existing=merged.get(key);
    if(existing && (existing.location!==point.location || existing.code!==point.code || (point.name!==undefined && existing.name && existing.name!==point.name)))
      throw Error('編號 '+point.code+' 已存在，請先核對資料。');
    merged.set(key,{...existing,...point});
  }
  if(merged.size>1000)throw Error('每筆施工規劃最多 1000 個點位。');
  return [...merged.values()];
}
async function appendDrawingPoints(target, file) {
  const field = target.closest('fieldset'), editor = field.querySelector('[name=drawingPoints]'), message = field.querySelector('output');
  try {
    if (file?.size>1024*1024) throw Error('清冊檔案請小於 1 MB。');
    const imported = parseDrawingPoints(await file.text());
    const merged=mergeImportedPoints(parseDrawingPoints(editor.value),imported);
    editor.value=pointsText(merged);
    message.textContent=`清冊共 ${merged.length} 個點位，請核對後儲存。`;
  } catch (error) { message.textContent=error.message; }
  finally { if (file) target.value=''; }
}
function equipmentWorkbookControls(plan) {
  const editable=plan.can_manage || (plan.can_create_log && plan.can_complete_items);
  return `<div class="construction-plan-actions">${canModule('data_export')?`<button type="button" class="outline" data-matrix-export="${esc(plan.id)}">匯出 Excel</button>`:''}${editable?`<button type="button" class="outline" data-matrix-import="${esc(plan.id)}">匯入 Excel</button>`:''}</div>`;
}

function equipmentMatrix(plan) {
  if (!plan.items?.length) return '';
  const cells=new Map((plan.equipment_state||[]).map(e=>[JSON.stringify([e.code,e.item]),e]));
  const totals=plan.items.map(()=>({done:0,applicable:0}));
  const rows=(plan.drawing_points||[]).map(p=>`<tr><th scope="row">${esc(p.code)}</th><td>${esc(p.name||"")}</td><td>${esc(p.location)}</td>${plan.items.map((item,index)=>{
    const record=cells.get(JSON.stringify([p.code,item.id]));
    // 子項目已指定設備時，未指派的設備不計入該工項（保留已存在的歷史紀錄）。
    if(!record && !itemAppliesTo(item,p.code,plan))return '<td data-cell-status="unassigned" title="未指派至此子項目">—</td>';
    const status=record?.status||'pending';
    if (status!=='na') totals[index].applicable++;
    if (status==='done') totals[index].done++;
    return `<td data-cell-status="${status}">${record?.log_id?`<button type="button" class="outline" data-construction-open-log="${esc(record.log_id)}" aria-label="${esc([p.code,item.title,record.log_date,equipmentStates[status]].join(' · '))}">${equipmentStates[status]}</button>`:(record?equipmentStates[status]:'未填報')}</td>`;
  }).join('')}</tr>`).join('');
  return `<details class="construction-matrix"><summary>設備施工進度表（${plan.drawing_points?.length||0} 個點位）</summary>${equipmentWorkbookControls(plan)}<div class="construction-gantt-scroll" tabindex="0"><table><thead><tr><th>設備編號</th><th>設備名稱</th><th>位置</th>${plan.items.map(i=>`<th>${esc(i.title)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody><tfoot><tr><th colspan="3">已完成／適用</th>${totals.map(t=>`<td>${t.done}／${t.applicable}</td>`).join('')}</tr></tfoot></table></div></details>`;
}
// Keep the per-task draft while the user moves between device checklists in this form.
const equipmentDrafts = new WeakMap();
function equipmentEntriesEditor(plan) {
  if (!plan?.drawing_points?.length || !plan.items?.length) return '';
  return `<section class="span-2 equipment-log-editor" data-equipment-editor><h3>本篇日誌的設備施工進度</h3>
    <p data-equipment-hint></p><label data-equipment-picker hidden>填報工項<select data-equipment-item></select></label>
    <label hidden>搜尋設備<input type="search" data-equipment-filter placeholder="編號、名稱、類型、區域"></label>
    <div class="equipment-bulk-bar" data-equipment-bulk hidden></div>
    <div class="equipment-device-list" data-equipment-devices></div></section>`;
}
// 批次填報：select 勾選列出的設備（已勾選者保留原進度，新勾選者用批次進度）；clear 取消勾選；status 將已勾選者改為批次進度。
// 只處理傳入的設備編號（目前列出的設備，搜尋篩選後只含篩選結果）；回傳實際變更台數。
function applyEquipmentBulk(records,codes,mode,status){
  let changed=0;
  for(const code of codes){
    if(mode==='select'&&!records.has(code)){records.set(code,status);changed++;}
    else if(mode==='clear'&&records.delete(code))changed++;
    else if(mode==='status'&&records.has(code)&&records.get(code)!==status){records.set(code,status);changed++;}
  }
  return changed;
}
function equipmentListedCodes(editor){
  return [...editor.querySelectorAll('[data-equipment-devices] [data-device-code]')].map(box=>box.value);
}
function renderEquipmentBulkBar(editor){
  const draft=equipmentDrafts.get(editor),bar=editor.querySelector('[data-equipment-bulk]');
  if(!bar)return;
  const records=draft.byItem.get(editor.querySelector('[data-equipment-item]').value),codes=equipmentListedCodes(editor);
  bar.hidden=!draft.allowed||!records||!codes.length;
  if(bar.hidden){bar.replaceChildren();return;}
  const checked=codes.filter(code=>records.has(code)).length;
  bar.innerHTML=`<label class="construction-item-check"><input type="checkbox" data-device-select-all ${checked&&checked===codes.length?'checked':''}>全選列出的設備（已勾選 ${checked}／${codes.length} 台）</label>
    <label>批次進度<select data-device-bulk-status>${Object.entries(equipmentStates).map(([key,text])=>`<option value="${key}" ${key===draft.bulkStatus?'selected':''}>${text}</option>`).join('')}</select></label>
    <button type="button" class="outline" data-device-bulk-apply ${checked?'':'disabled'}>已勾選的 ${checked} 台改為此進度</button>
    <small>新勾選的設備會直接套用批次進度。</small>`;
  bar.querySelector('[data-device-select-all]').indeterminate=checked>0&&checked<codes.length;
}
// 填報時的原編號：設備編號修改後，日誌進度會改用新編號；依編號異動紀錄（設備識別碼、異動時間）推回日誌建立當時的編號。
// 日誌建立後的第一次異動，其原編號即填報時的編號；沒有異動或找不到設備時回傳空字串。
function equipmentRecordedCode(point,history,loggedAt){
  if(!point?.id||!loggedAt||!history?.length)return '';
  const at=new Date(loggedAt).getTime(),first=history.filter(h=>h.equipment_id===point.id&&new Date(h.changed_at).getTime()>at).sort((a,b)=>new Date(a.changed_at)-new Date(b.changed_at))[0];
  return first&&first.old_code!==point.code?first.old_code:'';
}
// context.loggedAt：既有日誌的建立時間（新日誌不需要），有填報設備時另行讀取編號異動紀錄；沒有查看權限時不標示。
function initEquipmentEditor(host, plan, entries, editable, preferredItem, context={}) {
  const editor=host.querySelector('[data-equipment-editor]');
  if (!editor) return;
  const byItem=new Map(plan.items.map(item=>[item.id,new Map()]));
  for (const entry of entries) byItem.get(entry.item)?.set(entry.code,entry.status);
  const allowed=editable && plan.can_complete_items;
  const draft={plan,byItem,allowed,loggedAt:context.loggedAt||null,history:null,bulkStatus:'working'};
  equipmentDrafts.set(editor,draft);
  if (!allowed) {
    for (const box of host.querySelectorAll('[data-log-item]:checked')) {
      if (byItem.get(box.value)?.size) box.disabled=true;
    }
  }
  renderEquipmentChecklist(editor,preferredItem);
  if (draft.loggedAt && entries.length && plan.project_id) {
    apiRequest({method:'GET',scope:'construction_equipment_history',projectId:plan.project_id}).then(data=>{
      if (!editor.isConnected || equipmentDrafts.get(editor)!==draft || !data.history?.length) return;
      draft.history=data.history;renderEquipmentChecklist(editor,editor.querySelector('[data-equipment-item]').value);
    }).catch(()=>{});
  }
}
function renderEquipmentChecklist(editor, preferredItem) {
  const {plan,byItem,allowed,history,loggedAt,bulkStatus}=equipmentDrafts.get(editor);
  const host=editor.closest('[data-construction-selectors]');
  const selected=new Set([...host.querySelectorAll('[data-log-item]:checked')].map(box=>box.value));
  const items=plan.items.filter(item=>selected.has(item.id));
  const picker=editor.querySelector('[data-equipment-item]');
  const active=[preferredItem,picker.value,items[0]?.id].find(id=>selected.has(id));
  picker.innerHTML=items.map(item=>`<option value="${esc(item.id)}">${esc(item.title)}</option>`).join('');
  if (active) picker.value=active;
  editor.querySelector('[data-equipment-picker]').hidden=!items.length;
  const hint=editor.querySelector('[data-equipment-hint]');
  const list=editor.querySelector('[data-equipment-devices]');
  const records=byItem.get(active);
  if (!records) {
    hint.textContent=allowed?'請先勾選上方的今日施作子項目。':'本篇日誌未填報設備進度。';
    list.replaceChildren();
    renderEquipmentBulkBar(editor);
    return;
  }
  // 依「工程案場 → 主項目 → 子項目 → 對應設備」篩選：子項目已指派設備時只列出指派的設備。
  const activeItem=plan.items.find(item=>item.id===active),assigned=itemCoversAll(plan,activeItem)?null:new Set(itemEquipmentCodes(plan,activeItem));
  hint.textContent=allowed?(!assigned?'此子項目未指定設備，列出本規劃清冊全部設備；勾選本次施作的設備並選擇進度，可用「全選」與「批次進度」一次設定。':assigned.size?`此子項目已指派 ${assigned.size} 台設備；勾選本次施作的設備並選擇進度，可用「全選」與「批次進度」一次設定。`:'此子項目尚未指派設備；需要填報設備進度時，請先在設備清冊指派。'):'設備進度僅供檢視。';
  // Older logs can refer to equipment that no longer appears in the active roster.
  const points=new Map(plan.drawing_points.filter(point=>!assigned||assigned.has(point.code)||records.has(point.code)).map(point=>[point.code,point]));
  for (const code of records.keys()) if (!points.has(code)) points.set(code,{code});
  const filter=editor.querySelector('[data-equipment-filter]');
  if(filter)filter.closest('label').hidden=points.size<=12;
  const keyword=(filter?.value||'').trim().toLowerCase();
  list.innerHTML=[...points.values()].filter(point=>allowed || records.has(point.code)).filter(point=>!keyword||[point.code,point.name,point.type,point.location,point.building].some(v=>String(v||'').toLowerCase().includes(keyword))).map(point=>{
    const checked=records.has(point.code),status=records.get(point.code)||bulkStatus;
    const label=[point.code,point.name,point.location].filter(Boolean).join(' · '),recorded=checked?equipmentRecordedCode(point,history,loggedAt):'';
    return `<div class="equipment-device-row"><label class="construction-item-check"><input type="checkbox" data-device-code value="${esc(point.code)}" ${checked?'checked':''} ${allowed?'':'disabled'}>${esc(label)}${recorded?`<small class="equipment-recorded-code" title="設備編號已修改，日誌進度改用新編號">（填報時 ${esc(recorded)}）</small>`:''}</label>
      <select data-device-status aria-label="${esc(point.code)} 本次進度" ${allowed && checked?'':'disabled'}>${Object.entries(equipmentStates).map(([key,text])=>`<option value="${key}" ${key===status?'selected':''}>${text}</option>`).join('')}</select></div>`;
  }).join('') || '<p>此工項未填報設備進度。</p>';
  renderEquipmentBulkBar(editor);
}
function equipmentEntryValues(form) {
  const editor=form.querySelector('[data-equipment-editor]');
  const draft=equipmentDrafts.get(editor);
  if (!draft) return [];
  return [...form.querySelectorAll('[data-log-item]:checked')].flatMap(box=>
    [...(draft.byItem.get(box.value)||[])].map(([code,status])=>({code,item:box.value,status})));
}
function constructionLogFields(form) {
  const items=[...form.querySelectorAll('[data-log-item]:checked')].map(i=>i.value);
  if (!items.length && form.querySelector('[data-items-required="true"]')) throw Error('請勾選至少一個今日施作子項目。');
  const entries=equipmentEntryValues(form), seen=new Set();
  for (const e of entries) {
    if (!items.includes(e.item)) throw Error('設備進度的工項必須包含在今日施作子項目。');
    const key=JSON.stringify([e.code,e.item]);
    if (seen.has(key)) throw Error('同一設備的同一工項只能填報一次。');
    seen.add(key);
  }
  return {construction_plan_id:form.dataset.constructionPlanId,construction_item_id:items[0]||null,construction_item_ids:items,equipment_progress:entries};
}
function sameEquipmentEntries(left,right) {
  const keys=entries=>entries.map(e=>JSON.stringify([e.code,e.item,e.status])).sort();
  return JSON.stringify(keys(left))===JSON.stringify(keys(right));
}
document.addEventListener('change',event=>{
  const input=event.target;
  if (input.matches('[data-import-points]') && input.files[0]) void appendDrawingPoints(input,input.files[0]);
  const editor=input.closest('[data-construction-selectors]')?.querySelector('[data-equipment-editor]');
  if (!editor || !equipmentDrafts.has(editor)) return;
  if (input.matches('[data-log-item]')) return renderEquipmentChecklist(editor,input.checked?input.value:undefined);
  if (input.matches('[data-equipment-item]')) return renderEquipmentChecklist(editor,input.value);
  const draft=equipmentDrafts.get(editor),{allowed,byItem}=draft;
  if (!allowed) return;
  const records=byItem.get(editor.querySelector('[data-equipment-item]').value);
  if (input.matches('[data-device-select-all]')) {
    if (records) applyEquipmentBulk(records,equipmentListedCodes(editor),input.checked?'select':'clear',draft.bulkStatus);
    return renderEquipmentChecklist(editor,editor.querySelector('[data-equipment-item]').value);
  }
  if (input.matches('[data-device-bulk-status]')) {
    // 未勾選設備的進度選單同步顯示批次進度，勾選後即採用。
    draft.bulkStatus=input.value;
    for (const row of editor.querySelectorAll('.equipment-device-row')) if (!row.querySelector('[data-device-code]').checked) row.querySelector('[data-device-status]').value=draft.bulkStatus;
    return;
  }
  const row=input.closest('.equipment-device-row');
  if (!row || !records) return;
  const box=row.querySelector('[data-device-code]'),status=row.querySelector('[data-device-status]');
  status.disabled=!box.checked;
  if (box.checked) records.set(box.value,status.value);
  else records.delete(box.value);
  if (input===box) renderEquipmentBulkBar(editor);
});
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-device-bulk-apply]');
  if(!button)return;
  const editor=button.closest('[data-equipment-editor]'),draft=editor&&equipmentDrafts.get(editor);
  if(!draft?.allowed)return;
  const records=draft.byItem.get(editor.querySelector('[data-equipment-item]').value);
  if(!records)return;
  const changed=applyEquipmentBulk(records,equipmentListedCodes(editor),'status',draft.bulkStatus);
  renderEquipmentChecklist(editor,editor.querySelector('[data-equipment-item]').value);
  if(typeof showToast==='function')showToast(changed?`已將 ${changed} 台設備改為「${equipmentStates[draft.bulkStatus].replace(/^\S+\s/,'')}」。`:'已勾選的設備都已是此進度。');
});

document.addEventListener('input',event=>{
  if(!event.target.matches('[data-equipment-filter]'))return;
  const editor=event.target.closest('[data-equipment-editor]');
  if(editor&&equipmentDrafts.has(editor))renderEquipmentChecklist(editor,editor.querySelector('[data-equipment-item]').value);
});

// 施工規劃清冊對話框（第二版）在 construction-roster.js。
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-open-roster]');
  if(button)openConstructionRoster(button.dataset.openRoster).catch(error=>showToast(error.message));
});
