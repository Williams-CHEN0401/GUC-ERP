// 品項照片：即時庫存、倉儲配置、取貨與進貨共用的縮圖，以及查看／拍照上傳／管理照片的視窗。
// 其他畫面只呼叫 itemPhotoThumb()／itemPhotoCell()；縮圖進入畫面才分批讀取，原圖在點開時才讀取。
const ITEM_PHOTO_KINDS=[['box','外箱'],['label','型號標籤'],['product','實物'],['other','其他']];
const ITEM_PHOTO={max:8,side:1600,bytes:900_000,thumbSide:240,thumbBytes:39_000,batch:24,sourceBytes:40_000_000};
const itemPhotoThumbs=new Map();
let itemPhotoIndexSource=null,itemPhotoIndexMap=new Map();
function itemPhotoIndex(){
 const source=state.itemPhotos?.summary||null;
 if(source!==itemPhotoIndexSource){itemPhotoIndexSource=source;itemPhotoIndexMap=new Map((source||[]).map(r=>[r.inventory_item_id,{photoId:r.photo_id,count:Number(r.count)||0}]));}
 return itemPhotoIndexMap;
}
const itemPhotoKindLabel=kind=>ITEM_PHOTO_KINDS.find(([code])=>code===kind)?.[1]||'其他';
// 縮圖。link：可點開（按鈕）；放在按鈕或勾選列內時用 link:false。small：小圖。empty：沒有照片時仍保留位置（可新增的人顯示「＋照片」）。
function itemPhotoThumb(itemId,{link=true,small=false,empty=true}={}){
 if(!itemId)return '';
 const item=byId(state.inventory||[],itemId),info=state.itemPhotos?itemPhotoIndex().get(itemId):null,name=item?.name||'品項';
 if(!state.itemPhotos&&item&&typeof requestItemPhotos==='function')requestItemPhotos();
 const slot=`data-photo-slot="${esc(itemId)}" data-photo-mode="${[link?'link':'',small?'small':'',empty?'empty':''].filter(Boolean).join(' ')}" data-photo-key="${info?esc(`${info.photoId}:${info.count}`):state.itemPhotos?'none':''}"`;
 if(info){
  const url=itemPhotoThumbs.get(info.photoId),image=`<img alt="" data-photo-thumb="${esc(info.photoId)}"${url?` src="${url}"`:''}>`,count=info.count>1&&!small?`<span class="item-photo-count" aria-hidden="true">${info.count}</span>`:'';
  return link?`<button type="button" class="item-photo-thumb" ${slot} data-item-photo="${esc(itemId)}" aria-label="查看「${esc(name)}」的照片（${info.count} 張）" title="查看照片">${image}${count}</button>`:`<span class="item-photo-thumb${small?' is-small':''}" ${slot} aria-hidden="true">${image}${count}</span>`;
 }
 if(!item||!state.itemPhotos||!empty)return `<span hidden ${slot}></span>`;
 if(link&&canModule('inventory','CREATE'))return `<button type="button" class="item-photo-thumb is-empty" ${slot} data-item-photo="${esc(itemId)}" aria-label="新增「${esc(name)}」的照片" title="新增照片">＋<wbr>照片</button>`;
 return `<span class="item-photo-thumb is-empty is-static" ${slot} aria-hidden="true">無<wbr>照片</span>`;
}
// 清單的名稱欄：左邊縮圖、右邊原本的內容。
function itemPhotoCell(itemId,html){return state.itemPhotos?`<div class="item-photo-cell">${itemPhotoThumb(itemId)}<div>${html}</div></div>`:html;}
// 品項明細（修改品項視窗）的照片區塊。
function itemPhotoDetailHtml(item){
 const count=itemPhotoIndex().get(item.id)?.count||0,canAdd=canModule('inventory','CREATE');
 return `${itemPhotoThumb(item.id)}<div class="item-photo-detail-text"><b>照片（${count}）</b><small>${count?'倉儲配置、取貨與進貨會顯示主要照片。':'尚無照片。拍外箱、型號標籤或實物，方便大家辨識。'}</small></div>${count||canAdd?`<button type="button" class="outline" data-item-photo="${esc(item.id)}">${count?'查看照片':'新增照片'}</button>`:''}`;
}
// 依長邊縮小後的尺寸（不放大）。
function itemPhotoSize(width,height,side){const scale=Math.min(1,side/Math.max(width,height));return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};}
const itemPhotoBase64Bytes=value=>Math.floor(value.length/4)*3-(value.endsWith('==')?2:value.endsWith('=')?1:0);
// 新照片預設的內容：先補還沒有的外箱、型號標籤、實物。
const itemPhotoNextKind=photos=>['box','label','product'].find(kind=>!photos.some(p=>p.kind===kind))||'other';

