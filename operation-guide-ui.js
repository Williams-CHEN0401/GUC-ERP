// 「操作說明」按鈕與視窗：帶有 data-operation-guide 的按鈕會開啟 operation-guides.js 的對應內容。
// 視窗使用瀏覽器原生 dialog，可疊在表單、清冊、昇位圖與全螢幕工程圖之上，關閉後回到原本的畫面與輸入內容。
(root=>{
'use strict';
const document=root.document,esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const guides=()=>root.GucOperationGuides||[],find=id=>guides().find(guide=>guide.id===id);
const PAGES=[['worklogs','工作日誌'],['worklogfiles','日誌附件'],['projects','工作內容'],['materials','工作內容報表'],['staffreports','員工回報']];
// 有頁籤的畫面：按鈕開啟目前頁籤的說明，找不到時使用按鈕本身的說明。
const picked=(selector,key)=>document.querySelector(selector)?.dataset[key];
const CURRENT={
 report:()=>({materials:'report-materials',workers:'report-workers'})[picked('[data-report-tab][aria-selected="true"]','reportTab')],
 riser:()=>({topology:'topology',links:'riser-links',specs:'riser-specs',checks:'riser-checks',versions:'riser-versions'})[picked('[data-riser-tab][aria-pressed="true"]','riserTab')],
 drawings:()=>({history:'equipment-progress'})[picked('#modalForm [data-drawing-tab][aria-selected="true"]','drawingTab')],
};
// 共用表單視窗（#simpleModal）依內容決定說明；不屬於工作管理的表單不顯示按鈕。
const MODALS={workLogModal:'worklog-form',projectModal:'project-form',constructionPlanListModal:'planning',constructionPlanEditModal:'plan-edit',constructionDrawingModal:'drawings'};
const modalGuide=modal=>modal.dataset.type==='attachmentModal'?modal.dataset.workLogId?'attachments':'':MODALS[modal.dataset.type]||'';
const list=(tag,rows)=>`<${tag}>${rows.map(row=>`<li>${esc(row)}</li>`).join('')}</${tag}>`;
function render(guide){
 return `<p class="operation-guide-summary">${esc(guide.summary)}</p>${guide.access?`<p class="operation-guide-access"><b>使用權限</b>${esc(guide.access)}</p>`:''}`+
  guide.sections.map(section=>`<section><h3>${esc(section.title)}</h3>${section.steps?list('ol',section.steps):list('ul',section.points)}</section>`).join('');
}
// 說明選單只列出目前帳號可以開啟的分頁（沿用既有頁面權限）；正在看的說明一定會列出。
function topics(current){
 const allowed=page=>typeof canPage!=='function'||canPage(page);
 return PAGES.map(([page,label])=>{const rows=guides().filter(guide=>guide.page===page&&(guide.id===current||allowed(page)));
  return rows.length?`<optgroup label="${esc(label)}">${rows.map(guide=>`<option value="${esc(guide.id)}"${guide.id===current?' selected':''}>${esc(guide.title)}</option>`).join('')}</optgroup>`:'';}).join('');
}
let dialog=null;
function build(){
 dialog=document.createElement('dialog');dialog.className='tool-modal operation-guide-dialog';dialog.setAttribute('aria-labelledby','operationGuideTitle');
 dialog.innerHTML='<header class="modal-head"><div><h2 id="operationGuideTitle"></h2><p data-operation-guide-where></p></div><button type="button" class="operation-guide-close" data-operation-guide-close aria-label="關閉操作說明">×</button></header>'+
  '<label class="operation-guide-topics">說明主題<select data-operation-guide-topic></select></label><div class="operation-guide-body" data-operation-guide-body tabindex="0" role="region" aria-labelledby="operationGuideTitle"></div>';
 document.body.append(dialog);
 dialog.querySelector('select').addEventListener('change',event=>show(event.target.value));
 dialog.addEventListener('click',event=>{if(event.target===dialog||event.target.closest('[data-operation-guide-close]'))dialog.close();});
 // 在說明視窗按 Esc 只關閉說明，不影響後面的表單或視窗。
 dialog.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation();});
}
function show(id){
 const guide=find(id);if(!guide)return;
 dialog.querySelector('#operationGuideTitle').textContent=`操作說明：${guide.title}`;
 dialog.querySelector('[data-operation-guide-where]').textContent=guide.where;
 dialog.querySelector('select').innerHTML=topics(id);
 const body=dialog.querySelector('[data-operation-guide-body]');body.innerHTML=render(guide);body.scrollTop=0;
}
function open(id){
 const target=find(CURRENT[id]?.())?CURRENT[id]():id;if(!find(target))return;
 if(!dialog)build();show(target);if(!dialog.open)dialog.showModal();dialog.querySelector('[data-operation-guide-body]').focus();
}
// 在擷取階段處理並停止傳遞，按鈕放在任何表單或視窗內都不會觸發該處原有的動作。
document.addEventListener('click',event=>{
 const button=event.target.closest?.('[data-operation-guide]');if(!button)return;
 event.preventDefault();event.stopPropagation();open(button.dataset.operationGuide);
},true);
const modal=document.querySelector('#simpleModal'),modalButton=modal?.querySelector('[data-operation-guide]');
if(modalButton){
 const sync=()=>{const id=modalGuide(modal);modalButton.hidden=!id;modalButton.dataset.operationGuide=id;};
 new MutationObserver(sync).observe(modal,{attributes:true,attributeFilter:['class','data-type','data-work-log-id']});sync();
}
root.GucOperationGuideUI=Object.freeze({open,render,modalGuide});
})(globalThis);
