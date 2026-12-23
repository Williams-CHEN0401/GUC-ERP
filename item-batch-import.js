// 「多筆新增品項」的 Excel 匯入：選檔後先完整預覽，確認後整批一次寫入，任一筆失敗全部不寫入。
// 讀檔、範本與儲存沿用 GucWorkbookReader、GucExcelExport 與 create_inventory_item_batch；逐列規則與手動表單共用 itemBatchRowError。
const ITEM_IMPORT_LIMIT=200;
const ITEM_IMPORT_COLUMNS=[
  {key:'category',label:'貨品種類',required:true,text:true,hint:'必填。從下拉選單選擇，須為 ERP 已建立且啟用的貨品種類。'},
  {key:'name',label:'品項名稱',required:true,text:true,hint:'必填，最多 200 字。'},
  {key:'brand',label:'品牌',required:true,text:true,hint:'必填，最多 120 字。'},
  {key:'model',label:'型號',text:true,hint:'選填，最多 120 字。'},
  {key:'unit',label:'單位',required:true,text:true,hint:'必填，例如：台、個、支、箱、米。'},
  {key:'quantity',label:'期初庫存',hint:'0 以上整數，留白視為 0。單位為米時，填米數。'},
  {key:'openingMeters',label:'期初散料(米)',hint:'只有「弱電線材」「電線&電纜類」且單位不是米時使用；已拆封的散料米數，留白視為 0。'},
  {key:'metersPerUnit',label:'預設長度（公尺）',hint:'只有「弱電線材」「電線&電纜類」且單位不是米時使用；每箱／捲米數，選填。'},
];

const itemImportText=value=>String(value??'').replace(/[\u0000-\u001f\u007f]+/g,' ').trim();
const itemImportHeader=value=>itemImportText(value).normalize('NFKC').replace(/[\s*]/g,'');
const itemImportName=value=>normalizeInventoryName(value).replace(/\s/g,'');
const itemImportNumber=(value,blank)=>value===''?blank:Number(value.normalize('NFKC').replace(/,/g,''));

// 工作表 → 有資料的列。標題列可在前 10 列內；不認得的欄位不匯入，並在預覽列出。
function parseItemImport(rows,rowNumbers=[]){
  const labels=new Map(ITEM_IMPORT_COLUMNS.map(column=>[itemImportHeader(column.label),column]));
  const headerAt=rows.slice(0,10).findIndex(row=>{const found=new Set(Array.from(row,itemImportHeader));return found.has('貨品種類')&&found.has('品項名稱');});
  if(headerAt<0)throw Error('找不到「貨品種類」「品項名稱」欄（前 10 列內），請先下載匯入範本。');
  const at={},ignored=[];
  Array.from(rows[headerAt]).forEach((value,index)=>{
    const label=itemImportText(value),column=labels.get(itemImportHeader(value));
    if(!label)return;
    if(!column){ignored.push(label);return;}
    if(at[column.key]!==undefined)throw Error(`「${column.label}」欄重複，請保留一欄。`);
    at[column.key]=index;
  });
  const missing=ITEM_IMPORT_COLUMNS.filter(column=>column.required&&at[column.key]===undefined);
  if(missing.length)throw Error(`缺少必填欄位：${missing.map(column=>`「${column.label}」`).join('、')}。`);
  const items=[];
  rows.slice(headerAt+1).forEach((row,offset)=>{
    const cells=Object.fromEntries(ITEM_IMPORT_COLUMNS.map(({key})=>[key,itemImportText(at[key]===undefined?'':row[at[key]])]));
    if(!Object.values(cells).some(Boolean))return;
    const index=headerAt+1+offset;
    items.push({line:rowNumbers[index]||index+1,cells});
  });
  if(!items.length)throw Error('標題列下方沒有資料。');
  if(items.length>ITEM_IMPORT_LIMIT)throw Error(`每次最多匯入 ${ITEM_IMPORT_LIMIT} 筆，這個檔案有 ${items.length} 筆，請分成多個檔案。`);
  return {items,ignored};
}

