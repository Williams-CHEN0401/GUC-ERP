// 日誌附件：列出有上傳附件的工作日誌，可以查詢、篩選並直接瀏覽照片與文件。
// 資料沿用工作日誌已載入的日誌與附件清單，不另外查詢；每個檔案的查看權限仍由 Gateway 與資料庫檢查。
const WORK_LOG_FILE_KINDS=[['image','照片'],['pdf','PDF'],['other','文件與其他']];
function workLogFileKind(row){
 const type=String(row.mime_type||'').toLowerCase(),name=workLogAttachmentName(row).toLowerCase();
 if(type.startsWith('image/')||/\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?)$/.test(name))return 'image';
 return type==='application/pdf'||name.endsWith('.pdf')?'pdf':'other';
}
function workLogFileUploader(row){return row.uploaded_by_name||(row.uploaded_by===state.currentUser?.username&&state.currentUser.display_name)||row.uploaded_by||'上傳者不明';}
// 每筆日誌一列；檔案類型與上傳者篩選、以及只符合檔名的關鍵字，會記下符合的檔案，開啟時從第一個符合的檔案開始。
function workLogFileRows({term='',kind='',uploader='',type='',from='',to='',customerMatches=()=>true}={}){
 const ids=new Set((state.siteData.assets||[]).map(row=>row.work_log_id).filter(Boolean)),rows=[];
 for(const log of state.siteData.logs){
  if(!ids.has(log.id)||(type&&log.work_type!==type)||(from&&String(log.log_date||'')<from)||(to&&String(log.log_date||'')>to))continue;
  const files=workLogAttachments(log.id);if(!files.length)continue;
  const project=byId(state.projects,log.projectId),customer=byId(state.customers,project?.customerId||log.customer_id||log.customerId);
  if(!customerMatches(customer?.id||'',workLogDepartmentId(log,project)))continue;
  let matched=files.filter(file=>(!kind||workLogFileKind(file)===kind)&&(!uploader||file.uploaded_by===uploader));
  const row={...log,project:project?.name||log.title||'已刪除工作內容',projectCode:project?.code||'',customer:customer?.name||'—',customerCategoryLabel:customerCategoryLabel(customer?.category),workTypeLabel:workTypeLabel(log.work_type),workerLabels:workLogWorkerLabels(log)};
  if(term&&!matches([row.log_date,formatDate(row.log_date),row.customer,row.customerCategoryLabel,row.project,row.projectCode,row.workTypeLabel,row.workerLabels,row.summary],term))
   matched=matched.filter(file=>matches([workLogAttachmentName(file),file.description,file.uploaded_by,workLogFileUploader(file)],term));
  if(!matched.length)continue;
  rows.push({...row,fileCount:files.length,matchedCount:matched.length,firstFile:matched[0].id,uploaders:[...new Set(files.map(workLogFileUploader))].join('、'),uploadedAt:files[0].uploaded_at||'',
   kinds:WORK_LOG_FILE_KINDS.map(([code,label])=>[label,files.filter(file=>workLogFileKind(file)===code).length]).filter(([,count])=>count).map(([label,count])=>`${label} ${count}`)});
 }
 return rows;
}
function renderWorkLogFiles(){
 const body=document.querySelector('#workLogFileTable');if(!body)return;
 const value=id=>document.querySelector('#workLogFileFilter'+id).value,control=tableState.worklogfile;
 syncCustomerFilterGroup('workLogFileFilter');
 refreshFilterOptions('#workLogFileFilterType',PROJECT_WORK_TYPES.map(([,label,stored])=>[stored,label]),'所有工作類型');
 const uploaders=new Map(state.siteData.logs.length?(state.siteData.assets||[]).filter(row=>row.work_log_id&&row.upload_status==='uploaded'&&row.uploaded_by).map(row=>[row.uploaded_by,workLogFileUploader(row)]):[]);
 refreshFilterOptions('#workLogFileFilterUploader',[...uploaders].sort((a,b)=>a[1].localeCompare(b[1],'zh-Hant')),'所有上傳者');
 const rows=sortRows(workLogFileRows({term:control.search,kind:value('Kind'),uploader:value('Uploader'),type:value('Type'),from:value('From'),to:value('To'),customerMatches:(customer,department)=>customerFilterMatches('workLogFileFilter',customer,department)}),control.sortKey||'log_date',control.direction||'desc'),page=tablePage('worklogfile',rows);
 body.innerHTML=page.rows.map(row=>`<tr data-work-log-file-row="${esc(row.id)}" data-first-file="${esc(row.firstFile)}" tabindex="0" title="雙擊瀏覽附件；手機點一下或按 Enter 開啟"><td>${esc(row.log_date||'—')}</td><td><strong>${esc(row.customer)}</strong><small>${esc(row.customerCategoryLabel)}</small></td><td><strong>${esc(row.project)}</strong>${workLogHiddenBadge(row.id)}</td><td><span class="pill">${esc(row.workTypeLabel)}</span></td><td>${row.kinds.map(kind=>`<strong>${esc(kind)}</strong>`).join('')}${row.matchedCount<row.fileCount?`<small>符合條件 ${row.matchedCount} 個</small>`:''}</td><td>${esc(row.uploaders)}</td><td>${row.uploadedAt?`${esc(formatDate(row.uploadedAt))}<small>${esc(new Date(row.uploadedAt).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',hour12:false}))}</small>`:'—'}</td><td class="actions"><button type="button" class="outline" data-work-log-files="${esc(row.id)}" data-first-file="${esc(row.firstFile)}">瀏覽附件</button><button type="button" class="outline" data-edit-work-log="${esc(row.id)}">查看日誌</button></td></tr>`).join('')
  ||emptyRow(8,uploaders.size?'沒有符合條件的日誌附件':'目前沒有上傳附件的工作日誌');
 const files=rows.reduce((sum,row)=>sum+row.matchedCount,0);
 renderPagination('worklogfile','workLogFilePagination',page.total,`共 ${page.total} 筆工作日誌、${files} 個附件`);
}
(()=>{
 const page=document.querySelector('#worklogfiles');if(!page)return;
 const refresh=()=>{tableState.worklogfile.page=1;renderWorkLogFiles();};
 const open=target=>{const row=target.closest('[data-work-log-file-row]');if(row)openWorkLogAttachments(row.dataset.workLogFileRow,row.dataset.firstFile);};
 const control=target=>target.closest('button,a,input,select,textarea,label');
 document.querySelector('#workLogFileSearch').addEventListener('input',event=>setSearch('worklogfile',event.target.value,renderWorkLogFiles));
 document.addEventListener('change',event=>{if(event.target.id?.startsWith('workLogFileFilter'))refresh();});
 page.addEventListener('dblclick',event=>{if(!control(event.target))open(event.target);});
 page.addEventListener('click',event=>{if((event.pointerType==='touch'||matchMedia('(pointer: coarse)').matches)&&!control(event.target))open(event.target);});
 page.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target.matches('tr[data-work-log-file-row]')){event.preventDefault();open(event.target);}});
 renderWorkLogFiles();
})();
