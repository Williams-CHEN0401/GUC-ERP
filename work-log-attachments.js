// 工作日誌附件：在「附件」視窗列出此日誌已上傳的檔案；看得到日誌的人都可以檢視、下載原檔，上傳者與管理員可以刪除誤上傳的檔案。
// 這裡只決定要不要顯示按鈕，檢視與刪除的權限一律由 Gateway 與資料庫檢查。
// 刪除後 ERP 與案場承攬系統不再顯示，紀錄與 NAS 原檔保留（與工程圖的刪除相同）。
const WORK_LOG_ATTACHMENT_TIMEOUT_MS=90000,WORK_LOG_ATTACHMENT_CACHE=5;
// 已刪除附件的版本：背景重新載入可能帶回刪除前的清單，版本沒有更新的同一筆不再顯示（同名覆蓋上傳會產生較新的版本）。
const removedWorkLogAttachments=new Map(),freshWorkLogAttachments=new Set();

function workLogAttachments(logId){
 return (state.siteData.assets||[]).filter(row=>row.work_log_id===logId&&row.upload_status==='uploaded'&&!(Number(row.row_version)<=removedWorkLogAttachments.get(row.id)))
  .sort((a,b)=>String(b.uploaded_at||'').localeCompare(String(a.uploaded_at||''))||String(a.original_name||'').localeCompare(String(b.original_name||''),'zh-Hant',{numeric:true}));
}
function canDeleteWorkLogAttachment(row){return (canAdmin()||(!!row.uploaded_by&&row.uploaded_by===state.currentUser?.username))&&canModule('site')&&canModule('equipment','CREATE');}
function workLogAttachmentName(row){return row.original_name||row.title||'附件';}
function workLogAttachmentMeta(row){
 const uploader=row.uploaded_by===state.currentUser?.username?'您上傳':row.uploaded_by_name||row.uploaded_by||'上傳者不明';
 return [formatBytes(row.file_size),uploader,formatDateTime(row.uploaded_at),row.description].filter(Boolean).join(' · ');
}
function workLogAttachmentSection(logId){
 const rows=workLogAttachments(logId),fresh=rows.filter(row=>freshWorkLogAttachments.has(row.id)).length,limited=rows.some(row=>!canDeleteWorkLogAttachment(row));
 const hint=!rows.length?'還沒有附件。上傳後會列在這裡，可以檢視內容，也可以刪除自己誤上傳的檔案。'
  :fresh?`剛上傳 ${fresh} 個檔案，請檢視內容；傳錯了可以直接刪除，確認無誤後關閉視窗即可。`:'可以檢視內容，也可以刪除自己誤上傳的檔案。';
 return `<section class="work-log-attachments span-2" id="workLogAttachments" data-attachment-log="${esc(logId)}" aria-label="已上傳的附件"><h3>已上傳的附件（${rows.length}）</h3><p>${hint}${limited?'其他人上傳的檔案，只有上傳者或管理員可以刪除。':''}</p>${rows.length?`<ul>${rows.map(row=>`<li${freshWorkLogAttachments.has(row.id)?' class="is-new"':''}><div><strong>${esc(workLogAttachmentName(row))}</strong>${freshWorkLogAttachments.has(row.id)?'<em>剛上傳</em>':''}<small>${esc(workLogAttachmentMeta(row))}</small></div><div class="work-log-attachment-actions"><button type="button" class="outline" data-attachment-view="${esc(row.id)}" aria-label="檢視「${esc(workLogAttachmentName(row))}」">檢視</button>${canDeleteWorkLogAttachment(row)?`<button type="button" class="outline work-log-attachment-delete" data-attachment-remove="${esc(row.id)}" aria-label="刪除「${esc(workLogAttachmentName(row))}」">刪除</button>`:''}</div></li>`).join('')}</ul>`:''}</section>`;
}
function renderWorkLogAttachments(){
 const host=document.querySelector('#workLogAttachments');if(!host)return;
 const list=host.querySelector('ul'),scroll=list?.scrollTop||0;
 host.outerHTML=workLogAttachmentSection(host.dataset.attachmentLog);
 const next=document.querySelector('#workLogAttachments ul');if(next)next.scrollTop=scroll;
}
function refreshWorkLogAttachmentLists(){renderWorkLogAttachments();renderWorkLogs();if(typeof renderWorkLogFiles==='function')renderWorkLogFiles();}
// 資料庫已登記的附件直接放進目前的清單，不必等整份工作日誌重新載入。
function rememberWorkLogAttachments(saved){
 const rows=(Array.isArray(saved)?saved:[]).filter(row=>row?.id&&row.work_log_id);if(!rows.length)return;
 const ids=new Set(rows.map(row=>row.id));
 for(const id of ids)freshWorkLogAttachments.add(id);
 state.siteData.assets=[...rows.map(row=>({...row,siteId:row.site_id||'',projectId:row.project_id||'',contractServiceTypeId:row.contract_service_type_id||''})),...(state.siteData.assets||[]).filter(row=>!ids.has(row.id))];
}
// 上傳完成後視窗留在原處：清空已選檔案，並捲到清單讓上傳者馬上確認內容。
function finishWorkLogAttachmentUpload(form){
 const files=form.elements.files;if(files)files.value='';
 delete form._nasBatch;
 const summary=form.querySelector('#attachmentFileSummary'),submit=form.querySelector('button[type="submit"]');
 if(summary)summary.textContent='尚未選擇檔案';if(submit)submit.textContent='檢查並上傳';
 refreshWorkLogAttachmentLists();
 document.querySelector('#workLogAttachments')?.scrollIntoView?.({behavior:'smooth',block:'start'});
}
async function fetchWorkLogAttachment(id,signal){
 const response=await fetch(`${NAS_API_ENDPOINT}?mode=work_log_attachment&asset_id=${encodeURIComponent(id)}`,{headers:{Authorization:`Bearer ${accessToken}`},cache:'no-store',signal});
 if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'附件讀取失敗，請稍後再試。');}
 return response.blob();
}
async function removeWorkLogAttachment(row){
 const name=workLogAttachmentName(row);
 if(!confirm(`刪除附件「${name}」？\n刪除後，ERP 與案場承攬系統都不會再顯示這個檔案，無法在畫面上還原；需要時請重新上傳。\n刪除紀錄與 NAS 上的原檔會保留。`))return false;
 let response;
 try{response=await apiRequest({operation:'delete_work_log_attachment',payload:{id:row.id,row_version:Number(row.row_version)}});}
 catch(error){
  // 清單已過期（例如同名檔案被覆蓋或已刪除）：重新載入後再讓使用者確認一次。進行中的載入可能是較舊的資料，先等它結束。
  if([404,409].includes(error.status))Promise.resolve(scopeRequests.get('worklogs')).catch(()=>{}).then(()=>loadScope('worklogs',{force:true,silent:true})).then(renderWorkLogAttachments,()=>{});
  throw error;
 }
 const saved=response?.result||response;
 removedWorkLogAttachments.set(row.id,Number(saved?.row_version)||Number(row.row_version));freshWorkLogAttachments.delete(row.id);
 state.siteData.assets=(state.siteData.assets||[]).filter(asset=>asset.id!==row.id);
 refreshWorkLogAttachmentLists();
 showToast(`附件「${name}」已刪除。`);
 return true;
}