// 逐列比對目前的貨品種類與既有品項：可新增、已存在（不新增，也不變更庫存）或有錯誤。
function previewItemImport(items){
  const categories=new Map(),existing=new Map(state.inventory.map(item=>[normalizeItemKey(item),item])),sameName=new Map(),seen=new Map();
  for(const category of state.categories){const key=itemImportName(category.name);categories.set(key,[...(categories.get(key)||[]),category]);}
  for(const item of state.inventory){const key=itemImportName(item.name);if(!sameName.has(key))sameName.set(key,item);}
  return items.map(({line,cells})=>{
    const found=categories.get(itemImportName(cells.category))||[],active=found.filter(category=>category.active),category=active.length===1?active[0]:null;
    const item={categoryId:category?.id||'',name:cells.name,brand:cells.brand,model:cells.model,unit:cells.unit,
      quantity:itemImportNumber(cells.quantity,0),metersPerUnit:itemImportNumber(cells.metersPerUnit,null),openingMeters:itemImportNumber(cells.openingMeters,0)};
    const row={line,cells,item,category:category?.name||cells.category,status:'error',note:''};
    if(cells.category&&!category)row.note=active.length>1?`有多個貨品種類名為「${cells.category}」，無法判斷。`:found.length?`貨品種類「${cells.category}」已停用。`:`找不到貨品種類「${cells.category}」，請改用 ERP 的種類名稱，或先新增貨品種類。`;
    row.note||=itemBatchRowError(item);
    if(!row.note&&(item.metersPerUnit!==null||item.openingMeters>0)){
      if(inventoryUnitIsMeter(item.unit))row.note='單位已是米，請把米數填在「期初庫存」，「期初散料」與「預設長度」留白。';
      else if(!cableLengthEnabled(item.categoryId))row.note=`「${row.category}」不使用「期初散料」與「預設長度」，請留白。`;
    }
    if(row.note)return row;
    const key=normalizeItemKey(item),same=existing.get(key);
    if(same)return {...row,status:'exists',note:`與既有品項 ${same.code} 相同，不新增，也不變更庫存。`};
    if(seen.has(key))return {...row,note:`與第 ${seen.get(key)} 列重複（種類、名稱、品牌、型號相同）。`};
    seen.set(key,line);
    const similar=sameName.get(itemImportName(item.name));
    return {...row,status:'new',note:similar?`已有同名品項 ${similar.code}（${[similar.brand,similar.model].filter(Boolean).join(' ')||'未填品牌型號'}），請確認不是同一項。`:''};
  });
}

function itemImportTemplate(){
  const categories=sortRows(state.categories.filter(category=>category.active),'name','asc').map(category=>category.name);
  const notes=ITEM_IMPORT_COLUMNS.map(column=>[column.label,column.hint]);
  notes.push(['注意',`每次最多 ${ITEM_IMPORT_LIMIT} 筆；請填在第一張工作表，不要使用公式。品項編號由系統產生。`]);
  const rows=[['貨品種類清單','','欄位','填寫方式']];
  for(let i=0;i<Math.max(categories.length,notes.length);i++)rows.push([categories[i]||'','',...(notes[i]||['',''])]);
  return GucExcelExport.buildWorkbook(ITEM_IMPORT_COLUMNS,[],'新增品項',{sheetName:'填寫說明',widths:[24,4,20,80],rows,maxRow:ITEM_IMPORT_LIMIT+1,
    choices:categories.length?[{column:0,from:2,to:categories.length+1}]:[]});
}

function itemImportPreviewHtml(rows){
  const labels={new:'新增',exists:'已存在',error:'錯誤'},count=status=>rows.filter(row=>row.status===status).length;
  // 錯誤列排在最前面，其餘維持檔案順序。
  const ordered=[...rows.filter(row=>row.status==='error'),...rows.filter(row=>row.status!=='error')];
  const cell=(row,key)=>esc(key==='category'?row.category:row.cells[key]||(key==='quantity'?'0':''));
  return `<p role="status">共 ${rows.length} 筆：新增 ${count('new')}、已存在 ${count('exists')}${count('error')?`，<b class="danger-text">${count('error')} 筆有錯誤，請修正檔案後重新選擇</b>`:count('new')?'':'，沒有需要新增的品項'}。</p>
    <div class="table-card" tabindex="0" role="region" aria-label="匯入預覽"><table><thead><tr><th>Excel 列</th><th>結果</th>${ITEM_IMPORT_COLUMNS.map(column=>`<th>${esc(column.label)}</th>`).join('')}<th>說明</th></tr></thead>
    <tbody>${ordered.map(row=>`<tr data-import-status="${row.status}"><td>${row.line}</td><td>${labels[row.status]}</td>${ITEM_IMPORT_COLUMNS.map(column=>`<td>${cell(row,column.key)}</td>`).join('')}<td${row.status==='error'?' class="danger-text"':''}>${esc(row.note)}</td></tr>`).join('')}</tbody></table></div>`;
}

