/* 倉儲配置第一階段：只記錄品項放在哪一層（倉庫／排／組／層），不記各層數量。
   沿用既有品項（state.inventory）、貨品種類（state.categories）、即時庫存數量與 inventory 權限；
   寫入一律經 inventory-gateway，由 SQL 再次檢查權限、版本與層級規則。 */
const STORAGE_PALETTE=['#3274b9','#11745a','#b7791f','#7053ba','#bc3a3a','#2a8f86','#8a6d3b','#c0567f','#4f7f2a','#5a6b8c'];
const STORAGE_KIND_LABELS={warehouse:'倉庫',row:'排',bay:'組',tier:'層'};
const STORAGE_MOBILE_QUERY='(max-width: 780px)';

function storageNormalize(raw){
 const d=raw&&typeof raw==='object'?raw:{},list=value=>Array.isArray(value)?value:[];
 return {locations:list(d.locations),categories:list(d.categories),assignments:list(d.assignments),remnants:list(d.remnants),shelf_types:list(d.shelf_types),floor_plans:list(d.floor_plans).map(p=>({...p,blocks:list(p?.blocks)})),permissions:d.permissions&&typeof d.permissions==='object'?d.permissions:{}};
}
function storageCompare(a,b){return (Number(a.sort_order)||0)-(Number(b.sort_order)||0)||String(a.code).localeCompare(String(b.code),'en',{numeric:true});}
function storageIndex(raw){
 const data=storageNormalize(raw),byId=new Map(),kids=new Map(),byLocation=new Map(),byItem=new Map(),cats=new Map();
 const push=(map,key,value)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(value);};
 for(const l of data.locations){byId.set(l.id,l);push(kids,l.parent_id||'',l);}
 for(const list of kids.values())list.sort(storageCompare);
 for(const c of data.categories)push(cats,c.location_id,c.category_id);
 for(const a of data.assignments){push(byLocation,a.location_id,a);push(byItem,a.inventory_item_id,a);}
 const path=id=>byId.get(id)?.path_code||'';
 for(const list of byItem.values())list.sort((a,b)=>Number(!!b.is_primary)-Number(!!a.is_primary)||path(a.location_id).localeCompare(path(b.location_id),'en',{numeric:true}));
 // 餘料箱（案場餘料入庫的散料，每列一箱）：依層、依品項索引；未指定位置且仍有米數的列為「未上架餘料箱」。
 const boxById=new Map(),boxesAt=new Map(),boxesOf=new Map();
 for(const r of data.remnants){boxById.set(r.id,r);push(boxesOf,r.inventory_item_id,r);if(r.placement?.location_id)push(boxesAt,r.placement.location_id,r);}
 const unplacedBoxes=data.remnants.filter(storageBoxPlaceable);
 // 貨架種類與各倉庫的平面圖（read_v3）；舊版資料沒有這兩項時視為尚未設計。
 const typeById=new Map(data.shelf_types.map(t=>[t.id,t])),plans=new Map(data.floor_plans.map(p=>[p.warehouse_id,p]));
 return {data,byId,path,kids:id=>kids.get(id||'')||[],at:id=>byLocation.get(id)||[],of:id=>byItem.get(id)||[],cats:id=>cats.get(id)||[],
  box:id=>boxById.get(id),boxesAt:id=>boxesAt.get(id)||[],boxesOf:id=>boxesOf.get(id)||[],unplacedBoxes:()=>unplacedBoxes,
  shelfType:id=>typeById.get(id),plan:id=>plans.get(id)||null};
}
function storageMeters(value){return Math.round((Number(value)||0)*100)/100;}
// 可以指定位置的餘料箱：入庫單有效、仍有剩餘米數、尚未放到任何層。
function storageBoxPlaceable(r){return !!r&&!r.placement&&r.status==='active'&&storageMeters(r.remaining_meters)>0;}
// 已放在層上的餘料箱：已用完或入庫單已取消時，提示可以移除位置（不自動刪除）。
function storageRemnantState(r){return r.status!=='active'?'入庫單已取消，可移除位置':storageMeters(r.remaining_meters)<=0?'已用完，可移除位置':'';}
function storageRemnantText(r){return `${r.label}｜剩 ${storageMeters(r.remaining_meters)} 米`;}
function storageCanPlaceBox(index,r){return storageBoxPlaceable(r)&&!!index.data.permissions.create&&index.kids('').length>0;}
// 未上架清單可以勾選多筆，一次指定到同一層：品項沿用每次最多 20 筆的上架規則（gateway 同樣檢查），餘料箱也是每次最多 20 箱。
const STORAGE_SELECT_LIMIT=20;
// 已選項目的摘要，例如「3 個品項、2 箱餘料」。
function storageSelectionText(itemCount,boxCount){return [itemCount?`${itemCount} 個品項`:'',boxCount?`${boxCount} 箱餘料`:''].filter(Boolean).join('、');}
// 重新讀取後，已上架、已停用、已用完或入庫單已取消的項目不再算在已選內。
function storagePruneSelection(index,items,selected){
 const open=new Set(items.filter(i=>i.stockStatus==='active'&&!index.of(i.id).length).map(i=>i.id));
 for(const id of [...selected.items])if(!open.has(id))selected.items.delete(id);
 for(const id of [...selected.boxes])if(!storageBoxPlaceable(index.box(id)))selected.boxes.delete(id);
 return selected;
}
// 指定位置時層的狀態：停用或已有其中一個品項＝blocked；每個項目的種類都在規劃內（或不限種類）＝suggested；其餘仍可放，但會先提醒種類不符。
function storageTierPlaceState(index,tierId,itemIds,categoryIds){
 if(!storageActive(index.byId.get(tierId))||itemIds.some(id=>index.at(tierId).some(a=>a.inventory_item_id===id)))return 'blocked';
 const cats=index.cats(tierId);return !cats.length||categoryIds.every(c=>cats.includes(c))?'suggested':'placeable';
}
function storageActive(location){return !!location&&location.effective_active!==false&&location.is_active!==false;}
function storageAncestors(index,id){const out=[];let l=index.byId.get(id);while(l){out.unshift(l);l=l.parent_id?index.byId.get(l.parent_id):null;}return out;}
function storageCrumbText(index,id){return storageAncestors(index,id).map(l=>l.kind==='warehouse'?(l.name||l.code+' 倉庫'):l.kind==='row'?`${l.code} 排`:l.kind==='bay'?`第 ${l.code} 組`:`第 ${l.code} 層`).join(' › ');}
function storageSubtree(index,id){const out=[],walk=l=>{out.push(l);index.kids(l.id).forEach(walk);},root=index.byId.get(id);if(root)walk(root);return out;}
function storageTiersUnder(index,id){return storageSubtree(index,id).filter(l=>l.kind==='tier');}
function storageCategoryTone(id){let h=0;for(const c of String(id||''))h=(h*31+c.charCodeAt(0))>>>0;return h%STORAGE_PALETTE.length;}
function storageCategoryColor(id){return STORAGE_PALETTE[storageCategoryTone(id)];}
// 網站 CSP 不允許 style 屬性，種類顏色以 inventory-storage.css 的 .storage-tone-N 類別呈現（與 STORAGE_PALETTE 同順序）。
function storageCategorySwatch(id){return `<i class="storage-tone-${storageCategoryTone(id)}" aria-hidden="true"></i>`;}
function storageIsMismatch(index,tierId,item){const cats=index.cats(tierId);return !!item&&cats.length>0&&!cats.includes(item.categoryId);}
function storageMatch(values,query){const q=String(query??'').normalize('NFKC').trim().toLocaleLowerCase('zh-Hant');return !q||values.some(value=>String(value??'').normalize('NFKC').toLocaleLowerCase('zh-Hant').includes(q));}
function storageParseRowCodes(text){
 const raw=String(text??'').normalize('NFKC').trim();
 if(/^\d{1,2}$/.test(raw)){const n=Number(raw);return n>=1&&n<=26?Array.from({length:n},(_,i)=>String.fromCharCode(65+i)):[];}
 return raw.split(/[\s,，、;；]+/).map(code=>code.trim().toUpperCase()).filter(Boolean);
}
function storageNextCode(siblings,kind){
 const codes=siblings.map(s=>String(s.code));
 if(kind==='warehouse')return '';
 if(kind==='row')for(let i=0;i<26;i++){const c=String.fromCharCode(65+i);if(!codes.includes(c))return c;}
 let n=Math.max(0,...codes.filter(c=>/^\d+$/.test(c)).map(Number))+1;while(codes.includes(String(n)))n++;return String(n);
}
function storageKindCounts(locations){const counts={warehouse:0,row:0,bay:0,tier:0};for(const l of locations)if(counts[l.kind]!=null)counts[l.kind]++;return counts;}
function storageCountsText(counts){return ['warehouse','row','bay','tier'].filter(k=>counts[k]).map(k=>`${counts[k]} ${k==='warehouse'?'個倉庫':k==='row'?'排':k==='bay'?'組':'層'}`).join('、')||'0 層';}
// 快速建立預覽：與 generate_storage_layout_v1 相同規則，已存在的節點不覆蓋、已停用的排或組不補建。
function storageLayoutPlan(index,request){
 const code=String(request.warehouse_code||'').trim().toUpperCase(),rows=request.row_codes||[],bays=Number(request.bays_per_row),tiers=Number(request.tiers_per_bay);
 const result={warehouse:0,row:0,bay:0,tier:0,skipped:0,inactiveWarehouse:false,first:'',last:''};
 const wh=index.kids('').find(l=>l.code===code);
 if(!wh)result.warehouse=1;else if(!storageActive(wh))result.inactiveWarehouse=true;
 if(!(Number.isInteger(bays)&&bays>0&&Number.isInteger(tiers)&&tiers>0))return result;
 for(const rowCode of rows){
  const row=wh?index.kids(wh.id).find(l=>l.code===rowCode):null;
  if(!row)result.row++;else if(!row.is_active){result.skipped++;continue;}
  for(let b=1;b<=bays;b++){
   const bay=row?index.kids(row.id).find(l=>l.code===String(b)):null;
   if(!bay)result.bay++;else if(!bay.is_active){result.skipped++;continue;}
   for(let t=1;t<=tiers;t++)if(!bay||!index.kids(bay.id).some(l=>l.code===String(t)))result.tier++;
  }
 }
 if(code&&rows.length){result.first=[code,rows[0],1,1].join('-');result.last=[code,rows[rows.length-1],bays,tiers].join('-');}
 return result;
}
// 搜尋：品項（編號、品名、品牌、型號、品名對照）或位置代碼開頭。回傳結果與要標示的層。
function storageSearch(index,items,query,aliasTerms=()=>[]){
 const q=String(query??'').normalize('NFKC').trim().toLocaleLowerCase('zh-Hant'),tiers=new Set(),results=[];
 if(!q)return {results,tiers};
 const pathHits=new Set(index.data.locations.filter(l=>l.kind==='tier'&&String(l.path_code||'').toLocaleLowerCase('zh-Hant').startsWith(q)).map(l=>l.id));
 pathHits.forEach(id=>tiers.add(id));
 for(const item of items){
  const list=index.of(item.id),boxes=index.boxesOf(item.id).filter(r=>r.placement);if(!list.length&&!boxes.length)continue;
  const hit=storageMatch([item.code,item.name,item.brand,item.model,...aliasTerms(item.id)],q),placed=hit?list:list.filter(a=>pathHits.has(a.location_id));
  // 餘料箱也可用箱號或入庫單號搜尋（例如 RET-20261204）。
  const placedBoxes=boxes.filter(r=>hit||pathHits.has(r.placement.location_id)||storageMatch([r.label,r.document_no],q));
  if(!placed.length&&!placedBoxes.length)continue;
  placed.forEach(a=>tiers.add(a.location_id));placedBoxes.forEach(r=>tiers.add(r.placement.location_id));results.push({item,assignments:placed,boxes:placedBoxes});
 }
 results.sort((a,b)=>String(a.item.code).localeCompare(String(b.item.code),'en',{numeric:true}));
 return {results,tiers,pathHits};
}