(()=>{
 if(!globalThis.HTMLDialogElement)return;
 const dialogs=new Set();
 function openViewer(logId,firstId){
  const d=document.createElement('dialog'),cache=new Map(),urls=new Set(),opener=document.activeElement;
  let current='',controller=null,deleting=false;
  d.className='storage-dialog item-photo-dialog';d.setAttribute('aria-label','檢視附件');
  d.innerHTML='<header class="modal-head"><h2>檢視附件</h2><button type="button" class="item-photo-close" data-attachment-close aria-label="關閉" title="關閉">×</button></header><div class="storage-dialog-body"><p class="item-photo-title"><b></b><small></small></p><label class="work-log-attachment-picker" hidden>選擇檔案<select data-attachment-pick></select></label><div data-attachment-stage aria-live="polite"></div><div class="item-photo-buttons work-log-attachment-buttons"><button type="button" class="outline" data-attachment-step="-1">上一個</button><button type="button" class="outline" data-attachment-step="1">下一個</button><button type="button" class="outline" data-attachment-download>下載原檔</button><button type="button" class="outline storage-danger" data-attachment-delete>刪除</button></div></div>';
  document.body.append(d);dialogs.add(d);
  const $=selector=>d.querySelector(selector),stage=$('[data-attachment-stage]');
  const rows=()=>workLogAttachments(logId);
  const message=(text,extra='')=>{stage.innerHTML=`<p class="item-photo-none">${esc(text)}</p>${extra}`;};
  const objectUrl=blob=>{const url=URL.createObjectURL(blob);urls.add(url);return url;};
  function controls(){
   const list=rows(),index=list.findIndex(row=>row.id===current),row=list[index];
   const picker=$('[data-attachment-pick]'),options=list.map((item,i)=>`<option value="${esc(item.id)}">${i+1}. ${esc(workLogAttachmentName(item))}</option>`).join('');
   if(picker.innerHTML!==options)picker.innerHTML=options;
   picker.value=current;picker.disabled=deleting;picker.closest('label').hidden=list.length<2;
   $('[data-attachment-step="-1"]').disabled=deleting||index<=0;$('[data-attachment-step="1"]').disabled=deleting||index<0||index>=list.length-1;
   $('[data-attachment-download]').disabled=deleting||!cache.has(current);
   $('[data-attachment-delete]').hidden=!row||!canDeleteWorkLogAttachment(row);$('[data-attachment-delete]').disabled=deleting;
   $('.item-photo-title b').textContent=row?workLogAttachmentName(row):'';
   $('.item-photo-title small').textContent=row?`${list.length>1?`第 ${index+1}／${list.length} 個 · `:''}${workLogAttachmentMeta(row)}`:'';
  }
  async function draw(row,blob){
   const type=blob.type.split(';')[0],download='此格式無法直接預覽，請按「下載原檔」後開啟。';
   if(type==='application/pdf'){message('PDF 會在新分頁開啟。','<div class="item-photo-buttons work-log-attachment-buttons"><button type="button" class="outline" data-attachment-pdf>開啟 PDF</button></div>');return;}
   if(!type.startsWith('image/')){message(download);return;}
   // 網站安全政策只允許 data: 圖片；HEIC 是否能顯示由瀏覽器決定，不能顯示時改為下載。
   const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('附件讀取失敗，請稍後再試。'));reader.readAsDataURL(blob);});
   if(current!==row.id||!d.open)return;
   const figure=document.createElement('figure'),image=document.createElement('img');
   figure.className='item-photo-view';image.alt=workLogAttachmentName(row);
   image.onerror=()=>{if(current===row.id)message(download);};
   image.src=data;figure.append(image);stage.replaceChildren(figure);
  }
  async function show(id){
   const row=rows().find(item=>item.id===id);
   if(!row){d.close();return;}
   controller?.abort();current=id;controls();
   let blob=cache.get(id);
   if(!blob){
    message('正在從 NAS 讀取附件…');
    const request=controller=new AbortController(),timer=setTimeout(()=>request.abort(),WORK_LOG_ATTACHMENT_TIMEOUT_MS);
    try{
     blob=await fetchWorkLogAttachment(id,request.signal);
     cache.set(id,blob);while(cache.size>WORK_LOG_ATTACHMENT_CACHE)cache.delete(cache.keys().next().value);
    }catch(error){
     if(current===id&&d.open&&controller===request){message(error.name==='AbortError'?'附件讀取逾時，請稍後再試。':error.message);controls();}
     return;
    }finally{clearTimeout(timer);}
    if(current!==id||!d.open)return;
   }
   controls();
   try{await draw(row,blob);}catch(error){if(current===id)message(error.message);}
  }
  d.addEventListener('click',async event=>{
   const button=event.target.closest('button');if(!button||button.disabled)return;
   if(button.matches('[data-attachment-close]')){d.close();return;}
   const list=rows(),index=list.findIndex(row=>row.id===current),row=list[index];
   if(button.matches('[data-attachment-step]')){const next=list[index+Number(button.dataset.attachmentStep)];if(next)await show(next.id);return;}
   if(!row)return;
   if(button.matches('[data-attachment-download]')){const link=document.createElement('a');link.href=objectUrl(cache.get(current));link.download=workLogAttachmentName(row);link.click();return;}
   if(button.matches('[data-attachment-pdf]')){
    const viewer=window.open('about:blank','_blank');
    if(!viewer){showToast('請允許此網站開啟新分頁，或使用「下載原檔」。','PDF 未開啟');return;}
    viewer.opener=null;viewer.location.replace(objectUrl(cache.get(current)));return;
   }
   if(button.matches('[data-attachment-delete]')){
    deleting=true;controls();
    try{
     if(await removeWorkLogAttachment(row)){
      cache.delete(row.id);const left=rows(),next=left[Math.min(index,left.length-1)];deleting=false;
      if(next)await show(next.id);else d.close();
     }
    }catch(error){showToast(error.message,'附件未刪除');}
    finally{deleting=false;if(d.open)controls();}
   }
  });
  d.addEventListener('change',event=>{if(event.target.matches('[data-attachment-pick]'))show(event.target.value);});
  d.addEventListener('cancel',event=>{if(deleting)event.preventDefault();});
  d.addEventListener('close',()=>{
   controller?.abort();dialogs.delete(d);d.remove();
   // 新分頁的 PDF 與下載需要一點時間讀取，稍後再釋放。
   setTimeout(()=>{for(const url of urls)URL.revokeObjectURL(url);},300000);
   const back=opener?.isConnected?opener:document.querySelector(`[data-attachment-view="${CSS.escape(current)}"]`);back?.focus?.({preventScroll:true});
  });
  d.showModal();show(firstId);
 }
 // 日誌附件分頁與工作日誌的操作選單共用同一個檢視視窗。
 globalThis.openWorkLogAttachments=(logId,firstId='')=>{
  const first=firstId||workLogAttachments(logId)[0]?.id;
  if(first)openViewer(logId,first);else showToast('這筆工作日誌目前沒有附件，請重新整理。','沒有附件');
 };
 document.addEventListener('click',event=>{
  const button=event.target.closest('[data-work-log-files]');if(button)openWorkLogAttachments(button.dataset.workLogFiles,button.dataset.firstFile);
 });
 document.addEventListener('click',async event=>{
  const button=event.target.closest('#workLogAttachments [data-attachment-view],#workLogAttachments [data-attachment-remove]');if(!button)return;
  const logId=button.closest('#workLogAttachments').dataset.attachmentLog,id=button.dataset.attachmentView||button.dataset.attachmentRemove,row=workLogAttachments(logId).find(item=>item.id===id);
  if(!row){renderWorkLogAttachments();return;}
  if(button.dataset.attachmentView){openViewer(logId,id);return;}
  button.disabled=true;
  try{await removeWorkLogAttachment(row);}catch(error){showToast(error.message,'附件未刪除');}finally{button.disabled=false;}
 });
 window.addEventListener('guc:session-changed',()=>{removedWorkLogAttachments.clear();freshWorkLogAttachments.clear();for(const d of [...dialogs])d.close();});
})();