function openItemImport(){
  if(!canModule('inventory','CREATE')){showToast('沒有新增品項的權限。','權限不足');return;}
  const dialog=document.createElement('dialog');
  dialog.className='alias-dialog item-import-dialog';
  dialog.setAttribute('aria-label','Excel 匯入品項');
  dialog.innerHTML=`<header class="modal-head"><h2>Excel 匯入品項</h2><button type="button" data-close aria-label="關閉" title="關閉">×</button></header>
    <p>先下載範本填寫，再選擇檔案。必填：貨品種類、品項名稱、品牌、單位。每次最多 ${ITEM_IMPORT_LIMIT} 筆，任一筆失敗就全部不寫入。</p>
    <div class="item-import-file"><button type="button" class="outline" data-template>下載匯入範本</button><label>Excel 檔案（.xlsx，5 MB 以下）<input type="file" accept=".xlsx" data-file></label></div>
    <div data-preview></div><p class="alias-error" data-error role="alert"></p>
    <div class="form-submit"><button type="button" class="outline" data-close>取消</button><button type="button" class="primary" data-save disabled>確認匯入</button></div>`;
  document.body.append(dialog);
  const pick=selector=>dialog.querySelector(selector),file=pick('[data-file]'),save=pick('[data-save]'),preview=pick('[data-preview]'),error=pick('[data-error]');
  let parsed=null,shown='',generation=0,busy=false;
  const setBusy=value=>{busy=value;dialog.toggleAttribute('aria-busy',value);dialog.querySelectorAll('button,input').forEach(el=>{el.disabled=value;});};
  const evaluate=()=>{const rows=previewItemImport(parsed.items);return {rows,signature:JSON.stringify(rows.map(row=>[row.status,row.item,row.note])),writes:rows.filter(row=>row.status==='new'),blocked:rows.some(row=>row.status==='error')};};
  const render=()=>{
    if(!parsed){preview.innerHTML='';save.disabled=true;save.textContent='確認匯入';return;}
    const {rows,signature,writes,blocked}=evaluate();shown=signature;
    preview.innerHTML=itemImportPreviewHtml(rows)+(parsed.ignored.length?`<p class="form-sync-hint">這些欄位不會匯入：${parsed.ignored.map(esc).join('、')}。</p>`:'');
    save.disabled=blocked||!writes.length;save.textContent=save.disabled?'確認匯入':`確認匯入 ${writes.length} 筆`;
  };
  const end=()=>dialog.close();
  window.addEventListener('guc:session-changed',end);
  dialog.onclose=()=>{generation++;window.removeEventListener('guc:session-changed',end);dialog.remove();};
  dialog.oncancel=event=>{if(event.target===dialog&&busy)event.preventDefault();};
  dialog.querySelectorAll('[data-close]').forEach(button=>{button.onclick=()=>{if(!busy)end();};});
  pick('[data-template]').onclick=()=>GucExcelExport.saveBytes(itemImportTemplate(),'多筆新增品項_匯入範本.xlsx').catch(reason=>{error.textContent=reason.message;});
  file.onclick=()=>{file.value='';}; // 修正同一個檔案後可再次選擇
  file.onchange=async()=>{
    const seq=++generation,selected=file.files[0];
    parsed=null;error.textContent='';render();
    if(!selected)return;
    try{
      const {rows,rowNumbers}=await GucWorkbookReader.readSheet(selected,{maxRows:5000,maxColumns:60,maxBytes:5*1024*1024});
      if(seq!==generation||!dialog.open)return;
      parsed=parseItemImport(rows,rowNumbers);render();
    }catch(reason){if(seq===generation){parsed=null;render();error.textContent=reason.message;}}
  };
  save.onclick=async()=>{
    if(busy||!parsed)return;
    const {signature,writes,blocked}=evaluate();
    if(signature!==shown||blocked||!writes.length){render();error.textContent='ERP 資料已更新，請重新核對預覽。';return;}
    error.textContent='';setBusy(true);
    try{
      await mutate('create_inventory_item_batch',{rows:itemBatchPayload(writes.map(row=>row.item))},`已從 Excel 匯入 ${writes.length} 筆品項`);
      setBusy(false);end();
    }catch(reason){
      // 後端以送出順序回報「第 N 筆」，改成 Excel 列號；並重新讀取資料，讓預覽反映實際結果（例如其他人剛新增了同一品項）。
      const message=String(reason.message||'匯入失敗，請重試。').replace(/第 (\d+) 筆/g,(text,n)=>writes[n-1]?`Excel 第 ${writes[n-1].line} 列`:text);
      await loadScope(PAGE_SCOPES.inventory,{force:true,silent:true}).catch(()=>{});
      if(!dialog.open)return;
      setBusy(false);render();error.textContent=message;
    }
  };
  dialog.showModal();
}

document.addEventListener('click',event=>{if(event.target.closest('[data-item-import]'))openItemImport();});