// 倉庫平面圖：每個倉庫一張（地板寬深與格線，單位公分）。圖塊＝貨架（對應排，排內的組沿長邊由左到右等分）、走道、區域標示。
// 座標為圖塊中心，以中心旋轉（每 15 度）；畫面用 SVG（viewBox 單位＝公分），顏色用 SVG 的 fill 屬性，不用 style 屬性（網站 CSP）。
const STORAGE_FLOOR={grid:50,margin:100,bay:100,depth:60,aisle:150,maxCm:50000,maxBlocks:500};
const STORAGE_FLOOR_KINDS={shelf:'貨架',aisle:'走道',zone:'區域標示'};
const STORAGE_SHELF_DEFAULT='#9a9584';
function storageColor(value){const c=String(value||'').toLowerCase();return /^#[0-9a-f]{6}$/.test(c)?c:STORAGE_SHELF_DEFAULT;}
// 貨架上的文字顏色：依底色亮度選白字或深色字。
function storageTextColor(hex){const c=storageColor(hex),lin=i=>{const v=parseInt(c.slice(i,i+2),16)/255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;};return 0.2126*lin(1)+0.7152*lin(3)+0.0722*lin(5)>0.179?'#26302a':'#ffffff';}
function storageSwatchSvg(color){return `<svg class="storage-swatch" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><rect width="12" height="12" rx="3" fill="${storageColor(color)}"/></svg>`;}
// 旋轉後外框的一半寬、深（與 save_storage_floor_plan_v1 相同算法）。
function storageBlockExtents(b){const r=(Number(b.rotation)||0)*Math.PI/180,c=Math.abs(Math.cos(r)),s=Math.abs(Math.sin(r)),w=Number(b.width_cm)||0,d=Number(b.depth_cm)||0;return {hx:(w*c+d*s)/2,hy:(w*s+d*c)/2};}
// 圖塊（旋轉後的外框）是否在地板內；與資料庫相同容許 1 公分誤差。
function storageBlockInside(b,width,depth){const {hx,hy}=storageBlockExtents(b);return b.x_cm-hx>=-1&&b.x_cm+hx<=width+1&&b.y_cm-hy>=-1&&b.y_cm+hy<=depth+1;}
// 兩個旋轉矩形是否重疊（分離軸定理；邊貼邊不算重疊）。
function storageBlocksOverlap(a,b){
 const axis=x=>{const r=(Number(x.rotation)||0)*Math.PI/180;return [[Math.cos(r),Math.sin(r)],[-Math.sin(r),Math.cos(r)]];};
 const reach=(x,[nx,ny])=>{const [[ux,uy],[vx,vy]]=axis(x);return x.width_cm/2*Math.abs(ux*nx+uy*ny)+x.depth_cm/2*Math.abs(vx*nx+vy*ny);};
 const dx=b.x_cm-a.x_cm,dy=b.y_cm-a.y_cm;
 return [...axis(a),...axis(b)].every(n=>Math.abs(dx*n[0]+dy*n[1])<reach(a,n)+reach(b,n)-0.5);
}
// 貨架、走道互相重疊時提示；區域標示可以蓋在其他圖塊上。
function storageFloorOverlaps(blocks){const solid=blocks.filter(b=>b.kind!=='zone'),out=[];for(let i=0;i<solid.length;i++)for(let j=i+1;j<solid.length;j++)if(storageBlocksOverlap(solid[i],solid[j]))out.push([solid[i],solid[j]]);return out;}
function storageSnap(value,grid){return Math.round(value/grid)*grid;}
// 拖曳或用方向鍵移動：外框左上角對齊格線，並限制在地板內。
function storageFloorPlace(b,x,y,width,depth,grid){
 const {hx,hy}=storageBlockExtents(b),fit=(v,h,max)=>h*2>=max?max/2:Math.min(max-h,Math.max(h,v));
 return {x_cm:Math.round(fit(storageSnap(x-hx,grid)+hx,hx,width)),y_cm:Math.round(fit(storageSnap(y-hy,grid)+hy,hy,depth))};
}
// 貨架預設大小：每組 100 公分寬、深 60 公分。
function storageShelfSize(index,rowId){return {width_cm:Math.max(1,index.kids(rowId).length)*STORAGE_FLOOR.bay,depth_cm:STORAGE_FLOOR.depth};}
// 尚未設計平面圖時的自動排列：排由上往下排列，排與排之間放走道（與清單檢視相同順序）；設計時可再調整。
function storageFloorAuto(index,warehouseId){
 const F=STORAGE_FLOOR,rows=index.kids(warehouseId),sizes=rows.map(r=>storageShelfSize(index,r.id).width_cm),longest=Math.max(400,...sizes),blocks=[];
 rows.forEach((r,i)=>{
  const top=F.margin+i*(F.depth+F.aisle);
  blocks.push({kind:'shelf',location_id:r.id,shelf_type_id:null,label:'',x_cm:F.margin+sizes[i]/2,y_cm:top+F.depth/2,width_cm:sizes[i],depth_cm:F.depth,rotation:0});
  if(i<rows.length-1)blocks.push({kind:'aisle',location_id:null,shelf_type_id:null,label:'走道',x_cm:F.margin+longest/2,y_cm:top+F.depth+F.aisle/2,width_cm:longest,depth_cm:F.aisle,rotation:0});
 });
 const width=Math.min(F.maxCm,Math.ceil((longest+F.margin*2)/F.grid)*F.grid),depth=Math.min(F.maxCm,Math.max(400,Math.ceil((F.margin*2+rows.length*F.depth+Math.max(0,rows.length-1)*F.aisle)/F.grid)*F.grid));
 return {warehouse_id:warehouseId,width_cm:width,depth_cm:depth,grid_cm:F.grid,row_version:null,blocks,auto:true};
}
// 新放上平面圖的貨架：放在目前所有圖塊下方（隔一個走道寬），地板不夠時自動加大。
function storageFloorAppend(draft,b){
 const F=STORAGE_FLOOR,grid=draft.grid_cm||F.grid,{hx,hy}=storageBlockExtents(b),bottom=Math.max(0,...draft.blocks.map(x=>x.y_cm+storageBlockExtents(x).hy));
 b.x_cm=Math.round(F.margin+hx);b.y_cm=Math.round((bottom?bottom+F.aisle:F.margin)+hy);
 draft.width_cm=Math.min(F.maxCm,Math.max(draft.width_cm,Math.ceil((b.x_cm+hx+F.margin)/grid)*grid));
 draft.depth_cm=Math.min(F.maxCm,Math.max(draft.depth_cm,Math.ceil((b.y_cm+hy+F.margin)/grid)*grid));
 return b;
}
// 送出的平面圖：地板尺寸＋全部圖塊（有 id 的更新、沒有 id 的新增、沒送出的刪除）；走道與區域標示不帶排與貨架種類。
function storageFloorPayload(draft){
 const out={warehouse_id:draft.warehouse_id,width_cm:Math.round(draft.width_cm),depth_cm:Math.round(draft.depth_cm),grid_cm:draft.grid_cm,blocks:draft.blocks.map(b=>{
  const x={kind:b.kind,label:b.kind==='shelf'?'':String(b.label||'').trim().slice(0,40),x_cm:Math.round(b.x_cm),y_cm:Math.round(b.y_cm),width_cm:Math.round(b.width_cm),depth_cm:Math.round(b.depth_cm),rotation:Number(b.rotation)||0};
  if(b.id)x.id=b.id;if(b.kind==='shelf'){x.location_id=b.location_id;if(b.shelf_type_id)x.shelf_type_id=b.shelf_type_id;}
  return x;
 })};
 if(draft.row_version)out.row_version=draft.row_version;
 return out;
}
// 指定位置時貨架的狀態：任一層建議放入＝suggested，任一層可放＝placeable，其餘＝blocked。
function storageShelfPlaceState(index,rowId,itemIds,categoryIds){const states=storageTiersUnder(index,rowId).map(t=>storageTierPlaceState(index,t.id,itemIds,categoryIds));return states.includes('suggested')?'suggested':states.includes('placeable')?'placeable':'blocked';}
// 一排（貨架）上的品項與餘料箱數。
function storageRowCount(index,rowId){return storageTiersUnder(index,rowId).reduce((n,t)=>n+index.at(t.id).length+index.boxesAt(t.id).length,0);}

const storageCache={source:undefined,index:storageIndex(null)};
function storageCurrentIndex(){if(storageCache.source!==state.inventoryStorage){storageCache.source=state.inventoryStorage;storageCache.index=storageIndex(state.inventoryStorage);}return storageCache.index;}
function storageInventoryText(itemId){const index=storageCurrentIndex(),list=index.of(itemId);return list.length?index.path(list[0].location_id)+(list.length>1?` +${list.length-1}`:''):'未上架';}
// 「指定位置」捷徑只給啟用中的品項，而且要有庫存新增權限並已建立倉庫（與倉儲配置的「未上架」清單相同）。
function storageCanPlace(index,item){return !!item&&item.stockStatus==='active'&&!!index.data.permissions.create&&index.kids('').length>0;}
// 配置圖的庫存文字：原單位數量，線材另外加上散料米數（含餘料箱，例如「0 箱＋散料 120 米」）；沒有散料時與其他品項相同。
function storageStockText(item){const loose=Math.round((Number(item?.looseMeters)||0)*100)/100;return `${item?.quantity??''} ${item?.unit||''}`.trim()+(loose?`＋散料 ${loose} 米`:'');}
// 「架上應已無貨」：原單位與散料米數都沒有庫存才提示（線材整箱用完但還有散料時不提示）。
function storageOutOfStock(item){return !!item&&Number(item.quantity)===0&&!(Number(item.looseMeters)>0);}
// 即時庫存「存放位置」欄：主要位置代碼（有其他位置時加上 +N），點一下切到倉儲配置並開啟該層。
function storageInventoryCell(item){
 if(!state.inventoryStorage)return '<small class="storage-muted">—</small>';
 const index=storageCurrentIndex(),list=index.of(item.id);
 if(!list.length)return storageCanPlace(index,item)?`<button type="button" class="storage-cell-link is-empty" data-storage-place="${esc(item.id)}" title="指定位置">未上架</button>`:'<small class="storage-muted">未上架</small>';
 const first=list[0];
 return `<button type="button" class="storage-cell-link" data-storage-jump="${esc(first.location_id)}" title="${esc(list.map(a=>index.path(a.location_id)+(a.is_primary?'（主要）':'')).join('、'))}">${esc(index.path(first.location_id))}</button>${list.length>1?`<small class="storage-muted"> +${list.length-1}</small>`:''}`;
}
// place：沒有位置時，在「尚未指定位置」後面加上「指定位置」捷徑（呼叫端先確認 storageCanPlace）。
function storageHintHtml(index,itemId,prefix,{place=false}={}){
 const list=index.of(itemId);
 if(!list.length)return `<small class="storage-hint-line">${esc(prefix)}：尚未指定位置${place?`　<button type="button" class="storage-link" data-storage-place="${esc(itemId)}">指定位置</button>`:''}</small>`;
 return `<small class="storage-hint-line">${esc(prefix)}：${list.map(a=>`<button type="button" class="storage-link" data-storage-open="${esc(a.location_id)}">${esc(index.path(a.location_id))}</button>${a.is_primary&&list.length>1?'（主要位置）':''}`).join('、')}</small>`;
}
// 「確認送達公司」視窗：進貨單每個品項（同品項多列合併）一列，顯示數量與建議上架位置，做法同進貨單明細的位置提示。
function storageReceiptDeliveryHtml(index,lines,findItem){
 const groups=new Map();
 for(const line of lines){if(!line?.itemId)continue;if(!groups.has(line.itemId))groups.set(line.itemId,[]);groups.get(line.itemId).push(line);}
 if(!groups.size)return '';
 const amount=(list,it)=>{const sums=new Map();for(const line of list){const unit=line.quantityUnit==='meter'?'米':(it?.unit||line.packageUnitSnapshot||'');sums.set(unit,(sums.get(unit)||0)+(Number(line.quantity)||0));}return [...sums].map(([unit,sum])=>`${Math.round(sum*100)/100}${unit?' '+unit:''}`).join('＋');};
 let missing=0;
 const rows=[...groups].map(([itemId,list])=>{
  const it=findItem(itemId),placed=index.of(itemId).length>0;if(!placed)missing++;
  return `<li><span class="storage-delivery-item"><span class="storage-code">${esc(it?.code||'—')}</span> ${esc(it?.name||'已刪除的品項')}</span><span class="storage-delivery-qty">${esc(amount(list,it))}</span>${storageHintHtml(index,itemId,'建議上架',{place:!placed&&storageCanPlace(index,it)})}</li>`;
 }).join('');
 return `<h3>送達公司後的上架位置</h3><p class="storage-hint">${missing?`${missing} 個品項尚未指定位置。`:`${groups.size} 個品項都已指定位置。`}點位置代碼可查看倉儲配置；確認送達不會改變位置資料。</p><ul>${rows}</ul>`;
}
// 品項明細（即時庫存點開的「修改品項」視窗）：列出全部位置，主要位置排第一並標示，附上各位置備註與停用提示。
function storageItemDetailHtml(index,item){
 const list=index.of(item.id);
 const rows=list.map(a=>{const l=index.byId.get(a.location_id);return `<li><button type="button" class="storage-cell-link" data-storage-jump="${esc(a.location_id)}" title="切到倉儲配置並開啟此層">${esc(index.path(a.location_id)||'已刪除的位置')}</button>${a.is_primary?'<span class="storage-tag is-primary">★主要位置</span>':''}${l&&!storageActive(l)?'<span class="storage-tag is-inactive">位置已停用，請移架</span>':''}<small>${esc(storageCrumbText(index,a.location_id))}</small>${a.note?`<small class="storage-item-detail-note">備註：${esc(a.note)}</small>`:''}</li>`;}).join('');
 return `<div class="storage-item-detail-head"><b>存放位置（${list.length}）</b></div>${rows?`<ul>${rows}</ul>`:`<p class="storage-hint">尚未指定位置（未上架）。${storageCanPlace(index,item)?`<button type="button" class="storage-link" data-storage-place="${esc(item.id)}">指定位置</button>`:''}</p>`}${storageItemBoxesHtml(index,item)}<p class="storage-hint">點位置代碼會切到「倉儲配置」並開啟該層；數量為即時庫存總數，不是各位置數量。</p>`;
}
// 品項明細的「餘料箱」：每箱一列，列出放置位置（或「指定位置」）、剩餘米數與備註；沒有餘料箱時不顯示。
function storageItemBoxesHtml(index,item){
 const boxes=index.boxesOf(item.id);if(!boxes.length)return '';
 const rows=boxes.map(r=>{const pl=r.placement,state=pl?storageRemnantState(r):'';return `<li>${pl?`<button type="button" class="storage-cell-link" data-storage-jump="${esc(pl.location_id)}" title="切到倉儲配置並開啟此層">${esc(index.path(pl.location_id)||'已刪除的位置')}</button>`:`<span class="storage-muted">未指定位置</span>${storageCanPlaceBox(index,r)?`<button type="button" class="storage-link" data-storage-place-box="${esc(r.id)}">指定位置</button>`:''}`}${state?`<span class="storage-tag is-inactive">${esc(state)}</span>`:''}<small>${esc(storageRemnantText(r))}｜${esc(r.return_date||'')} 入庫</small>${pl?.note?`<small class="storage-item-detail-note">備註：${esc(pl.note)}</small>`:''}</li>`;}).join('');
 return `<div class="storage-item-detail-head storage-item-detail-boxes"><b>餘料箱（${boxes.length}）</b></div><ul>${rows}</ul>`;
}
// 案場餘料入庫單：已儲存的散料（每列一箱）顯示放置位置；未指定時可逐箱「指定位置」。
function storageSiteReturnHintHtml(index,r){
 const pl=r.placement,state=pl?storageRemnantState(r):'';
 if(pl)return `<small class="storage-hint-line">放置位置：<button type="button" class="storage-link" data-storage-open="${esc(pl.location_id)}">${esc(index.path(pl.location_id)||'已刪除的位置')}</button>（${esc(storageRemnantText(r))}${state?'；'+esc(state):''}）${pl.note?`　備註：${esc(pl.note)}`:''}</small>`;
 return `<small class="storage-hint-line">放置位置：尚未指定（${esc(storageRemnantText(r))}）${storageCanPlaceBox(index,r)?`　<button type="button" class="storage-link" data-storage-place-box="${esc(r.id)}">指定位置</button>`:''}</small>`;
}
// 修改中的表單內容（離開視窗前比對是否有未儲存的修改）。
function storageFormSignature(form){return new URLSearchParams(new FormData(form)).toString();}
// 取貨、進貨、退貨單明細：選好品項後在下方顯示位置（做法與品名對照提示相同，不改動表單值）。
function refreshTransactionStorageLabels(){
 const form=document.querySelector('#modalForm');if(!form)return;
 const type=document.querySelector('#simpleModal')?.dataset.type||'',ready=!!state.inventoryStorage,index=storageCurrentIndex();
 for(const row of form.querySelectorAll('[data-batch-row]')){
  const itemId=row.querySelector('[data-batch-item]')?.value||'',hint=ready&&itemId?storageHintHtml(index,itemId,type==='receiptModal'?'建議上架':'位置'):'';
  const photo=itemId&&typeof itemPhotoThumb==='function'?itemPhotoThumb(itemId):'',html=photo?`${photo}<div>${hint}</div>`:hint;
  let output=row.querySelector('[data-transaction-storage]');
  if(!output&&!html)continue;
  if(!output){output=document.createElement('div');output.dataset.transactionStorage='';output.className='transaction-storage span-2';row.append(output);}
  if(output._html!==html){output._html=html;output.innerHTML=html;}
  output.hidden=!html;
 }
}
// 盤點校正：顯示品項的所有位置，提醒每個位置都要清點。數量校正仍使用既有流程。
function refreshAdjustStorageHint(){
 const hint=document.querySelector('#adjustStockHint');if(!hint)return;
 let output=document.querySelector('[data-adjust-storage]');
 if(!output){output=document.createElement('p');output.dataset.adjustStorage='';output.className='span-2 form-sync-hint storage-adjust-hint';output.setAttribute('aria-live','polite');hint.after(output);}
 const itemId=document.querySelector('#adjustItem')?.value||'',index=storageCurrentIndex(),list=itemId&&state.inventoryStorage?index.of(itemId):[];
 const html=!itemId||!state.inventoryStorage?'':list.length?`存放位置：${list.map(a=>`<button type="button" class="storage-link" data-storage-jump="${esc(a.location_id)}">${esc(index.path(a.location_id))}</button>${a.is_primary&&list.length>1?'（主要）':''}`).join('、')}。盤點時請清點每個位置。`:'此品項尚未指定存放位置。';
 if(output.innerHTML!==html)output.innerHTML=html;
 output.hidden=!html;
}
// 「確認送達公司」視窗（receipt-delivery.js 開啟時與倉儲資料更新後呼叫）：在送達選擇上方列出各品項的建議上架位置。
function refreshReceiptDeliveryStorage(){
 const dialog=document.querySelector('#receiptDeliveryDialog');if(!dialog)return;
 const id=dialog.dataset.documentId||'',lines=id&&state.inventoryStorage&&typeof receiptDocumentRows==='function'?receiptDocumentRows(id,'receipt'):[];
 const html=storageReceiptDeliveryHtml(storageCurrentIndex(),typeof validReceiptLine==='function'?lines.filter(validReceiptLine):lines,itemId=>byId(state.inventory||[],itemId));
 let output=dialog.querySelector('[data-delivery-storage]');
 if(!output&&!html)return;
 if(!output){output=document.createElement('section');output.dataset.deliveryStorage='';output.className='receipt-delivery-storage';output.setAttribute('aria-label','送達公司後的上架位置');output.setAttribute('aria-live','polite');const form=dialog.querySelector('form');form?form.before(output):dialog.append(output);}
 if(output.innerHTML!==html)output.innerHTML=html;
 output.hidden=!html;
}
// 品項明細（修改品項視窗）：在儲存按鈕上方加入「存放位置」區塊；位置區塊只有按鈕，不影響表單送出的欄位。
function refreshItemModalStorage(){
 const modal=document.querySelector('#simpleModal'),form=document.querySelector('#modalForm');if(!modal||!form)return;
 const item=modal.dataset.type==='itemModal'&&state.inventoryStorage?byId(state.inventory||[],modal.dataset.id):null;
 const html=item?storageItemDetailHtml(storageCurrentIndex(),item):'';
 let output=form.querySelector('[data-item-storage]');
 if(!output&&!html)return;
 if(!output){output=document.createElement('section');output.dataset.itemStorage='';output.className='span-2 storage-item-detail';output.setAttribute('aria-label','存放位置');const submit=form.querySelector(':scope > .form-submit');submit?submit.before(output):form.append(output);form._storageBaseline=storageFormSignature(form);}
 if(output.innerHTML!==html)output.innerHTML=html;
 output.hidden=!html;
}
// 案場餘料入庫單視窗（site-returns.js 開啟時、明細變更與倉儲資料更新後呼叫）：每列散料下方顯示放置位置。
// 尚未儲存的散料列提示「儲存後可逐箱指定」；原單位與歷史未分箱散料不顯示。只加入按鈕，不影響表單送出的欄位。
function refreshSiteReturnStorage(){
 const dialog=document.querySelector('#siteReturnDialog');if(!dialog)return;
 const ready=!!state.inventoryStorage,index=storageCurrentIndex();
 for(const row of dialog.querySelectorAll('.site-return-line')){
  const box=ready?index.box(row.dataset.lineId):null,meter=row.querySelector('[data-return-mode]')?.value==='meter',saved=!!row.dataset.originalMode;
  // 已儲存的餘料箱改了品項或單位時，儲存後會成為新的一箱，先不顯示原箱位置。
  const html=box&&meter&&row.querySelector('[data-return-item]')?.value===box.inventory_item_id?storageSiteReturnHintHtml(index,box):ready&&meter&&!saved?'<small class="storage-hint-line">放置位置：儲存後可逐箱指定</small>':'';
  let output=row.querySelector('[data-return-storage]');
  if(!output&&!html)continue;
  if(!output){output=document.createElement('div');output.dataset.returnStorage='';output.className='transaction-storage return-storage span-2';row.append(output);}
  if(output.innerHTML!==html)output.innerHTML=html;
  output.hidden=!html;
 }
}

(()=>{
 const views=new Set();
 let index=storageCurrentIndex(),mainView=null,loadId=0;
 const mobile=()=>matchMedia(STORAGE_MOBILE_QUERY).matches;
 const items=()=>state.inventory||[];
 const item=id=>byId(items(),id);
 const photo=(id,options)=>typeof itemPhotoThumb==='function'?itemPhotoThumb(id,options):'';
 const category=id=>byId(state.categories||[],id);
 const aliasTerms=id=>typeof itemAliasTerms==='function'?itemAliasTerms(id):[];
 const perms=view=>view.readonly?{}:(index.data.permissions||{});
 const region=(view,name)=>view.root.querySelector(`[data-st-region="${name}"]`);
 const catName=id=>category(id)?.name||'已刪除種類';
 const catsLabel=ids=>ids.map(catName).join('・')||'未規劃';
 const tierLabel=t=>`第 ${t.code} 層${t.name?'｜'+t.name:''}`;
 const crumb=id=>storageCrumbText(index,id);
 const unassignedItems=()=>items().filter(i=>i.stockStatus==='active'&&!index.of(i.id).length);
 const meters=value=>storageMeters(value);
 const byCode=(a,b)=>String(a.code).localeCompare(String(b.code),'en',{numeric:true});
 // 檢視方式（平面圖／清單）記在瀏覽器，下次開啟沿用。
 const MODE_KEY='guc-inventory-storage-mode';
 const savedMode=()=>{try{return localStorage.getItem(MODE_KEY)==='list'?'list':'floor';}catch{return 'floor';}};

 function dialog(title,body,{wide=false}={}){
  const d=document.createElement('dialog');d.className='storage-dialog'+(wide?' storage-dialog-wide':'');d.setAttribute('aria-label',title);
  d.innerHTML=`<header class="modal-head"><h2>${esc(title)}</h2><button type="button" data-st-close aria-label="關閉" title="關閉">×</button></header><div class="storage-dialog-body">${body}</div>`;
  document.body.append(d);d.addEventListener('close',()=>d.remove());
  d.querySelector('[data-st-close]').onclick=()=>{if(!d.hasAttribute('aria-busy'))d.close();};
  d.addEventListener('cancel',event=>{if(d.hasAttribute('aria-busy'))event.preventDefault();});
  d.showModal();return d;
 }
 async function submitting(d,task){
  if(d.hasAttribute('aria-busy'))return;
  const buttons=[...d.querySelectorAll('button[type=submit],[data-st-busy]')],error=d.querySelector('[data-st-error]');
  d.setAttribute('aria-busy','true');buttons.forEach(b=>b.disabled=true);if(error)error.textContent='';
  try{await task();}catch(e){if(error&&d.isConnected)error.textContent=e.message;else showToast(e.message,'操作失敗');}
  finally{d.removeAttribute('aria-busy');buttons.forEach(b=>b.disabled=false);}
 }
 // 種類不符：伺服器回覆「種類不符：…」時先詢問，確認後才帶 confirm_category_mismatch 重送。
 async function write(operation,payload){
  try{return (await apiRequest({operation,payload}))?.result;}
  catch(error){
   if(/^種類不符：/.test(error.message)&&!payload.confirm_category_mismatch){
    if(!confirm(error.message.replace(/請確認後再放入。?$/,'')+'\n\n確定仍要放入嗎？'))throw Error('已取消，品項沒有放入。');
    return write(operation,{...payload,confirm_category_mismatch:true});
   }
   throw error;
  }
 }
 async function reload({quiet=false}={}){
  const request=++loadId;
  try{const result=await apiRequest({method:'GET',scope:'inventory_storage'});if(request!==loadId)return;state.inventoryStorage=result.inventory_storage||{};refreshAll(true);}
  catch(error){if(!quiet)showToast(error.message,'倉儲配置讀取失敗');}
 }
 function refreshAll(withInventory=false){
  index=storageCurrentIndex();
  for(const view of views){if(view.root.isConnected)render(view);else views.delete(view);}
  if(withInventory&&typeof renderInventory==='function'&&document.querySelector('#inventoryTable'))renderInventory();
  refreshTransactionStorageLabels();refreshAdjustStorageHint();refreshReceiptDeliveryStorage();refreshItemModalStorage();refreshSiteReturnStorage();
  document.querySelectorAll('[data-storage-map]').forEach(b=>b.hidden=!state.inventoryStorage||!index.kids('').length);
 }
 window.renderInventoryStorage=()=>refreshAll(false);

 function createView(root,{readonly=false}={}){
  const view={root,readonly,mode:savedMode(),rowId:'',design:null,drag:null,saving:false,warehouseId:'',tierId:'',query:'',focusCat:'',editing:false,placing:null,selected:{items:new Set(),boxes:new Set()},collapsed:new Set(),collapsedFor:'',showUnassigned:false,sheet:false,inspect:null,search:{results:[],tiers:new Set()}};
  root.classList.add('storage-view');root.classList.toggle('storage-readonly',readonly);
  root.innerHTML=`<div class="page-actions storage-head"><div><h2>倉儲配置</h2><p>記錄品項放在哪一層；數量仍以即時庫存（期初＋進貨－取貨＋盤點）為準。</p></div><div class="storage-head-actions" data-st-region="actions"></div></div>
<div class="storage-toolbar"><div class="storage-seg" role="group" aria-label="切換倉庫" data-st-region="warehouses"></div><label class="search storage-search">⌕<input type="search" data-st-search placeholder="搜尋品項編號、品名、品牌、型號或位置代碼（例：1F-A-2）" aria-label="搜尋品項或位置" autocomplete="off"></label><div class="storage-toolbar-actions" data-st-region="tools"></div></div>
<div class="storage-legend" data-st-region="legend"></div>
<div class="storage-banner" data-st-region="banner" role="status" hidden></div>
<div class="storage-layout"><div class="storage-main"><section class="storage-plan" data-st-region="plan" aria-label="平面配置圖"></section><div class="storage-results" data-st-region="results" aria-live="polite"></div>
<section class="storage-unassigned" data-st-region="unassigned" hidden><div class="storage-sec-head"><b data-st-unassigned-title>未上架品項</b><button type="button" class="outline" data-st="toggle-unassigned">收合</button></div><p class="storage-hint">尚未指定任何位置的啟用品項。點「指定位置」後，配置圖上可以放的層會亮起，點選即可指定；手機改用下拉選單選擇。<span data-st-select-tip>也可以勾選多筆（品項、餘料箱各最多 ${STORAGE_SELECT_LIMIT}），按「指定到同一層」一次放入。</span></p><div class="storage-unassigned-filters"><select data-st-unassigned-cat aria-label="未上架品項的貨品種類"></select><label class="search storage-unassigned-search">⌕<input type="search" data-st-unassigned-q placeholder="搜尋未上架品項" aria-label="搜尋未上架品項" autocomplete="off"></label></div><div class="storage-select-scope"><label class="storage-select-all" hidden><input type="checkbox" data-st-select-all="items"><span data-st-select-all-text></span></label><ul class="storage-unassigned-list" data-st-unassigned-list></ul><div class="storage-boxes" data-st-boxes hidden><div class="storage-sec-head"><b data-st-boxes-title>未上架餘料箱</b></div><p class="storage-hint">案場餘料入庫的散料，每列一箱，各自記剩餘米數；可逐箱指定放置的層。</p><label class="storage-select-all" hidden><input type="checkbox" data-st-select-all="boxes"><span data-st-select-all-text></span></label><ul class="storage-unassigned-list" data-st-boxes-list></ul></div><div class="storage-select-bar" data-st-select-bar hidden><span data-st-select-count role="status"></span><span class="storage-select-actions"><button type="button" class="outline" data-st="select-clear">清除選取</button><button type="button" class="primary" data-st="select-place">指定到同一層</button></span></div></div></section></div>
<aside class="storage-panel" data-st-region="panel" aria-live="polite" aria-label="層詳細內容"></aside></div>
<div class="storage-scrim" data-st="close-sheet" aria-hidden="true"></div>`;
  views.add(view);bind(view);return view;
 }

 function render(view){
  const p=perms(view),warehouses=index.kids(''),canEdit=!!(p.create||p.update||p.delete);
  if(!warehouses.some(w=>w.id===view.warehouseId))view.warehouseId=(warehouses.find(storageActive)||warehouses[0])?.id||'';
  if(view.tierId&&(!index.byId.has(view.tierId)||storageAncestors(index,view.tierId)[0]?.id!==view.warehouseId))view.tierId='';
  if(!view.tierId){view.tierId=storageTiersUnder(index,view.warehouseId)[0]?.id||'';view.sheet=false;}
  if(view.collapsedFor!==view.warehouseId){
   view.collapsedFor=view.warehouseId;view.collapsed=new Set(mobile()?index.kids(view.warehouseId).slice(1).map(r=>r.id):[]);
   const row=storageAncestors(index,view.tierId)[1];if(row)view.collapsed.delete(row.id);
  }
  if(!canEdit)view.editing=false;
  // 平面圖設計中：換倉庫或切到清單時結束設計（呼叫端先確認未儲存的修改）；已刪除的排不再留在草稿上。
  if(view.design&&(view.readonly||view.mode!=='floor'||view.design.warehouse_id!==view.warehouseId))view.design=null;
  if(view.design)view.design.blocks=view.design.blocks.filter(b=>b.kind!=='shelf'||index.byId.get(b.location_id)?.parent_id===view.design.warehouse_id);
  if(!view.rowId||index.byId.get(view.rowId)?.parent_id!==view.warehouseId)view.rowId=storageAncestors(index,view.tierId)[1]?.id||index.kids(view.warehouseId)[0]?.id||'';
  if(view.inspect&&view.inspect.tierId!==view.tierId)view.inspect=null;
  storagePruneSelection(index,items(),view.selected);
  view.root.classList.toggle('storage-editing',view.editing);
  view.root.classList.toggle('storage-designing',!!view.design);
  const floor=view.mode==='floor',wh=index.byId.get(view.warehouseId),canDesign=floor&&!view.readonly&&!!wh&&!mobile()&&!!(index.plan(view.warehouseId)?p.update:p.create),canTypes=floor&&!!(p.create||p.update||p.delete);
  region(view,'actions').innerHTML=(p.create?'<button type="button" class="primary" data-st="layout">＋ 快速建立倉庫</button>':'')+(floor?(canDesign&&!view.design?'<button type="button" class="outline" data-st="design">設計平面圖</button>':'')+(canTypes?'<button type="button" class="outline" data-st="shelf-types">貨架種類</button>':''):canEdit&&warehouses.length?`<button type="button" class="outline${view.editing?' is-on':''}" data-st="edit" aria-pressed="${view.editing}">${view.editing?'完成編輯':'編輯配置'}</button>`:'');
  region(view,'warehouses').innerHTML=warehouses.map(w=>`<button type="button" class="${w.id===view.warehouseId?'is-on':''}${storageActive(w)?'':' is-inactive'}" data-st-warehouse="${esc(w.id)}" aria-pressed="${w.id===view.warehouseId}">${esc(w.name||w.code+' 倉庫')}${storageActive(w)?'':'（停用）'}</button>`).join('');
  const boxCount=index.unplacedBoxes().length;
  region(view,'tools').innerHTML=(view.readonly?'':`<button type="button" class="outline" data-st="toggle-unassigned" aria-expanded="${view.showUnassigned}">未上架 <span class="storage-badge">${unassignedItems().length}</span>${boxCount?` <span class="storage-badge is-remnant" title="未上架餘料箱">餘料箱 ${boxCount}</span>`:''}</button>`)+'<button type="button" class="outline" data-st="reload">重新讀取</button>';
  view.search=storageSearch(index,items(),view.query,aliasTerms);
  renderLegend(view);renderBanner(view);renderPlan(view);renderResults(view);renderUnassigned(view);renderPanel(view);
  view.root.classList.toggle('storage-sheet-open',view.sheet&&mobile());
 }
 function renderLegend(view){
  const used=[...new Set(storageTiersUnder(index,view.warehouseId).flatMap(t=>index.cats(t.id)))].sort((a,b)=>catName(a).localeCompare(catName(b),'zh-Hant'));
  if(view.focusCat&&!used.includes(view.focusCat))view.focusCat='';
  const chips=used.length?`<div class="storage-chips" role="group" aria-label="依規劃種類篩選">${used.map(id=>`<button type="button" class="storage-chip${view.focusCat===id?' is-on':view.focusCat?' is-off':''}" data-st-cat="${esc(id)}" aria-pressed="${view.focusCat===id}">${storageCategorySwatch(id)}${esc(catName(id))}</button>`).join('')}</div><p class="storage-hint">點種類只看該種類；色條＝該層規劃種類；⚠＝有種類不符的品項；⛔＝位置已停用。</p>`:'';
  region(view,'legend').innerHTML=(view.mode==='floor'?shelfLegend(view):'')+chips;
 }
 // 平面圖的貨架種類圖例：本倉庫平面圖用到的種類與貨架數（未指定種類＝未分類）。
 function shelfLegend(view){
  const fp=view.design||index.plan(view.warehouseId),counts=new Map();if(!fp)return '';
  for(const b of fp.blocks)if(b.kind==='shelf')counts.set(b.shelf_type_id||'',(counts.get(b.shelf_type_id||'')||0)+1);
  if(!counts.size)return '';
  const rows=[...counts].map(([id,n])=>{const t=index.shelfType(id);return {name:t?.name||'未分類',color:t?.color||'',n,order:t?Number(t.sort_order)||0:1e9};}).sort((a,b)=>a.order-b.order||a.name.localeCompare(b.name,'zh-Hant'));
  return `<div class="storage-fp-legend" role="list" aria-label="貨架種類"><b>貨架種類</b>${rows.map(r=>`<span role="listitem">${storageSwatchSvg(r.color)}${esc(r.name)}（${r.n}）</span>`).join('')}</div>`;
 }
 // 指定中的項目（view.placing＝{items:[品項 id],boxes:[餘料箱 id]}）：已刪除、已上架或已用完的項目先剔除，全部剔除時結束指定。
 function livePlacing(pl){
  if(!pl)return null;
  const items=pl.items.filter(id=>item(id)),boxes=pl.boxes.filter(id=>storageBoxPlaceable(index.box(id))&&item(index.box(id).inventory_item_id));
  return items.length||boxes.length?{...pl,items,boxes}:null;
 }
 // 指定中項目的品項（種類比對用；同一品項多箱只算一次）。
 const placingItems=pl=>[...new Map([...pl.items.map(item),...pl.boxes.map(id=>item(index.box(id)?.inventory_item_id))].filter(Boolean).map(it=>[it.id,it])).values()];
 const selectionPlacing=view=>{const items=[...view.selected.items],boxes=[...view.selected.boxes];return items.length||boxes.length?{items,boxes,selection:true}:null;};
 function renderBanner(view){
  const banner=region(view,'banner'),pl=view.placing=livePlacing(view.placing);
  if(!pl){banner.hidden=true;banner.innerHTML='';return;}
  const it=pl.items.length?item(pl.items[0]):null,box=pl.boxes.length?index.box(pl.boxes[0]):null,boxItem=box&&item(box.inventory_item_id),single=pl.items.length+pl.boxes.length===1;
  banner.hidden=false;
  banner.innerHTML=`<span>${!single?`請點選要放入已選 ${esc(storageSelectionText(pl.items.length,pl.boxes.length))}的層。綠框＝規劃種類都相符或不限種類，灰色＝已停用${pl.items.length?'或已放有其中的品項':''}。`:box?`請點選要放入餘料箱「${esc(box.label)}」（${esc(boxItem.code)} ${esc(boxItem.name)}，剩 ${esc(storageMeters(box.remaining_meters))} 米）的層。綠框＝規劃種類相符或不限種類，灰色＝已停用。`:`請點選要放入「${esc(it.code)} ${esc(it.name)}」的層。綠框＝規劃種類相符或不限種類，灰色＝已停用或已放在該層。`}${view.mode==='floor'?'<small class="storage-banner-floor">平面圖：先點貨架，再點下方立面圖中的層。</small>':''}</span><span class="storage-banner-actions"><button type="button" class="outline" data-st="place-select">改用下拉選單</button><button type="button" class="outline" data-st="place-cancel">取消</button></span>`;
 }
 function tools(view,l,siblings){
  const p=perms(view),i=siblings.indexOf(l),horizontal=l.kind==='bay';
  return `<span class="storage-tools">${p.update&&siblings.length>1?`<button type="button" data-st-move="${esc(l.id)}" data-dir="-1" ${i<=0?'disabled':''} aria-label="${esc(l.path_code)} 往${horizontal?'左':'上'}移" title="往${horizontal?'左':'上'}移">${horizontal?'◀':'▲'}</button><button type="button" data-st-move="${esc(l.id)}" data-dir="1" ${i>=siblings.length-1?'disabled':''} aria-label="${esc(l.path_code)} 往${horizontal?'右':'下'}移" title="往${horizontal?'右':'下'}移">${horizontal?'▶':'▼'}</button>`:''}${p.update?`<button type="button" data-st-edit="${esc(l.id)}" aria-label="修改 ${esc(l.path_code)}" title="修改">✎</button>`:''}${p.delete?`<button type="button" class="storage-danger" data-st-delete="${esc(l.id)}" aria-label="刪除 ${esc(l.path_code)}" title="刪除">🗑</button>`:''}</span>`;
 }
 // items：貨架立面（平面圖點開貨架）在每層列出前 3 個品項或餘料箱名稱。
 function tierHtml(view,t,{items=false}={}){
  const cats=index.cats(t.id),list=index.at(t.id),boxes=index.boxesAt(t.id),active=storageActive(t),mismatch=list.some(a=>storageIsMismatch(index,t.id,item(a.inventory_item_id)))||boxes.some(r=>storageIsMismatch(index,t.id,item(r.inventory_item_id)));
  const names=items?[...list.map(a=>[item(a.inventory_item_id)?.name||'已刪除的品項',a.inventory_item_id]),...boxes.map(r=>[`餘料箱 ${r.label}`,r.inventory_item_id])]:[];
  const itemsHtml=items?`<span class="storage-tier-items">${names.length?names.slice(0,3).map(([n,id])=>`<span class="storage-tier-item">${photo(id,{link:false,small:true,empty:false})}<span>${esc(n)}</span></span>`).join('')+(names.length>3?`<span class="storage-muted">另 ${names.length-3} 項</span>`:''):'<span class="storage-muted">（空）</span>'}</span>`:'';
  const pl=view.placing,place=pl?storageTierPlaceState(index,t.id,pl.items,placingItems(pl).map(it=>it.categoryId)):'',count=list.length+boxes.length;
  const cls=['storage-tier',t.id===view.tierId?'is-selected':'',view.search.tiers.has(t.id)?'is-hit':'',view.focusCat&&!cats.includes(view.focusCat)?'is-dim':'',count?'':'is-empty',active?'':'is-inactive',place==='blocked'?'is-blocked':place==='suggested'?'is-placeable is-suggested':place?'is-placeable':''].filter(Boolean).join(' ');
  return `<button type="button" class="${cls}" data-st-tier="${esc(t.id)}" aria-pressed="${t.id===view.tierId}" aria-label="${esc(t.path_code)}，${esc(catsLabel(cats))}，${list.length} 個品項${boxes.length?`、${boxes.length} 個餘料箱`:''}${active?'':'，已停用'}${mismatch?'，有種類不符的品項':''}"><span class="storage-strip${cats.length?'':' is-none'}">${cats.map(id=>`${storageCategorySwatch(id)}`).join('')}</span><span class="storage-tier-label"><b>${esc(tierLabel(t))}</b><span>${esc(catsLabel(cats))}</span>${itemsHtml}</span><span class="storage-tier-flags">${active?'':'<span aria-hidden="true">⛔</span>'}${mismatch?'<span aria-hidden="true">⚠</span>':''}${count?`<span class="storage-badge">${count}</span>`:''}</span></button>`;
 }
 function renderPlan(view){
  const plan=region(view,'plan'),p=perms(view);
  if(!state.inventoryStorage){plan.innerHTML='<p class="storage-empty">倉儲配置資料尚未載入，請按「重新讀取」。</p>';return;}
  const wh=index.byId.get(view.warehouseId);
  if(!wh){plan.innerHTML=`<div class="storage-empty"><p>尚未建立倉庫。</p><p class="storage-hint">${p.create?'按「＋ 快速建立倉庫」，一次建立倉庫、排、組、層（例如 1F：A、B、C 三排，每排 3 組，每組 3 層）。':'請由具有庫存新增權限的人員建立倉庫配置。'}</p></div>`;return;}
  if(view.mode==='floor'){renderFloor(view,wh);return;}
  const rows=index.kids(wh.id),warehouses=index.kids('');
  const head=`<div class="storage-plan-head"><h3>${esc(wh.name||wh.code+' 倉庫')} <span class="storage-code">${esc(wh.code)}</span>${storageActive(wh)?'':'<span class="storage-tag is-inactive">已停用</span>'}</h3><span class="storage-hint">${rows.length} 排・${storageTiersUnder(index,wh.id).length} 層　點任一層查看內容</span>${view.editing?tools(view,wh,warehouses):''}${modeSwitch(view)}</div>`;
  const body=rows.map((r,ri)=>{
   const bays=index.kids(r.id),tierCount=storageTiersUnder(index,r.id).length,itemCount=storageTiersUnder(index,r.id).reduce((n,t)=>n+index.at(t.id).length+index.boxesAt(t.id).length,0),collapsed=view.collapsed.has(r.id);
   return `<section class="storage-row${collapsed?' is-collapsed':''}${storageActive(r)?'':' is-inactive'}" data-st-row="${esc(r.id)}"><div class="storage-row-label"><button type="button" class="storage-row-toggle" data-st-toggle="${esc(r.id)}" aria-expanded="${!collapsed}"><b>${esc(r.code)}</b><small>${esc(r.name||'排')}</small><span class="storage-row-meta">${tierCount} 層・${itemCount} 項</span></button>${view.editing?tools(view,r,rows):''}</div><div class="storage-bays" data-bays="${Math.max(1,bays.length)}">${bays.map(b=>`<div class="storage-bay${storageActive(b)?'':' is-inactive'}"><div class="storage-bay-title"><span>第 ${esc(b.code)} 組${b.name?'｜'+esc(b.name):''}</span>${view.editing?tools(view,b,bays):''}</div>${[...index.kids(b.id)].reverse().map(t=>tierHtml(view,t)).join('')}${view.editing&&p.create?`<button type="button" class="storage-add" data-st-add="tier" data-parent="${esc(b.id)}">＋ 新增層</button>`:''}</div>`).join('')}${view.editing&&p.create?`<button type="button" class="storage-add storage-add-bay" data-st-add="bay" data-parent="${esc(r.id)}">＋ 新增組</button>`:''}${bays.length||view.editing?'':'<p class="storage-hint">此排尚未建立組。</p>'}</div></section>${ri<rows.length-1?'<div class="storage-aisle" aria-hidden="true">走　道</div>':''}`;
  }).join('');
  plan.innerHTML=head+`<div class="storage-warehouse">${body||'<p class="storage-hint">此倉庫尚未建立排。</p>'}${view.editing&&p.create?`<div class="storage-add-row"><button type="button" class="storage-add" data-st-add="row" data-parent="${esc(wh.id)}">＋ 新增排</button></div>`:''}</div>`;
  // 網站 CSP（style-src 'self'）會擋下 HTML 的 style 屬性，組數改用 CSSOM 設定。
  plan.querySelectorAll('.storage-bays[data-bays]').forEach(el=>el.style.setProperty('--bays',el.dataset.bays));
 }
 // ── 平面圖 ──────────────────────────────────────────────
 const SVG_NS='http://www.w3.org/2000/svg';
 let svgSeq=0,fpSeq=0;
 const fpKey=()=>`new-${++fpSeq}`;
 const fpUnit=fp=>Math.max(fp.width_cm,fp.depth_cm)/100;
 const fpNum=n=>Math.round(n*10)/10;
 const fpMeters=cm=>`${Math.round(cm)/100}`;
 const rowName=r=>r?`${r.code} 排`:'已刪除的排';
 const blockName=b=>b.kind==='shelf'?rowName(index.byId.get(b.location_id)):(b.label||STORAGE_FLOOR_KINDS[b.kind]);
 function modeSwitch(view){
  if(view.design)return '';
  const floor=view.mode==='floor';
  return `<div class="storage-seg storage-mode" role="group" aria-label="檢視方式"><button type="button" class="${floor?'is-on':''}" data-st-mode="floor" aria-pressed="${floor}">平面圖</button><button type="button" class="${floor?'':'is-on'}" data-st-mode="list" aria-pressed="${!floor}">清單</button></div>`;
 }
 function setMode(view,mode){
  if(view.mode===mode)return;
  view.mode=mode;view.editing=false;try{localStorage.setItem(MODE_KEY,mode);}catch{}
  render(view);
 }
 function fpContext(view,fp,design,{overlaps=true}={}){
  const pl=view.placing;
  return {u:fpUnit(fp),id:view.svgId||(view.svgId=`storage-fp-${++svgSeq}`),design,pl,cats:pl?placingItems(pl).map(it=>it.categoryId):[],
   overlap:design&&overlaps?new Set(storageFloorOverlaps(design.blocks).flat()):new Set()};
 }
 // 一個圖塊：外層只平移（文字保持正立），內層旋轉；貨架以種類顏色填色、組以細線分隔、粗線為取貨面。
 function blockSvg(view,b,ctx){
  const w=Number(b.width_cm),d=Number(b.depth_cm),u=ctx.u,design=ctx.design,shelf=b.kind==='shelf',row=shelf?index.byId.get(b.location_id):null;
  const cls=['storage-fp-block',`storage-fp-${b.kind}`];
  let title=blockName(b),attrs='',fill='',ink='',label=b.label||STORAGE_FLOOR_KINDS[b.kind],extra='',dividers='',front='';
  if(shelf){
   const type=index.shelfType(b.shelf_type_id),bays=index.kids(b.location_id).length,tiers=storageTiersUnder(index,b.location_id),count=storageRowCount(index,b.location_id);
   fill=storageColor(type?.color);ink=storageTextColor(fill);label=row?row.code:'?';
   title=`${rowName(row)}｜${type?type.name:'未分類'}｜${bays} 組・${tiers.length} 層・${count} 項`;
   if(count)extra=`<tspan class="storage-fp-count" dx="${fpNum(Math.min(w,d)*0.12+u*0.3)}">${count}</tspan>`;
   if(bays>1)dividers=`<path class="storage-fp-bays" d="${Array.from({length:bays-1},(_,i)=>`M${fpNum(-w/2+w*(i+1)/bays)} ${fpNum(-d/2)}V${fpNum(d/2)}`).join('')}"/>`;
   front=`<line class="storage-fp-front" x1="${fpNum(-w/2)}" y1="${fpNum(d/2)}" x2="${fpNum(w/2)}" y2="${fpNum(d/2)}"/>`;
   if(row&&!storageActive(row))cls.push('is-inactive');
   if(!design){
    if(view.rowId===b.location_id)cls.push('is-selected');
    if(tiers.some(t=>view.search.tiers.has(t.id)))cls.push('is-hit');
    if(view.focusCat&&!tiers.some(t=>index.cats(t.id).includes(view.focusCat)))cls.push('is-dim');
    if(ctx.pl){const state=storageShelfPlaceState(index,b.location_id,ctx.pl.items,ctx.cats);cls.push(state==='blocked'?'is-blocked':state==='suggested'?'is-suggested':'is-placeable');}
    attrs=` data-st-shelf="${esc(b.location_id)}" tabindex="0" role="button" aria-pressed="${view.rowId===b.location_id}" aria-label="${esc(title)}"`;
   }
  }
  if(design){
   if(design.selected===b.key)cls.push('is-selected');
   if(ctx.overlap.has(b))cls.push('is-overlap');
   if(!storageBlockInside(b,design.width_cm,design.depth_cm))cls.push('is-outside');
   attrs=` data-fp-key="${esc(b.key)}" tabindex="0" role="button" aria-label="${esc(title)}（可拖曳移動）"`;
  }else if(!shelf)attrs=' aria-hidden="true"';
  const fs=shelf?Math.min(Math.max(Math.min(w,d)*0.6,u*1.6),u*4.5):Math.min(Math.max(Math.min(w,d)*0.4,u*1.4),u*3.5),hs=u*0.8;
  const body=`<rect class="storage-fp-body" x="${fpNum(-w/2)}" y="${fpNum(-d/2)}" width="${fpNum(w)}" height="${fpNum(d)}" rx="${fpNum(Math.min(w,d)*0.06)}"${shelf?` fill="${fill}"`:b.kind==='aisle'?` fill="url(#${ctx.id}-hatch)"`:''}/>`;
  const handle=design&&design.selected===b.key?`<rect class="storage-fp-handle" data-fp-resize="${esc(b.key)}" x="${fpNum(w/2-hs)}" y="${fpNum(d/2-hs)}" width="${fpNum(hs*2)}" height="${fpNum(hs*2)}" rx="${fpNum(hs*0.3)}"/>`:'';
  const text=`<text class="storage-fp-label" font-size="${fpNum(fs)}" text-anchor="middle" dominant-baseline="central"${shelf?` fill="${ink}" stroke="${fill}" stroke-width="${fpNum(fs*0.16)}"`:''}>${esc(label)}${extra}</text>`;
  return `<g class="${cls.join(' ')}" transform="translate(${fpNum(b.x_cm)} ${fpNum(b.y_cm)})"${attrs}><title>${esc(title)}</title><g transform="rotate(${Number(b.rotation)||0})">${body}${dividers}${front}</g>${text}${handle?`<g transform="rotate(${Number(b.rotation)||0})">${handle}</g>`:''}</g>`;
 }
 function floorSvg(view,fp,design){
  const W=fp.width_cm,D=fp.depth_cm,ctx=fpContext(view,fp,design),u=ctx.u,pad=u*1.2,id=ctx.id,hatch=fpNum(u*1.6);
  let grid=fp.grid_cm||STORAGE_FLOOR.grid;while(Math.max(W,D)/grid>150)grid*=2;
  // 區域標示在最下層、走道其次、貨架在最上層；設計中選取的圖塊最後畫（調整大小的方塊不被遮住）。
  const order={zone:0,aisle:1,shelf:2},blocks=[...fp.blocks].sort((a,b)=>order[a.kind]-order[b.kind]||(design?Number(a.key===design.selected)-Number(b.key===design.selected):0));
  const wh=index.byId.get(fp.warehouse_id);
  return `<svg class="storage-fp-svg" xmlns="${SVG_NS}" viewBox="${fpNum(-pad)} ${fpNum(-pad)} ${fpNum(W+pad*2)} ${fpNum(D+pad*2)}" role="group" aria-label="${esc(wh?.name||wh?.code||'')} 平面圖，地板 ${fpMeters(W)} × ${fpMeters(D)} 公尺"><defs><pattern id="${id}-grid" width="${grid}" height="${grid}" patternUnits="userSpaceOnUse"><path class="storage-fp-gridline" d="M${grid} 0H0V${grid}" stroke-width="${fpNum(u*0.08)}"/></pattern><pattern id="${id}-hatch" width="${hatch}" height="${hatch}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="storage-fp-hatchbg" width="${hatch}" height="${hatch}"/><line class="storage-fp-hatchline" x1="0" y1="0" x2="0" y2="${hatch}" stroke-width="${fpNum(u*0.35)}"/></pattern></defs><rect class="storage-fp-floor" width="${W}" height="${D}"/><rect class="storage-fp-grid" width="${W}" height="${D}" fill="url(#${id}-grid)"/>${blocks.map(b=>blockSvg(view,b,ctx)).join('')}<rect class="storage-fp-outline" width="${W}" height="${D}"/></svg>`;
 }
 // 貨架立面：點平面圖上的貨架後，在下方依「組」由左到右、「層」由上到下列出各層的品項；點層＝與清單檢視相同的層內容與指定流程。
 function elevationHtml(view){
  const row=index.byId.get(view.rowId);if(!row||row.parent_id!==view.warehouseId)return '';
  const block=(index.plan(view.warehouseId)?.blocks||[]).find(b=>b.location_id===row.id),type=index.shelfType(block?.shelf_type_id),bays=index.kids(row.id),tiers=storageTiersUnder(index,row.id);
  return `<section class="storage-elevation" data-st-elevation aria-label="${esc(rowName(row))}貨架立面"><div class="storage-elevation-head"><h4>${storageSwatchSvg(type?.color)}${esc(rowName(row))}${row.name?`｜${esc(row.name)}`:''}<span class="storage-tag">${esc(type?.name||'未分類')}</span>${storageActive(row)?'':'<span class="storage-tag is-inactive">已停用</span>'}</h4><span class="storage-hint">${bays.length} 組・${tiers.length} 層・${storageRowCount(index,row.id)} 項｜每組由上往下為最上層到第 1 層，點任一層查看或指定品項</span></div><div class="storage-bays" data-bays="${Math.max(1,bays.length)}">${bays.map(b=>`<div class="storage-bay${storageActive(b)?'':' is-inactive'}"><div class="storage-bay-title"><span>第 ${esc(b.code)} 組${b.name?'｜'+esc(b.name):''}</span></div>${[...index.kids(b.id)].reverse().map(t=>tierHtml(view,t,{items:true})).join('')||'<p class="storage-hint">此組尚未建立層。</p>'}</div>`).join('')||'<p class="storage-hint">此排尚未建立組，請切到「清單」並按「編輯配置」新增組與層。</p>'}</div></section>`;
 }
 function floorWarnings(d){
  const outside=d.blocks.filter(b=>!storageBlockInside(b,d.width_cm,d.depth_cm)),over=storageFloorOverlaps(d.blocks),list=[];
  if(outside.length)list.push(`超出地板：${outside.map(blockName).join('、')}（請移回地板內或加大地板，否則無法儲存）`);
  if(over.length)list.push(`重疊：${over.slice(0,8).map(([a,b])=>`${blockName(a)} 與 ${blockName(b)}`).join('、')}${over.length>8?` 等 ${over.length} 處`:''}`);
  if(d.blocks.length>STORAGE_FLOOR.maxBlocks)list.push(`圖塊超過 ${STORAGE_FLOOR.maxBlocks} 個，請刪除部分走道或區域標示。`);
  return list.length?`<p class="storage-warn">${list.map(x=>'⚠ '+esc(x)).join('<br>')}</p>`:'';
 }
 function designTray(view,d){
  const placed=new Set(d.blocks.filter(b=>b.kind==='shelf').map(b=>b.location_id)),loose=index.kids(d.warehouse_id).filter(r=>!placed.has(r.id));
  return loose.length?`<span class="storage-hint">尚未放上平面圖的排：</span>${loose.map(r=>`<button type="button" class="storage-chip" data-fp-place="${esc(r.id)}">＋ ${esc(rowName(r))}</button>`).join('')}`:'<span class="storage-hint">所有的排都已放上平面圖。</span>';
 }
 function renderFloor(view,wh){
  const plan=region(view,'plan'),p=perms(view),design=view.design,saved=index.plan(wh.id),fp=design||saved||storageFloorAuto(index,wh.id),rows=index.kids(wh.id);
  const state=design?'（設計中，尚未儲存）':saved?'':'（自動排列，尚未設計）';
  const head=`<div class="storage-plan-head"><h3>${esc(wh.name||wh.code+' 倉庫')} <span class="storage-code">${esc(wh.code)}</span>${storageActive(wh)?'':'<span class="storage-tag is-inactive">已停用</span>'}</h3><span class="storage-hint">${rows.length} 排・${storageTiersUnder(index,wh.id).length} 層・<span data-fp-size>地板 ${fpMeters(fp.width_cm)} × ${fpMeters(fp.depth_cm)} 公尺</span>${state}</span>${modeSwitch(view)}</div>`;
  const canvas=`<div class="storage-floor${design?' is-designing':''}" data-fp-canvas>${floorSvg(view,fp,design)}</div>`;
  if(design){
   const bar=`<div class="storage-fp-bar storage-form"><label>地板寬（公尺）<input type="number" data-fp-floor="width" min="1" max="500" step="0.5" value="${fpMeters(design.width_cm)}"></label><label>地板深（公尺）<input type="number" data-fp-floor="depth" min="1" max="500" step="0.5" value="${fpMeters(design.depth_cm)}"></label><label>格線<select data-fp-floor="grid">${[10,25,50,100].map(g=>`<option value="${g}" ${g===design.grid_cm?'selected':''}>${g} 公分</option>`).join('')}</select></label><span class="storage-fp-tools"><button type="button" class="outline" data-st="fp-add-aisle">＋ 走道</button><button type="button" class="outline" data-st="fp-add-zone">＋ 區域標示</button>${p.create?'<button type="button" class="outline" data-st="fp-add-row">＋ 新增排</button>':''}<button type="button" class="outline" data-st="fp-auto">自動排列</button></span><span class="storage-fp-save"><button type="button" class="outline" data-st="design-cancel" data-fp-busy>取消</button><button type="button" class="primary" data-st="design-save" data-fp-busy>儲存平面圖</button></span></div>`;
   plan.innerHTML=head+bar+`<p class="storage-hint">拖曳圖塊移動（對齊格線），拖曳選取圖塊右下角的方塊調整大小；選取後可用方向鍵移動（Shift＝5 格）、R 旋轉 15 度（Shift＋R 反向）、Delete 移出平面圖。粗線＝貨架取貨面，貨架內的組由左到右為第 1 組起。</p>`+canvas+`<div class="storage-fp-warn" data-fp-warn role="status">${floorWarnings(design)}</div><div class="storage-fp-tray" data-fp-tray>${designTray(view,design)}</div>`;
  }else{
   const placed=new Set(fp.blocks.filter(b=>b.kind==='shelf').map(b=>b.location_id)),loose=saved?rows.filter(r=>!placed.has(r.id)):[];
   const tray=loose.length?`<div class="storage-fp-tray"><span class="storage-hint">未擺放到平面圖的排：</span>${loose.map(r=>`<button type="button" class="storage-chip${r.id===view.rowId?' is-on':''}" data-st-shelf="${esc(r.id)}" aria-pressed="${r.id===view.rowId}">${esc(rowName(r))}</button>`).join('')}</div>`:'';
   plan.innerHTML=head+`<p class="storage-hint">點平面圖上的貨架，下方會列出該排各組、各層的品項。顏色＝貨架種類，粗線＝取貨面，數字＝品項與餘料箱數。${rows.length?'':'此倉庫尚未建立排。'}</p>`+canvas+tray+elevationHtml(view);
  }
  // 網站 CSP（style-src 'self'）會擋下 HTML 的 style 屬性，組數改用 CSSOM 設定。
  plan.querySelectorAll('.storage-bays[data-bays]').forEach(el=>el.style.setProperty('--bays',el.dataset.bays));
 }
 // 設計中只重畫平面圖、提示與待放清單（不重畫工具列，輸入中的欄位不會失去焦點）。
 function paintFloor(view,{focus=false}={}){
  const d=view.design,plan=region(view,'plan'),canvas=plan.querySelector('[data-fp-canvas]');if(!d)return;
  if(!canvas){renderPlan(view);return;}
  canvas.innerHTML=floorSvg(view,d,d);
  const warn=plan.querySelector('[data-fp-warn]'),tray=plan.querySelector('[data-fp-tray]'),size=plan.querySelector('[data-fp-size]');
  if(warn)warn.innerHTML=floorWarnings(d);if(tray)tray.innerHTML=designTray(view,d);if(size)size.textContent=`地板 ${fpMeters(d.width_cm)} × ${fpMeters(d.depth_cm)} 公尺`;
  if(focus&&d.selected)canvas.querySelector(`[data-fp-key="${CSS.escape(d.selected)}"]`)?.focus({preventScroll:true});
 }
 function selectShelf(view,rowId){
  const row=index.byId.get(rowId);if(!row)return;
  const tiers=storageTiersUnder(index,rowId);
  view.rowId=rowId;view.sheet=false;
  if(tiers.length&&!tiers.some(t=>t.id===view.tierId))view.tierId=(tiers.find(t=>index.at(t.id).length||index.boxesAt(t.id).length)||tiers[0]).id;
  render(view);
  region(view,'plan').querySelector('[data-st-elevation]')?.scrollIntoView({block:'nearest',behavior:'smooth'});
 }
 function startDesign(view){
  const wh=index.byId.get(view.warehouseId);if(!wh||mobile())return;
  const saved=index.plan(wh.id),base=saved||storageFloorAuto(index,wh.id);
  view.design={warehouse_id:wh.id,row_version:saved?.row_version||null,width_cm:base.width_cm,depth_cm:base.depth_cm,grid_cm:base.grid_cm||STORAGE_FLOOR.grid,blocks:base.blocks.map(b=>({...b,key:b.id||fpKey()})),selected:'',dirty:false};
  view.placing=null;view.editing=false;render(view);
  region(view,'plan').scrollIntoView({block:'start',behavior:'smooth'});
 }
 // 離開設計（取消、換倉庫、開始指定位置）：有未儲存的修改時先確認。
 function leaveDesign(view){
  if(!view.design)return true;
  if(view.design.dirty&&!confirm('平面圖尚未儲存，確定放棄這次的修改？'))return false;
  view.design=null;view.drag=null;return true;
 }
 async function saveDesign(view){
  const d=view.design;if(!d||view.saving)return;
  const outside=d.blocks.filter(b=>!storageBlockInside(b,d.width_cm,d.depth_cm));
  if(outside.length){showToast(`${outside.map(blockName).join('、')} 超出地板範圍，請移回地板內或加大地板。`,'無法儲存');return;}
  if(d.blocks.length>STORAGE_FLOOR.maxBlocks){showToast(`平面圖最多 ${STORAGE_FLOOR.maxBlocks} 個圖塊。`,'無法儲存');return;}
  const over=storageFloorOverlaps(d.blocks);
  if(over.length&&!confirm(`有 ${over.length} 處貨架或走道重疊：${over.slice(0,5).map(([a,b])=>`${blockName(a)} 與 ${blockName(b)}`).join('、')}${over.length>5?' 等':''}。\n\n仍要儲存嗎？`))return;
  const buttons=[...region(view,'plan').querySelectorAll('[data-fp-busy]')];
  view.saving=true;buttons.forEach(b=>b.disabled=true);
  try{await write('save_storage_floor_plan',storageFloorPayload(d));view.design=null;await reload();showToast('平面圖已儲存');}
  catch(error){showToast(error.message,'平面圖儲存失敗');}
  finally{view.saving=false;buttons.forEach(b=>b.disabled=false);}
 }
 const selectedBlock=view=>view.design?.blocks.find(b=>b.key===view.design.selected)||null;
 function designChanged(view,{focus=false,full=false}={}){
  view.design.dirty=true;
  if(full){renderPlan(view);renderLegend(view);if(focus)paintFloor(view,{focus});}else paintFloor(view,{focus});
  syncInspector(view);
 }
 function addBlock(view,kind){
  const d=view.design;if(!d)return;
  const b={key:fpKey(),kind,location_id:null,shelf_type_id:null,label:kind==='aisle'?'走道':'區域',rotation:0,...(kind==='aisle'?{width_cm:300,depth_cm:150}:{width_cm:300,depth_cm:300})};
  Object.assign(b,storageFloorPlace(b,d.width_cm/2,d.depth_cm/2,d.width_cm,d.depth_cm,d.grid_cm));
  d.blocks.push(b);d.selected=b.key;designChanged(view,{focus:true});
 }
 function addShelfBlock(view,rowId){
  const d=view.design;if(!d||!index.byId.has(rowId)||d.blocks.some(b=>b.kind==='shelf'&&b.location_id===rowId))return;
  const b={key:fpKey(),kind:'shelf',location_id:rowId,shelf_type_id:null,label:'',rotation:0,...storageShelfSize(index,rowId)};
  storageFloorAppend(d,b);d.blocks.push(b);d.selected=b.key;designChanged(view,{focus:true,full:true});
 }
 function copyBlock(view){
  const d=view.design,b=selectedBlock(view);if(!b||b.kind==='shelf')return;
  const c={...b,key:fpKey()};delete c.id;
  Object.assign(c,storageFloorPlace(c,b.x_cm+d.grid_cm*2,b.y_cm+d.grid_cm*2,d.width_cm,d.depth_cm,d.grid_cm));
  d.blocks.push(c);d.selected=c.key;designChanged(view,{focus:true});
 }
 function removeBlock(view,b){const d=view.design;if(!d||!b)return;d.blocks=d.blocks.filter(x=>x!==b);d.selected='';designChanged(view,{full:b.kind==='shelf'});}
 function rotateBlock(view,b,delta){
  const d=view.design;b.rotation=(((Number(b.rotation)||0)+delta)%360+360)%360;
  Object.assign(b,storageFloorPlace(b,b.x_cm,b.y_cm,d.width_cm,d.depth_cm,d.grid_cm));
 }
 // 自動排列：依排的順序重排全部貨架與走道（保留貨架種類與既有圖塊），區域標示不動。
 function autoArrange(view){
  const d=view.design;if(!d||!confirm('依排的順序重新排列全部貨架與走道？\n貨架種類會保留，區域標示不動；儲存前都可以再調整或取消。'))return;
  const auto=storageFloorAuto(index,d.warehouse_id),shelves=new Map(d.blocks.filter(b=>b.kind==='shelf').map(b=>[b.location_id,b])),aisles=d.blocks.filter(b=>b.kind==='aisle');
  const blocks=auto.blocks.map(b=>{const old=b.kind==='shelf'?shelves.get(b.location_id):aisles.shift();return {...b,key:old?.key||fpKey(),...(old?.id?{id:old.id}:{}),shelf_type_id:b.kind==='shelf'?old?.shelf_type_id||null:null,label:b.kind==='shelf'?'':old?.label||b.label};});
  d.blocks=[...blocks,...d.blocks.filter(b=>b.kind==='zone')];d.width_cm=Math.max(d.width_cm,auto.width_cm);d.depth_cm=Math.max(d.depth_cm,auto.depth_cm);d.selected='';
  designChanged(view,{full:true});
 }
 function applyFloorField(view,input){
  const d=view.design;if(!d)return;
  if(input.dataset.fpFloor==='grid')d.grid_cm=[10,25,50,100].includes(Number(input.value))?Number(input.value):STORAGE_FLOOR.grid;
  else{const cm=Math.round(Number(input.value)*100);if(!Number.isFinite(cm)||!input.value)return;const v=Math.min(STORAGE_FLOOR.maxCm,Math.max(100,cm));d[input.dataset.fpFloor==='width'?'width_cm':'depth_cm']=v;input.value=fpMeters(v);}
  designChanged(view);
 }
 function applyBlockField(view,input){
  const b=selectedBlock(view);if(!b)return;
  const name=input.dataset.fpField,value=input.value;
  if(name==='location_id'){if(!index.byId.has(value))return;b.location_id=value;}
  else if(name==='shelf_type_id')b.shelf_type_id=value||null;
  else if(name==='label')b.label=value.trim().slice(0,40);
  else if(name==='rotation')b.rotation=Number(value)||0;
  else{const n=Math.round(Number(value));if(!value||!Number.isFinite(n))return;b[name]=['width_cm','depth_cm'].includes(name)?Math.min(STORAGE_FLOOR.maxCm,Math.max(10,n)):Math.min(STORAGE_FLOOR.maxCm,Math.max(0,n));}
  designChanged(view,{full:name==='location_id'});
  if(name==='shelf_type_id')renderLegend(view);
 }
 // 圖塊設定（設計中右側面板）：種類、排、貨架種類、大小、位置與旋轉。
 function renderInspector(view){
  const panel=region(view,'panel'),d=view.design,p=perms(view),b=selectedBlock(view);
  panel.dataset.fpFor=b?.key||'';
  if(!b){
   const counts=Object.keys(STORAGE_FLOOR_KINDS).map(k=>`${d.blocks.filter(x=>x.kind===k).length} 個${STORAGE_FLOOR_KINDS[k]}`).join('、');
   panel.innerHTML=`<div class="storage-panel-top"><div class="storage-crumb">設計平面圖</div></div><h3>圖塊設定</h3><p class="storage-hint">點選平面圖上的貨架、走道或區域標示，即可調整貨架種類、大小、位置與旋轉角度。</p><p class="storage-hint">目前：${esc(counts)}。</p><p class="storage-hint">貨架對應「排」；排內的組與層請在「清單」檢視的「編輯配置」修改。平面圖只記錄擺放位置，不會改動排、組、層與品項。</p>`;
   return;
  }
  const shelf=b.kind==='shelf',used=new Set(d.blocks.filter(x=>x.kind==='shelf'&&x!==b).map(x=>x.location_id));
  const rows=index.kids(d.warehouse_id).filter(r=>!used.has(r.id)||r.id===b.location_id),types=index.data.shelf_types.filter(t=>t.is_active||t.id===b.shelf_type_id);
  const num=(name,label,min)=>`<label>${label}<input type="number" data-fp-field="${name}" min="${min}" max="${STORAGE_FLOOR.maxCm}" step="1" value="${Math.round(Number(b[name])||0)}"></label>`;
  const fields=shelf?`<label>排<select data-fp-field="location_id">${rows.map(r=>`<option value="${esc(r.id)}" ${r.id===b.location_id?'selected':''}>${esc(rowName(r))}${r.name?'｜'+esc(r.name):''}（${index.kids(r.id).length} 組）${storageActive(r)?'':'（停用）'}</option>`).join('')}</select></label><label>貨架種類<span class="storage-fp-type"><select data-fp-field="shelf_type_id"><option value="">未分類</option>${types.map(t=>`<option value="${esc(t.id)}" ${t.id===b.shelf_type_id?'selected':''}>${esc(t.name)}${t.is_active?'':'（停用）'}</option>`).join('')}</select>${p.create||p.update?'<button type="button" class="outline" data-st="shelf-types">管理</button>':''}</span></label>`:`<label>標籤<input data-fp-field="label" maxlength="40" value="${esc(b.label||'')}" placeholder="${esc(STORAGE_FLOOR_KINDS[b.kind])}"></label>`;
  panel.innerHTML=`<div class="storage-panel-top"><div class="storage-crumb">設計平面圖｜${esc(STORAGE_FLOOR_KINDS[b.kind])}</div></div><h3 data-fp-name>${esc(blockName(b))}</h3>
<div class="storage-form storage-fp-inspector">${fields}<div class="storage-fp-grid">${num('width_cm',shelf?'長度（公分）':'長（公分）',10)}${num('depth_cm',shelf?'深度（公分）':'寬（公分）',10)}${num('x_cm','中心 X（公分）',0)}${num('y_cm','中心 Y（公分）',0)}</div>
<label>旋轉角度<select data-fp-field="rotation">${Array.from({length:24},(_,i)=>i*15).map(r=>`<option value="${r}" ${r===Number(b.rotation)?'selected':''}>${r} 度</option>`).join('')}</select></label>
<div class="storage-fp-rotate" role="group" aria-label="旋轉"><button type="button" class="outline" data-fp-rotate="-90">↺ 90°</button><button type="button" class="outline" data-fp-rotate="-15">↺ 15°</button><button type="button" class="outline" data-fp-rotate="15">↻ 15°</button><button type="button" class="outline" data-fp-rotate="90">↻ 90°</button></div>
<div class="storage-fp-block-actions">${shelf?'':'<button type="button" class="outline" data-st="fp-copy">複製</button>'}<button type="button" class="outline storage-danger" data-st="fp-remove">${shelf?'移出平面圖':'刪除'}</button></div>
${shelf?`<p class="storage-hint">${esc(rowName(index.byId.get(b.location_id)))}共 ${index.kids(b.location_id).length} 組、${storageTiersUnder(index,b.location_id).length} 層；長度方向由左到右為第 1 組起，粗線一側為取貨面。移出平面圖不會刪除排與品項。</p>`:''}</div>`;
 }
 // 拖曳或鍵盤調整後，只更新面板中的數值（正在輸入的欄位不覆蓋）；換了選取的圖塊才重畫面板。
 function syncInspector(view){
  const panel=region(view,'panel'),b=selectedBlock(view);
  if(!view.design||(panel.dataset.fpFor||'')!==(b?.key||'')){renderPanel(view);return;}
  if(!b)return;
  for(const input of panel.querySelectorAll('[data-fp-field]')){
   const name=input.dataset.fpField,value=name==='shelf_type_id'?b.shelf_type_id||'':name==='label'?b.label||'':name==='location_id'?b.location_id:String(Math.round(Number(b[name])||0));
   if(document.activeElement!==input&&input.value!==value)input.value=value;
  }
  const title=panel.querySelector('[data-fp-name]');if(title)title.textContent=blockName(b);
 }
 // 拖曳：指標座標換算成平面圖的公分座標；移動時只換掉該圖塊，放開後再整張重畫（重疊與超出提示）。
 function svgPoint(svg,event){const m=svg.getScreenCTM();if(!m)return null;const pt=new DOMPoint(event.clientX,event.clientY).matrixTransform(m.inverse());return {x:pt.x,y:pt.y};}
 function repaintBlock(view,b){
  const old=view.drag?.svg.querySelector(`[data-fp-key="${CSS.escape(b.key)}"]`);if(!old)return;
  const holder=document.createElementNS(SVG_NS,'g');holder.innerHTML=blockSvg(view,b,fpContext(view,view.design,view.design,{overlaps:false}));
  old.replaceWith(holder.firstElementChild);
 }
 function fpPointerDown(view,event){
  const d=view.design;if(!d||event.button!==0||!event.target.closest('[data-fp-canvas] svg'))return;
  const handle=event.target.closest('[data-fp-resize]'),g=event.target.closest('[data-fp-key]');
  if(!g){if(d.selected){d.selected='';paintFloor(view);renderPanel(view);}return;}
  const key=handle?handle.dataset.fpResize:g.dataset.fpKey,b=d.blocks.find(x=>x.key===key);if(!b)return;
  event.preventDefault();
  if(d.selected!==key){d.selected=key;paintFloor(view);renderPanel(view);}
  const svg=region(view,'plan').querySelector('[data-fp-canvas] svg'),start=svg&&svgPoint(svg,event);if(!start)return;
  view.drag={key,mode:handle?'resize':'move',start,origin:{x:b.x_cm,y:b.y_cm},moved:false,pointer:event.pointerId,svg};
  try{svg.setPointerCapture(event.pointerId);}catch{}
 }
 function fpPointerMove(view,event){
  const drag=view.drag,d=view.design;if(!drag||!d||event.pointerId!==drag.pointer)return;
  const pt=svgPoint(drag.svg,event),b=d.blocks.find(x=>x.key===drag.key);if(!pt||!b)return;
  const dx=pt.x-drag.start.x,dy=pt.y-drag.start.y;
  if(!drag.moved&&Math.hypot(dx,dy)<fpUnit(d)*0.6)return;
  drag.moved=true;d.dirty=true;
  if(drag.mode==='move')Object.assign(b,storageFloorPlace(b,drag.origin.x+dx,drag.origin.y+dy,d.width_cm,d.depth_cm,d.grid_cm));
  else{
   // 調整大小：以中心為準對稱放大縮小（沿圖塊自己的長、深方向），對齊格線。
   const r=(Number(b.rotation)||0)*Math.PI/180,lx=(pt.x-b.x_cm)*Math.cos(r)+(pt.y-b.y_cm)*Math.sin(r),ly=-(pt.x-b.x_cm)*Math.sin(r)+(pt.y-b.y_cm)*Math.cos(r);
   const size=v=>Math.min(STORAGE_FLOOR.maxCm,Math.max(10,storageSnap(Math.abs(v)*2,d.grid_cm)||d.grid_cm));
   b.width_cm=size(lx);b.depth_cm=size(ly);
  }
  repaintBlock(view,b);
 }
 function fpPointerUp(view,event){
  const drag=view.drag;if(!drag||event.pointerId!==drag.pointer)return;
  view.drag=null;
  if(drag.moved){paintFloor(view,{focus:true});syncInspector(view);}
  else region(view,'plan').querySelector(`[data-fp-canvas] [data-fp-key="${CSS.escape(drag.key)}"]`)?.focus({preventScroll:true});
 }
 // 鍵盤：方向鍵移動一格（Shift＝5 格）、R 旋轉 15 度（Shift＋R 反向）、Delete／Backspace 移出平面圖、Esc 取消選取。
 function fpKeydown(view,event){
  const d=view.design,g=event.target.closest?.('[data-fp-key]');if(!d||!g)return false;
  const b=d.blocks.find(x=>x.key===g.dataset.fpKey);if(!b)return false;
  const step=(event.shiftKey?5:1)*d.grid_cm,moves={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]};
  if(moves[event.key]){const [dx,dy]=moves[event.key];Object.assign(b,storageFloorPlace(b,b.x_cm+dx,b.y_cm+dy,d.width_cm,d.depth_cm,d.grid_cm));}
  else if(event.key==='r'||event.key==='R')rotateBlock(view,b,event.shiftKey?-15:15);
  else if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();removeBlock(view,b);return true;}
  else if(event.key==='Enter'||event.key===' '){event.preventDefault();if(d.selected!==b.key){d.selected=b.key;paintFloor(view,{focus:true});renderPanel(view);}return true;}
  else if(event.key==='Escape'){event.preventDefault();d.selected='';paintFloor(view);renderPanel(view);return true;}
  else return false;
  event.preventDefault();d.selected=b.key;designChanged(view,{focus:true});return true;
 }
 // 新增排（設計中）：建立排、組、層後放到平面圖上（尚未儲存）。
 function openAddRowDialog(view){
  const wh=index.byId.get(view.warehouseId);if(!wh)return;
  const d=dialog(`新增排：${wh.name||wh.code+' 倉庫'}`,`<form class="storage-form"><div class="form-grid"><label>排代碼<input name="code" required maxlength="10" pattern="[A-Za-z0-9]{1,10}" value="${esc(storageNextCode(index.kids(wh.id),'row'))}" autocomplete="off"><small>英文字母或數字，最多 10 字。</small></label><label>組數<input name="bays" type="number" min="1" max="20" step="1" required value="3"><small>每組預設寬 100 公分。</small></label><label>每組層數<input name="tiers" type="number" min="1" max="10" step="1" required value="3"><small>層由下往上編號（1＝最下層）。</small></label></div><p class="storage-hint">建立排、組、層後會放到平面圖上（平面圖尚未儲存），可再拖曳到實際位置。</p><p class="storage-error" data-st-error role="alert"></p><div class="form-submit"><button type="submit" class="primary">建立並放上平面圖</button></div></form>`);
  const f=d.querySelector('form');
  f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{
   const code=f.elements.code.value.trim().toUpperCase();if(index.kids(wh.id).some(r=>r.code===code))throw Error(`已有 ${code} 排。`);
   await write('create_storage_layout',{warehouse_code:wh.code,row_codes:[code],bays_per_row:Number(f.elements.bays.value),tiers_per_bay:Number(f.elements.tiers.value)});
   d.close();await reload();
   const row=index.kids(wh.id).find(r=>r.code===code);if(row)addShelfBlock(view,row.id);
   showToast(`已建立 ${code} 排，請記得儲存平面圖`);
  });};
 }
 // 貨架種類：名稱＋顏色（例如重型貨架、輕型層架、線材架）；使用中的種類不能刪除，可改為停用。
 function openShelfTypesDialog(view){
  const d=dialog('貨架種類','<div data-st-types></div>'),box=d.querySelector('[data-st-types]');
  let editing='';
  const paint=()=>{
   const p=perms(view),types=index.data.shelf_types,used=new Map();
   for(const plan of index.data.floor_plans)for(const b of plan.blocks)if(b.shelf_type_id)used.set(b.shelf_type_id,(used.get(b.shelf_type_id)||0)+1);
   const cur=types.find(t=>t.id===editing)||null,color=cur?.color||STORAGE_PALETTE[types.length%STORAGE_PALETTE.length];if(!cur)editing='';
   const list=types.map(t=>`<li class="${t.is_active?'':'is-inactive'}">${storageSwatchSvg(t.color)}<span><b>${esc(t.name)}</b>${t.is_active?'':'<span class="storage-tag is-inactive">停用</span>'}<small>${used.get(t.id)||0} 個貨架${t.note?'｜'+esc(t.note):''}</small></span><span class="storage-type-actions">${p.update?`<button type="button" class="outline" data-type-edit="${esc(t.id)}">修改</button><button type="button" class="outline" data-type-toggle="${esc(t.id)}" data-st-busy>${t.is_active?'停用':'啟用'}</button>`:''}${p.delete?`<button type="button" class="outline storage-danger" data-type-delete="${esc(t.id)}" data-st-busy>刪除</button>`:''}</span></li>`).join('');
   const form=(cur?p.update:p.create)?`<form class="storage-form storage-type-form"><h3>${cur?`修改「${esc(cur.name)}」`:'新增貨架種類'}</h3><div class="form-grid"><label>名稱<input name="name" required maxlength="40" value="${esc(cur?.name||'')}" placeholder="例如：重型貨架" autocomplete="off"></label><label>顏色<input name="color" type="color" value="${esc(storageColor(color))}"></label><label class="span-2">備註（選填）<input name="note" maxlength="200" value="${esc(cur?.note||'')}"></label></div><div class="form-submit">${cur?'<button type="button" class="outline" data-type-new>改為新增</button>':''}<button type="submit" class="primary">${cur?'儲存修改':'新增種類'}</button></div></form>`:'';
   box.innerHTML=`<p class="storage-hint">平面圖上的貨架以種類顏色區分，例如重型貨架、輕型層架、線材架、棧板區。停用的種類不能再指定給其他貨架，已使用的貨架維持原色。</p><ul class="storage-type-list">${list||'<li class="storage-hint">尚未建立貨架種類。</li>'}</ul>${form}<p class="storage-error" data-st-error role="alert"></p>`;
   box.querySelector('input[name=name]')?.focus();
  };
  const done=async message=>{await reload();paint();showToast(message);};
  box.addEventListener('click',event=>{
   const btn=event.target.closest('button');if(!btn||btn.disabled)return;
   if(btn.dataset.typeEdit!=null){editing=btn.dataset.typeEdit;paint();return;}
   if(btn.dataset.typeNew!=null){editing='';paint();return;}
   const t=index.data.shelf_types.find(x=>x.id===(btn.dataset.typeToggle||btn.dataset.typeDelete));if(!t)return;
   if(btn.dataset.typeToggle)void submitting(d,async()=>{await write('save_storage_shelf_type',{id:t.id,row_version:t.row_version,is_active:!t.is_active});await done(`${t.name} 已${t.is_active?'停用':'啟用'}`);});
   if(btn.dataset.typeDelete&&confirm(`刪除貨架種類「${t.name}」？`))void submitting(d,async()=>{await write('delete_storage_shelf_type',{id:t.id,row_version:t.row_version});if(editing===t.id)editing='';await done(`已刪除 ${t.name}`);});
  });
  box.addEventListener('submit',event=>{
   event.preventDefault();const f=event.target,cur=index.data.shelf_types.find(t=>t.id===editing);
   void submitting(d,async()=>{
    const payload={name:f.elements.name.value.trim(),color:f.elements.color.value,note:f.elements.note.value.trim()};
    await write('save_storage_shelf_type',cur?{...payload,id:cur.id,row_version:cur.row_version}:payload);
    editing='';await done(cur?`${payload.name} 已更新`:`已新增 ${payload.name}`);
   });
  });
  paint();
 }

 function renderResults(view){
  const box=region(view,'results');
  if(!view.query.trim()){box.innerHTML='';return;}
  const {results,pathHits}=view.search,link=id=>`<button type="button" class="storage-link" data-st-go="${esc(id)}">${esc(index.path(id))}</button>`;
  const rows=results.slice(0,30).map(r=>`<li>${photo(r.item.id,{empty:false})}<span><b>${esc(r.item.code)}</b> ${esc(r.item.name)} → ${r.assignments.map(a=>link(a.location_id)+(a.is_primary?'（主要）':'')).join('、')}${r.boxes?.length?`${r.assignments.length?'；':''}餘料箱 ${r.boxes.map(b=>`${esc(b.label)} ${link(b.placement.location_id)}`).join('、')}`:''}</span></li>`).join('');
  const places=!results.length&&pathHits?.size?`<li>位置：${[...pathHits].slice(0,20).map(link).join('、')}</li>`:'';
  box.innerHTML=rows||places?`<p class="storage-hint">搜尋結果${results.length>30?`（前 30 筆，共 ${results.length} 筆）`:''}：</p><ul>${rows}${places}</ul>`:'<p class="storage-hint">找不到符合的品項或位置。未上架的品項請按「未上架」查看。</p>';
 }
 function renderUnassigned(view){
  const box=region(view,'unassigned');box.hidden=view.readonly||!view.showUnassigned;if(box.hidden)return;
  const select=box.querySelector('[data-st-unassigned-cat]'),chosen=select.value,all=unassignedItems();
  const boxesAll=index.unplacedBoxes();
  const cats=[...new Set([...all.map(i=>i.categoryId),...boxesAll.map(r=>item(r.inventory_item_id)?.categoryId).filter(Boolean)])].map(id=>({id,name:catName(id)})).sort((a,b)=>a.name.localeCompare(b.name,'zh-Hant'));
  select.innerHTML='<option value="">所有種類</option>'+cats.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');if(cats.some(c=>c.id===chosen))select.value=chosen;
  const q=box.querySelector('[data-st-unassigned-q]').value,rows=all.filter(i=>(!select.value||i.categoryId===select.value)&&storageMatch([i.code,i.name,i.brand,i.model,...aliasTerms(i.id)],q)).sort(byCode),canPlace=perms(view).create&&index.kids('').length,sel=view.selected;
  // 有指定權限時每列前面加勾選框（整列文字都可點選），勾選多筆後按「指定到同一層」。
  const check=(kind,id)=>canPlace?`<label class="storage-select"><input type="checkbox" data-st-select="${kind}" value="${esc(id)}" ${sel[kind].has(id)?'checked':''}>`:'';
  box.querySelector('[data-st-select-tip]').hidden=!canPlace;
  box.querySelector('[data-st-unassigned-title]').textContent=`未上架品項（${all.length}）`;
  box.querySelector('[data-st-unassigned-list]').innerHTML=rows.slice(0,100).map(i=>`<li>${photo(i.id)}${check('items',i.id)}<span><span class="storage-code">${esc(i.code)}</span> ${esc(i.name)}<small>${esc(i.category)}｜${esc([i.brand,i.model].filter(Boolean).join(' '))}｜庫存 ${esc(storageStockText(i))}</small></span>${canPlace?`</label><button type="button" class="outline" data-st-place="${esc(i.id)}">指定位置</button>`:''}</li>`).join('')+(rows.length>100?`<li class="storage-hint">另有 ${rows.length-100} 筆，請用種類或搜尋縮小範圍。</li>`:'')||'<li class="storage-hint">沒有符合的未上架品項。</li>';
  // 未上架餘料箱：同一個種類與搜尋條件（也可搜箱號、入庫單號），依入庫日期與列序排列。
  const boxes=boxesAll.filter(r=>{const it=item(r.inventory_item_id);return (!select.value||it?.categoryId===select.value)&&storageMatch([it?.code,it?.name,it?.brand,it?.model,r.label,r.document_no,...aliasTerms(r.inventory_item_id)],q);});
  box.querySelector('[data-st-boxes]').hidden=!boxesAll.length;
  box.querySelector('[data-st-boxes-title]').textContent=`未上架餘料箱（${boxesAll.length}）`;
  box.querySelector('[data-st-boxes-list]').innerHTML=boxes.slice(0,100).map(r=>{const it=item(r.inventory_item_id);return `<li>${it?photo(it.id):''}${it?check('boxes',r.id):''}<span><span class="storage-code">${esc(it?.code||'—')}</span> ${esc(it?.name||'已刪除的品項')}<small>${esc(storageRemnantText(r))}｜入庫 ${esc(meters(r.received_meters))} 米｜${esc(r.return_date||'')}</small></span>${canPlace?`${it?'</label>':''}<button type="button" class="outline" data-st-place-box="${esc(r.id)}">指定位置</button>`:''}</li>`;}).join('')+(boxes.length>100?`<li class="storage-hint">另有 ${boxes.length-100} 箱，請用種類或搜尋縮小範圍。</li>`:'')||'<li class="storage-hint">沒有符合的未上架餘料箱。</li>';
  const shown={items:Math.min(rows.length,100),boxes:Math.min(boxes.length,100)};
  for(const kind of ['items','boxes']){const wrap=box.querySelector(`[data-st-select-all="${kind}"]`).closest('label');wrap.hidden=!canPlace||!shown[kind];const noun=kind==='boxes'?'餘料箱':'品項';wrap.querySelector('[data-st-select-all-text]').textContent=shown[kind]>STORAGE_SELECT_LIMIT?`勾選列出的前 ${STORAGE_SELECT_LIMIT} 個${noun}（共列出 ${shown[kind]}）`:`全選列出的${noun}（${shown[kind]}）`;}
  renderSelection(view);
 }
 // 勾選摘要與「全選」狀態（只更新這些元素，不重畫清單，勾選時捲動位置與焦點不變）。
 function renderSelection(view){
  const box=region(view,'unassigned'),sel=view.selected,count=sel.items.size+sel.boxes.size;
  box.querySelector('[data-st-select-bar]').hidden=!count;
  box.querySelector('[data-st-select-count]').textContent=count?`已選 ${storageSelectionText(sel.items.size,sel.boxes.size)}`:'';
  for(const kind of ['items','boxes']){const all=box.querySelector(`[data-st-select-all="${kind}"]`),list=[...box.querySelectorAll(`[data-st-select="${kind}"]`)],on=list.filter(x=>x.checked).length;all.checked=!!list.length&&on===list.length;all.indeterminate=on>0&&on<list.length;}
 }
 const limitToast=kind=>showToast(`每次最多選 ${STORAGE_SELECT_LIMIT} ${kind==='boxes'?'箱餘料':'個品項'}，請分批指定。`,'已達上限');
 // 指定中（「指定到同一層」）又改了勾選時，配置圖與提示跟著更新。
 function selectionChanged(view){
  renderSelection(view);
  if(view.placing?.selection){view.placing=selectionPlacing(view);renderBanner(view);renderPlan(view);}
 }
 function toggleSelect(view,input){
  const kind=input.dataset.stSelect,set=view.selected[kind];if(!set)return;
  if(input.checked){if(set.size>=STORAGE_SELECT_LIMIT){input.checked=false;limitToast(kind);return;}set.add(input.value);}else set.delete(input.value);
  selectionChanged(view);
 }
 // 全選：勾選目前列出的列（到上限為止）；已全部勾選時改為全部取消。
 function toggleSelectAll(view,kind){
  const set=view.selected[kind],list=[...region(view,'unassigned').querySelectorAll(`[data-st-select="${kind}"]`)];if(!set)return;
  if(list.length&&list.every(x=>x.checked))for(const x of list){x.checked=false;set.delete(x.value);}
  else{let capped=false;for(const x of list){if(x.checked)continue;if(set.size>=STORAGE_SELECT_LIMIT){capped=true;break;}x.checked=true;set.add(x.value);}if(capped)limitToast(kind);}
  selectionChanged(view);
 }
 function itemRow(view,t,a){
  const p=perms(view),it=item(a.inventory_item_id),others=index.of(a.inventory_item_id).filter(x=>x.id!==a.id),mismatch=storageIsMismatch(index,t.id,it),inactive=!it||it.stockStatus!=='active',inspect=view.inspect;
  const actions=[p.update?`<button type="button" class="outline" data-st-assignment="${esc(a.id)}" data-act="move">移架</button>`:'',p.update&&!a.is_primary?`<button type="button" class="outline" data-st-assignment="${esc(a.id)}" data-act="primary">設為主要</button>`:'',p.update?`<button type="button" class="outline" data-st-assignment="${esc(a.id)}" data-act="note">備註</button>`:'',p.delete?`<button type="button" class="outline storage-danger" data-st-assignment="${esc(a.id)}" data-act="remove">移除</button>`:''].join('');
  return `<article class="storage-item${inactive?' is-inactive':''}">${inspect?`<label class="storage-onshelf"><input type="checkbox" data-st-onshelf="${esc(a.id)}" ${inspect.off.has(a.id)?'':'checked'}> 在架</label>`:''}${it?photo(it.id):''}<div class="storage-item-name"><b>${esc(it?.name||'已刪除的品項')}</b>${a.is_primary?'<span class="storage-tag is-primary">★主要</span>':''}${mismatch?'<span class="storage-tag is-mismatch">種類不符</span>':''}${inactive&&it?'<span class="storage-tag is-inactive">品項已停用</span>':''}${storageOutOfStock(it)?'<span class="storage-tag is-inactive">架上應已無貨，可移除位置</span>':''}</div><div class="storage-item-qty">${it?esc(storageStockText(it)):''}</div><div class="storage-item-meta"><span class="storage-code">${esc(it?.code||'—')}</span> ${esc(it?.category||'')}${it?'｜'+esc([it.brand,it.model].filter(Boolean).join(' ')):''}${others.length?`<br>也放在：${others.map(o=>`<button type="button" class="storage-link" data-st-go="${esc(o.location_id)}">${esc(index.path(o.location_id))}</button>${o.is_primary?'★':''}`).join('、')}`:''}${a.note?`<br>備註：${esc(a.note)}`:''}</div>${actions&&!inspect?`<div class="storage-item-actions">${actions}</div>`:''}</article>`;
 }
 // 層內的餘料箱：每箱一列，數量欄顯示剩餘米數；已用完或入庫單取消時提示可移除位置。
 function boxRow(view,t,r){
  const p=perms(view),it=item(r.inventory_item_id),pl=r.placement,state=storageRemnantState(r),mismatch=storageIsMismatch(index,t.id,it);
  const actions=[p.update?`<button type="button" class="outline" data-st-box="${esc(pl.id)}" data-act="move">移架</button>`:'',p.update?`<button type="button" class="outline" data-st-box="${esc(pl.id)}" data-act="note">備註</button>`:'',p.delete?`<button type="button" class="outline storage-danger" data-st-box="${esc(pl.id)}" data-act="remove">移除</button>`:''].join('');
  return `<article class="storage-item storage-box-item${state?' is-inactive':''}">${it?photo(it.id):''}<div class="storage-item-name"><b>${esc(it?.name||'已刪除的品項')}</b><span class="storage-tag is-remnant">餘料箱</span>${mismatch?'<span class="storage-tag is-mismatch">種類不符</span>':''}${state?`<span class="storage-tag is-inactive">${esc(state)}</span>`:''}</div><div class="storage-item-qty">剩 ${esc(meters(r.remaining_meters))} 米</div><div class="storage-item-meta"><span class="storage-code">${esc(it?.code||'—')}</span> ${esc(r.label)}｜入庫 ${esc(meters(r.received_meters))} 米｜${esc(r.return_date||'')}${pl.note?`<br>備註：${esc(pl.note)}`:''}</div>${actions&&!view.inspect?`<div class="storage-item-actions">${actions}</div>`:''}</article>`;
 }
 function renderPanel(view){
  if(view.design){renderInspector(view);return;}
  const panel=region(view,'panel'),p=perms(view),t=index.byId.get(view.tierId);delete panel.dataset.fpFor;
  if(!t){panel.innerHTML='<p class="storage-hint">點選配置圖上的任一層，查看規劃種類與品項。</p>';return;}
  const cats=index.cats(t.id),list=[...index.at(t.id)],boxes=index.boxesAt(t.id),active=storageActive(t);
  list.sort((a,b)=>{const x=item(a.inventory_item_id),y=item(b.inventory_item_id);return String(x?.category||'').localeCompare(String(y?.category||''),'zh-Hant')||String(x?.name||'').localeCompare(String(y?.name||''),'zh-Hant');});
  let group='';const rows=list.map(a=>{const name=item(a.inventory_item_id)?.category||'其他';const head=name!==group?`<h4 class="storage-group">${esc(name)}</h4>`:'';group=name;return head+itemRow(view,t,a);}).join('');
  const latest=list.reduce((m,a)=>!m||String(a.updated_at)>String(m.updated_at)?a:m,null),changedAt=latest&&String(latest.updated_at)>String(t.updated_at)?latest.updated_at:t.updated_at;
  const inspect=view.inspect;
  panel.innerHTML=`<div class="storage-panel-top"><div class="storage-crumb">${esc(crumb(t.id))}</div><button type="button" class="storage-sheet-close" data-st="close-sheet" aria-label="關閉層內容">×</button></div>
<h3><span class="storage-code">${esc(t.path_code)}</span>${t.name?`<span>${esc(t.name)}</span>`:''}${p.update?'<button type="button" class="outline" data-st="edit-tier">編輯層</button>':''}</h3>
${active?'':'<p class="storage-warn">⛔ 此層（或上層）已停用：不能新增指定，已放的品項請移架。</p>'}${t.note?`<p class="storage-note">${esc(t.note)}</p>`:''}
<section class="storage-sec"><div class="storage-sec-head"><span>規劃種類</span>${p.update?'<button type="button" class="outline" data-st="categories">修改種類</button>':''}</div><div class="storage-chips">${cats.length?cats.map(id=>`<span class="storage-chip is-static${category(id)?.active===false?' is-off':''}">${storageCategorySwatch(id)}${esc(catName(id))}${category(id)?.active===false?'（停用）':''}</span>`).join(''):'<span class="storage-hint">未規劃（不限種類）</span>'}</div></section>
<section class="storage-sec"><div class="storage-sec-head"><span>品項（${list.length}）</span><span class="storage-sec-actions">${p.delete&&list.length?`<button type="button" class="outline${inspect?' is-on':''}" data-st="inspect" aria-pressed="${!!inspect}">${inspect?'結束巡檢':'巡檢'}</button>`:''}${p.create&&active?'<button type="button" class="primary" data-st="assign">＋ 指定品項</button>':''}</span></div>
${inspect?`<p class="storage-hint">逐項核對：沒有在架上的品項請取消勾選，再按「移除不在架的品項」。</p><button type="button" class="outline storage-danger" data-st="inspect-remove" ${inspect.off.size?'':'disabled'}>移除不在架的品項（${inspect.off.size}）</button>`:''}
${rows||'<p class="storage-hint">此層目前沒有品項。</p>'}</section>
${boxes.length?`<section class="storage-sec storage-boxes-sec"><div class="storage-sec-head"><span>餘料箱（${boxes.length}）</span></div>${boxes.map(r=>boxRow(view,t,r)).join('')}</section>`:''}
<section class="storage-sec storage-foot"><p class="storage-hint">數量為即時庫存總數（期初＋進貨－取貨＋盤點），不是本層數量。</p><p class="storage-hint">最後異動：${esc(formatDateTime(changedAt))}${latest&&changedAt===latest.updated_at&&latest.updated_by_name?`（${esc(latest.updated_by_name)}）`:''}${p.manage?' <button type="button" class="storage-link" data-st="history">查看歷程</button>':''}</p></section>`;
 }

 function selectTier(view,id,{open=true}={}){
  const path=storageAncestors(index,id);if(!path.length)return;
  if(view.design&&(path[0].id!==view.design.warehouse_id||view.design.dirty)&&!leaveDesign(view))return;
  view.design=null;view.warehouseId=path[0].id;view.tierId=id;view.rowId=path[1]?.id||view.rowId;view.sheet=open&&mobile();
  if(view.collapsedFor===view.warehouseId&&path[1])view.collapsed.delete(path[1].id);
  render(view);
  view.root.querySelector(`[data-st-tier="${CSS.escape(id)}"]`)?.scrollIntoView({block:'nearest',behavior:'smooth'});
 }
 // 開始指定（單一品項、單一餘料箱或勾選的多筆）：桌機在配置圖上點層，手機改用下拉選單。
 function startSelection(view,placing){
  const pl=livePlacing(placing);if(!pl)return;
  if(mobile()){openSelectionDialog(view,pl);return;}
  if(!leaveDesign(view))return;
  view.placing=pl;view.showUnassigned=true;
  // 平面圖：目前的貨架沒有建議放入的層時，先開啟第一個有建議層的貨架。
  if(view.mode==='floor'){const cats=placingItems(pl).map(it=>it.categoryId);if(storageShelfPlaceState(index,view.rowId,pl.items,cats)!=='suggested'){const best=index.kids(view.warehouseId).find(r=>storageShelfPlaceState(index,r.id,pl.items,cats)==='suggested');if(best)view.rowId=best.id;}}
  render(view);
  region(view,'plan').scrollIntoView({block:'start',behavior:'smooth'});
 }
 function startPlacing(view,itemId){startSelection(view,{items:[itemId],boxes:[]});}
 function startPlacingBox(view,boxId){startSelection(view,{items:[],boxes:[boxId]});}
 // 種類不符的提示（單一項目只列種類，多筆列出品項與種類）。
 const mismatchNote=(its,tierId)=>{const bad=its.filter(it=>storageIsMismatch(index,tierId,it));return bad.length?`\n\n⚠ 種類不符：${its.length===1?bad[0].category:bad.map(it=>`${it.name}（${it.category}）`).join('、')} 不在本層規劃種類（${catsLabel(index.cats(tierId))}）內，仍要放入。`:'';};
 // 寫入：品項一次送出（同一筆交易），餘料箱逐箱送出；部分失敗時保留已完成的，未完成的仍勾選著，可以再指定一次。
 // 完全沒有寫入時丟出錯誤（下拉選單視窗會留著並顯示錯誤）。
 async function placeSelection(view,pl,tierId,mismatch){
  const path=index.path(tierId),done={items:0,boxes:0},single=pl.items.length+pl.boxes.length===1,it=single&&pl.items.length?item(pl.items[0]):null,box=single&&pl.boxes.length?index.box(pl.boxes[0]):null;
  let failure=null;
  try{
   if(pl.items.length){await write('create_storage_assignment',{location_id:tierId,inventory_item_ids:pl.items,confirm_category_mismatch:mismatch});done.items=pl.items.length;pl.items.forEach(id=>view.selected.items.delete(id));}
   for(const id of pl.boxes){await write('create_storage_remnant_placement',{remnant_line_id:id,location_id:tierId,confirm_category_mismatch:mismatch});done.boxes++;view.selected.boxes.delete(id);}
  }catch(error){failure=error;}
  if(!done.items&&!done.boxes)throw failure;
  view.placing=null;view.tierId=tierId;await reload();
  if(failure)showToast(`已將 ${storageSelectionText(done.items,done.boxes)}指定到 ${path}；其餘沒有指定：${failure.message}`,'部分指定未完成');
  else showToast(it?`已將 ${it.name} 指定到 ${path}`:box?`已將餘料箱 ${box.label} 指定到 ${path}`:`已將 ${storageSelectionText(done.items,done.boxes)}指定到 ${path}`);
 }
 async function placeInto(view,tierId){
  const pl=livePlacing(view.placing),t=index.byId.get(tierId);if(!pl||!t)return;
  const its=placingItems(pl),single=pl.items.length+pl.boxes.length===1;
  if(!storageActive(t)){showToast(`此層已停用，不能放入${pl.items.length?'品項':'餘料箱'}。`,'無法指定');return;}
  if(storageTierPlaceState(index,tierId,pl.items,[])==='blocked'){showToast(`${single?'此品項':'已選的品項'}已在 ${t.path_code}。`,'無法指定');return;}
  const mismatch=its.some(it=>storageIsMismatch(index,tierId,it));
  let question;
  if(single&&pl.items.length){const it=item(pl.items[0]);question=`將「${it.code} ${it.name}」放到 ${t.path_code}？`;}
  else if(single){const r=index.box(pl.boxes[0]),it=item(r.inventory_item_id);question=`將餘料箱「${r.label}」（${it?`${it.code} ${it.name}，`:''}剩 ${storageMeters(r.remaining_meters)} 米）放到 ${t.path_code}？`;}
  else{const lines=[...pl.items.map(id=>{const it=item(id);return `・${it.code} ${it.name}`;}),...pl.boxes.map(id=>{const r=index.box(id),it=item(r.inventory_item_id);return `・餘料箱 ${r.label}（${it?.code||''}，剩 ${storageMeters(r.remaining_meters)} 米）`;})];question=`將 ${storageSelectionText(pl.items.length,pl.boxes.length)}放到 ${t.path_code}？\n${lines.slice(0,12).join('\n')}${lines.length>12?`\n…另有 ${lines.length-12} 項`:''}`;}
  if(!confirm(question+mismatchNote(its,tierId)))return;
  try{await placeSelection(view,pl,tierId,mismatch);}
  catch(error){showToast(error.message,'指定失敗');}
 }

 function openLayoutDialog(view){
  const used=index.kids('').map(w=>w.code),code=['1F','2F','3F','B1'].find(c=>!used.includes(c))||'';
  const d=dialog('快速建立倉庫',`<form class="storage-form"><div class="form-grid"><label>倉庫代碼<input name="warehouse_code" required maxlength="10" pattern="[A-Za-z0-9]{1,10}" value="${esc(code)}" autocomplete="off"><small>例如 1F、2F；英文字母或數字，最多 10 字。</small></label><label>倉庫名稱（選填）<input name="warehouse_name" maxlength="80" placeholder="例如 1F 倉庫"></label><label>排代碼<input name="row_codes" required value="A,B,C" autocomplete="off"><small>逗號分隔；只輸入數字代表排數（3＝A、B、C）。</small></label><label>每排組數<input name="bays_per_row" type="number" min="1" max="20" step="1" required value="3"></label><label>每組層數<input name="tiers_per_bay" type="number" min="1" max="10" step="1" required value="3"><small>層由下往上編號（1＝最下層）。</small></label></div><p class="storage-preview" data-st-preview role="status"></p><p class="storage-error" data-st-error role="alert"></p><div class="form-submit"><button type="submit" class="primary">建立</button></div></form>`);
  const f=d.querySelector('form'),request=()=>({warehouse_code:f.elements.warehouse_code.value.trim().toUpperCase(),warehouse_name:f.elements.warehouse_name.value.trim(),row_codes:storageParseRowCodes(f.elements.row_codes.value),bays_per_row:Number(f.elements.bays_per_row.value),tiers_per_bay:Number(f.elements.tiers_per_bay.value)});
  const preview=()=>{const r=request(),plan=storageLayoutPlan(index,r),box=f.querySelector('[data-st-preview]');
   if(!r.row_codes.length){box.textContent='請填寫排代碼。';return;}
   if(plan.inactiveWarehouse){box.textContent=`倉庫「${r.warehouse_code}」已停用，請先在編輯配置中啟用。`;return;}
   const total=plan.warehouse+plan.row+plan.bay+plan.tier;
   box.textContent=total?`預覽：將建立 ${storageCountsText(plan)}。代碼範例：${plan.first} … ${plan.last}。${plan.warehouse?'':'倉庫已存在，只補建缺少的位置，不會覆蓋既有資料。'}${plan.skipped?`有 ${plan.skipped} 個停用的排或組不會補建。`:''}`:'這些位置都已存在，不會新增任何位置。';};
  f.addEventListener('input',preview);preview();
  f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{
   const r=request();if(!r.warehouse_name)delete r.warehouse_name;
   const result=await write('create_storage_layout',r),c=result?.created||{};
   d.close();view.warehouseId=result?.warehouse_id||view.warehouseId;view.tierId='';await reload();showToast(`已建立 ${storageCountsText(c)}`);
  });};
 }
 function openLocationDialog(view,{id='',kind='',parentId=''}){
  const p=perms(view),l=id?index.byId.get(id):null;if(id&&!l)return;
  kind=l?.kind||kind;const parent=index.byId.get(l?l.parent_id:parentId),label=STORAGE_KIND_LABELS[kind];
  const hint=kind==='tier'?'層由下往上編號（1＝最下層）。':kind==='bay'?'組由左到右編號。':kind==='row'?'排通常使用英文字母。':'例如 1F、2F。';
  const d=dialog(l?`修改${label}：${l.path_code}`:`新增${label}${parent?`（${parent.path_code}）`:''}`,`<form class="storage-form"><div class="form-grid"><label>代碼<input name="code" required maxlength="10" pattern="[A-Za-z0-9]{1,10}" value="${esc(l?l.code:storageNextCode(index.kids(parent?.id||''),kind))}" autocomplete="off"><small>${esc(hint)}限英文字母或數字，最多 10 字。</small></label><label>名稱（選填）<input name="name" maxlength="80" value="${esc(l?.name||'')}"></label><label>排序（選填）<input name="sort_order" type="number" min="0" max="100000" step="1" value="${esc(l?.sort_order??'')}"><small>數字小的排前面；留白自動排在最後。</small></label>${l?`<label class="storage-check-label"><input type="checkbox" name="is_active" ${l.is_active?'checked':''}> 啟用中</label>`:''}<label class="span-2">備註（選填）<textarea name="note" maxlength="500">${esc(l?.note||'')}</textarea></label></div>${l?'<p class="storage-hint">停用後，此位置與底下的位置都不能再放入品項；已放的品項仍會顯示並提示移架。重新啟用後恢復原狀。</p>':''}<p class="storage-error" data-st-error role="alert"></p><div class="form-submit">${l&&p.delete?'<button type="button" class="outline storage-danger" data-st-dialog-delete data-st-busy>刪除…</button>':''}<button type="submit" class="primary">${l?'儲存':'新增'}</button></div></form>`);
  const f=d.querySelector('form');
  f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{
   const payload={code:f.elements.code.value.trim().toUpperCase(),name:f.elements.name.value.trim(),note:f.elements.note.value.trim(),sort_order:f.elements.sort_order.value===''?null:Number(f.elements.sort_order.value)};
   if(l){
    payload.is_active=f.elements.is_active.checked;
    if(!payload.is_active&&l.is_active&&storageTiersUnder(index,l.id).some(t=>index.at(t.id).length)&&!confirm('此位置底下仍有品項。停用後這些品項仍會顯示，但需要移架。確定停用？'))return;
    await write('update_storage_location',{...payload,id:l.id,row_version:l.row_version});
   }else{
    const saved=await write('create_storage_location',{...payload,kind,parent_id:parent?.id||null});
    if(kind==='tier'&&saved?.id)view.tierId=saved.id;if(kind==='warehouse'&&saved?.id)view.warehouseId=saved.id;
   }
   d.close();await reload();showToast(l?'位置已更新':'位置已新增');
  });};
  d.querySelector('[data-st-dialog-delete]')?.addEventListener('click',()=>{d.close();void deleteLocation(view,l.id);});
 }
 async function deleteLocation(view,id){
  const l=index.byId.get(id);if(!l)return;
  const sub=storageSubtree(index,id),busy=sub.filter(x=>x.kind==='tier'&&index.at(x.id).length),summary=storageCountsText(storageKindCounts(sub));
  if(busy.length){
   const p=perms(view),d=dialog(`刪除 ${l.path_code}`,`<p class="storage-warn">無法刪除：以下層仍有品項，請先移出或移到其他層。</p><ul class="storage-busy">${busy.slice(0,20).map(t=>`<li><button type="button" class="storage-link" data-st-busy-go="${esc(t.id)}">${esc(t.path_code)}</button>（${index.at(t.id).length} 個品項）</li>`).join('')}</ul>${busy.length>20?`<p class="storage-hint">另有 ${busy.length-20} 層。</p>`:''}<p class="storage-hint">若只是暫時不用，可以改為「停用」：不能再放入品項，已放的品項仍會顯示。</p><p class="storage-error" data-st-error role="alert"></p><div class="form-submit">${p.update&&l.is_active?'<button type="button" class="primary" data-st-deactivate data-st-busy>改為停用</button>':''}</div>`);
   d.addEventListener('click',event=>{const go=event.target.closest('[data-st-busy-go]');if(go){d.close();selectTier(view,go.dataset.stBusyGo);}});
   d.querySelector('[data-st-deactivate]')?.addEventListener('click',()=>void submitting(d,async()=>{await write('update_storage_location',{id:l.id,row_version:l.row_version,is_active:false});d.close();await reload();showToast(`${l.path_code} 已停用`);}));
   return;
  }
  if(!confirm(`刪除 ${l.path_code}？\n將一併刪除：${summary}，以及這些層的規劃種類。\n刪除會留下稽核紀錄；若有其他資料參照，會改為停用。`))return;
  try{const result=await write('delete_storage_location',{id:l.id,row_version:l.row_version});if(view.tierId&&sub.some(x=>x.id===view.tierId))view.tierId='';await reload();showToast(result?.deactivated?`${l.path_code} 有其他資料參照，已改為停用。`:`已刪除 ${summary}`);}
  catch(error){showToast(error.message,'無法刪除');await reload({quiet:true});}
 }
 async function moveLocation(id,dir){
  const l=index.byId.get(id);if(!l)return;
  const siblings=[...index.kids(l.parent_id||'')],i=siblings.indexOf(l),j=i+Number(dir);if(j<0||j>=siblings.length)return;
  [siblings[i],siblings[j]]=[siblings[j],siblings[i]];
  try{for(const [n,s] of siblings.entries())if(Number(s.sort_order)!==n+1)await write('update_storage_location',{id:s.id,row_version:s.row_version,sort_order:n+1});await reload();}
  catch(error){showToast(error.message,'排序失敗');await reload({quiet:true});}
 }
 function openCategoriesDialog(view,tierId){
  const t=index.byId.get(tierId);if(!t)return;
  const current=new Set(index.cats(tierId)),bay=index.byId.get(t.parent_id),row=bay&&index.byId.get(bay.parent_id);
  const all=(state.categories||[]).filter(c=>c.active||current.has(c.id)).sort((a,b)=>a.name.localeCompare(b.name,'zh-Hant'));
  const d=dialog(`規劃種類：${t.path_code}`,`<form class="storage-form"><fieldset class="storage-cat-grid"><legend>可放入的貨品種類（可複選）</legend>${all.map(c=>`<label class="storage-cat-option"><input type="checkbox" name="category" value="${esc(c.id)}" ${current.has(c.id)?'checked':''}>${storageCategorySwatch(c.id)}${esc(c.name)}${c.active?'':'（已停用）'}</label>`).join('')||'<p class="storage-hint">尚未建立貨品種類。</p>'}</fieldset><fieldset class="storage-radio"><legend>套用到</legend><label><input type="radio" name="scope" value="tier" checked> 只有本層（${esc(t.path_code)}）</label>${bay?`<label><input type="radio" name="scope" value="bay"> 本組全部 ${storageTiersUnder(index,bay.id).length} 層（${esc(bay.path_code)}）</label>`:''}${row?`<label><input type="radio" name="scope" value="row"> 本排全部 ${storageTiersUnder(index,row.id).length} 層（${esc(row.path_code)}）</label>`:''}</fieldset><p class="storage-hint">不勾選任何種類＝不限種類。種類不符時仍可放入，但會先提醒。套用到多層時，會以這份清單取代各層原本的規劃。</p><p class="storage-error" data-st-error role="alert"></p><div class="form-submit"><button type="submit" class="primary">儲存規劃種類</button></div></form>`);
  const f=d.querySelector('form');
  f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{
   const scope=f.elements.scope.value,target=scope==='bay'?bay:scope==='row'?row:t,locationIds=target===t?[t.id]:storageTiersUnder(index,target.id).map(x=>x.id);
   const categoryIds=[...f.querySelectorAll('input[name=category]:checked')].map(x=>x.value);
   await write('update_storage_location_categories',{mode:'replace',location_ids:locationIds,category_ids:categoryIds});
   d.close();await reload();showToast(`已更新 ${locationIds.length} 層的規劃種類`);
  });};
 }
 function openAssignDialog(view,tierId){
  const t=index.byId.get(tierId);if(!t)return;
  const cats=index.cats(tierId),existing=new Set(index.at(tierId).map(a=>a.inventory_item_id)),selected=new Set();
  const options=(state.categories||[]).filter(c=>c.active).sort((a,b)=>a.name.localeCompare(b.name,'zh-Hant')).map(c=>`<option value="${esc(c.id)}" ${c.id===cats[0]?'selected':''}>${esc(c.name)}${cats.includes(c.id)?'（本層規劃）':''}</option>`).join('');
  const d=dialog(`指定品項到 ${t.path_code}`,`<form class="storage-form"><div class="storage-assign-filters"><label>貨品種類<select name="category"><option value="">所有種類</option>${options}</select></label><label>搜尋品項<input type="search" name="q" placeholder="編號、品名、品牌、型號或品名對照" autocomplete="off"></label></div><p class="storage-hint">本層規劃種類：${esc(catsLabel(cats))}。只列出啟用中、尚未放在本層的品項；每次最多 20 筆。</p><div class="storage-pick-list" data-st-pick-list role="group" aria-label="可指定的品項"></div><p class="storage-hint" data-st-pick-count></p><label class="storage-check-label"><input type="checkbox" name="is_primary"> 設為這些品項的主要位置（原本的主要位置會改為其他位置）</label><p class="storage-hint">尚未有任何位置的品項，會自動設為主要位置。</p><label>備註（選填）<input name="note" maxlength="200"></label><div class="storage-warn" data-st-mismatch hidden></div><p class="storage-error" data-st-error role="alert"></p><div class="form-submit"><button type="submit" class="primary" data-st-submit-label>指定品項</button></div></form>`);
  const f=d.querySelector('form'),mismatched=()=>[...selected].map(item).filter(it=>storageIsMismatch(index,tierId,it));
  const sync=()=>{
   f.querySelector('[data-st-pick-count]').textContent=`已選 ${selected.size}／20 筆`;
   const bad=mismatched(),warn=f.querySelector('[data-st-mismatch]');warn.hidden=!bad.length;
   warn.textContent=bad.length?`⚠ 種類不符：${bad.map(it=>`${it.name}（${it.category}）`).join('、')} 不在本層規劃種類內。仍可放入，儲存時會再確認一次。`:'';
   const submit=f.querySelector('[data-st-submit-label]');submit.textContent=selected.size?`指定 ${selected.size} 個品項`:'指定品項';
  };
  const list=()=>{
   const cat=f.elements.category.value,q=f.elements.q.value,rows=items().filter(i=>i.stockStatus==='active'&&!existing.has(i.id)&&(!cat||i.categoryId===cat)&&storageMatch([i.code,i.name,i.brand,i.model,...aliasTerms(i.id)],q)).sort(byCode);
   f.querySelector('[data-st-pick-list]').innerHTML=(rows.slice(0,200).map(i=>{const where=index.of(i.id).map(a=>index.path(a.location_id)+(a.is_primary?'★':'')).join('、');return `<label class="storage-pick"><input type="checkbox" value="${esc(i.id)}" ${selected.has(i.id)?'checked':''}>${photo(i.id,{link:false,empty:false})}<span><b>${esc(i.code)}</b> ${esc(i.name)}<small>${esc(i.category)}｜${esc([i.brand,i.model].filter(Boolean).join(' '))}｜庫存 ${esc(storageStockText(i))}${where?'｜目前位置：'+esc(where):'｜未上架'}</small></span></label>`;}).join('')||'<p class="storage-hint">沒有符合的品項。</p>')+(rows.length>200?`<p class="storage-hint">另有 ${rows.length-200} 筆，請用搜尋縮小範圍。</p>`:'');
   sync();
  };
  f.addEventListener('change',event=>{
   if(event.target.matches('[data-st-pick-list] input')){
    if(event.target.checked&&selected.size>=20){event.target.checked=false;f.querySelector('[data-st-error]').textContent='每次最多指定 20 個品項。';return;}
    event.target.checked?selected.add(event.target.value):selected.delete(event.target.value);f.querySelector('[data-st-error]').textContent='';sync();
   }
   if(event.target.name==='category')list();
  });
  f.elements.q.addEventListener('input',list);list();
  f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{
   if(!selected.size)throw Error('請至少勾選一個品項。');
   const bad=mismatched();
   if(bad.length&&!confirm(`種類不符：${bad.map(it=>`${it.name}（${it.category}）`).join('、')} 不在 ${t.path_code} 的規劃種類內。\n\n確定仍要放入嗎？`))return;
   await write('create_storage_assignment',{location_id:t.id,inventory_item_ids:[...selected],is_primary:f.elements.is_primary.checked,note:f.elements.note.value.trim(),confirm_category_mismatch:bad.length>0});
   d.close();view.tierId=t.id;await reload();showToast(`已指定 ${selected.size} 個品項到 ${t.path_code}`);
  });};
 }
 // 倉庫／排／組／層連動下拉選單：手機指定位置（單一或勾選的多筆）與移架共用。
 // itemIds：要上架的品項（已有其中任一品項的層不能選）；boxIds：餘料箱，同一層可以放多箱，也可以和同品項的上架紀錄放在同一層。
 function openPickDialog({title,itemIds=[],boxIds=[],currentId='',submitLabel,onPick}){
  const boxes=boxIds.map(id=>index.box(id)).filter(Boolean),its=[...new Map([...itemIds.map(item),...boxes.map(r=>item(r.inventory_item_id))].filter(Boolean).map(it=>[it.id,it])).values()],start=storageAncestors(index,currentId);
  const single=itemIds.length+boxes.length===1,it=single?its[0]:null,names=[...itemIds.map(id=>item(id)?.code).filter(Boolean),...boxes.map(r=>r.label)];
  const intro=single?`${it?`<span class="storage-code">${esc(it.code)}</span> ${esc(it.name)}（${esc(it.category)}）`:''}${boxes.length?`｜餘料箱 ${esc(storageRemnantText(boxes[0]))}`:''}`:`已選 ${esc(storageSelectionText(itemIds.length,boxes.length))}：${esc(names.slice(0,10).join('、'))}${names.length>10?' 等':''}`;
  const d=dialog(title,`<form class="storage-form"><p class="storage-hint">${intro}${currentId?`｜目前位置：${esc(index.path(currentId))}`:''}</p><div class="storage-pick-selects"><label>倉庫<select name="warehouse" required></select></label><label>排<select name="row" required></select></label><label>組<select name="bay" required></select></label><label>層<select name="tier" required></select></label></div><p class="storage-hint" data-st-pick-hint role="status"></p><p class="storage-error" data-st-error role="alert"></p><div class="form-submit"><button type="submit" class="primary">${esc(submitLabel)}</button></div></form>`);
  const f=d.querySelector('form'),levels=['warehouse','row','bay','tier'],bad=tid=>its.filter(x=>storageIsMismatch(index,tid,x));
  const fill=(level,parentId,preferred)=>{
   const select=f.elements[level],list=level==='warehouse'?index.kids(''):parentId?index.kids(parentId):[];
   select.innerHTML=list.length?list.map(l=>{const usable=storageActive(l)&&(level!=='tier'||(l.id!==currentId&&!itemIds.some(id=>index.at(l.id).some(a=>a.inventory_item_id===id))));const suggested=level==='tier'&&its.length>0&&its.every(x=>index.cats(l.id).includes(x.categoryId));return `<option value="${esc(l.id)}" ${usable?'':'disabled'}>${esc(level==='warehouse'?(l.name||l.code):level==='row'?l.code+' 排':level==='bay'?'第 '+l.code+' 組':`第 ${l.code} 層${l.code==='1'?'（最下層）':''}`)}${storageActive(l)?'':'（停用）'}${l.id===currentId?'（目前位置）':''}${suggested?'　✓ 種類相符':''}</option>`;}).join(''):'<option value="">（尚未建立）</option>';
   const usable=[...select.options].filter(o=>!o.disabled&&o.value);
   select.value=usable.some(o=>o.value===preferred)?preferred:(usable.find(o=>/種類相符/.test(o.textContent))||usable[0])?.value||'';
  };
  const cascade=from=>{for(let i=levels.indexOf(from)+1;i<levels.length;i++)fill(levels[i],f.elements[levels[i-1]].value,start[i]?.id);hint();};
  const hint=()=>{const tid=f.elements.tier.value,t=index.byId.get(tid),box=f.querySelector('[data-st-pick-hint]');
   if(!t){box.textContent=itemIds.length?'請選擇可以放入的層（已停用或已有此品項的層不能選）。':'請選擇可以放入的層（已停用的層不能選）。';return;}
   const cats=index.cats(tid);box.textContent=`${t.path_code}｜規劃種類：${catsLabel(cats)}｜目前 ${index.at(tid).length} 個品項${index.boxesAt(tid).length?`、${index.boxesAt(tid).length} 個餘料箱`:''}${bad(tid).length?'｜⚠ 種類不符，儲存時會再確認':''}`;};
  fill('warehouse','',start[0]?.id);cascade('warehouse');
  f.addEventListener('change',event=>{if(levels.includes(event.target.name)&&event.target.name!=='tier')cascade(event.target.name);else hint();});
  f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{
   const tid=f.elements.tier.value;if(!index.byId.get(tid))throw Error('請選擇要放入的層。');
   const wrong=bad(tid);
   if(wrong.length&&!confirm(`種類不符：${wrong.map(x=>`${x.name}（${x.category}）`).join('、')} 不在 ${index.path(tid)} 的規劃種類內。\n\n確定仍要放入嗎？`))return;
   await onPick(tid,wrong.length>0);d.close();
  });};
 }
 // 下拉選單指定（手機、對話框內的捷徑、橫幅的「改用下拉選單」）：單一品項、單一餘料箱或勾選的多筆。
 function openSelectionDialog(view,placing){
  const pl=livePlacing(placing);if(!pl)return;view.placing=null;
  const single=pl.items.length+pl.boxes.length===1;
  openPickDialog({title:single?(pl.boxes.length?'指定餘料箱位置':'指定位置'):`指定到同一層（${storageSelectionText(pl.items.length,pl.boxes.length)}）`,itemIds:pl.items,boxIds:pl.boxes,submitLabel:single&&pl.boxes.length?'放到此層':'指定到此層',onPick:(tid,mismatch)=>placeSelection(view,pl,tid,mismatch)});
 }
 function openPlaceDialog(view,itemId){openSelectionDialog(view,{items:[itemId],boxes:[]});}
 function openBoxPlaceDialog(view,boxId){openSelectionDialog(view,{items:[],boxes:[boxId]});}
 async function boxAction(view,placementId,act){
  const r=index.data.remnants.find(x=>x.placement?.id===placementId);if(!r)return;
  const pl=r.placement,path=index.path(pl.location_id),name=`餘料箱 ${r.label}`;
  try{
   if(act==='move')openPickDialog({title:`移架：${r.label}`,boxIds:[r.id],currentId:pl.location_id,submitLabel:'移到此層',onPick:async(tid,mismatch)=>{await write('update_storage_remnant_placement',{id:pl.id,row_version:pl.row_version,location_id:tid,confirm_category_mismatch:mismatch});await reload();showToast(`已將${name}從 ${path} 移到 ${index.path(tid)}`);}});
   if(act==='note'){
    const d=dialog(`備註：${r.label}（${path}）`,`<form class="storage-form"><label>備註<input name="note" maxlength="200" value="${esc(pl.note||'')}"></label><p class="storage-error" data-st-error role="alert"></p><div class="form-submit"><button type="submit" class="primary">儲存備註</button></div></form>`);
    const f=d.querySelector('form');f.elements.note.focus();
    f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{await write('update_storage_remnant_placement',{id:pl.id,row_version:pl.row_version,note:f.elements.note.value.trim()});d.close();await reload();showToast('備註已更新');});};
   }
   if(act==='remove'){
    if(!confirm(`將${name}從 ${path} 移除？${storageRemnantState(r)?'\n此餘料箱'+(r.status!=='active'?'的入庫單已取消':'已用完')+'，移除後不再顯示。':'\n移除後會回到「未上架餘料箱」。'}`))return;
    await write('delete_storage_remnant_placement',{id:pl.id,row_version:pl.row_version});await reload();showToast(`已將${name}從 ${path} 移除`);
   }
  }catch(error){showToast(error.message,'操作失敗');await reload({quiet:true});}
 }
 async function assignmentAction(view,id,act){
  const a=index.data.assignments.find(x=>x.id===id);if(!a)return;
  const it=item(a.inventory_item_id),name=it?.name||'此品項',path=index.path(a.location_id);
  try{
   if(act==='move')openPickDialog({title:`移架：${name}`,itemIds:[a.inventory_item_id],currentId:a.location_id,submitLabel:'移到此層',onPick:async(tid,mismatch)=>{await write('update_storage_assignment',{id:a.id,row_version:a.row_version,location_id:tid,confirm_category_mismatch:mismatch});await reload();showToast(`已將 ${name} 從 ${path} 移到 ${index.path(tid)}`);}});
   if(act==='primary'){await write('update_storage_assignment',{id:a.id,row_version:a.row_version,is_primary:true});await reload();showToast(`${path} 已設為 ${name} 的主要位置`);}
   if(act==='note'){
    const d=dialog(`備註：${name}（${path}）`,`<form class="storage-form"><label>備註<input name="note" maxlength="200" value="${esc(a.note||'')}"></label><p class="storage-error" data-st-error role="alert"></p><div class="form-submit"><button type="submit" class="primary">儲存備註</button></div></form>`);
    const f=d.querySelector('form');f.elements.note.focus();
    f.onsubmit=event=>{event.preventDefault();void submitting(d,async()=>{await write('update_storage_assignment',{id:a.id,row_version:a.row_version,note:f.elements.note.value.trim()});d.close();await reload();showToast('備註已更新');});};
   }
   if(act==='remove'){
    const others=index.of(a.inventory_item_id).filter(x=>x.id!==a.id);
    if(!confirm(`將「${name}」從 ${path} 移除？${a.is_primary&&others.length?`\n主要位置將改為 ${index.path(others[0].location_id)}。`:!others.length?'\n移除後此品項會回到「未上架」。':''}`))return;
    await write('delete_storage_assignment',{id:a.id,row_version:a.row_version});await reload();showToast(`已將 ${name} 從 ${path} 移除`);
   }
  }catch(error){showToast(error.message,'操作失敗');await reload({quiet:true});}
 }
 async function removeOffShelf(view){
  const off=[...(view.inspect?.off||[])].map(id=>index.data.assignments.find(a=>a.id===id)).filter(Boolean);if(!off.length)return;
  if(!confirm(`移除 ${off.length} 個不在架上的品項位置？\n${off.map(a=>item(a.inventory_item_id)?.name||'品項').join('、')}`))return;
  let done=0;
  try{for(const a of off){await write('delete_storage_assignment',{id:a.id,row_version:a.row_version});done++;}view.inspect=null;await reload();showToast(`已移除 ${done} 個品項位置`);}
  catch(error){showToast(`已移除 ${done} 個，其餘失敗：${error.message}`,'巡檢移除未完成');await reload({quiet:true});}
 }
 async function openHistory(tierId){
  const t=index.byId.get(tierId);if(!t)return;
  const d=dialog(`異動紀錄：${t.path_code}`,'<div data-st-history><p class="storage-hint">讀取異動紀錄…</p></div>'),box=d.querySelector('[data-st-history]');
  const itemName=id=>{const it=item(id);return it?`${it.code} ${it.name}`:'已刪除的品項';},where=id=>index.path(id)||'已刪除的位置';
  const fields={code:'代碼',name:'名稱',note:'備註',sort_order:'排序',is_active:'啟用'};
  const describe=h=>{
   const b=h.before_data||{},a=h.after_data||{};
   if(h.entity_type==='inventory_storage_location_categories')return `${h.action==='delete'?'移除':'新增'}規劃種類：${catName(a.category_id||b.category_id)}`;
   if(h.entity_type==='inventory_storage_assignments'){
    const name=itemName(a.inventory_item_id||b.inventory_item_id);
    if(h.action==='insert')return `放入 ${name}${a.is_primary?'（主要位置）':''}`;
    if(h.action==='delete')return `移除 ${name}`;
    const parts=[];if(b.location_id!==a.location_id)parts.push(`從 ${where(b.location_id)} 移到 ${where(a.location_id)}`);
    if(b.is_primary!==a.is_primary)parts.push(a.is_primary?'改為主要位置':'改為其他位置');if((b.note||'')!==(a.note||''))parts.push(`備註「${b.note||'—'}」→「${a.note||'—'}」`);
    return `${name}：${parts.join('；')||'更新'}`;
   }
   if(h.entity_type==='inventory_storage_remnant_placements'){
    const name=`餘料箱 ${h.remnant_label||''}（${itemName(h.inventory_item_id)}）`;
    if(h.action==='insert')return `放入 ${name}`;
    if(h.action==='delete')return `移除 ${name}`;
    const parts=[];if(b.location_id!==a.location_id)parts.push(`從 ${where(b.location_id)} 移到 ${where(a.location_id)}`);
    if((b.note||'')!==(a.note||''))parts.push(`備註「${b.note||'—'}」→「${a.note||'—'}」`);
    return `${name}：${parts.join('；')||'更新'}`;
   }
   if(h.action==='insert')return `建立${STORAGE_KIND_LABELS[a.kind]||'位置'} ${a.code||''}`;
   if(h.action==='delete')return `刪除${STORAGE_KIND_LABELS[b.kind]||'位置'} ${b.code||''}`;
   const value=(k,v)=>k==='is_active'?(v?'啟用':'停用'):(v??'—')===''?'—':v??'—';
   return Object.keys(fields).filter(k=>JSON.stringify(b[k])!==JSON.stringify(a[k])).map(k=>`${fields[k]}：${value(k,b[k])} → ${value(k,a[k])}`).join('；')||'更新';
  };
  try{
   const result=await apiRequest({method:'GET',scope:'inventory_storage',aliasFilters:{history_id:tierId}}),rows=result.inventory_storage?.history||[];
   const labels={inventory_storage_locations:'位置',inventory_storage_location_categories:'規劃種類',inventory_storage_assignments:'品項上架',inventory_storage_remnant_placements:'餘料箱位置'},actions={insert:'新增',update:'修改',delete:'刪除'};
   box.innerHTML=rows.map(h=>`<article class="storage-history"><h3>${esc(labels[h.entity_type]||h.entity_type)} · ${esc(actions[h.action]||h.action)} · ${esc(h.actor||'—')}</h3><p class="storage-hint">${esc(formatDateTime(h.created_at))}</p><p>${esc(describe(h))}</p></article>`).join('')||'<p>尚無異動紀錄。</p>';
  }catch(error){box.textContent=error.message;}
 }
 function openReadonlyMap(tierId=''){
  const d=dialog('倉儲配置（唯讀）','<div data-st-map></div>',{wide:true}),view=createView(d.querySelector('[data-st-map]'),{readonly:true});
  d.addEventListener('close',()=>views.delete(view));
  if(tierId&&index.byId.has(tierId))selectTier(view,tierId);else render(view);
  if(!state.inventoryStorage)void reload();
 }
 window.openInventoryStorageMap=openReadonlyMap;

 function bind(view){
  const root=view.root;
  root.addEventListener('click',event=>{
   // 平面圖上的貨架（SVG 圖塊或未擺放的排）：在下方開啟貨架立面。
   const shelf=event.target.closest('[data-st-shelf]');
   if(shelf&&root.contains(shelf)&&!view.design){selectShelf(view,shelf.dataset.stShelf);return;}
   const target=event.target.closest('button,[data-st]');if(!target||!root.contains(target)||target.disabled)return;
   const ds=target.dataset;
   if(ds.stTier){if(view.placing)void placeInto(view,ds.stTier);else selectTier(view,ds.stTier);return;}
   if(ds.stWarehouse){if(ds.stWarehouse!==view.warehouseId&&!leaveDesign(view))return;view.warehouseId=ds.stWarehouse;view.tierId='';view.rowId='';view.sheet=false;render(view);return;}
   if(ds.stMode){setMode(view,ds.stMode);return;}
   if(ds.fpPlace){addShelfBlock(view,ds.fpPlace);return;}
   if(ds.fpRotate){const b=selectedBlock(view);if(b){rotateBlock(view,b,Number(ds.fpRotate));designChanged(view);}return;}
   if(ds.stCat){view.focusCat=view.focusCat===ds.stCat?'':ds.stCat;render(view);return;}
   if(ds.stGo){selectTier(view,ds.stGo);return;}
   if(ds.stToggle){if(mobile()){view.collapsed.has(ds.stToggle)?view.collapsed.delete(ds.stToggle):view.collapsed.add(ds.stToggle);render(view);}return;}
   if(ds.stAdd){openLocationDialog(view,{kind:ds.stAdd,parentId:ds.parent});return;}
   if(ds.stEdit){openLocationDialog(view,{id:ds.stEdit});return;}
   if(ds.stDelete){void deleteLocation(view,ds.stDelete);return;}
   if(ds.stMove){void moveLocation(ds.stMove,ds.dir);return;}
   if(ds.stPlace){startPlacing(view,ds.stPlace);return;}
   if(ds.stPlaceBox){startPlacingBox(view,ds.stPlaceBox);return;}
   if(ds.stAssignment){void assignmentAction(view,ds.stAssignment,ds.act);return;}
   if(ds.stBox){void boxAction(view,ds.stBox,ds.act);return;}
   const action=ds.st;if(!action)return;
   if(action==='layout'){if(leaveDesign(view))openLayoutDialog(view);}
   if(action==='design')startDesign(view);
   if(action==='design-cancel'){if(leaveDesign(view))render(view);}
   if(action==='design-save')void saveDesign(view);
   if(action==='fp-add-aisle')addBlock(view,'aisle');
   if(action==='fp-add-zone')addBlock(view,'zone');
   if(action==='fp-add-row')openAddRowDialog(view);
   if(action==='fp-auto')autoArrange(view);
   if(action==='fp-copy')copyBlock(view);
   if(action==='fp-remove')removeBlock(view,selectedBlock(view));
   if(action==='shelf-types')openShelfTypesDialog(view);
   if(action==='edit'){view.editing=!view.editing;render(view);}
   if(action==='toggle-unassigned'){view.showUnassigned=!view.showUnassigned;if(!view.showUnassigned)view.placing=null;render(view);if(view.showUnassigned)region(view,'unassigned').scrollIntoView({block:'nearest',behavior:'smooth'});}
   if(action==='reload')void reload();
   if(action==='close-sheet'){view.sheet=false;view.root.classList.remove('storage-sheet-open');}
   if(action==='edit-tier')openLocationDialog(view,{id:view.tierId});
   if(action==='categories')openCategoriesDialog(view,view.tierId);
   if(action==='assign')openAssignDialog(view,view.tierId);
   if(action==='inspect'){view.inspect=view.inspect?null:{tierId:view.tierId,off:new Set()};render(view);}
   if(action==='inspect-remove')void removeOffShelf(view);
   if(action==='history')void openHistory(view.tierId);
   if(action==='place-cancel'){view.placing=null;render(view);}
   if(action==='place-select'){const placing=view.placing;view.placing=null;render(view);if(placing)openSelectionDialog(view,placing);}
   if(action==='select-place'){const placing=selectionPlacing(view);if(placing)startSelection(view,placing);}
   if(action==='select-clear'){view.selected.items.clear();view.selected.boxes.clear();if(view.placing?.selection)view.placing=null;render(view);}
  });
  root.addEventListener('change',event=>{
   if(event.target.matches('[data-st-select]'))toggleSelect(view,event.target);
   if(event.target.matches('[data-st-select-all]'))toggleSelectAll(view,event.target.dataset.stSelectAll);
   if(event.target.matches('[data-st-onshelf]')&&view.inspect){event.target.checked?view.inspect.off.delete(event.target.dataset.stOnshelf):view.inspect.off.add(event.target.dataset.stOnshelf);renderPanel(view);}
   if(event.target.matches('[data-st-unassigned-cat]'))renderUnassigned(view);
   if(event.target.matches('[data-fp-field]'))applyBlockField(view,event.target);
   if(event.target.matches('[data-fp-floor]'))applyFloorField(view,event.target);
  });
  root.addEventListener('input',event=>{
   if(event.target.matches('[data-st-search]')){
    view.query=event.target.value;view.search=storageSearch(index,items(),view.query,aliasTerms);
    // 平面圖：目前的貨架沒有搜尋結果時，改開第一個有結果的貨架。
    if(view.mode==='floor'&&!view.design&&view.search.tiers.size&&!storageTiersUnder(index,view.rowId).some(t=>view.search.tiers.has(t.id))){const hit=[...view.search.tiers].map(id=>storageAncestors(index,id)).find(path=>path[0]?.id===view.warehouseId&&path[1]);if(hit)view.rowId=hit[1].id;}
    renderPlan(view);renderResults(view);
   }
   if(event.target.matches('[data-st-unassigned-q]'))renderUnassigned(view);
  });
  root.addEventListener('keydown',event=>{
   if(view.design&&fpKeydown(view,event))return;
   const shelf=event.target.closest?.('[data-st-shelf]');
   if(shelf&&shelf.tagName.toLowerCase()==='g'&&(event.key==='Enter'||event.key===' ')){event.preventDefault();selectShelf(view,shelf.dataset.stShelf);root.querySelector(`[data-st-shelf="${CSS.escape(shelf.dataset.stShelf)}"]`)?.focus({preventScroll:true});return;}
   if(event.key!=='Escape')return;if(view.placing){view.placing=null;render(view);event.preventDefault();}else if(view.sheet){view.sheet=false;view.root.classList.remove('storage-sheet-open');event.preventDefault();}
  });
  // 平面圖設計：拖曳移動、拖曳右下角調整大小。
  root.addEventListener('pointerdown',event=>fpPointerDown(view,event));
  root.addEventListener('pointermove',event=>fpPointerMove(view,event));
  root.addEventListener('pointerup',event=>fpPointerUp(view,event));
  root.addEventListener('pointercancel',event=>fpPointerUp(view,event));
 }

 const pane=document.getElementById('inventoryStoragePane');
 if(pane){mainView=createView(pane);render(mainView);}
 const showMainTab=()=>{const tab=document.querySelector('[data-tabs="inventory"] [data-tab="storage"]');if(tab&&!tab.classList.contains('active'))tab.click();};
 const onInventoryPage=()=>!!mainView&&typeof canPage==='function'&&canPage('inventory')&&!!document.querySelector('#inventory.page.active');
 // 從品項明細（#simpleModal）切到倉儲配置前先關閉視窗；有未儲存的修改時先確認。
 const leaveItemModal=link=>{
  if(!link.closest('#simpleModal'))return true;
  const form=document.querySelector('#modalForm');
  if(form?._storageBaseline!=null&&storageFormSignature(form)!==form._storageBaseline&&!confirm('品項資料尚未儲存，切到倉儲配置後修改內容不會保留。確定前往？'))return false;
  if(typeof closeModal==='function')closeModal();return true;
 };
 document.addEventListener('click',event=>{
  if(event.target.closest('[data-tabs="inventory"] [data-tab="storage"]')&&mainView){render(mainView);if(!state.inventoryStorage)void reload();}
  const jump=event.target.closest('[data-storage-jump]');
  if(jump){event.preventDefault();if(onInventoryPage()&&!jump.closest('dialog')){if(!leaveItemModal(jump))return;showMainTab();selectTier(mainView,jump.dataset.storageJump);}else openReadonlyMap(jump.dataset.storageJump);return;}
  // 對話框內（例如確認送達公司）或不在庫存頁時，改用倉庫／排／組／層下拉選單直接指定，不離開目前畫面。
  const place=event.target.closest('[data-storage-place]');
  if(place&&mainView){event.preventDefault();if(place.closest('dialog')||!onInventoryPage()){openPlaceDialog(mainView,place.dataset.storagePlace);return;}if(!leaveItemModal(place))return;showMainTab();startPlacing(mainView,place.dataset.storagePlace);return;}
  // 餘料箱（案場餘料入庫單、品項明細）：做法同上，逐箱指定。
  const placeBox=event.target.closest('[data-storage-place-box]');
  if(placeBox&&mainView){event.preventDefault();if(placeBox.closest('dialog')||!onInventoryPage()){openBoxPlaceDialog(mainView,placeBox.dataset.storagePlaceBox);return;}if(!leaveItemModal(placeBox))return;showMainTab();startPlacingBox(mainView,placeBox.dataset.storagePlaceBox);return;}
  const open=event.target.closest('[data-storage-open]');if(open){event.preventDefault();openReadonlyMap(open.dataset.storageOpen);return;}
  if(event.target.closest('[data-storage-map]'))openReadonlyMap();
 });
 document.addEventListener('change',event=>{if(event.target.matches('#modalForm [data-batch-item]'))refreshTransactionStorageLabels();if(event.target.matches('#adjustItem,#adjustCategory'))queueMicrotask(refreshAdjustStorageHint);if(event.target.closest('#siteReturnForm .site-return-line'))queueMicrotask(refreshSiteReturnStorage);});
 // 餘料入庫單新增或刪除明細列後更新提示（列的內容由 site-returns.js 產生）。
 document.addEventListener('click',event=>{if(event.target.closest('#siteReturnForm [data-return-add],#siteReturnForm [data-return-search-item]'))queueMicrotask(refreshSiteReturnStorage);});
 document.addEventListener('reset',event=>{if(event.target.id==='adjustForm')setTimeout(refreshAdjustStorageHint);},true);
 document.addEventListener('guc:form-references-updated',refreshTransactionStorageLabels);
 const modal=document.getElementById('modalForm');
 if(modal)new MutationObserver(changes=>{if(changes.some(change=>!change.target.closest?.('[data-transaction-storage],[data-transaction-alias],[data-item-storage]')))queueMicrotask(()=>{refreshTransactionStorageLabels();refreshItemModalStorage();});}).observe(modal,{childList:true,subtree:true});
 matchMedia(STORAGE_MOBILE_QUERY).addEventListener?.('change',()=>{for(const view of views){view.sheet=false;view.collapsedFor='';render(view);}});
})();