(()=>{
 const pending=new Set(),requested=new Set(),seen=new WeakSet(),fullImages=new Map(),dialogs=new Set();
 let timer=0,scheduled=false,generation=0,loading=false,attempted=false,opener=null;
 const read=filters=>apiRequest({method:'GET',scope:'item_photos',aliasFilters:filters}).then(result=>result.item_photos||{});
 const readable=()=>['inventory','purchases','pickups'].some(module=>canModule(module));

 // 縮圖分批讀取：只讀進入畫面的縮圖，讀過的留在記憶體。
 function paint(ids){for(const id of ids){const url=itemPhotoThumbs.get(id);if(url)document.querySelectorAll(`img[data-photo-thumb="${CSS.escape(id)}"]`).forEach(img=>{if(img.getAttribute('src')!==url)img.src=url;});}}
 async function flush(){
  timer=0;const ids=[...pending].slice(0,ITEM_PHOTO.batch),run=generation;ids.forEach(id=>{pending.delete(id);requested.add(id);});
  if(pending.size)timer=setTimeout(flush,40);
  if(!ids.length)return;
  try{const result=await read({photo_ids:ids.join(',')});if(run!==generation)return;for(const t of result.thumbs||[])itemPhotoThumbs.set(t.id,`data:image/jpeg;base64,${t.data}`);paint(ids);}
  catch{/* 讀取失敗時保留空白縮圖，重新顯示畫面會再讀一次 */}
  finally{ids.forEach(id=>requested.delete(id));}
 }
 function want(img){const id=img.dataset.photoThumb;if(itemPhotoThumbs.has(id)){paint([id]);return;}if(!requested.has(id))pending.add(id);if(pending.size&&!timer)timer=setTimeout(flush,40);}
 const visible=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){visible.unobserve(entry.target);want(entry.target);}},{rootMargin:'200px'}):null;
 function scan(){scheduled=false;for(const img of document.querySelectorAll('img[data-photo-thumb]:not([src])'))if(!seen.has(img)){seen.add(img);visible?visible.observe(img):want(img);}}
 new MutationObserver(()=>{if(!scheduled){scheduled=true;requestAnimationFrame(scan);}}).observe(document.body,{childList:true,subtree:true});

 // 目前頁面的資料範圍沒有帶照片摘要時（例如從工作日誌登錄取貨），第一次需要縮圖才補讀一次。
 window.requestItemPhotos=()=>{
  if(attempted||loading||state.itemPhotos||!readable())return;
  loading=attempted=true;const run=generation;
  read({}).then(result=>{if(run!==generation||state.itemPhotos)return;state.itemPhotos=result;refreshItemPhotoSlots();}).catch(()=>{}).finally(()=>{loading=false;});
 };
 // 照片有變動時就地更新畫面上的縮圖，不重畫清單，捲動位置與填寫中的表單不受影響。
 window.refreshItemPhotoSlots=(itemId='')=>{
  for(const old of document.querySelectorAll(itemId?`[data-photo-slot="${CSS.escape(itemId)}"]`:'[data-photo-slot]')){
   const mode=(old.dataset.photoMode||'').split(' '),box=document.createElement('template');
   box.innerHTML=itemPhotoThumb(old.dataset.photoSlot,{link:mode.includes('link'),small:mode.includes('small'),empty:mode.includes('empty')});
   const next=box.content.firstElementChild;if(!next||next.dataset.photoKey===old.dataset.photoKey)continue;
   if(old===opener)opener=next;old.replaceWith(next);
  }
  refreshItemModalPhotos();
 };
 function refreshItemModalPhotos(){
  const modal=document.querySelector('#simpleModal'),form=document.querySelector('#modalForm');if(!modal||!form)return;
  const item=modal.dataset.type==='itemModal'&&state.itemPhotos?byId(state.inventory||[],modal.dataset.id):null;
  let section=form.querySelector('[data-item-photo-detail]');
  if(!item){section?.remove();return;}
  const key=`${item.id}|${JSON.stringify(itemPhotoIndex().get(item.id)||null)}`;
  if(!section){section=document.createElement('section');section.dataset.itemPhotoDetail='';section.className='span-2 item-photo-detail';section.setAttribute('aria-label','照片');const before=form.querySelector('[data-item-storage]')||form.querySelector(':scope > .form-submit');before?before.before(section):form.append(section);}
  if(section.dataset.key!==key){section.dataset.key=key;section.innerHTML=itemPhotoDetailHtml(item);}
 }
 function applyPhotos(itemId,photos){
  const rest=(state.itemPhotos?.summary||[]).filter(r=>r.inventory_item_id!==itemId),first=photos.find(p=>p.is_primary)||photos[0];
  state.itemPhotos={...(state.itemPhotos||{}),summary:first?[...rest,{inventory_item_id:itemId,photo_id:first.id,count:photos.length}]:rest};
  refreshItemPhotoSlots(itemId);
 }

 // 照片在瀏覽器縮小並重新輸出為 JPEG：加快上傳，也不保留拍攝地點等資訊。
 async function decode(file){
  if(file.size>ITEM_PHOTO.sourceBytes)throw Error('檔案超過 40 MB，請改用較小的照片。');
  try{return await createImageBitmap(file,{imageOrientation:'from-image'});}catch{/* 改用圖片元素讀取 */}
  const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('無法讀取檔案。'));reader.readAsDataURL(file);});
  const image=new Image();image.src=url;
  try{await image.decode();}catch{throw Error('無法讀取這個圖片格式，請改用 JPG 或 PNG。');}
  return image;
 }
 function draw(source,side,limit,quality){
  const from={width:source.naturalWidth||source.width,height:source.naturalHeight||source.height};if(!from.width||!from.height)throw Error('無法讀取這張照片。');
  const size=itemPhotoSize(from.width,from.height,side),canvas=document.createElement('canvas');Object.assign(canvas,size);
  const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,size.width,size.height);context.imageSmoothingQuality='high';context.drawImage(source,0,0,size.width,size.height);
  for(let q=quality;q>=0.3;q-=0.1){const data=canvas.toDataURL('image/jpeg',q).split(',')[1]||'';if(data&&itemPhotoBase64Bytes(data)<=limit)return data;}
  throw Error('照片內容過於複雜，無法縮小到可上傳的大小。');
 }
 async function shrink(file){const source=await decode(file);try{return {image:draw(source,ITEM_PHOTO.side,ITEM_PHOTO.bytes,0.85),thumb:draw(source,ITEM_PHOTO.thumbSide,ITEM_PHOTO.thumbBytes,0.75)};}finally{source.close?.();}}

 async function fullImage(id){
  if(fullImages.has(id))return fullImages.get(id);
  const run=generation,photo=(await read({photo_id:id})).photo,url=`data:image/jpeg;base64,${photo.data}`;
  if(run===generation){fullImages.set(id,url);while(fullImages.size>10)fullImages.delete(fullImages.keys().next().value);}
  return url;
 }

 function openItemPhotos(itemId){
  const item=byId(state.inventory||[],itemId);if(!item)return;
  const can={create:canModule('inventory','CREATE'),update:canModule('inventory','UPDATE'),remove:canModule('inventory','DELETE')},touch=matchMedia('(pointer:coarse)').matches;
  let photos=null,selected='',saving=false;const run=generation;
  opener=document.activeElement;
  const d=document.createElement('dialog');d.className='storage-dialog item-photo-dialog';d.setAttribute('aria-label',`${item.name}的照片`);
  d.innerHTML=`<header class="modal-head"><h2>品項照片</h2><button type="button" class="item-photo-close" data-photo-close aria-label="關閉" title="關閉">×</button></header><div class="storage-dialog-body"><p class="item-photo-title"><b>${esc(item.name)}</b><small>${esc([item.code,item.category,[item.brand,item.model].filter(Boolean).join(' ')].filter(Boolean).join('｜'))}</small></p><div data-photo-body><p class="storage-hint">照片讀取中…</p></div>${can.create?`<div class="storage-form item-photo-upload"><label>新照片的內容<select data-photo-new-kind>${ITEM_PHOTO_KINDS.map(([code,label])=>`<option value="${code}">${label}</option>`).join('')}</select></label><div class="item-photo-buttons">${touch?'<button type="button" class="primary" data-photo-pick="camera">拍照</button>':''}<button type="button" class="${touch?'outline':'primary'}" data-photo-pick="files">選擇照片</button></div><input type="file" accept="image/*" capture="environment" data-photo-input="camera" aria-label="拍照" hidden><input type="file" accept="image/*" multiple data-photo-input="files" aria-label="選擇照片" hidden><p class="storage-hint" data-photo-left></p></div>`:''}<p class="storage-hint" data-photo-status role="status"></p><p class="storage-error" data-photo-error role="alert"></p></div>`;
  document.body.append(d);dialogs.add(d);
  const $=selector=>d.querySelector(selector),current=()=>photos?.find(p=>p.id===selected)||null,busy=()=>d.hasAttribute('aria-busy');
  const say=(message='',error='')=>{$('[data-photo-status]').textContent=message;$('[data-photo-error]').textContent=error;if(message||error)$(error?'[data-photo-error]':'[data-photo-status]').scrollIntoView({block:'nearest'});};
  // 上傳、儲存與刪除進行中不可關閉視窗；只是讀取照片時可以關閉。
  async function work(task,save=true){
   if(busy())return;
   saving=save;d.setAttribute('aria-busy','true');const controls=[...d.querySelectorAll('button:not([data-photo-close]),select,input')].filter(c=>!c.disabled);controls.forEach(c=>{c.disabled=true;});say();
   try{await task();}catch(error){say('',error.message);}
   finally{saving=false;d.removeAttribute('aria-busy');controls.forEach(c=>{c.disabled=false;});if(d.isConnected)limits();}
  }
  function limits(){
   if(!can.create||!photos)return;const left=ITEM_PHOTO.max-photos.length;
   $('[data-photo-left]').textContent=left>0?`還可以新增 ${left} 張（每個品項最多 ${ITEM_PHOTO.max} 張）。照片會自動縮小，不保留拍攝地點。`:`已達 ${ITEM_PHOTO.max} 張上限，請先刪除不需要的照片。`;
   d.querySelectorAll('[data-photo-pick]').forEach(b=>{b.disabled=left<=0;});
  }
  async function show(id){
   selected=id;const photo=current();render();if(!photo)return;
   try{const url=await fullImage(id),img=$('.item-photo-view img');if(selected===id&&img&&d.isConnected){img.src=url;img.classList.remove('is-loading');}}
   catch(error){if(selected===id&&d.isConnected)say('',error.message);}
  }
  function render(){
   const box=$('[data-photo-body]'),photo=current();
   if(!photo){box.innerHTML=`<p class="item-photo-none">尚無照片。${can.create?'請拍外箱、型號標籤或實物，方便大家辨識。':''}</p>`;limits();return;}
   const full=fullImages.get(photo.id),thumb=itemPhotoThumbs.get(photo.id),label=itemPhotoKindLabel(photo.kind);
   box.innerHTML=`<figure class="item-photo-view"><img alt="${esc(item.name)}：${esc(label)}${photo.caption?`，${esc(photo.caption)}`:''}" width="${Number(photo.width_px)}" height="${Number(photo.height_px)}"${full||thumb?` src="${full||thumb}"`:''}${full?'':' class="is-loading"'}><figcaption><span class="storage-tag">${esc(label)}</span>${photo.is_primary?'<span class="storage-tag is-primary">★主要照片</span>':''}<span>${esc(photo.caption||'')}</span><small>${esc(formatDateTime(photo.created_at))}${photo.created_by_name?`　${esc(photo.created_by_name)}`:''}</small></figcaption></figure>
${photos.length>1?`<div class="item-photo-strip" role="group" aria-label="全部照片">${photos.map((p,i)=>`<button type="button" class="item-photo-thumb" data-photo-select="${esc(p.id)}" aria-pressed="${p.id===photo.id}" aria-label="第 ${i+1} 張：${esc(itemPhotoKindLabel(p.kind))}${p.is_primary?'（主要照片）':''}"><img alt="" data-photo-thumb="${esc(p.id)}"${itemPhotoThumbs.has(p.id)?` src="${itemPhotoThumbs.get(p.id)}"`:''}></button>`).join('')}</div>`:''}
${can.update||can.remove?`<form class="storage-form item-photo-form" data-photo-form>${can.update?`<label>照片內容<select name="kind">${ITEM_PHOTO_KINDS.map(([code,text])=>`<option value="${code}" ${code===photo.kind?'selected':''}>${text}</option>`).join('')}</select></label><label>說明（選填）<input name="caption" maxlength="100" value="${esc(photo.caption||'')}" placeholder="例如：外箱側面、標籤位置" autocomplete="off"></label>`:''}<div class="item-photo-buttons">${can.update?'<button type="submit" class="outline">儲存說明</button>':''}${can.update&&!photo.is_primary?'<button type="button" class="outline" data-photo-primary>設為主要照片</button>':''}${can.remove?'<button type="button" class="outline storage-danger" data-photo-delete>刪除照片</button>':''}</div></form>`:''}`;
   limits();
  }
  async function reload(prefer=''){
   const list=(await read({inventory_item_id:itemId})).photos||[];if(run!==generation)return;
   // 原圖在背景載入，不等它完成，按鈕才不會顯示可按卻沒有反應。
   photos=list;applyPhotos(itemId,list);if(d.isConnected)void show(list.some(p=>p.id===prefer)?prefer:list[0]?.id||'');
  }
  async function upload(files){
   if(!files.length||!photos)return;
   const left=ITEM_PHOTO.max-photos.length,list=files.slice(0,left),kind=$('[data-photo-new-kind]').value,failed=[];let done=0,last='';
   if(files.length>left)failed.push(`只能再新增 ${left} 張，其餘 ${files.length-left} 張沒有上傳。`);
   for(const [i,file] of list.entries()){
    say(`正在上傳第 ${i+1}／${list.length} 張…`);
    try{const data=await shrink(file),result=(await apiRequest({operation:'create_item_photo',payload:{inventory_item_id:itemId,kind,...data},timeout:45_000})).result;last=result.id;itemPhotoThumbs.set(last,`data:image/jpeg;base64,${data.thumb}`);done++;}
    catch(error){failed.push(`${file.name||`第 ${i+1} 張`}：${error.message}`);if(error.status===401||error.status===403)break;}
   }
   if(done){await reload(last);const select=$('[data-photo-new-kind]');if(select)select.value=itemPhotoNextKind(photos);}
   say(done?`已新增 ${done} 張照片。`:'',failed.join('\n'));
  }
  d.addEventListener('click',event=>{
   const target=event.target.closest('button');if(!target)return;
   if(target.matches('[data-photo-close]')){if(!saving)d.close();return;}
   if(target.dataset.photoSelect){say();void show(target.dataset.photoSelect);d.querySelector(`[data-photo-select="${CSS.escape(selected)}"]`)?.focus();return;}
   if(target.dataset.photoPick){$(`[data-photo-input="${target.dataset.photoPick}"]`).click();return;}
   const photo=current();if(!photo||busy())return;
   if(target.matches('[data-photo-primary]'))void work(async()=>{await apiRequest({operation:'update_item_photo',payload:{id:photo.id,row_version:photo.row_version,is_primary:true}});await reload(photo.id);say('已設為主要照片。');});
   if(target.matches('[data-photo-delete]')&&confirm(`確定要刪除這張「${itemPhotoKindLabel(photo.kind)}」照片嗎？刪除後無法復原。`))void work(async()=>{await apiRequest({operation:'delete_item_photo',payload:{id:photo.id,row_version:photo.row_version}});itemPhotoThumbs.delete(photo.id);fullImages.delete(photo.id);await reload();say('已刪除照片。');});
  });
  d.addEventListener('change',event=>{const input=event.target;if(!input.matches('[data-photo-input]'))return;const files=[...input.files];input.value='';void work(()=>upload(files));});
  d.addEventListener('submit',event=>{event.preventDefault();const photo=current(),form=event.target;if(!photo)return;const payload={id:photo.id,row_version:photo.row_version,kind:form.elements.kind.value,caption:form.elements.caption.value.trim()};void work(async()=>{await apiRequest({operation:'update_item_photo',payload});await reload(photo.id);say('已儲存照片說明。');});});
  d.addEventListener('keydown',event=>{
   if(!['ArrowLeft','ArrowRight'].includes(event.key)||event.target.matches('input,select')||busy()||!photos||photos.length<2)return;
   event.preventDefault();const at=photos.findIndex(p=>p.id===selected),next=photos[(at+(event.key==='ArrowRight'?1:-1)+photos.length)%photos.length];say();void show(next.id);d.querySelector(`[data-photo-select="${CSS.escape(next.id)}"]`)?.focus();
  });
  d.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  d.addEventListener('close',()=>{dialogs.delete(d);d.remove();const back=opener;opener=null;if(back?.isConnected)back.focus?.({preventScroll:true});});
  d.showModal();
  void work(async()=>{
   try{await reload();}catch(error){$('[data-photo-body]').innerHTML='<p class="item-photo-none">照片讀取失敗，請關閉後再試一次。</p>';throw error;}
   const select=$('[data-photo-new-kind]');if(select)select.value=itemPhotoNextKind(photos||[]);
  },false);
 }
 window.openItemPhotos=openItemPhotos;

 document.addEventListener('click',event=>{const button=event.target.closest('button[data-item-photo]');if(button){event.preventDefault();openItemPhotos(button.dataset.itemPhoto);}});
 const form=document.getElementById('modalForm');
 if(form)new MutationObserver(changes=>{if(changes.some(change=>!change.target.closest?.('[data-item-photo-detail]')))queueMicrotask(refreshItemModalPhotos);}).observe(form,{childList:true,subtree:true});
 window.addEventListener('guc:session-changed',()=>{generation++;attempted=false;pending.clear();itemPhotoThumbs.clear();fullImages.clear();for(const d of [...dialogs])d.close();});
})();
