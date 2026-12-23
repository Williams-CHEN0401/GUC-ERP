/* 工具領用單：公司工具、公司貨車與領用單（領用人、放置貨車、工具明細與歸還日期）。權限沿用取貨模組，SQL 端再次檢查。 */
(()=>{
 const pane=document.getElementById('toolCheckoutPane');if(!pane)return;
 const $=id=>document.getElementById(id),val=id=>$(id)?.value||'',field=(form,name)=>form.elements.namedItem(name);
 const checkoutDialog=$('toolCheckoutDialog'),checkoutForm=$('toolCheckoutForm'),toolDialog=$('companyToolDialog'),toolForm=$('companyToolForm'),vehicleDialog=$('companyVehicleDialog'),vehicleForm=$('companyVehicleForm');
 const dialogs=[checkoutDialog,toolDialog,vehicleDialog],PAGE_SIZE=10,STATUS_TEXT={open:'領用中',partial:'部分歸還',returned:'已歸還'};
 let data=null,loading=false,saving=false,view='checkouts',page=1,toolPage=1,generation=0,editor=null;
 const can=action=>data?.permissions?.[action]===true;
 const tool=id=>data?.tools.find(t=>t.id===id),vehicle=id=>data?.vehicles.find(v=>v.id===id);
 const vehicleLabel=v=>v?(v.name?`${v.plate_no}（${v.name}）`:v.plate_no):'未放貨車';
 const toolLabel=t=>t?`${t.tool_code}｜${t.name}`:'（已刪除的工具）';
 const borrowerNames=d=>d.borrowers.map(b=>b.display_name).join('、');
 const openLines=d=>d.lines.filter(l=>!l.returned_on);
 const status=d=>{const open=openLines(d).length;return open===0?'returned':open===d.lines.length?'open':'partial';};
 const options=(rows,value,label,empty)=>`<option value="">${esc(empty)}</option>`+rows.map(r=>`<option value="${esc(r.id)}" ${r.id===value?'selected':''}>${esc(label(r))}</option>`).join('');
 const message=(text,error=false)=>{const el=pane.querySelector('[data-tool-message]');el.textContent=text;el.classList.toggle('tool-error',error);};
 const pagination=(count,current,pages,unit,key)=>`<div class="pagination"><span>共 ${count} ${unit} · 第 ${current}／${pages} 頁</span><button type="button" data-tool-page="${key}:-1" ${current<=1?'disabled':''}>上一頁</button><button type="button" data-tool-page="${key}:1" ${current>=pages?'disabled':''}>下一頁</button></div>`;
 // 每項工具目前在外的領用明細（領用人、貨車、數量），供工具清單與貨車清單顯示。
 function openUsage(){const byTool=new Map(),byVehicle=new Map();for(const d of data.documents)for(const l of openLines(d)){
  if(!byTool.has(l.tool_id))byTool.set(l.tool_id,[]);byTool.get(l.tool_id).push({d,l});
  if(d.vehicle_id){if(!byVehicle.has(d.vehicle_id))byVehicle.set(d.vehicle_id,[]);byVehicle.get(d.vehicle_id).push({d,l});}
 }return {byTool,byVehicle};}
 function choices(){
  const keep=(id,html)=>{const el=$(id),value=el.value;el.innerHTML=html;el.value=[...el.options].some(o=>o.value===value)?value:'';};
  const people=new Map(data.users.map(u=>[u.id,u.display_name]));for(const d of data.documents)for(const b of d.borrowers)if(!people.has(b.user_id))people.set(b.user_id,b.display_name);
  keep('toolCheckoutBorrower',options([...people].map(([id,name])=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name,'zh-Hant')),'',r=>r.name,'全部領用人'));
  keep('toolCheckoutVehicle',options(data.vehicles,'',vehicleLabel,'全部貨車')+'<option value="none">未放貨車</option>');
  const categories=[...new Set(data.tools.map(t=>t.category).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-Hant'));
  keep('toolCategoryFilter',options(categories.map(id=>({id})),'',r=>r.id,'全部分類'));
  $('toolCategoryOptions').innerHTML=categories.map(c=>`<option value="${esc(c)}"></option>`).join('');
 }
 function renderCheckouts(){
  const q=val('toolCheckoutSearch'),from=val('toolCheckoutFrom'),to=val('toolCheckoutTo'),borrower=val('toolCheckoutBorrower'),vid=val('toolCheckoutVehicle'),st=val('toolCheckoutStatus');
  const rows=data.documents.filter(d=>(!from||d.checkout_date>=from)&&(!to||d.checkout_date<=to)&&(!borrower||d.borrowers.some(b=>b.user_id===borrower))
   &&(!vid||(vid==='none'?!d.vehicle_id:d.vehicle_id===vid))&&(!st||status(d)===st)
   &&matches([d.document_no,d.checkout_date,borrowerNames(d),vehicleLabel(vehicle(d.vehicle_id)),d.note,...d.lines.map(l=>{const t=tool(l.tool_id);return [t?.tool_code,t?.name,t?.brand,t?.model,t?.serial_no].join(' ');})],q));
  const pages=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));page=Math.min(page,pages);
  $('toolCheckoutTable').innerHTML=rows.slice((page-1)*PAGE_SIZE,page*PAGE_SIZE).map(d=>{const s=status(d),summary=d.lines.map(l=>`${tool(l.tool_id)?.name||'（已刪除的工具）'} ×${l.quantity}${l.returned_on?'（已還）':''}`).join('、');
   return `<tr tabindex="0" data-tool-checkout-row="${esc(d.id)}"><td>${esc(d.document_no)}</td><td>${esc(d.checkout_date)}</td><td>${esc(borrowerNames(d))}</td><td>${esc(vehicleLabel(vehicle(d.vehicle_id)))}</td><td class="tool-summary">${esc(summary)}</td><td><span class="tool-status tool-status-${s}">${STATUS_TEXT[s]}</span></td><td>${esc(d.note)}</td><td class="actions"><button type="button" data-tool-checkout-open="${esc(d.id)}">${can('update')?'查看／修改':'查看明細'}</button>${s!=='returned'&&can('update')?`<button type="button" data-tool-checkout-return="${esc(d.id)}">全部歸還</button>`:''}${can('delete')?`<button type="button" data-tool-checkout-delete="${esc(d.id)}">刪除</button>`:''}</td></tr>`;
  }).join('')||emptyRow(8,data.documents.length?'查無符合資料':'尚未建立工具領用單');
  $('toolCheckoutPagination').innerHTML=pagination(rows.length,page,pages,'張領用單','checkouts');
 }
 function renderTools(){
  const q=val('toolSearch'),category=val('toolCategoryFilter'),st=val('toolStatusFilter'),{byTool}=openUsage();
  const rows=data.tools.filter(t=>(!category||t.category===category)&&(!st||(st==='inactive'?!t.is_active:st==='out'?t.out_quantity>0:t.is_active&&t.quantity>t.out_quantity))
   &&matches([t.tool_code,t.name,t.category,t.brand,t.model,t.serial_no,t.note,...(byTool.get(t.id)||[]).map(({d})=>borrowerNames(d)+' '+vehicleLabel(vehicle(d.vehicle_id)))],q));
  const pages=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));toolPage=Math.min(toolPage,pages);
  $('toolTable').innerHTML=rows.slice((toolPage-1)*PAGE_SIZE,toolPage*PAGE_SIZE).map(t=>{const available=t.quantity-t.out_quantity,where=(byTool.get(t.id)||[]).map(({d,l})=>`${borrowerNames(d)}｜${vehicleLabel(vehicle(d.vehicle_id))}｜${l.quantity} 件（${d.document_no}）`);
   const [stateClass,stateText]=!t.is_active?['inactive','已停用']:t.out_quantity?(available?['partial','部分領用中']:['open','全部領用中']):['returned','可領用'],state=`<span class="tool-status tool-status-${stateClass}">${stateText}</span>`;
   return `<tr tabindex="0" data-tool-row="${esc(t.id)}"><td>${esc(t.tool_code)}</td><td>${esc(t.name)}</td><td>${esc(t.category)}</td><td>${esc([t.brand,t.model].filter(Boolean).join(' '))}</td><td>${esc(t.serial_no)}</td><td>${available}／${t.quantity}</td><td class="tool-where">${where.length?where.map(w=>`<span>${esc(w)}</span>`).join(''):'—'}</td><td>${state}</td><td class="actions"><button type="button" data-tool-open="${esc(t.id)}">${can('update')?'查看／修改':'查看'}</button>${can('delete')?`<button type="button" data-tool-delete="${esc(t.id)}">刪除</button>`:''}</td></tr>`;
  }).join('')||emptyRow(9,data.tools.length?'查無符合資料':'尚未建立工具，請按「＋ 新增工具」。');
  $('toolPagination').innerHTML=pagination(rows.length,toolPage,pages,'項工具','tools');
 }
 function renderVehicles(){
  const q=val('toolVehicleSearch'),{byVehicle}=openUsage();
  const rows=data.vehicles.filter(v=>matches([v.plate_no,v.name,v.note,...(byVehicle.get(v.id)||[]).map(({d,l})=>tool(l.tool_id)?.name+' '+borrowerNames(d))],q));
  $('toolVehicleTable').innerHTML=rows.map(v=>{const items=byVehicle.get(v.id)||[];
   return `<tr tabindex="0" data-tool-vehicle-row="${esc(v.id)}"><td>${esc(v.plate_no)}</td><td>${esc(v.name||'')}</td><td class="tool-where">${items.length?items.map(({d,l})=>`<span>${esc(toolLabel(tool(l.tool_id)))} ×${l.quantity}｜${esc(borrowerNames(d))}</span>`).join(''):'—'}</td><td>${v.is_active?'啟用':'已停用'}</td><td>${esc(v.note)}</td><td class="actions"><button type="button" data-tool-vehicle-open="${esc(v.id)}">${can('update')?'查看／修改':'查看'}</button>${can('delete')?`<button type="button" data-tool-vehicle-delete="${esc(v.id)}">刪除</button>`:''}</td></tr>`;
  }).join('')||emptyRow(6,data.vehicles.length?'查無符合資料':'尚未建立貨車，請按「＋ 新增貨車」。');
 }
 function render(){
  pane.querySelectorAll('[data-tool-view]').forEach(b=>{const on=b.dataset.toolView===view;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));});
  pane.querySelectorAll('[data-tool-section]').forEach(s=>s.hidden=s.dataset.toolSection!==view);
  const add=pane.querySelector('[data-tool-new]');add.textContent={checkouts:'＋ 新增領用單',tools:'＋ 新增工具',vehicles:'＋ 新增貨車'}[view];add.hidden=!data||!can('create');
  if(!data)return;if(view==='checkouts')renderCheckouts();else if(view==='tools')renderTools();else renderVehicles();
 }
 async function load({silent=false}={}){if(loading||!accessToken||!canModule('pickups'))return;const version=++generation;loading=true;try{
  const next=await apiRequest({method:'GET',scope:'tool_checkouts'});if(version!==generation)return;data=next;choices();render();if(!silent)message('');
 }catch(e){if(version===generation)message(e.message,true);}finally{if(version===generation)loading=false;}}
 function busy(form,on){saving=on;form.querySelector('fieldset').disabled=on||!!editor?.readonly;form.querySelectorAll('[data-tool-save],[data-tool-return-all]').forEach(b=>b.disabled=on);if(on)form.querySelector('[data-tool-form-message]').textContent='儲存中…';}
 // 存檔後一律重新讀取：捨棄存檔前已送出的背景讀取結果，避免畫面停在舊資料。
 async function saved(text){showToast(text);generation++;loading=false;await load({silent:true});}

 // 領用單：領用人（可多位）、放置貨車、工具明細與歸還日期。
 function borrowerPeople(){const list=data.users.map(u=>({id:u.id,name:u.display_name,site:u.can_work_on_site===true}));
  for(const b of editor.original?.borrowers||[])if(!list.some(p=>p.id===b.user_id))list.push({id:b.user_id,name:b.display_name+'（已停用）',site:false});return list;}
 function renderBorrowers(){const q=checkoutForm.querySelector('[data-tool-borrower-search]').value,people=borrowerPeople();
  const shown=people.filter(p=>editor.borrowers.has(p.id)||matches([p.name],q)).sort((a,b)=>Number(b.site)-Number(a.site)||a.name.localeCompare(b.name,'zh-Hant'));
  checkoutForm.querySelector('[data-tool-borrowers]').innerHTML=shown.map(p=>`<label class="tool-borrower"><input type="checkbox" value="${esc(p.id)}" ${editor.borrowers.has(p.id)?'checked':''} ${editor.readonly?'disabled':''}>${esc(p.name)}</label>`).join('')||'<p class="tool-empty">沒有符合的人員。</p>';
  const chosen=people.filter(p=>editor.borrowers.has(p.id)).map(p=>p.name);
  checkoutForm.querySelector('[data-tool-borrower-chosen]').textContent=chosen.length?`已選 ${chosen.length} 位：${chosen.join('、')}`:'尚未選擇領用人。';
 }
 const UNCATEGORIZED='未分類',toolCategory=t=>t?.category||UNCATEGORIZED;
 function toolCategoryOptions(selected){const names=[...new Set(data.tools.filter(t=>t.is_active||t.id===selected).map(toolCategory))].sort((a,b)=>(a===UNCATEGORIZED)-(b===UNCATEGORIZED)||a.localeCompare(b,'zh-Hant'));
  return options(names.map(id=>({id})),selected?toolCategory(tool(selected)):'',r=>r.id,'全部分類');}
 function toolOptions(selected,category=''){const rows=data.tools.filter(t=>(t.is_active||t.id===selected)&&(!category||toolCategory(t)===category));
  return '<option value="">請選擇工具</option>'+rows.map(t=>`<option value="${esc(t.id)}" ${t.id===selected?'selected':''}>${esc(toolLabel(t)+([t.brand,t.model].some(Boolean)?' '+[t.brand,t.model].filter(Boolean).join(' '):''))}</option>`).join('');}
 function lineHint(row){const t=tool(row.querySelector('[data-tool-line-tool]').value),hint=row.querySelector('[data-tool-line-hint]');if(!t){hint.textContent='';return;}
  const own=(editor.original?.lines||[]).filter(l=>l.tool_id===t.id&&!l.returned_on).reduce((sum,l)=>sum+l.quantity,0);
  hint.textContent=`可領 ${t.quantity-t.out_quantity+own}／持有 ${t.quantity}${t.is_active?'':'（已停用）'}`;}
 function addLine(line={}){const row=document.createElement('div');row.className='batch-row transaction-batch-row tool-line';
  row.innerHTML='<span class="batch-sequence" aria-label="序號"></span>'
   +`<label>工具分類<select data-tool-line-category>${toolCategoryOptions(line.tool_id||'')}</select></label>`
   +`<label class="tool-line-tool">工具<select data-tool-line-tool required>${toolOptions(line.tool_id||'')}</select><small data-tool-line-hint></small></label>`
   +`<label>數量<input type="number" data-tool-line-quantity min="1" max="9999" step="1" value="${esc(line.quantity??1)}" required></label>`
   +`<label>歸還日期<input type="date" data-tool-line-returned value="${esc(line.returned_on||'')}" max="${esc(data.today)}"></label>`
   +`<label>備註<input data-tool-line-note maxlength="200" value="${esc(line.note||'')}" placeholder="選填"></label>`
   +'<button type="button" class="row-remove" data-tool-line-remove aria-label="刪除此列">刪除</button>';
  checkoutForm.querySelector('[data-tool-lines]').append(row);row.querySelectorAll('input,select,button').forEach(el=>el.disabled=editor.readonly);lineHint(row);return row;}
 function openCheckout(id=''){if(!data)return;const d=id?data.documents.find(x=>x.id===id):null;if(id&&!d)return;const readonly=d?!can('update'):!can('create');
  editor={kind:'checkout',id:d?.id||uid(),version:d?.row_version??null,readonly,original:d,borrowers:new Set(d?d.borrowers.map(b=>b.user_id):[])};
  checkoutForm.reset();checkoutForm.querySelector('[data-tool-form-message]').textContent='';
  $('toolCheckoutTitle').textContent=d?(readonly?'工具領用單明細':'修改工具領用單'):'新增工具領用單';
  field(checkoutForm,'number').value=d?.document_no||'儲存後自動編號';const date=field(checkoutForm,'date');date.value=d?.checkout_date||data.today;date.max=data.today;
  field(checkoutForm,'vehicle').innerHTML=options(data.vehicles.filter(v=>v.is_active||v.id===d?.vehicle_id),d?.vehicle_id||'',vehicleLabel,'未放貨車（不選）');field(checkoutForm,'note').value=d?.note||'';
  checkoutForm.querySelector('[data-tool-borrower-search]').value='';renderBorrowers();
  checkoutForm.querySelector('[data-tool-lines]').replaceChildren();for(const l of d?.lines?.length?d.lines:[{}])addLine(l);
  checkoutForm.querySelector('fieldset').disabled=readonly;checkoutForm.querySelector('[data-tool-save]').hidden=readonly;
  checkoutForm.querySelector('[data-tool-return-all]').hidden=readonly||!d||!openLines(d).length;checkoutDialog.showModal();}
 checkoutForm.addEventListener('change',e=>{if(e.target.matches('[data-tool-borrowers] input[type=checkbox]')){if(e.target.checked)editor.borrowers.add(e.target.value);else editor.borrowers.delete(e.target.value);renderBorrowers();}
  const row=e.target.closest('.tool-line');if(row&&e.target.matches('[data-tool-line-category]')){const select=row.querySelector('[data-tool-line-tool]');select.innerHTML=toolOptions(select.value,e.target.value);}if(row&&e.target.matches('[data-tool-line-tool],[data-tool-line-category]'))lineHint(row);});
 checkoutForm.addEventListener('input',e=>{if(e.target.matches('[data-tool-borrower-search]'))renderBorrowers();});
 checkoutForm.addEventListener('keydown',e=>{if(e.target.matches('[data-tool-borrower-search]')&&e.key==='Enter'&&!e.isComposing)e.preventDefault();});
 checkoutForm.addEventListener('click',e=>{if(saving||editor?.readonly)return;
  if(e.target.closest('[data-tool-line-add]')){if(checkoutForm.querySelectorAll('.tool-line').length>=100)return;addLine().querySelector('select').focus();}
  if(e.target.closest('[data-tool-line-remove]')){const rows=checkoutForm.querySelectorAll('.tool-line');if(rows.length>1)e.target.closest('.tool-line').remove();}
  if(e.target.closest('[data-tool-return-all]')){let n=0;checkoutForm.querySelectorAll('[data-tool-line-returned]').forEach(input=>{if(!input.value){input.value=data.today;n++;}});checkoutForm.querySelector('[data-tool-form-message]').textContent=n?`已將 ${n} 項工具的歸還日期填為今天，按「儲存整張領用單」後生效。`:'所有工具都已有歸還日期。';}
 });
 checkoutForm.addEventListener('submit',async e=>{e.preventDefault();if(saving||!editor||editor.readonly)return;const output=checkoutForm.querySelector('[data-tool-form-message]');try{
  const date=field(checkoutForm,'date').value;if(!date)throw Error('請填寫領用日期。');if(date>data.today)throw Error('領用日期不可晚於今天。');
  if(!editor.borrowers.size)throw Error('請至少勾選一位領用人。');
  const lines=[...checkoutForm.querySelectorAll('.tool-line')].map(row=>({tool_id:row.querySelector('[data-tool-line-tool]').value,quantity:Number(row.querySelector('[data-tool-line-quantity]').value),returned_on:row.querySelector('[data-tool-line-returned]').value||null,note:row.querySelector('[data-tool-line-note]').value.trim()}));
  if(!lines.length||lines.some(l=>!l.tool_id))throw Error('請為每一列選擇工具，或刪除空白列。');
  if(lines.some(l=>!Number.isInteger(l.quantity)||l.quantity<1||l.quantity>9999))throw Error('數量須為 1–9999 的整數。');
  if(new Set(lines.map(l=>l.tool_id)).size!==lines.length)throw Error('同一工具請合併成一列。');
  if(lines.some(l=>l.returned_on&&(l.returned_on<date||l.returned_on>data.today)))throw Error('歸還日期須介於領用日期與今天之間。');
  busy(checkoutForm,true);
  const payload={id:editor.id,checkout_date:date,vehicle_id:field(checkoutForm,'vehicle').value||null,borrower_ids:[...editor.borrowers],lines,note:field(checkoutForm,'note').value.trim()};
  if(editor.version)payload.row_version=editor.version;
  const result=(await apiRequest({operation:editor.version?'update_tool_checkout':'create_tool_checkout',payload}))?.result;
  busy(checkoutForm,false);checkoutDialog.close();const number=result?.document?.document_no;await saved(number?`工具領用單 ${number} 已儲存。`:'工具領用單已儲存。');
 }catch(err){busy(checkoutForm,false);output.textContent=err.message;}});

 // 工具：新增、修改；查看時列出最近的領用紀錄。
 function historyList(entries,empty){return entries.length?`<ul class="tool-history-list">${entries.map(text=>`<li>${esc(text)}</li>`).join('')}</ul>`:`<p class="tool-empty">${esc(empty)}</p>`;}
 function openTool(id=''){if(!data)return;const t=id?tool(id):null;if(id&&!t)return;const readonly=t?!can('update'):!can('create');
  editor={kind:'tool',id:t?.id||null,version:t?.row_version??null,readonly};toolForm.reset();
  const set=(name,value)=>{field(toolForm,name).value=value;};set('code',t?.tool_code||'');set('name',t?.name||'');set('category',t?.category||'');set('brand',t?.brand||'');set('model',t?.model||'');set('serial',t?.serial_no||'');set('quantity',t?.quantity??1);set('note',t?.note||'');field(toolForm,'active').checked=t?t.is_active:true;
  $('companyToolTitle').textContent=t?(readonly?'工具資料':'修改工具'):'新增工具';
  const historyBox=toolForm.querySelector('[data-tool-history]');historyBox.hidden=!t;
  if(t){const entries=data.documents.flatMap(d=>d.lines.filter(l=>l.tool_id===t.id).map(l=>({d,l}))).slice(0,20).map(({d,l})=>`${d.checkout_date}｜${d.document_no}｜${borrowerNames(d)}｜${vehicleLabel(vehicle(d.vehicle_id))}｜${l.quantity} 件｜${l.returned_on?l.returned_on+' 已歸還':'領用中'}`);
   historyBox.querySelector('[data-tool-history-list]').innerHTML=historyList(entries,'尚無領用紀錄。');}
  toolForm.querySelector('fieldset').disabled=readonly;toolForm.querySelector('[data-tool-save]').hidden=readonly;toolForm.querySelector('[data-tool-form-message]').textContent='';toolDialog.showModal();}
 toolForm.addEventListener('submit',async e=>{e.preventDefault();if(saving||!editor||editor.readonly)return;const output=toolForm.querySelector('[data-tool-form-message]');try{
  const get=name=>field(toolForm,name).value.trim(),code=get('code').toUpperCase(),name=get('name'),quantity=Number(get('quantity'));
  if(code&&!/^[A-Z0-9-]{1,20}$/.test(code))throw Error('工具編號限 1–20 個英文字母、數字或「-」；留空會自動編號。');
  if(!name)throw Error('請填寫工具名稱。');if(!Number.isInteger(quantity)||quantity<1||quantity>9999)throw Error('持有數量須為 1–9999 的整數。');
  busy(toolForm,true);
  const payload={tool_code:code,name,category:get('category'),brand:get('brand'),model:get('model'),serial_no:get('serial'),quantity,is_active:field(toolForm,'active').checked,note:get('note')};
  if(editor.id)Object.assign(payload,{id:editor.id,row_version:editor.version});
  const result=(await apiRequest({operation:editor.id?'update_company_tool':'create_company_tool',payload}))?.result;
  busy(toolForm,false);toolDialog.close();await saved(`工具 ${result?.tool_code||code} ${name} 已儲存。`);
 }catch(err){busy(toolForm,false);output.textContent=err.message;}});

 // 貨車：新增、修改；查看時列出車上領用中的工具。
 function openVehicle(id=''){if(!data)return;const v=id?vehicle(id):null;if(id&&!v)return;const readonly=v?!can('update'):!can('create');
  editor={kind:'vehicle',id:v?.id||null,version:v?.row_version??null,readonly};vehicleForm.reset();
  field(vehicleForm,'plate').value=v?.plate_no||'';field(vehicleForm,'name').value=v?.name||'';field(vehicleForm,'note').value=v?.note||'';field(vehicleForm,'active').checked=v?v.is_active:true;
  $('companyVehicleTitle').textContent=v?(readonly?'貨車資料':'修改貨車'):'新增貨車';
  const historyBox=vehicleForm.querySelector('[data-tool-history]');historyBox.hidden=!v;
  if(v){const items=openUsage().byVehicle.get(v.id)||[];historyBox.querySelector('[data-tool-history-list]').innerHTML=historyList(items.map(({d,l})=>`${toolLabel(tool(l.tool_id))} ×${l.quantity}｜${borrowerNames(d)}｜${d.document_no}（${d.checkout_date}）`),'目前車上沒有領用中的工具。');}
  vehicleForm.querySelector('fieldset').disabled=readonly;vehicleForm.querySelector('[data-tool-save]').hidden=readonly;vehicleForm.querySelector('[data-tool-form-message]').textContent='';vehicleDialog.showModal();}
 vehicleForm.addEventListener('submit',async e=>{e.preventDefault();if(saving||!editor||editor.readonly)return;const output=vehicleForm.querySelector('[data-tool-form-message]');try{
  const plate=field(vehicleForm,'plate').value.trim().toUpperCase();if(!/^[A-Z0-9-]{2,12}$/.test(plate))throw Error('車牌限 2–12 個英文字母、數字或「-」。');
  busy(vehicleForm,true);
  const payload={plate_no:plate,name:field(vehicleForm,'name').value.trim(),note:field(vehicleForm,'note').value.trim(),is_active:field(vehicleForm,'active').checked};
  if(editor.id)Object.assign(payload,{id:editor.id,row_version:editor.version});
  await apiRequest({operation:editor.id?'update_company_vehicle':'create_company_vehicle',payload});
  busy(vehicleForm,false);vehicleDialog.close();await saved(`貨車 ${plate} 已儲存。`);
 }catch(err){busy(vehicleForm,false);output.textContent=err.message;}});

 for(const dialog of dialogs){dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});dialog.querySelector('[data-tool-close]').addEventListener('click',()=>{if(!saving)dialog.close();});}
 async function act(button,confirmText,operation,payload,done){if(saving||!confirm(confirmText))return;saving=true;button.disabled=true;try{const result=(await apiRequest({operation,payload}))?.result;await saved(done(result));}catch(e){message(e.message,true);}finally{saving=false;button.disabled=false;}}
 pane.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||saving)return;
  if(b.dataset.toolView){view=b.dataset.toolView;render();return;}
  if(b.hasAttribute('data-tool-new')){if(view==='checkouts')openCheckout();else if(view==='tools')openTool();else openVehicle();return;}
  if(b.dataset.toolPage){const [key,step]=b.dataset.toolPage.split(':');if(key==='tools')toolPage+=Number(step);else page+=Number(step);render();return;}
  if(b.dataset.toolCheckoutOpen)openCheckout(b.dataset.toolCheckoutOpen);
  if(b.dataset.toolOpen)openTool(b.dataset.toolOpen);
  if(b.dataset.toolVehicleOpen)openVehicle(b.dataset.toolVehicleOpen);
  if(b.dataset.toolCheckoutReturn){const d=data.documents.find(x=>x.id===b.dataset.toolCheckoutReturn);if(!d)return;
   void act(b,`確認 ${d.document_no} 尚未歸還的 ${openLines(d).length} 項工具，於今天（${data.today}）全部歸還？`,'return_tool_checkout',{id:d.id,row_version:d.row_version,returned_on:data.today},r=>`${d.document_no} 已歸還 ${r?.returned??''} 項工具。`);}
  if(b.dataset.toolCheckoutDelete){const d=data.documents.find(x=>x.id===b.dataset.toolCheckoutDelete);if(!d)return;
   void act(b,`確認刪除 ${d.document_no}？整張領用單（領用人與工具明細）都會刪除，修改歷程會保留。`,'delete_tool_checkout',{id:d.id,row_version:d.row_version},()=>`${d.document_no} 已刪除。`);}
  if(b.dataset.toolDelete){const t=tool(b.dataset.toolDelete);if(!t)return;
   void act(b,`確認刪除工具「${t.tool_code}｜${t.name}」？已有領用紀錄的工具會改為停用並保留紀錄。`,'delete_company_tool',{id:t.id,row_version:t.row_version},r=>r?.deactivated?`「${t.name}」已有領用紀錄，已改為停用。`:`工具「${t.name}」已刪除。`);}
  if(b.dataset.toolVehicleDelete){const v=vehicle(b.dataset.toolVehicleDelete);if(!v)return;
   void act(b,`確認刪除貨車「${vehicleLabel(v)}」？已有領用紀錄的貨車會改為停用並保留紀錄。`,'delete_company_vehicle',{id:v.id,row_version:v.row_version},r=>r?.deactivated?`貨車 ${v.plate_no} 已有領用紀錄，已改為停用。`:`貨車 ${v.plate_no} 已刪除。`);}
 });
 const rowTarget=e=>{const row=e.target.closest('[data-tool-checkout-row],[data-tool-row],[data-tool-vehicle-row]');if(!row||e.target.closest('button'))return;
  if(row.dataset.toolCheckoutRow)openCheckout(row.dataset.toolCheckoutRow);else if(row.dataset.toolRow)openTool(row.dataset.toolRow);else openVehicle(row.dataset.toolVehicleRow);};
 pane.addEventListener('dblclick',rowTarget);
 pane.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches('[data-tool-checkout-row],[data-tool-row],[data-tool-vehicle-row]'))rowTarget(e);});
 pane.addEventListener('input',e=>{if(e.target.matches('#toolCheckoutSearch,#toolSearch,#toolVehicleSearch')){page=1;toolPage=1;render();}});
 pane.addEventListener('change',e=>{if(e.target.matches('.filterbar select,.filterbar input[type=date]')){page=1;toolPage=1;render();}});
 const visible=()=>currentPage()==='transactions'&&pane.classList.contains('active')&&!pane.hidden&&document.visibilityState==='visible';
 const refresh=()=>{if(visible()&&!saving&&!dialogs.some(d=>d.open))void load({silent:true});};
 for(const id of ['toolCheckoutPane','transactions'])new MutationObserver(refresh).observe($(id),{attributes:true,attributeFilter:['class']});
 window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);setInterval(refresh,30000);
 window.addEventListener('guc:session-changed',()=>{generation++;loading=false;data=null;for(const d of dialogs)if(d.open)d.close();for(const id of ['toolCheckoutTable','toolTable','toolVehicleTable'])$(id).replaceChildren();render();refresh();});
 render();globalThis.GucToolCheckouts={refresh,render};
 setTimeout(()=>{if(new URLSearchParams(location.search).get('tab')==='tools')document.querySelector('[data-tabs=transaction] [data-tab=tools]')?.click();refresh();},600);
})();
