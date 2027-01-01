// 弱電工程昇位圖、系統拓樸、線路清冊（Excel 匯出與匯入）、設備規格與圖面版本。
// 資料來源：施工規劃清冊（設備與配線節點，以設備識別碼 id 關聯）、construction_cable_links（線路，含光纖芯數與施工子項目）、
// construction_equipment_specs（耗電、PoE 預算、連接埠、機櫃容量）、construction_riser_layouts（手動調整的版面：方框位移與大小、線路接點邊與轉折）、
// construction_riser_versions（圖面版本快照，核定後不可修改）。設備只存在清冊，規格以設備識別碼關聯，不另建設備資料。
// 昇位圖以建築物 → 樓層為主要結構：配線節點在左、終端設備群組在右；同節點、同類型的終端設備合併為「CAM10～CAM20 × 11」，可展開。
// 系統拓樸依線路上下游分層（核心 → 配線 → 終端），並標示連接埠。點選交換器等配線節點可設定它與其他節點的連接（上聯、下聯、連接埠、線材）。
// 在圖面上按「新增線路」後，由一個圖塊拖曳（或依序點選）到另一個圖塊即可拉線，與單筆、批次、Excel 匯入寫入同一份線路資料。
// 線路編號依施工規劃清冊的起點設備編號自動產生（可另填自訂編號）；施工子項目與狀態依施工規劃清冊與設備施工進度，線路表單不另外填寫。
// 線路顏色預設依連接的交換器（可切換為依線材類型）；Excel 線路清冊可勾選要匯出的欄位。
// 系統產生的圖面為規劃與製圖輔助，正式施工圖、竣工圖及須專業簽證的圖說仍須依規定審查。
const CABLE_TYPES=['網路線','光纖','控制線','訊號線','電源線','同軸線','其他'];
const CABLE_COLORS={'網路線':'#2f6fd6','光纖':'#c76b12','控制線':'#7a4fc2','訊號線':'#178a6b','電源線':'#c0392b','同軸線':'#5b6b74'};
const CABLE_STATUS={pending:'未施工',in_progress:'施工中',completed:'已完成'};
const UNKNOWN_FLOOR='未指定樓層',UNKNOWN_BUILDING='未指定建築物';
// 設備規格欄位：[欄位, 名稱, 最小值, 最大值, 是否整數]（與資料庫檢查條件一致）。
const RISER_SPEC_FIELDS=[['power_watts','耗電（W）',0,10000,false],['poe_budget_watts','PoE 預算（W）',0,100000,false],['port_count','連接埠數',1,1000,true],['rack_units','機櫃容量（U）',1,100,true],['height_units','設備高度（U）',1,100,true]];
const RISER_SVG_LIMIT=1_500_000,RISER_SNAP=8,RISER_PAPERS=[['A4','A4 橫式'],['A3','A3 橫式'],['A2','A2 橫式']];
const RISER_VIEWS={riser:'弱電工程昇位圖',topology:'系統拓樸圖'};
// 線路顏色：預設依連接的交換器（線路的上游節點，終端設備接入的交換器或交換器的上聯對象），重疊時可分辨接到哪一台；也可切回依線材類型。
// 交換器顏色依建築物、樓層、編號排序後依固定順序指派（8 色，相鄰兩色已檢查色覺辨識），超過 8 台時重複使用，
// 因此線路標籤另標示交換器編號（→SW01），不只靠顏色辨識。顏色以全部線路計算，篩選系統或樓層時同一台交換器顏色不變。
const RISER_NODE_COLORS=['#257de0','#f47230','#00b894','#f2a600','#ee7fac','#008a17','#6a4ce2','#ec4647'];
const RISER_COLOR_MODES=[['node','依連接的交換器'],['cable','依線材類型']];
// 線路清冊表格可排序的欄位：[欄位, 表頭, 排序選單名稱]。
const RISER_LINK_SORTS=[['cable_no','線路編號','線路編號'],['from','起點','起點設備編號'],['to','終點','終點設備編號']];
// 使用者選擇的線路顏色、Excel 匯出欄位與線路清冊排序：在頁面開啟期間保留（關閉再開啟昇位圖視窗仍沿用）。
// 線路清冊預設依線路編號小→大排序。
let riserColorMode='node',riserExportKeys=null,riserLinkSort={key:'cable_no',direction:'asc'};

// SVG／PNG 下載（以正確的檔案類型）；Excel 沿用共用匯出。
function riserDownload(blob,name){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function cableColor(type){return CABLE_COLORS[type]||'#5b6b74';}
// 影像接收器是分配器延伸到現場的一端（一台接一台顯示設備），沿用所接分配器的顏色：同一套影音設備同色，也不佔用 8 色。
// 回傳 Map（接收器識別碼 → 分配器設備）。
function riserColorOwners(devices,links){
  const role=id=>equipmentAvRole(devices.get(id)?.type),owners=new Map();
  for(const l of links||[])if(role(l.from_equipment_id)==='receiver'&&role(l.to_equipment_id)==='splitter'&&!owners.has(l.from_equipment_id))owners.set(l.from_equipment_id,devices.get(l.to_equipment_id));
  return owners;
}
// 交換器（線路上游節點）→ 顏色。
function riserNodeColors(devices,links,owners=riserColorOwners(devices,links)){
  const targets=[...new Set((links||[]).map(l=>l.to_equipment_id))].filter(id=>!owners.has(id)).map(id=>devices.get(id)).filter(Boolean)
    .sort((a,b)=>(a.buildingLabel===UNKNOWN_BUILDING)-(b.buildingLabel===UNKNOWN_BUILDING)||naturalCompare(a.buildingLabel,b.buildingLabel)||floorRank(b.floorLabel)-floorRank(a.floorLabel)||naturalCompare(a.code,b.code));
  const colors=new Map(targets.map((d,i)=>[d.id,RISER_NODE_COLORS[i%RISER_NODE_COLORS.length]]));
  for(const [id,owner] of owners)colors.set(id,colors.get(owner.id));
  return colors;
}
// 自然排序：CAM2 在 CAM10 之前。
function naturalCompare(a,b){return String(a).localeCompare(String(b),'zh-Hant',{numeric:true,sensitivity:'base'});}
// 線路清冊排序（只改變畫面順序）：依畫面上的線路編號、起點或終點設備編號自然排序（SW05-2 在 SW05-10 之前）；
// 相同時依連接埠與另一端設備編號；沒有值的排最後；仍相同的維持原順序。未選擇排序時維持原順序。
function riserSortLinks(links,devices,sort){
  const list=[...(links||[])];
  if(!RISER_LINK_SORTS.some(([key])=>key===sort?.key))return list;
  const dir=sort.direction==='desc'?-1:1,code=id=>devices.get(id)?.code||'';
  const keys=l=>sort.key==='cable_no'?[l.cable_no,code(l.from_equipment_id),code(l.to_equipment_id)]
    :sort.key==='from'?[code(l.from_equipment_id),l.from_port,code(l.to_equipment_id)]:[code(l.to_equipment_id),l.to_port,code(l.from_equipment_id)];
  const blank=v=>!String(v??'').trim();
  const compare=(a,b)=>blank(a)||blank(b)?blank(a)-blank(b):dir*naturalCompare(String(a).trim(),String(b).trim());
  return list.map((l,i)=>({l,i,k:keys(l)})).sort((a,b)=>{for(let n=0;n<a.k.length;n++){const r=compare(a.k[n],b.k[n]);if(r)return r;}return a.i-b.i;}).map(x=>x.l);
}
// 同一台設備可能出現在多個施工主項目，依識別碼合併；各欄位取第一個非空白值。
function riserDevices(plans){
  const map=new Map();
  for(const plan of plans||[])for(const p of plan.drawing_points||[]){
    if(!p.id)continue;const current=map.get(p.id)||{id:p.id,code:p.code,plans:[]};
    for(const key of ['name','type','model','building','floor','location','note'])if(!current[key]&&p[key]){current[key]=p[key];if(key==='name'&&p.name_source)current.name_source=p.name_source;}
    current.code=p.code;current.plans.push(plan.content);map.set(p.id,current);
  }
  for(const d of map.values()){d.floorLabel=equipmentFloor(d)||UNKNOWN_FLOOR;d.buildingLabel=String(d.building||'').trim()||UNKNOWN_BUILDING;}
  return map;
}
// 配線節點：類型屬於機房／機櫃／交換器等，或有其他設備連到它（作為線路目的地）。
function riserNodeIds(devices,links){
  const ids=new Set([...devices.values()].filter(d=>isWiringNodeType(d.type)).map(d=>d.id));
  for(const link of links)if(devices.has(link.to_equipment_id))ids.add(link.to_equipment_id);
  return ids;
}
// 依建築物自動配線：配線目的地與所屬系統只存在線路（construction_cable_links），清冊與昇位圖讀寫同一筆線路，不另存一份。
// 終端設備只自動接到「同建築物、角色相符」的節點（攝影機等網路設備→交換器、喇叭→擴大機／廣播主機、讀卡機→門禁控制器或交換器），
// 同樓層優先；只有一台候選時自動帶入，多台時由使用者選擇，不由系統猜。機櫃、機房、錄影主機不作為終端設備的自動目的地。
// 影音設備不接網路交換器（RJ-45 是影像延長用，不是網路）：接收器→分配器、螢幕與投影機→尚未接顯示設備的接收器（同建築物沒有接收器才接分配器）；
// 一台接收器接一台顯示設備，對應關係由使用者選擇。筆電等影像來源在分配器的上游（線路起點為分配器），不自動配線。
const RISER_SYSTEM_NAMES={monitoring:'監視系統',audio:'廣播系統',network:'網路系統',ap:'網路系統',access:'門禁系統',phone:'電話系統',emergency:'緊急求救系統',barrier:'柵欄機系統',av:'影音系統'};
function riserNodeRole(type){
  const t=String(type||''),av=equipmentAvRole(t);
  if(av)return 'av-'+av;
  if(/(擴大機|擴音)/.test(t))return 'amplifier';
  if(/廣播/.test(t))return 'audio';
  if(/門禁控制/.test(t))return 'access';
  if(/(交換器|switch|集線器)/i.test(t))return 'switch';
  return '';
}
// 喇叭先接擴大機，同建築物沒有擴大機才接廣播主機；讀卡機先接門禁控制器，沒有才接交換器。
function riserTerminalRoles(type){
  const av=equipmentAvRole(type);if(av)return av==='receiver'?['av-splitter']:av==='display'?['av-receiver','av-splitter']:[];
  const key=equipmentIconKey(type);return key==='audio'?['amplifier','audio']:key==='access'?['access','switch']:['switch'];
}
const riserBuildingKey=value=>String(value||'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
function riserWiringCandidates(device,devices,nodeIds,links=[]){
  const key=riserBuildingKey(device.building);if(!key)return {reason:'building',candidates:[]};
  const nodes=[...nodeIds].map(id=>devices.get(id)).filter(n=>n&&n.id!==device.id&&riserBuildingKey(n.building)===key);
  // 已接其他顯示設備的接收器不再列為候選。
  const taken=new Set((links||[]).filter(l=>l.from_equipment_id!==device.id&&equipmentAvRole(devices.get(l.from_equipment_id)?.type)==='display').map(l=>l.to_equipment_id));
  for(const role of riserTerminalRoles(device.type)){
    let fit=nodes.filter(n=>riserNodeRole(n.type)===role);if(!fit.length)continue;
    if(role==='av-receiver'){fit=fit.filter(n=>!taken.has(n.id));if(!fit.length)break;}
    const floor=device.floorLabel&&device.floorLabel!==UNKNOWN_FLOOR?fit.filter(n=>n.floorLabel===device.floorLabel):[];
    return {reason:'',ask:role==='av-receiver',candidates:(floor.length?floor:fit).sort((a,b)=>naturalCompare(a.code,b.code))};
  }
  return {reason:'node',candidates:[]};
}
// 所屬系統：先沿用本案同類設備線路最常用的名稱（例如現有的「監視系統」），沒有才依設備類型帶入。
const riserSystemKey=type=>{const key=equipmentIconKey(type);return equipmentAvRole(type)&&key!=='monitoring'?'av':key;};
function riserSuggestSystem(device,links,devices){
  const key=riserSystemKey(device.type);if(!key)return '';
  const counts=new Map();
  for(const l of links||[]){const from=devices.get(l.from_equipment_id);if(l.system&&from&&from.id!==device.id&&riserSystemKey(from.type)===key)counts.set(l.system,(counts.get(l.system)||0)+1);}
  return [...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]||RISER_SYSTEM_NAMES[key]||'';
}
// 尚未配線的設備（非節點、沒有任何線路）分成：可自動建立（一台候選）、需選擇（多台候選，或顯示設備選接收器）、缺建築物、同建築物沒有適合的節點、影像來源（source，需手動）。
// 影像接收器是配線節點，但本身仍要接到分配器：還沒有上聯時列出。
function riserAutoWiringPlan(devices,links){
  const nodeIds=riserNodeIds(devices,links),touched=new Set((links||[]).flatMap(l=>[l.from_equipment_id,l.to_equipment_id])),out={auto:[],choose:[],building:[],node:[],source:[]},av=id=>equipmentAvRole(devices.get(id)?.type);
  for(const d of [...devices.values()].sort((a,b)=>naturalCompare(a.code,b.code))){
    if(av(d.id)==='receiver'?(links||[]).some(l=>l.from_equipment_id===d.id||l.to_equipment_id===d.id&&av(l.from_equipment_id)==='splitter'):nodeIds.has(d.id)||touched.has(d.id))continue;
    const system=riserSuggestSystem(d,links,devices);
    if(av(d.id)==='source'){out.source.push({device:d,candidates:[],system,auto:false});continue;}
    const {reason,candidates,ask}=riserWiringCandidates(d,devices,nodeIds,links),row={device:d,candidates,system,auto:candidates.length===1&&!ask};
    if(reason)out[reason].push(row);else (row.auto?out.auto:out.choose).push(row);
  }
  return out;
}
// 一次建立多條線路時，同一台影像接收器被選了兩次以上：回傳接收器編號（沒有時為空白）。
function riserReceiverTwice(targets,devices){
  const seen=new Set();
  for(const id of targets){const d=devices.get(id);if(equipmentAvRole(d?.type)!=='receiver')continue;if(seen.has(id))return d.code;seen.add(id);}
  return '';
}
// 新線路：線材、規格、連接埠與長度留待昇位圖設定（標示待設定）；子項目與狀態依清冊與設備進度。
function riserNewLink(deviceId,targetId,system,plans,devices){
  const work=riserLinkWork({from_equipment_id:deviceId,construction_item_ids:[],status:'pending'},plans,devices);
  return {from_equipment_id:deviceId,to_equipment_id:targetId,system:String(system||'').trim(),cable_type:'',cable_spec:'',quantity:'1',status:work.status,construction_item_ids:work.items};
}
// 修改既有線路的目的地或系統：其餘欄位（線材、規格、連接埠、長度、備註等）沿用線路原值；經過節點不可與新目的地相同。
// 經過節點與預估長度已不在畫面與 Excel 顯示，既有的值照原樣保留（不清除）。
function riserLinkPayload(link,changes,plans,devices){
  const raw={id:link.id,row_version:link.row_version,from_equipment_id:link.from_equipment_id,to_equipment_id:link.to_equipment_id,from_port:link.from_port||'',to_port:link.to_port||'',
    via_equipment_ids:link.via_equipment_ids||[],cable_type:link.cable_type||'',cable_spec:link.cable_spec||'',cable_no:riserStoredCableNo(link),system:link.system||'',note:link.note||'',
    estimated_length:link.estimated_length??'',actual_length:link.actual_length??'',fiber_cores:link.fiber_cores??'',quantity:String(link.quantity||1),...changes};
  raw.via_equipment_ids=raw.via_equipment_ids.filter(id=>id!==raw.to_equipment_id&&id!==raw.from_equipment_id);
  const work=riserLinkWork({...raw,construction_item_ids:link.stored_item_ids||link.construction_item_ids||[],status:link.stored_status||link.status||'pending'},plans,devices);
  return {...raw,construction_item_ids:work.items,status:work.status};
}
// 設備下拉選單：依建築物分組並標示建築物與樓層（例如 SW05 與 SW06 都在 1F 時可分辨）。
function riserDeviceOptionsHtml(list,value){
  const buildings=new Map();
  for(const d of [...list].sort((a,b)=>naturalCompare(a.code,b.code)))buildings.set(d.buildingLabel,[...(buildings.get(d.buildingLabel)||[]),d]);
  const option=d=>`<option value="${esc(d.id)}" ${d.id===value?'selected':''}>${esc(`${d.code}${equipmentOwnName(d)?' '+equipmentOwnName(d):''}（${d.buildingLabel} ${d.floorLabel}）`)}</option>`;
  const order=[...buildings.keys()].sort((a,b)=>a===UNKNOWN_BUILDING?1:b===UNKNOWN_BUILDING?-1:naturalCompare(a,b));
  return order.length>1?order.map(b=>`<optgroup label="${esc(b)}">${buildings.get(b).map(option).join('')}</optgroup>`).join(''):order.flatMap(b=>buildings.get(b)).map(option).join('');
}
// 群組標籤：CAM10～CAM20 × 11（單台時只顯示編號）。
function riserGroupLabel(codes){
  const sorted=[...codes].sort(naturalCompare);
  return sorted.length===1?sorted[0]:`${sorted[0]}～${sorted.at(-1)} × ${sorted.length}`;
}
// 線路標籤：線材、規格、光纖芯數；多條線路不同時標示「多種」。
function riserCableLabel(list){
  const uniq=key=>[...new Set(list.map(l=>l[key]||''))],type=uniq('cable_type'),spec=uniq('cable_spec'),cores=uniq('fiber_cores');
  return [type.length===1?type[0]||'線材待設定':'多種線材',spec.length===1?spec[0]||'規格待設定':spec.some(Boolean)?'多種規格':'規格待設定',cores.length===1&&cores[0]?`${cores[0]} 芯`:''].filter(Boolean).join(' ');
}
function riserLinkStatus(list){return list.every(l=>l.status==='completed')?'completed':list.some(l=>l.status!=='pending')?'in_progress':'pending';}
// 線路的施工子項目與狀態跟著施工規劃清冊與設備進度，不需另外維護：
// - 子項目：起點設備在清冊適用的子項目（與設備施工進度表相同的規則）；起點設備沒有適用子項目時（例如交換器間的主幹線）才用線路上手動選的子項目。
// - 狀態：依這些子項目的設備進度計算（全部完成＝已完成、部分＝施工中、都沒有＝未施工，不適用不計）；
//   手動子項目沒有任何設備進度、或全部不適用時，沿用線路上手動選的狀態。
function riserLinkWork(link,plans,devices){
  const device=devices.get(link.from_equipment_id),roster=[],states=new Map();
  if(device)for(const plan of plans||[]){
    if(!(plan.drawing_points||[]).some(p=>p.id===device.id))continue;
    const cells=new Map((plan.equipment_state||[]).map(c=>[c.code+'\n'+c.item,c.status]));
    for(const item of plan.items||[]){
      const status=cells.get(device.code+'\n'+item.id)||null;
      if(status)states.set(item.id,status);
      if(status||itemAppliesTo(item,device.code,plan))roster.push(item.id);
    }
  }
  const items=roster.length?roster:[...(link.construction_item_ids||[])],itemsSource=roster.length?'roster':'manual';
  const counted=items.map(id=>states.get(id)||null).filter(status=>status!=='na');
  const recorded=items.some(id=>states.has(id));
  if(!counted.length||(itemsSource==='manual'&&!recorded))return {items,itemsSource,status:link.status||'pending',statusSource:'manual'};
  const status=counted.every(s=>s==='done')?'completed':counted.some(s=>s==='done'||s==='working')?'in_progress':'pending';
  return {items,itemsSource,status,statusSource:'progress'};
}
// 線路編號依施工規劃清冊：起點設備的設備編號（例如 CAM10），清冊修改設備編號後跟著更新，不需另外輸入。
// 同一台設備有多條依清冊編號的線路時，依終點設備編號排序加上 -1、-2（例如交換器有兩條上聯：SW05-1、SW05-2）。
// 儲存的編號空白，或等於起點設備目前或過去的編號（可含 -序號）時依清冊編號（不寫入資料庫）；其他編號（例如 F-01）為使用者自訂，照原值顯示。
// history：設備編號異動紀錄（construction_equipment_history 的 equipment_id、old_code、new_code）。
function riserCodeKeys(history){
  const map=new Map();
  for(const h of history||[])for(const code of [h?.old_code,h?.new_code])if(h?.equipment_id&&code)map.set(h.equipment_id,[...(map.get(h.equipment_id)||[]),String(code).trim().toLowerCase()]);
  return map;
}
function riserIsRosterCableNo(value,device,keys=new Map()){
  const v=String(value??'').trim().toLowerCase();if(!v)return true;if(!device)return false;
  return [String(device.code||'').toLowerCase(),...(keys.get(device.id)||[])].some(code=>code&&(v===code||v.startsWith(code+'-')&&/^\d+$/.test(v.slice(code.length+1))));
}
// 表單或 Excel 填寫的線路編號：空白或起點設備的編號回傳空白（依清冊編號），其餘為自訂編號。
function riserCustomCableNo(value,device,history=[]){const v=String(value??'').trim();return riserIsRosterCableNo(v,device,riserCodeKeys(history))?'':v;}
// 每條線路顯示的編號（Map：線路 → {no, source:'roster'|'custom'|''}）。
function riserCableNumbers(links,devices,history=[]){
  const keys=riserCodeKeys(history),out=new Map(),byDevice=new Map(),to=l=>devices.get(l.to_equipment_id)?.code||'';
  for(const l of links||[]){
    const d=devices.get(l.from_equipment_id);
    if(d&&riserIsRosterCableNo(l.cable_no,d,keys))byDevice.set(d.id,[...(byDevice.get(d.id)||[]),l]);
    else out.set(l,{no:l.cable_no||'',source:l.cable_no?'custom':''});
  }
  for(const [id,list] of byDevice){
    const code=devices.get(id).code;
    list.sort((a,b)=>naturalCompare(to(a),to(b))||String(a.created_at||'').localeCompare(String(b.created_at||''))||String(a.id||'').localeCompare(String(b.id||'')));
    list.forEach((l,i)=>out.set(l,{no:list.length>1?`${code}-${i+1}`:code,source:'roster'}));
  }
  return out;
}
// 送出線路時寫入的編號：依清冊編號的線路存空白，自訂編號存原值（尚未換算的線路沿用 cable_no）。
function riserStoredCableNo(link){return link.cable_no_source==='roster'?'':String((link.cable_no_source?link.stored_cable_no:link.cable_no)||'');}
// 畫面與匯出使用的線路：編號、子項目與狀態換成依清冊與設備進度的結果，保留線路上原本儲存的值供參考。
function riserEffectiveLinks(links,plans,devices,history=[]){
  const numbers=riserCableNumbers(links,devices,history);
  return (links||[]).map(link=>{const work=riserLinkWork(link,plans,devices),no=numbers.get(link);
    return {...link,stored_item_ids:link.construction_item_ids||[],stored_status:link.status,stored_cable_no:link.cable_no??null,cable_no:no.no||null,cable_no_source:no.source,
      construction_item_ids:work.items,status:work.status,items_source:work.itemsSource,status_source:work.statusSource};});
}
// Excel 線路清冊的欄位：匯出與匯入共用，可先匯出目前的線路、修改後再匯入。匯出時可勾選要匯出的欄位（匯入只更新檔案有的欄位）。
// 施工子項目與施工狀態依施工規劃清冊與設備施工進度，只供匯出參考，匯入時不套用。
const RISER_LINK_COLUMNS=[['cable_no','線路編號'],['system','所屬系統'],['from','起點設備'],['from_port','起點連接埠'],['to','終點設備'],['to_port','終點連接埠'],
  ['cable_type','線材類型'],['cable_spec','線材規格'],['fiber_cores','光纖芯數'],['quantity','數量'],['actual_length','實際長度（公尺）'],['items','施工子項目'],['status','施工狀態'],['note','備註']];
const RISER_LINK_ALIASES={cable_no:['線號'],system:['系統'],from:['起點'],from_port:['起點埠'],to:['終點'],to_port:['終點埠'],cable_type:['線材'],cable_spec:['規格'],fiber_cores:['芯數'],status:['狀態']};
const RISER_LINK_IMPORT_LIMIT=1000,RISER_REMOVED_DEVICE='（已移除的設備）',RISER_REMOVED_ITEM='（已移除的子項目）',RISER_LIST_SPLIT=/[、,，;；\n]/;
// 匯出欄位：keys 為勾選的欄位（依 RISER_LINK_COLUMNS 順序）；空白或不認得的鍵忽略，全部沒有時匯出全部欄位。
function riserExportColumns(keys){
  const chosen=new Set(keys||[]),list=RISER_LINK_COLUMNS.filter(([key])=>chosen.has(key));
  return list.length?list:RISER_LINK_COLUMNS;
}
// 匯出的線路清冊列（欄位順序同 columns，預設為全部欄位）：設備以編號、子項目以「主項目／子項目」、空白的線材與規格以「待設定」表示。
function riserLinkSheetRows(links,devices,plans,columns=RISER_LINK_COLUMNS){
  const code=id=>devices.get(id)?.code||RISER_REMOVED_DEVICE,labels=new Map(plans.flatMap(p=>(p.items||[]).map(i=>[i.id,`${p.content}／${i.title}`])));
  const value={cable_no:l=>l.cable_no||'',system:l=>l.system||'',from:l=>code(l.from_equipment_id),from_port:l=>l.from_port||'',to:l=>code(l.to_equipment_id),to_port:l=>l.to_port||'',
    cable_type:l=>l.cable_type||'待設定',cable_spec:l=>l.cable_spec||'待設定',fiber_cores:l=>l.fiber_cores??'',quantity:l=>l.quantity,actual_length:l=>l.actual_length??'',
    items:l=>(l.construction_item_ids||[]).map(id=>labels.get(id)||RISER_REMOVED_ITEM).join('、'),status:l=>CABLE_STATUS[l.status],note:l=>l.note||''};
  return links.map(l=>columns.map(([key])=>value[key](l)));
}
// 長度（公尺）與資料庫相同四捨五入到小數 2 位（以十進位字串計算，避免 12.345 因浮點誤差變成 12.34）；格式不正確回傳 null。
function riserLength(value){
  const match=String(value).match(/^(\d+)(?:\.(\d*))?$/);if(!match)return null;
  const frac=match[2]||'',cents=BigInt(match[1]+(frac+'00').slice(0,2))+(frac[2]>='5'?1n:0n);
  return String(Number(`${cents/100n}.${String(cents%100n).padStart(2,'0')}`));
}
// 欄名比對：忽略全形半形、空白與「（公尺）」單位，例如「實際長度」「實際長度(公尺)」都可辨識。
const riserHeaderKey=value=>String(value??'').normalize('NFKC').replace(/\s+/g,'').replace(/\((?:公尺|m)\)$/i,'').toLowerCase();
function riserLinkHeaderIndex(headers){
  const names=headers.map(riserHeaderKey),index={};
  for(const [key,label] of RISER_LINK_COLUMNS){
    const keys=[label,...(RISER_LINK_ALIASES[key]||[])].map(riserHeaderKey);
    const at=names.findIndex((name,i)=>name&&keys.includes(name)&&!Object.values(index).includes(i));
    if(at>=0)index[key]=at;
  }
  return index;
}
// 匯入預覽（寫入前完整檢查，不呼叫伺服器）：每列對應一條線路。
// - 對應既有線路：有線路編號且系統已有該編號（含依清冊的編號，不分大小寫）時更新該線路；否則依起點與終點對應（有填新的自訂編號時只對應依清冊編號的線路），找不到才新增。
// - 線路編號空白或填起點設備編號時依施工規劃清冊編號（不寫入），其他值為自訂編號。
// - 空白儲存格保留原值（不會清除）；「待設定」清除線材類型或規格（匯出時空白顯示為「待設定」）。檔案沒有的線路不刪除。
// - 施工子項目與狀態依施工規劃清冊與設備施工進度（riserLinkWork），檔案的值不套用（與畫面不同時提示）。
// - 經過節點與預估長度已不在 Excel 欄位，舊檔案的這兩欄列為「未使用的欄位」，線路原值保留。
// - 與目前畫面（含依清冊與進度的編號、子項目、狀態）相同的列標示「不變」，不會送出；匯出後直接匯入不會產生任何變更。
function riserImportLinks(rows,{links=[],devices=new Map(),plans=[],history=[]}={}){
  const headerAt=(rows||[]).slice(0,10).findIndex(row=>{const index=riserLinkHeaderIndex(Array.from(row||[],v=>String(v??'').trim()));return index.from!==undefined&&index.to!==undefined;});
  if(headerAt<0)throw Error('找不到「起點設備」「終點設備」欄（前 10 列內）。可先按「匯出 Excel 線路清冊」取得範本。');
  const headers=Array.from(rows[headerAt]||[],v=>String(v??'').trim()),index=riserLinkHeaderIndex(headers);
  const byCode=new Map();for(const d of devices.values()){const key=String(d.code||'').toLowerCase();byCode.set(key,[...(byCode.get(key)||[]),d]);}
  const codeOf=id=>devices.get(id)?.code||RISER_REMOVED_DEVICE;
  const items=plans.flatMap(p=>(p.items||[]).map(i=>({id:i.id,label:`${p.content}／${i.title}`,title:i.title}))),itemLabel=id=>items.find(i=>i.id===id)?.label||RISER_REMOVED_ITEM;
  // 已移除的子項目不再送出（伺服器只接受此案現有的子項目）。
  const knownItem=id=>items.some(i=>i.id===id);
  // 檔案的子項目與狀態只用於提示是否與畫面不同（忽略空白與分隔符號的差異）。
  const listKey=value=>String(value||'').split(RISER_LIST_SPLIT).map(s=>s.replace(/\s+/g,'')).filter(Boolean).sort().join('\n');
  const byNo=new Map(links.filter(l=>l.cable_no).map(l=>[String(l.cable_no).toLowerCase(),l])),pairs=new Map();
  const isCustom=l=>l.cable_no_source?l.cable_no_source==='custom':Boolean(l.cable_no);
  for(const l of links){const key=l.from_equipment_id+'\n'+l.to_equipment_id;pairs.set(key,[...(pairs.get(key)||[]),l]);}
  const number=v=>v===''||v===null||v===undefined?'':String(Number(v));
  // 比對與預覽用的顯示值：設備以編號、子項目以名稱（不論順序）、狀態以中文表示。
  const view=v=>({cable_no:v.cable_no||'',system:v.system||'',from:codeOf(v.from),from_port:v.from_port||'',to:codeOf(v.to),to_port:v.to_port||'',
    cable_type:v.cable_type||'',cable_spec:v.cable_spec||'',fiber_cores:number(v.fiber_cores),quantity:number(v.quantity||1),actual_length:number(v.actual_length),
    items:[...(v.items||[])].map(itemLabel).sort().join('、'),status:CABLE_STATUS[v.status]||'',note:v.note||''});
  const label=key=>RISER_LINK_COLUMNS.find(([k])=>k===key)[1].replace(/（公尺）$/,'');
  const result=[],targets=new Map(),numbers=new Map();
  for(const [i,raw] of rows.slice(headerAt+1).entries()){
    const row=Array.from(raw||[],v=>String(v??'').trim());
    if(!row.some(Boolean))continue;
    if(result.length>=RISER_LINK_IMPORT_LIMIT)throw Error(`每次最多匯入 ${RISER_LINK_IMPORT_LIMIT} 條線路。`);
    const line=headerAt+i+2,cell=key=>index[key]===undefined?'':row[index[key]]||'',errors=[],notes=[];
    const device=(value,name)=>{
      if(!value){errors.push(`請填寫${name}`);return null;}
      if(value===RISER_REMOVED_DEVICE){errors.push(`${name}已從施工規劃清冊移除，請刪除此列或改填設備編號`);return null;}
      const found=byCode.get(value.toLowerCase())||[];
      if(found.length!==1){errors.push(found.length?`設備編號「${value}」對應多台設備`:`找不到${name}「${value}」（須為施工規劃清冊的設備編號）`);return null;}
      return found[0].id;
    };
    const from=device(cell('from'),'起點設備'),to=device(cell('to'),'終點設備'),no=cell('cable_no');
    if(from&&to&&from===to)errors.push('起點與終點不可為同一台設備');
    let link=no?byNo.get(no.toLowerCase())||null:null;
    if(!link&&from&&to){
      // 新的自訂編號只對應依清冊編號的線路；空白或起點設備編號（改回依清冊）對應相同起點與終點的線路。
      const newCustom=no&&riserCustomCableNo(no,devices.get(from),history);
      const same=(pairs.get(from+'\n'+to)||[]).filter(l=>!newCustom||!isCustom(l));
      if(same.length===1)link=same[0];
      else if(same.length>1)errors.push(no?`有多條相同起點與終點、依施工規劃清冊編號的線路（${same.map(l=>l.cable_no||'未編號').join('、')}），無法判斷要套用新編號到哪一條，請在系統的線路清冊個別修改`:'有多條相同起點與終點的線路，請填寫線路編號以區分');
    }
    const repeated=link&&targets.has(link.id);
    if(repeated)errors.push(`與第 ${targets.get(link.id)} 列對應同一條線路`);else if(link)targets.set(link.id,line);
    // 未填的欄位沿用線路儲存的值（子項目、狀態用儲存值，再依清冊與設備進度重新計算）。
    const next=link?{cable_no:link.cable_no||'',system:link.system||'',from_port:link.from_port||'',to_port:link.to_port||'',via:[...(link.via_equipment_ids||[])],cable_type:link.cable_type||'',cable_spec:link.cable_spec||'',
        fiber_cores:number(link.fiber_cores),quantity:number(link.quantity||1),estimated_length:number(link.estimated_length),actual_length:number(link.actual_length),note:link.note||'',
        items:(link.stored_item_ids||link.construction_item_ids||[]).filter(knownItem),status:link.stored_status||link.status||'pending'}
      :{cable_no:'',system:'',from_port:'',to_port:'',via:[],cable_type:'',cable_spec:'',fiber_cores:'',quantity:'1',estimated_length:'',actual_length:'',note:'',items:[],status:'pending'};
    for(const [key,max] of [['cable_no',80],['system',80],['from_port',80],['to_port',80],['cable_spec',120],['note',1000]]){
      const value=cell(key);if(!value)continue;
      if(value.length>max||(key!=='note'&&/[\u0000-\u001f\u007f]/.test(value))){errors.push(`${label(key)}超過 ${max} 字或含控制字元`);continue;}
      next[key]=key==='cable_spec'&&value==='待設定'?'':value;
    }
    const type=cell('cable_type');
    if(type){if(type==='待設定')next.cable_type='';else if(CABLE_TYPES.includes(type)||type===next.cable_type)next.cable_type=type;else errors.push(`線材類型「${type}」須為：${CABLE_TYPES.join('、')}`);}
    for(const [key,min,max] of [['fiber_cores',1,1000],['quantity',1,1000]]){
      const value=cell(key);if(!value)continue;
      if(!/^\d+$/.test(value)||Number(value)<min||Number(value)>max)errors.push(`${label(key)}須為 ${min} 至 ${max} 的整數`);else next[key]=String(Number(value));
    }
    const lengthText=cell('actual_length'),length=lengthText&&riserLength(lengthText);
    if(lengthText){if(length===null||Number(length)>100000)errors.push(`${label('actual_length')}須為 0 至 100000 公尺`);else next.actual_length=length;}
    // 經過節點不在檔案欄位：保留原值，起點或終點改成經過節點時移除。
    next.via=next.via.filter(id=>id!==from&&id!==to);
    // 子項目與狀態依施工規劃清冊與設備施工進度（起點設備沒有清冊指派時沿用線路原值），檔案的值不套用。
    const work=riserLinkWork({from_equipment_id:from,construction_item_ids:next.items,status:next.status},plans,devices);
    const itemsText=cell('items'),statusText=cell('status');
    if(itemsText&&listKey(itemsText)!==listKey(work.items.map(itemLabel).join('、')))notes.push('施工子項目依施工規劃清冊，檔案的值不套用');
    if(statusText&&statusText!==CABLE_STATUS[work.status]&&statusText!==work.status)notes.push('施工狀態依設備施工進度，檔案的值不套用');
    // 線路編號：空白或起點設備的編號依施工規劃清冊（存空白，顯示依清冊的編號），其他值為自訂編號。
    const fromDevice=devices.get(from),customNo=riserCustomCableNo(next.cable_no,fromDevice,history);
    const shownNo=customNo||(link&&link.cable_no_source==='roster'&&link.from_equipment_id===from?link.cable_no:fromDevice?.code||'');
    if(no&&!customNo&&no.toLowerCase()!==String(shownNo).toLowerCase())notes.push(`線路編號依施工規劃清冊（${shownNo}），檔案的值不套用`);
    if(customNo&&!repeated){const key=customNo.toLowerCase();if(numbers.has(key))errors.push(`線路編號與第 ${numbers.get(key)} 列重複`);else numbers.set(key,line);}
    const payload={...(link?{id:link.id,row_version:link.row_version}:{}),from_equipment_id:from,to_equipment_id:to,cable_no:customNo,system:next.system,from_port:next.from_port,to_port:next.to_port,
      via_equipment_ids:next.via,cable_type:next.cable_type,cable_spec:next.cable_spec,fiber_cores:next.fiber_cores,quantity:next.quantity,estimated_length:next.estimated_length,actual_length:next.actual_length,
      note:next.note,construction_item_ids:work.items,status:work.status};
    const after=view({...payload,cable_no:shownNo,from,to,via:payload.via_equipment_ids,items:work.items});
    const before=link?view({...link,from:link.from_equipment_id,to:link.to_equipment_id,via:link.via_equipment_ids,items:link.construction_item_ids}):null;
    const changes=before?RISER_LINK_COLUMNS.filter(([key])=>before[key]!==after[key]).map(([key])=>`${label(key)}：${before[key]||'（空白）'} → ${after[key]||'（空白）'}`):[];
    result.push({line,link,payload,errors,notes,changes,cableNo:shownNo,fromCode:cell('from'),toCode:cell('to'),action:errors.length?'錯誤':!link?'新增':changes.length?'更新':'不變'});
  }
  if(!result.length)throw Error('檔案沒有線路資料。');
  result.columns=Object.entries(index).map(([key,at])=>({label:RISER_LINK_COLUMNS.find(([k])=>k===key)[1],header:headers[at]}));
  result.ignored=headers.filter((h,i)=>h&&!Object.values(index).includes(i));
  result.headerRow=headerAt+1;
  return result;
}
// 依建築物、類型、樓層與編號區間挑選設備（批次設定配線與規格共用）。
function riserPickDevices(list,{building='',type='',floor='',from='',to=''}={}){
  let out=list.filter(d=>(!building||d.buildingLabel===building)&&(!type||(d.type||'未填類型')===type)&&(!floor||d.floorLabel===floor));
  if(from||to){const range=new Set(equipmentCodeRange(out.map(d=>d.code),from||to,to||from));out=out.filter(d=>range.has(d.code));}
  return out.sort((a,b)=>naturalCompare(a.code,b.code));
}
// 批次設定配線目的地的起點設備：「全部類型」只挑終端設備（攝影機等）；選擇交換器等配線節點的類型時，也可一次設定這些節點的上聯
// （例如各樓層交換器接到核心交換器）。目的地在該節點下游的會形成迴圈，略過並列出（loops）。
function riserBatchSources(devices,links,{building='',type='',floor='',from='',to='',target='',skipLinked=true}={}){
  const nodes=riserNodeIds(devices,links),linked=new Set((links||[]).map(l=>l.from_equipment_id));
  const pool=[...devices.values()].filter(d=>(!nodes.has(d.id)||Boolean(type)&&(d.type||'未填類型')===type)&&(!skipLinked||!linked.has(d.id)));
  const list=[],loops=[];
  for(const d of riserPickDevices(pool,{building,type,floor,from,to}).filter(d=>d.id!==target)){
    const down=nodes.has(d.id)?riserRelated(links||[],d.id).down:null;
    (down&&down.has(target)?loops:list).push(d);
  }
  return {list,loops};
}
// 手動版面：各元件（設備節點、群組）的位移與大小，於線路計算前套用，線路隨之重畫。昇位圖與系統拓樸各自保存（拓樸以 topo: 為前綴）。
// 大小（w、h）由「調整版面」拖曳方框右下角設定：文字依新寬度重新換行，高度不小於文字所需（文字不會超出方框）。
// 線路的手動走線另存於「edge:線路識別碼」（見 riserApplyEdgeOverrides），不是方框。
function riserApplyOverrides(boxes,overrides,prefix='',m=RISER_GEOMETRY){
  for(const box of boxes.values()){
    box.auto=[box.x,box.y];const o=overrides?.[prefix+box.id];if(!o)continue;
    if(Number(o.w)>0||Number(o.h)>0){riserBoxContent(box,{w:Number(o.w)||box.w,h:Number(o.h)||0},m);box.resized=true;}
    box.x=Math.max(0,box.x+Number(o.dx||0));box.y=Math.max(m.topLimit,box.y+Number(o.dy||0));box.moved=true;
  }
}
// 手動走線：線路接在方框的哪一邊（RISER_SIDES）與各轉折段的位移。dir 為由方框往外的方向；一條線路最多 RISER_SHIFTS 個轉折段。
const RISER_SIDES=['top','right','bottom','left'],RISER_SIDE_LABELS={top:'上',right:'右',bottom:'下',left:'左'},RISER_DIR={top:[0,-1],right:[1,0],bottom:[0,1],left:[-1,0]},RISER_SHIFTS=20;
// 折線整理：移除重複的點與同一直線上的中間點（座標差 0.05 以內視為相同，不改變座標）。
const riserSame=(a,b)=>Math.abs(a-b)<0.05;
function riserCleanPoints(points){
  const out=[];
  for(const q of points){
    const p=[q[0],q[1]],last=out.at(-1);if(last&&riserSame(last[0],p[0])&&riserSame(last[1],p[1]))continue;
    const prev=out.at(-2);if(prev&&last&&(riserSame(prev[0],last[0])&&riserSame(last[0],p[0])||riserSame(prev[1],last[1])&&riserSame(last[1],p[1])))out.pop();
    out.push(p);
  }
  return out;
}
// 正交走線：由 S（接在 sideS 邊）到 E（接在 sideE 邊），需要繞行時先由方框邊往外 16 再轉折。
// 兩端都在左右邊：面對面時在中間轉折，同方向時在較外側轉折，背對時繞到兩方框中間的高度；上下邊同理。
// 一端左右、一端上下：位置順向時為 L 形，否則兩端各往外 16 再接起來。
function riserRoute(S,sideS,E,sideE){
  const [ax,ay]=RISER_DIR[sideS],[bx,by]=RISER_DIR[sideE],stub=16,S1=[S[0]+ax*stub,S[1]+ay*stub],E1=[E[0]+bx*stub,E[1]+by*stub];
  let points;
  if(ax&&bx){
    if(ax===-bx&&(E[0]-S[0])*ax>2*stub){const X=(S[0]+E[0])/2;points=[S,[X,S[1]],[X,E[1]],E];}
    else if(ax===bx){const X=ax<0?Math.min(S1[0],E1[0]):Math.max(S1[0],E1[0]);points=[S,[X,S[1]],[X,E[1]],E];}
    else{const Y=(S[1]+E[1])/2;points=[S,S1,[S1[0],Y],[E1[0],Y],E1,E];}
  }else if(ay&&by){
    if(ay===-by&&(E[1]-S[1])*ay>2*stub){const Y=(S[1]+E[1])/2;points=[S,[S[0],Y],[E[0],Y],E];}
    else if(ay===by){const Y=ay<0?Math.min(S1[1],E1[1]):Math.max(S1[1],E1[1]);points=[S,[S[0],Y],[E[0],Y],E];}
    else{const X=(S[0]+E[0])/2;points=[S,S1,[X,S1[1]],[X,E1[1]],E1,E];}
  }else if(ax){
    points=(E[0]-S[0])*ax>=stub&&(S[1]-E[1])*by>=stub?[S,[E[0],S[1]],E]:[S,S1,[S1[0],E1[1]],E1,E];
  }else{
    points=(E[1]-S[1])*ay>=stub&&(S[0]-E[0])*bx>=stub?[S,[S[0],E[1]],E]:[S,S1,[E1[0],S1[1]],E1,E];
  }
  return riserCleanPoints(points);
}
// 折線的轉折段（不含兩端接在方框上的線段）：index 為第幾段，axis 為 x（垂直段，左右移動）或 y（水平段，上下移動）。
function riserSegments(points){
  const list=[];for(let k=1;k<points.length-2;k++){const a=points[k],b=points[k+1];list.push({index:k-1,axis:riserSame(a[0],b[0])?'x':'y',a,b});}return list;
}
// 連接埠／標籤位置：接點外側（上方的寫在上面、下方的寫在下面、左側的往左寫）。
function riserPortAt([x,y],side,m=RISER_GEOMETRY){return side==='top'?{x:x+4,y:y-6}:side==='bottom'?{x:x+4,y:y+m.under}:side==='left'?{x:x-4,y:y-4,anchor:'end'}:{x:x+4,y:y-4};}
// 套用線路的手動走線（overrides 的「edge:線路識別碼」）：from／to 為接在起點／終點方框的哪一邊，s 為各轉折段依序的位移
// （垂直段左右、水平段上下；與目前走線的轉折段數不同時不套用，例如方框移動後走線形狀改變）。
// 各線路的 route 為自動走線的資料：起訖方框、自動的接點邊（sides）與接點（start／end）。
// 接點邊與自動相同時以自動走線為基礎（例如跨建築物經上方通道）；指定其他邊時，同一方框同一邊的接點依另一端的位置平均分配，改以 riserRoute 走線。
// 每條線路另回傳轉折段數（segs）、各轉折段目前的位置（segAt）與可拖曳的轉折段（handles）。
function riserApplyEdgeOverrides(edges,boxes,overrides,prefix='',m=RISER_GEOMETRY){
  const ends=[],center=b=>[b.x+b.w/2,b.y+b.h/2];
  for(const e of edges){
    const r=e.route;if(!r)continue;const o=overrides?.[prefix+'edge:'+e.id];
    e.sides=[RISER_DIR[o?.from]?o.from:r.sides[0],RISER_DIR[o?.to]?o.to:r.sides[1]];e.start=r.start;e.end=r.end;
    if(e.sides[0]!==r.sides[0])ends.push({e,end:'start',box:boxes.get(r.from),side:e.sides[0],other:boxes.get(r.to)});
    if(e.sides[1]!==r.sides[1])ends.push({e,end:'end',box:boxes.get(r.to),side:e.sides[1],other:boxes.get(r.from)});
  }
  riserSpreadAttach(ends.filter(p=>p.box&&p.other),p=>p.box.id+'\u0000'+p.side,p=>center(p.other)[p.side==='top'||p.side==='bottom'?0:1],(p,t)=>{
    const b=p.box;p.e[p.end]=(p.side==='top'?[b.x+b.w*t,b.y]:p.side==='bottom'?[b.x+b.w*t,b.y+b.h]:p.side==='left'?[b.x,b.y+b.h*t]:[b.x+b.w,b.y+b.h*t]).map(v=>Math.round(v));});
  for(const e of edges){
    const r=e.route;if(!r)continue;const o=overrides?.[prefix+'edge:'+e.id];
    const base=e.sides[0]===r.sides[0]&&e.sides[1]===r.sides[1]?riserCleanPoints(e.points):riserRoute(e.start,e.sides[0],e.end,e.sides[1]);
    const segs=riserSegments(base),shift=Array.isArray(o?.s)&&o.s.length===segs.length?o.s.map(v=>Number(v)||0):null,points=base.map(p=>[...p]);
    if(shift)for(const g of segs){const d=shift[g.index],k=g.index+1,axis=g.axis==='x'?0:1;if(d){points[k][axis]+=d;points[k+1][axis]+=d;}}
    e.segs=segs.length;e.segAt=segs.map(g=>({axis:g.axis,at:points[g.index+1][g.axis==='x'?0:1]}));e.handles=riserSegments(points).filter(g=>!riserSame(g.a[0],g.b[0])||!riserSame(g.a[1],g.b[1]));
    if(!o)continue;
    e.manual=true;e.points=riserCleanPoints(points);
    // 系統拓樸的連接埠與標籤跟著接點；昇位圖的標籤位置在方框旁，不變。
    if(e.portTexts){e.ports=[{...riserPortAt(e.end,e.sides[1],m),text:e.portTexts.to},{...riserPortAt(e.start,e.sides[0],m),text:e.portTexts.from}].filter(p=>p.text);
      const at=riserPortAt(e.start,e.sides[0],m),below=e.sides[0]==='bottom',rows=(e.labelLines?.length||1)-1;e.labelAt=[at.x+2,below?at.y+(e.portTexts.from?m.line:0):at.y-((e.portTexts.from?1:0)+rows)*m.line];}
  }
}
// 展開設備清單的群組會往下長高；手動調整過的版面中，原本緊貼在下方的方框會被蓋住。
// 套用手動位移後檢查：與展開的群組水平重疊、位置較低且距離不足的方框往下移，被移動的方框再連帶推移它下方的方框（只影響畫面，不改存檔的版面）。
// 圖面尺寸：昇位圖與系統拓樸的所有文字（標題、棟別、樓層、設備、線路標籤、連接埠、圖例）都是同一個字級 RISER_FONT，只以粗體與顏色區分；
// 方框、行距、樓層帶、線路標籤的空間都由字級與行高推算。圖面放進檢視區時會整張縮小，圖面越寬越高文字就越小，因此留白只留到文字與線路不重疊。
// font：各種文字列的 [字級, 粗體]；nodeW／groupW 為方框最寬、nodeH 為最小高度、min 為最窄；text 為方框內文字的位置與行距；
// col：每棟建築物的欄寬；groupX：終端設備群組在欄內的位置；labelW：線路標籤一行最寬；
// room：方框上下的最小間隔（放得下一行線路標籤）；pitch：節點佔的高度（labels 為方框下方的線路標籤行數）；lead：群組上方每行線路標籤的高度、after：群組佔的高度；
// pad／padEnd：樓層帶的上下留白；
// top：第一條樓層帶的位置（crossing 為跨建築物線路數、lines 為標題下方說明的行數）；channel：上方通道與第一條樓層帶的距離；foot：圖例一列的高度。
// 系統拓樸：slot 為格位寬、left 為層級文字的寬度、gapEnd 為最後一層下方的高度。
const RISER_FONT=26,RISER_LINE=30;
const RISER_GEOMETRY={version:2,line:RISER_LINE,under:RISER_FONT,measure:riserTextWidth,font:{title:[RISER_FONT,true],sub:[RISER_FONT,false],row:[RISER_FONT,false]},
  nodeW:256,nodeH:69,groupW:276,min:{node:150,group:170,unlinked:180},minW:150,icon:36,hint:['收合','展開'],
  text:{x:54,rowX:16,right:12,title:29,titleStep:RISER_LINE,sub:RISER_LINE,subStep:RISER_LINE,rows:4,row:34,rowStep:RISER_LINE,end:10,openEnd:12},
  col:696,groupX:376,labelW:{node:292,group:300,topology:290},room:RISER_LINE+6,pitch:(h,labels=1)=>h+Math.max(1,labels)*RISER_LINE+8,lead:RISER_LINE,after:h=>h+8,
  pad:RISER_LINE+8,padEnd:6,bandMin:42,topLimit:80+RISER_LINE,top:(crossing,lines)=>124+(lines-1)*RISER_LINE+Math.max(0,crossing-1)*6,channel:40,foot:62,title:{up:RISER_FONT+2,down:8},
  slot:300,left:136,gapEnd:72};
// 全部都是配線節點（沒有終端設備）的案場：沒有群組欄、方框上方也沒有標籤，欄寬與樓層留白較小，圖面較小、顯示時文字較大。
const RISER_GEOMETRY_NODES={...RISER_GEOMETRY,col:386,labelW:{...RISER_GEOMETRY.labelW,node:326},pad:28};
const riserGeometry=devices=>devices.size&&[...devices.values()].every(d=>isWiringNodeType(d.type))?RISER_GEOMETRY_NODES:RISER_GEOMETRY;
// 2026-12-26 以前的尺寸（字級 10～22 不一）：只用來換算當時儲存的手動版面（見 riserLoadOverrides），圖面一律以上面的尺寸繪製。
const RISER_GEOMETRY_OLD={version:1,line:12,under:14,measure:(text,size,bold=false)=>{let w=0;for(const ch of String(text))w+=(ch.codePointAt(0)>0x2e7f?size:size*0.62)*(bold?1.1:1);return Math.ceil(w);},font:{title:[13,true],sub:[11,false],row:[12,false]},
  nodeW:180,nodeH:50,groupW:230,min:{node:120,group:140,unlinked:150},minW:100,icon:30,hint:['點選收合','點選展開'],
  text:{x:46,rowX:52,right:12,title:21,titleStep:16,sub:18,subStep:14,rows:3,row:22,rowStep:16,end:11,openEnd:12},
  col:600,groupX:330,labelW:{node:Infinity,group:Infinity,topology:Infinity},room:14,pitch:h=>Math.ceil((h+14)/64)*64,lead:0,after:h=>Math.ceil((h+14)/64)*64,
  pad:24,padEnd:24,bandMin:40,topLimit:60,top:crossing=>Math.max(96,86+Math.max(0,crossing-1)*6),channel:24,foot:120,title:{up:14,down:6},
  slot:250,left:120,gapEnd:96};
// 標題下方的說明約需的寬度：自動排列比這個窄時分成兩行，圖面不會為了說明文字而加寬。
const RISER_SUMMARY_W=1560;
// 方框文字換行：放不下時換行（中日韓字元可在任一字後斷行，英數編號在空白或標點後斷行，沒有斷點時才從字中斷開），
// 最多 limit 行，超過時最後一行以「…」結尾。寬度以 riserTextWidth 估計。
function riserWrapText(text,size,max,{bold=false,limit=6,measure=riserTextWidth}={}){
  const breakAfter=ch=>ch===' '||ch.codePointAt(0)>0x2e7f||'、，,／/）)]】-_：:'.includes(ch);
  const lastBreak=s=>{let i=0,at=0;for(const ch of s){i+=ch.length;if(breakAfter(ch))at=i;}return at;};
  const lines=[];let line='';
  for(const ch of String(text??'').replace(/\s+/g,' ').trim()){
    while(line&&measure(line+ch,size,bold)>max){
      const at=lastBreak(line),cut=at>0&&at<line.length?at:line.length;
      lines.push(line.slice(0,cut).trimEnd());line=line.slice(cut).trimStart();
    }
    if(line||ch!==' '||measure!==riserTextWidth)line+=ch;
  }
  if(line||!lines.length)lines.push(line);
  if(lines.length>limit){
    let last=lines.slice(limit-1).join(' ');
    while(last&&measure(last+'…',size,bold)>max)last=[...last].slice(0,-1).join('');
    lines.length=limit-1;lines.push(last+'…');
  }
  return lines;
}
// 線路標籤：放不下時「→交換器」自成一行，其餘在空白處換行（芯數不拆開），不從詞中間斷開。
function riserLabelLines(label,room,m=RISER_GEOMETRY){
  const [size]=m.font.sub,fits=text=>m.measure(text,size)<=room;if(fits(label))return [label];
  const words=label.split(/ (?!芯)/),lines=words[0].startsWith('→')?[words.shift(),'']:[''];
  for(const word of words){const next=lines.at(-1)?lines.at(-1)+' '+word:word;if(!lines.at(-1)||fits(next))lines[lines.length-1]=next;else lines.push(word);}
  return lines.filter(Boolean).flatMap(line=>riserWrapText(line,size,room,{limit:3,measure:m.measure}));
}
// 方框內容與大小：文字放不下時換行、方框加高；寬度依最長的一行縮到剛好容納（最窄 min），最寬為 nodeW／groupW。
// lines 為相對方框左上角的文字列：title 粗體標題、sub 說明、row 展開的設備（device 為設備識別碼）；位置與行距見 RISER_GEOMETRY.text。
// size：使用者拖曳設定的大小（w 寬、h 高）；寬度固定為 w（RISER_SIZE 範圍內）並依此換行，高度取 h 與文字所需的較大者。
const RISER_SIZE={minW:RISER_GEOMETRY.minW,maxW:1200,maxH:2000};
function riserBoxContent(box,size={},m=RISER_GEOMETRY){
  const lines=[],put=(role,list,x,y,step,extra={})=>{list.forEach((text,i)=>lines.push({role,text,x,y:y+i*step,first:i===0,...extra}));return y+(list.length-1)*step;};
  const {font,text:T,measure}=m,right=T.right,fixedW=Number(size.w)>0?Math.max(m.minW,Math.min(RISER_SIZE.maxW,Math.round(size.w))):0;let minW,maxW;
  const fit=(min,max)=>{minW=fixedW||min;maxW=fixedW||max;};
  if(box.kind==='node'){
    fit(m.min.node,m.nodeW);const d=box.device||{},room=maxW-T.x-right;
    const t=put('title',riserWrapText(d.code,font.title[0],room,{bold:true,measure}),T.x,T.title,T.titleStep);
    put('sub',riserWrapText((d.name_source==='auto'?'':d.name)||d.type||'',font.sub[0],room,{measure}),T.x,t+T.sub,T.subStep);
  }else if(box.kind==='group'){
    fit(m.min.group,m.groupW);const g=box.group,room=maxW-T.x-right;
    const t=put('title',riserWrapText(riserGroupLabel(g.devices.map(x=>x.code)),font.title[0],room,{bold:true,measure}),T.x,T.title,T.titleStep);
    let y=put('sub',riserWrapText(`${g.type||'終端設備'}｜${m.hint[box.open?0:1]}`,font.sub[0],room,{measure}),T.x,t+T.sub,T.subStep)+T.rows;
    if(box.open)for(const x of [...g.devices].sort((p,q)=>naturalCompare(p.code,q.code)))
      y=put('row',riserWrapText(`${x.code} ${equipmentOwnName(x)||(x.name_source==='auto'?'':x.location)||''}`,font.row[0],maxW-T.rowX-right,{measure}),T.rowX,y+T.row,T.rowStep,{device:x.id});
  }else{
    fit(m.min.unlinked,m.groupW);const room=maxW-12-right;
    const t=put('title',riserWrapText(`${box.label||'尚未指定配線目的地'} × ${box.devices.length}`,font.title[0],room,{bold:true,measure}),12,T.title,T.titleStep);
    put('sub',riserWrapText(riserGroupLabel(box.devices.map(d=>d.code)).split(' × ')[0],font.sub[0],room,{measure}),12,t+T.sub,T.subStep);
  }
  const widest=Math.max(0,...lines.map(l=>l.x+measure(l.text,...font[l.role])+right));
  const wanted=Number(size.h)>0?Math.min(RISER_SIZE.maxH,Math.round(size.h)):0;
  box.w=Math.max(minW,Math.min(maxW,widest));box.h=Math.max(m.nodeH,Math.max(...lines.map(l=>l.y))+(box.open?T.openEnd:T.end),wanted);box.lines=lines;
  return box;
}
// 方框文字列輸出為一個 text（換行的各行為 tspan）；before／after 為 x、y 前後的屬性。
function riserTextLines(box,list,before='',after=''){
  if(!list.length)return '';
  return `<text${before} x="${box.x+list[0].x}" y="${box.y+list[0].y}"${after}>${list.map((l,i)=>i?`<tspan x="${box.x+l.x}" y="${box.y+l.y}">${esc(l.text)}</tspan>`:esc(l.text)).join('')}</text>`;
}
// 接點分散：同一個方框（keyOf）的多條線路依另一端的位置（orderOf）排序，沿方框邊等距分配接點（set 收到 0～1 之間的比例）。
function riserSpreadAttach(list,keyOf,orderOf,set){
  const by=new Map();for(const e of list){const k=keyOf(e);by.set(k,[...(by.get(k)||[]),e]);}
  for(const group of by.values()){group.sort((p,q)=>orderOf(p)-orderOf(q));group.forEach((e,i)=>set(e,(i+1)/(group.length+1)));}
}
// 填滿檢視區（手機預設檢視）：縮放到圖面蓋滿檢視區（最多實際尺寸；圖面比檢視區小時維持整張圖），超出的方向由左上角開始，未滿的方向置中。
function riserCoverView(box,width,height,fit){
  const scale=Math.min(Math.max(box.width/width,box.height/height),Math.max(fit,1));
  return {scale,x:Math.max(0,(box.width-width*scale)/2),y:Math.max(0,(box.height-height*scale)/2)};
}
function riserMakeRoom(boxes,m=RISER_GEOMETRY){
  // 文字換行而加高、使用者調整過大小的方框也一樣（手動版面中原本緊貼在下方的方框）。
  const gap=m.room,all=[...boxes.values()],active=new Set(all.filter(b=>b.open||b.resized||b.h>m.nodeH)),order=new Map(all.map((b,i)=>[b,i]));
  // 較低的方框往下移；位置完全相同時依排列順序，避免兩個方框互相不推。
  const below=(a,b)=>b.y>a.y||(b.y===a.y&&(b.x>a.x||(b.x===a.x&&order.get(b)>order.get(a))));
  for(let pass=0;active.size&&pass<=all.length;pass++){
    let moved=false;
    for(const a of all)for(const b of all){
      if(a===b||!below(a,b)||!(active.has(a)||active.has(b))||b.x>=a.x+a.w||b.x+b.w<=a.x)continue;
      const need=a.y+a.h+gap-b.y;if(need<=0)continue;
      b.y+=need;active.add(b);moved=true;
    }
    if(!moved)break;
  }
}
// 樓層帶（系統拓樸為層級帶）依方框的實際位置計算：手動移動、調整大小或展開群組後，樓層文字、分隔線與底色對應方框目前所在的高度；沒有調整時與自動排列相同。
// 樓層由上而下依方框的平均高度排列（整層互換位置時文字跟著換）；兩層之間的分隔線放在「放錯邊的方框最少」的位置，貼近下方樓層最高的方框（留 pad），兩層太近時取中間。
// 只有少數方框被放到其他樓層的高度時，樓層帶仍依其餘方框，該方框標記 offBand（昇位圖在旁邊標示實際樓層）。bottomOf 為方框所需的下緣，回傳最後一條樓層帶的下緣。
// rowsOf 為方框上方的線路標籤行數：pad 已含一行，超過一行時樓層帶再往上留，標籤不壓到分隔線與棟別標題。
function riserFitBands(boxes,bands,bottomOf,m=RISER_GEOMETRY,rowsOf=()=>1){
  const all=[...boxes.values()];if(!bands.length||!all.length)return 0;
  const mid=b=>b.y+b.h/2,topOf=b=>b.y-(m.version>1?Math.max(0,rowsOf(b)-1)*m.line:0),members=new Map(bands.map(band=>[band,all.filter(b=>b.band===band.floor)])),height=band=>{const own=members.get(band);return own.length?own.reduce((n,b)=>n+mid(b),0)/own.length:band.y;};
  const order=new Map(bands.map((band,i)=>[band,{i,at:height(band)}]));bands.sort((a,b)=>order.get(a).at-order.get(b).at||order.get(a).i-order.get(b).i);
  const cuts=[];
  for(let k=1;k<bands.length;k++){
    const upper=new Set(bands.slice(0,k).flatMap(band=>members.get(band))),sorted=[...all].sort((a,b)=>mid(a)-mid(b));
    // 由上往下逐一嘗試分隔位置：wrong 為放錯邊的方框數，相同時取上下間隔較大的位置。
    let wrong=upper.size,best=null;
    for(let i=0;i<sorted.length;i++){
      wrong+=upper.has(sorted[i])?-1:1;if(i+1<sorted.length&&mid(sorted[i])===mid(sorted[i+1]))continue;
      const above=sorted.slice(0,i+1).filter(b=>upper.has(b)),below=sorted.slice(i+1).filter(b=>!upper.has(b));if(!above.length||!below.length)continue;
      const lo=Math.max(...above.map(b=>b.y+b.h)),hi=Math.min(...below.map(topOf)),gap=hi-lo;
      if(!best||wrong<best.wrong||wrong===best.wrong&&gap>best.gap)best={wrong,gap,y:Math.max(mid(sorted[i]),Math.min(mid(sorted[i+1]),Math.max(hi-m.pad,(lo+hi)/2)))};
    }
    cuts.push(Math.round(best?best.y:Math.min(...members.get(bands[k]).map(topOf),Infinity)-m.pad));
  }
  let top=Math.min(...all.map(topOf))-m.pad;if(cuts.length&&cuts[0]-top<m.bandMin)top=cuts[0]-m.bandMin;
  top=Math.max(m.topLimit,top);
  // 每條樓層帶至少容納樓層文字。
  const edges=[top];for(const y of cuts)edges.push(Math.max(y,edges.at(-1)+m.bandMin));
  edges.push(Math.ceil(Math.max(edges.at(-1)+m.bandMin,...all.map(bottomOf))));
  bands.forEach((band,i)=>{band.y=edges[i];band.h=edges[i+1]-edges[i];for(const b of members.get(band))b.offBand=mid(b)<band.y||mid(b)>band.y+band.h;});
  return edges.at(-1);
}
// 棟別標題：跟著該棟最左邊的方框左右移動、跟著第一條樓層帶上下移動；與其他棟的標題或方框重疊時往右讓開。
function riserBuildingTitles(buildings,boxes,xOf,y,m=RISER_GEOMETRY){
  const all=[...boxes.values()],placed=[],titles=buildings.map((text,i)=>{
    const own=all.filter(b=>b.building===text),left=pick=>Math.min(...own.map(pick));
    // at 為對應方框的位置；只有終端設備的建築物，標題在方框左邊，方框移到左緣時標題不超出圖面。
    const at=xOf(i)+(own.length?left(b=>b.x)-left(b=>b.auto?.[0]??b.x):0);return {text,at,x:Math.max(0,at),y,w:m.measure(text,...m.font.title)};});
  for(const t of [...titles].sort((a,b)=>a.x-b.x)){
    for(let again=true;again;){again=false;
      for(const b of all)if(b.y<y+m.title.down&&b.y+b.h>y-m.title.up&&t.x<b.x+b.w&&t.x+t.w>b.x){t.x=b.x+b.w+8;again=true;}
      for(const p of placed)if(t.x<p.x+p.w+16&&t.x+t.w+16>p.x){t.x=p.x+p.w+16;again=true;}}
    placed.push(t);
  }
  return titles;
}
// 手動走線拉到最後一條樓層帶下方時，樓層帶往下延伸到線路以下，線路不壓在底線與圖例上。回傳最後一條樓層帶的下緣。
// 舊尺寸不延伸，換算時才與當時的圖面相同。
function riserCoverEdges(bands,edges,bottom,m){
  const last=bands.at(-1);if(m.version===1||!last)return bottom;
  const low=Math.max(...edges.flatMap(e=>e.points.map(p=>p[1])),-Infinity)+16;if(low>last.y+last.h)last.h=Math.ceil(low-last.y);
  return Math.max(bottom,last.y+last.h);
}
// 圖面大小涵蓋所有方框與線路（手動走線可拉到方框外）。
function riserBounds(boxes,width,height,edges=[],m=RISER_GEOMETRY){let w=width,h=height;for(const b of boxes.values()){w=Math.max(w,b.x+b.w+60);h=Math.max(h,b.y+b.h+m.foot);}
  for(const e of edges)for(const [x,y] of e.points){w=Math.max(w,x+60);h=Math.max(h,y+m.foot);}
  if(m.version>1)for(const e of edges)for(const text of e.labelLines||[])w=Math.max(w,e.labelAt[0]+m.measure(text,...m.font.sub)+16);return [Math.ceil(w),Math.ceil(h)];}
function riserSnap(value){return Math.round(value/RISER_SNAP)*RISER_SNAP;}
// 拖曳方框後的位移：以畫面上的位置（box.x、box.y，含被展開的群組往下推的距離）加上對齊格線的移動量，換算成相對自動排列位置（box.auto）的 dx、dy，
// 放開後方框就在看到的位置；左緣與標題列（topLimit）為界。保留已調整的大小；沒有移動時回傳 null。
function riserMoveOverride(box,current,mx,my){
  const x=Math.max(0,box.x+riserSnap(mx)),y=Math.max(RISER_GEOMETRY.topLimit,box.y+riserSnap(my));if(x===box.x&&y===box.y)return null;
  const [ax,ay]=box.auto||[box.x,box.y];return {...current,dx:x-ax,dy:y-ay};
}
// 建築物由左到右的順序：使用者調整過時記在版面的「building:建築物名稱」（dx 為第幾個，由 1 起）；
// 沒有記錄的（沒有調整過，或調整後才新增的建築物）排在後面並依名稱排列，未指定建築物在最後。
const RISER_BUILDING='building:';
function riserSortBuildings(names,overrides){
  const at=name=>Number(overrides?.[RISER_BUILDING+name]?.dx)||0;
  return [...names].sort((a,b)=>at(a)&&at(b)?at(a)-at(b):at(a)?-1:at(b)?1:(a===UNKNOWN_BUILDING)-(b===UNKNOWN_BUILDING)||naturalCompare(a,b));
}
const riserBuildingKeys=overrides=>Object.fromEntries(Object.entries(overrides||{}).filter(([key])=>key.startsWith(RISER_BUILDING)));
// 儲存前整理版面：只保留位移（dx、dy）、大小（w、h，40～4000）、線路接點邊（from、to）與轉折段位移（s，最多 RISER_SHIFTS 段，±50000）；
// 移除沒有調整與過長（資料庫上限 600 字）的鍵。
function riserCleanOverrides(overrides){
  const size=v=>Number(v)>=40&&Number(v)<=4000?Math.round(Number(v)):0,shift=v=>Math.max(-50000,Math.min(50000,Math.round((Number(v)||0)*10)/10));
  return Object.fromEntries(Object.entries(overrides||{}).map(([key,o])=>{
    const v={dx:shift(o?.dx),dy:shift(o?.dy)},w=size(o?.w),h=size(o?.h),s=Array.isArray(o?.s)&&o.s.length<=RISER_SHIFTS?o.s.map(shift):[];
    if(w)v.w=w;if(h)v.h=h;if(RISER_DIR[o?.from])v.from=o.from;if(RISER_DIR[o?.to])v.to=o.to;if(s.some(Boolean))v.s=s;return [key,v];
  }).filter(([key,v])=>key.length<=600&&(v.dx||v.dy||v.w||v.h||v.from||v.to||v.s)));
}
// 一個方向的座標換算（換算已儲存的版面用）：spans 為各方框原本的範圍（lo～hi）與新的長度（need）。
// 換算後每個方框都放得下、先後與對齊不變；方框之間的空隙 gap(原本的空隙, 兩端) 可縮小以吸收變大的方框，之後的方框盡量回到原位（原位置＋shift）。
// apart：必須保持的最小間隔 [前一個方框, 後一個方框, 間隔]。回傳座標換算函式，空隙與方框內的線路依比例換算。
function riserStretch(spans,shift,gap,apart=[]){
  const at=[...new Set(spans.flatMap(s=>[s.lo,s.hi]))].sort((a,b)=>a-b),to=new Map();
  at.forEach((p,i)=>{
    let v=p+shift;const q=at[i-1];
    if(i)v=Math.max(v,to.get(q)+(spans.some(s=>s.lo<=q&&s.hi>=p)?p-q:gap(p-q,q,p)));
    for(const s of spans)if(s.hi===p&&s.lo<p)v=Math.max(v,to.get(s.lo)+s.need);
    for(const [a,b,room] of apart)if(b.lo===p&&a.hi<=p)v=Math.max(v,to.get(a.hi)+room);
    to.set(p,v);
  });
  return value=>{
    if(!at.length)return value+shift;const last=at.at(-1);
    if(value<=at[0])return value+to.get(at[0])-at[0];if(value>=last)return value+to.get(last)-last;
    const i=at.findIndex(p=>p>=value),p=at[i],q=at[i-1];return to.get(q)+(value-q)*(to.get(p)-to.get(q))/(p-q);
  };
}
// 已儲存的手動版面記錄「相對自動排列的位移」。字級、方框或欄寬改變後自動排列不同，載入時換算成目前的尺寸：
// 方框的相對位置、對齊與手動調整的走線維持當時的樣子，只加大放不下的地方。版面存檔時附上尺寸標記（RISER_LAYOUT_MARK：dx 為尺寸版本、w 為欄寬），
// 沒有標記的為舊尺寸；下次儲存版面才會寫回，只檢視不會更動資料。
const RISER_LAYOUT_MARK='layout:geometry';
function riserLoadOverrides(devices,links,saved){
  const {[RISER_LAYOUT_MARK]:mark,...overrides}=saved||{},version=Number(mark?.dx)||1,col=Number(mark?.w)||0;
  const now=riserGeometry(devices),views=[['',o=>riserLayout(devices,links,o),now],['topo:',o=>riserTopology(devices,links,o),RISER_GEOMETRY]];
  let out=overrides;
  for(const [prefix,make,m] of views){
    const keys=Object.keys(overrides).filter(k=>k.startsWith('topo:')===Boolean(prefix)&&!k.startsWith(RISER_BUILDING));if(!keys.length)continue;
    // 尺寸相同：昇位圖的欄寬與存檔時不同（例如原本只有交換器，後來加上攝影機）才需要換算，方框留在原位。
    if(version===m.version&&(prefix||!col||col===m.col))continue;
    const was=version===1?RISER_GEOMETRY_OLD:[RISER_GEOMETRY,RISER_GEOMETRY_NODES].find(g=>g.col===col);if(!was)continue;
    out={...out,...riserConvertOverrides(make,prefix,overrides,was,m)};
  }
  return out===overrides?overrides:riserCleanOverrides(out);
}
// 方框之間的空隙最少要留多少（換算版面或調整大小時，變大的方框可以吸收多出來的空隙）：放得下經過的線路（每條 14）；
// 上下兩個方框之間另放一行線路標籤，跨樓層時再加樓層帶的留白。
function riserGaps(layout,prefix,m){
  const boxes=[...layout.boxes.values()],bends=layout.edges.flatMap(e=>e.segAt||[]),passing=(axis,lo,hi)=>bends.filter(g=>g.axis===axis&&g.at>lo&&g.at<hi).length;
  const between=(lo,hi)=>{const above=new Set(boxes.filter(b=>b.y+b.h===lo).map(b=>b.band)),same=boxes.some(b=>b.y===hi&&above.has(b.band)),lanes=passing('y',lo,hi);return m.room+(same?0:m.padEnd+m.pad)+(lanes?(lanes+1)*14:0);};
  return {x:(gap,lo,hi)=>Math.min(gap,Math.max(48,(passing('x',lo,hi)+1)*14)),y:(gap,lo,hi)=>Math.min(gap,between(lo,hi))};
}
// 方框移動後的手動走線：先以原本的走線方式（轉折段數）走線，再把各轉折段移到 mapX、mapY（座標、線路）換算後的位置，結果寫入 out（方框已換算的版面）。
// 走線方式因此不同（轉折段數改變）時只保留接點邊。auto：自動走線的線路，若方框位置相同但走線方式不同，也維持原本的走線方式。
function riserCarryEdges(make,prefix,overrides,before,out,mapX,mapY,{auto=false}={}){
  const edges=o=>new Map(make({overrides:o}).edges.map(e=>[e.id,e])),keyOf=e=>prefix+'edge:'+e.id,sides=e=>{const o=overrides[keyOf(e)]||{};return {dx:0,dy:0,...(RISER_DIR[o.from]?{from:o.from}:{}),...(RISER_DIR[o.to]?{to:o.to}:{})};};
  const list=before.edges.filter(e=>auto||overrides[keyOf(e)]);if(!list.length)return out;
  const plain=auto?edges({...out,...Object.fromEntries(list.map(e=>[keyOf(e),sides(e)]))}):null,kept=edges({...out,...Object.fromEntries(list.map(e=>[keyOf(e),{...sides(e),s:Array(e.segs||0).fill(0)}]))});
  for(const e of list){
    const key=keyOf(e),base=kept.get(e.id);if(!overrides[key]&&plain.get(e.id)?.segs===e.segs)continue;
    const value=sides(e);if(base&&e.segs&&base.segs===e.segs)value.s=e.segAt.map((g,i)=>Math.round(((g.axis==='x'?mapX:mapY)(g.at,e)-base.segAt[i].at)*10)/10);
    out[key]=value;
  }
  return out;
}
function riserConvertOverrides(make,prefix,overrides,was,m){
  const order=riserBuildingKeys(overrides),before=make({geometry:was,overrides}),auto=make({overrides:order}),same=was.version===m.version,out={...order},boxes=[...before.boxes.values()];if(!boxes.length)return out;
  // 使用者設定過的大小依方框寬度與高度的比例放大。
  const sizes=new Map(boxes.map(b=>{
    const o=overrides[prefix+b.id]||{},k=same?1:b.kind==='node'?m.nodeW/was.nodeW:m.groupW/was.groupW,size={};
    if(Number(o.w)>0)size.w=Math.round(o.w*k);if(Number(o.h)>0)size.h=Math.round(o.h*(same?1:m.nodeH/was.nodeH));
    const {w,h}=riserBoxContent({...auto.boxes.get(b.id)},size,m);return [b.id,{size,w,h}];}));
  const xs=boxes.map(b=>({lo:b.x,hi:b.x+b.w,need:sizes.get(b.id).w})),ys=boxes.map(b=>({lo:b.y,hi:b.y+b.h,need:sizes.get(b.id).h}));
  const gaps=riserGaps(before,prefix,m),apart=[];
  const extra=(b,kind)=>b.kind===kind?Math.max(0,(auto.boxes.get(b.id).rows||1)-1)*m.line:0;
  if(!same)boxes.forEach((a,i)=>boxes.forEach((b,j)=>{if(a!==b&&a.y+a.h<=b.y&&a.x<b.x+b.w&&b.x<a.x+a.w)apart.push([ys[i],ys[j],m.room+extra(a,'node')+extra(b,'group')]);}));
  const mapX=riserStretch(xs,prefix?m.left-was.left:0,same?gap=>gap:gaps.x);
  const mapY=riserStretch(ys,auto.TOP+m.pad-before.TOP-was.pad,same?gap=>gap:gaps.y,apart);
  for(const b of boxes){const [x,y]=auto.boxes.get(b.id).auto;out[prefix+b.id]={dx:Math.round(mapX(b.x))-x,dy:Math.round(mapY(b.y))-y,...sizes.get(b.id).size};}
  // 線路：手動調整過的線路，以及方框位置相同但自動走線方式不同的線路。
  return riserCarryEdges(make,prefix,overrides,before,out,mapX,mapY,{auto:true});
}
// 昇位圖的方框是否手動調整過（不含系統拓樸、線路走線、建築物順序與尺寸標記）。
const riserBoxKey=key=>!key.startsWith('topo:')&&!key.startsWith('edge:')&&!key.startsWith(RISER_BUILDING)&&key!==RISER_LAYOUT_MARK;
function riserPlaced(overrides){return Object.keys(overrides||{}).some(riserBoxKey);}
// 第一次手動調整昇位圖的方框：線路標籤佔兩行以上時，自動排列的位置與基準（box.auto）不同，先記下這些方框目前的位置，其他方框才不會在移動一個方框時跟著跳動。
function riserHoldBoxes(devices,links,overrides){
  if(riserPlaced(overrides))return overrides;
  return {...Object.fromEntries([...riserLayout(devices,links,{overrides}).boxes.values()].filter(b=>b.y!==b.auto[1]).map(b=>[b.id,{dx:0,dy:b.y-b.auto[1]}])),...overrides};
}
// 設定一個方框（key，系統拓樸以 topo: 為前綴）的調整並回傳新的版面；value 為空時還原。只剩下 riserHoldBoxes 記下的位置時視為沒有調整，回到自動排列。
function riserSetBox(devices,links,overrides,key,value){
  if(!riserBoxKey(key)){const {[key]:_,...rest}=overrides;return value?{...rest,[key]:value}:rest;}
  const {[key]:_,...rest}=riserHoldBoxes(devices,links,overrides),out=value?{...rest,[key]:value}:rest,others=Object.fromEntries(Object.entries(out).filter(([k])=>!riserBoxKey(k)));
  const plain=o=>JSON.stringify(Object.entries(o).sort(([a],[b])=>a<b?-1:1));return plain(riserHoldBoxes(devices,links,others))===plain(out)?others:out;
}
// 輸入寬、高調整方框（ids 為圖塊識別碼，可一次多個；view 為 riser 或 topology）。size 的 w、h 沒有填的不變更；size 為空值時還原為依文字的自動大小。
// 變大的方框先用旁邊的空隙，放不下時右邊、下面的方框整排往外移，先後、對齊與手動走線維持原樣，不會互相蓋住；縮小時其他方框不動。
function riserSizeBoxes(devices,links,overrides,view,ids,size){
  const topology=view==='topology',prefix=topology?'topo:':'',m=topology?RISER_GEOMETRY:riserGeometry(devices),make=o=>topology?riserTopology(devices,links,o):riserLayout(devices,links,o);
  const held=topology?overrides:riserHoldBoxes(devices,links,overrides),before=make({overrides:held}),out={...held},boxes=[...before.boxes.values()];
  for(const id of ids){
    if(!before.boxes.has(id))continue;const {w,h,...o}=held[prefix+id]||{},width=size?size.w||w:0,height=size?size.h||h:0;
    out[prefix+id]={...o,dx:Number(o.dx)||0,dy:Number(o.dy)||0,...(width?{w:width}:{}),...(height?{h:height}:{})};
  }
  const sized=make({overrides:out}).boxes,gaps=riserGaps(before,prefix,m),extra=(b,kind)=>b.kind===kind?Math.max(0,(b.rows||1)-1)*m.line:0,apart=[];
  const xs=boxes.map(b=>({lo:b.x,hi:b.x+b.w,need:sized.get(b.id).w})),ys=boxes.map(b=>({lo:b.y,hi:b.y+b.h,need:sized.get(b.id).h})),mapX=riserStretch(xs,0,gaps.x);
  const left=boxes.map(b=>mapX(b.x)),over=(i,j)=>left[i]<left[j]+xs[j].need&&left[j]<left[i]+xs[i].need;
  boxes.forEach((a,i)=>boxes.forEach((b,j)=>{if(a!==b&&a.y+a.h<=b.y&&over(i,j))apart.push([ys[i],ys[j],Math.min(b.y-a.y-a.h,m.room+extra(a,'node')+extra(b,'group'))]);}));
  // 系統拓樸兩層之間的高度依線路與標籤的數量，不縮小。
  const mapY=riserStretch(ys,0,topology?gap=>gap:gaps.y,apart);
  for(const b of boxes){const x=Math.round(mapX(b.x)),y=Math.round(mapY(b.y));if(x!==b.x||y!==b.y)out[prefix+b.id]={...out[prefix+b.id],dx:x-b.auto[0],dy:y-b.auto[1]};}
  return riserCarryEdges(make,prefix,overrides,before,out,mapX,mapY);
}
// 各建築物在圖面上由左到右的範圍（方框、線路標籤與棟別標題）；自動排列時即為建築物順序，手動移動過方框時為畫面上看到的順序。
function riserBuildingSpans(layout,m=RISER_GEOMETRY){
  const label=new Map();for(const e of layout.edges)if(e.labelAt)label.set(e.from,Math.max(label.get(e.from)||0,e.labelAt[0]+Math.max(...(e.labelLines||[e.label]).map(text=>m.measure(text,...m.font.sub)))));
  return layout.buildings.map((name,i)=>{
    const own=[...layout.boxes.values()].filter(b=>b.building===name),title=layout.titles[i],lo=Math.min(title.at,...own.map(b=>b.x));
    return {name,i,lo,hi:Math.max(lo+title.w,...own.map(b=>Math.max(b.x+b.w,label.get(b.id)||0)))};
  }).sort((a,b)=>a.lo-b.lo||a.i-b.i);
}
// 調整建築物由左到右的順序（names 為新的順序）：整棟的名稱、方框與線路一起換位置，棟內的排列、方框大小與高度不變。
// 自動排列時依新的順序排；手動調整過的版面，換位置的建築物依各棟的寬度重新靠齊，沒有換位置的建築物留在原位（放不下時才往右移）。
function riserReorderBuildings(devices,links,overrides,names){
  const make=o=>riserLayout(devices,links,o),before=make({overrides}),old=riserBuildingSpans(before,riserGeometry(devices)),span=new Map(old.map(s=>[s.name,s]));
  const order=[...new Set([...names.filter(n=>span.has(n)),...old.map(s=>s.name)])],usual=riserSortBuildings(order,{});
  // 與依名稱的順序相同時不記錄順序。
  const keys=order.every((n,i)=>n===usual[i])?{}:Object.fromEntries(order.map((n,i)=>[RISER_BUILDING+n,{dx:i+1,dy:0}]));
  const out={...Object.fromEntries(Object.entries(overrides).filter(([key])=>!key.startsWith(RISER_BUILDING))),...keys},auto=make({overrides:keys}),shift=new Map();
  if(riserPlaced(overrides)){
    // edge：已排好的建築物的右緣；room：原本第 i 個位置左邊的空隙。相鄰關係不變且原本就左右重疊的兩棟維持相對位置。
    const first=order.findIndex((n,i)=>n!==old[i].name),right=i=>Math.max(...old.slice(0,i).map(s=>s.hi));let edge=-Infinity;
    order.forEach((name,i)=>{
      const s=span.get(name),at=old.indexOf(s),prev=order[i-1];let x=s.lo;
      if(first>=0&&i>=first){
        if(!i)x=Math.max(60,old[0].lo);
        else if(at>0&&old[at-1].name===prev&&s.lo<right(at))x=s.lo+shift.get(prev);
        else x=edge+Math.max(40,old[i].lo-right(i));
      }
      shift.set(name,x-s.lo);edge=Math.max(edge,s.hi+x-s.lo);
    });
    for(const b of before.boxes.values()){const o=out[b.id],[x,y]=auto.boxes.get(b.id).auto,dx=b.x+shift.get(b.building)-x,dy=b.y-y;if(o||dx||dy)out[b.id]={...o,dx,dy};}
  }else for(const s of old)shift.set(s.name,auto.titles.find(t=>t.text===s.name).at-before.titles.find(t=>t.text===s.name).at);
  // 手動走線：直的轉折段跟著兩端中較近的那一棟移動，橫的轉折段高度不變。
  const near=(x,e)=>{const [a,b]=[e.from,e.to].map(id=>span.get(before.boxes.get(id).building)),far=s=>Math.max(s.lo-x,x-s.hi,0);return shift.get((far(b)<far(a)?b:a).name);};
  return riserCarryEdges(make,'',overrides,before,out,(x,e)=>x+near(x,e),y=>y);
}
// 送出儲存的版面：整理後加上尺寸標記；沒有手動調整時為空物件。
function riserPackOverrides(overrides,devices){
  const clean=riserCleanOverrides(overrides);return Object.keys(clean).length?{...clean,[RISER_LAYOUT_MARK]:{dx:RISER_GEOMETRY.version,dy:0,w:riserGeometry(devices).col}}:clean;
}
// 終端設備群組的線路依連到的節點分開畫：第一個為群組的主要目的地（線路識別碼不變，已儲存的走線仍適用），
// 設備另有接到其他節點的線路時（例如在圖面上加拉一條）各畫一條，不會只算在主要目的地裡。
function riserGroupWires(g){
  const own=new Set(g.devices.map(d=>d.id)),by=new Map([[g.target,[]]]);
  for(const l of g.links){const to=own.has(l.from_equipment_id)?l.to_equipment_id:l.from_equipment_id;by.set(to,[...(by.get(to)||[]),l]);}
  return [...by].map(([target,links],nth)=>({g,target,links,nth,count:by.size,id:'g:'+g.key+(nth?'>'+target:''),cable:nth?links[0].cable_type||'':g.cable}));
}
// 昇位圖版面：回傳節點、群組、線路的座標與正交折線。filters：building、floor、system；expanded：展開的群組鍵；overrides：手動位移。
// 線路顏色與標籤：colorMode 為 node 時依連接的交換器（上游節點）上色並在標籤前標示交換器編號，cable 時依線材類型。
function riserEdgeStyle(devices,links,colorMode){
  const owners=riserColorOwners(devices,links),colors=riserNodeColors(devices,links,owners),byNode=colorMode!=='cable';
  return {colors,owners,byNode,color:(cable,target)=>byNode?colors.get(target)||'#5b6b74':cableColor(cable),
    label:(list,target)=>byNode?`→${devices.get(target)?.code||''} ${riserCableLabel(list)}`:riserCableLabel(list)};
}
// geometry 只在換算已儲存的版面時指定（見 riserLoadOverrides）。
function riserLayout(devices,links,{building='',floor='',system='',expanded=new Set(),overrides={},colorMode='node',geometry:m=riserGeometry(devices)}={}){
  const visibleLinks=links.filter(l=>devices.has(l.from_equipment_id)&&devices.has(l.to_equipment_id)&&(!system||l.system===system)),style=riserEdgeStyle(devices,links,colorMode);
  const nodeIds=riserNodeIds(devices,visibleLinks),COL=m.col,NODE_W=m.nodeW,NODE_H=m.nodeH,NODE_X=30,PAD=m.pad,CH=6;
  const inScope=d=>(!building||d.buildingLabel===building)&&(!floor||d.floorLabel===floor);
  // 終端設備：依「連到的節點、類型、線材」分組；沒有線路的終端設備另列「尚未指定配線目的地」。
  const groups=new Map(),unlinked=new Map();
  for(const d of devices.values()){
    if(nodeIds.has(d.id)||!inScope(d))continue;
    const own=visibleLinks.filter(l=>l.from_equipment_id===d.id||l.to_equipment_id===d.id);
    if(!own.length){if(!system){const key=`${d.buildingLabel}\u0000${d.floorLabel}`;unlinked.set(key,[...(unlinked.get(key)||[]),d]);}continue;}
    const link=own[0],target=link.from_equipment_id===d.id?link.to_equipment_id:link.from_equipment_id;
    // 群組鍵值會放進 HTML 屬性，不可含 NUL 等字元，以 JSON 字串表示。
    const key=JSON.stringify([d.buildingLabel,d.floorLabel,target,d.type||'',link.cable_type||'']);
    const g=groups.get(key)||{key,building:d.buildingLabel,floor:d.floorLabel,target,type:d.type||'',cable:link.cable_type||'',devices:[],links:[]};
    g.devices.push(d);g.links.push(...own);groups.set(key,g);
  }
  // 選定所屬系統時，只畫有該系統線路的節點（例如選廣播系統時，不畫沒有廣播線路的交換器、機櫃）。
  const linkedIds=new Set(visibleLinks.flatMap(l=>[l.from_equipment_id,l.to_equipment_id])),wires=[...groups.values()].flatMap(riserGroupWires);
  const nodes=[...nodeIds].map(id=>devices.get(id)).filter(d=>d&&(!system||linkedIds.has(d.id))&&(inScope(d)||wires.some(w=>w.target===d.id)));
  const buildings=[...new Set([...nodes.map(n=>n.buildingLabel),...[...groups.values()].map(g=>g.building),...[...unlinked.keys()].map(k=>k.split('\u0000')[0])])];
  buildings.splice(0,buildings.length,...riserSortBuildings(buildings,overrides));
  const floorsOf=b=>[...new Set([...nodes.filter(n=>n.buildingLabel===b).map(n=>n.floorLabel),...[...groups.values()].filter(g=>g.building===b).map(g=>g.floor),...[...unlinked.keys()].filter(k=>k.startsWith(b+'\u0000')).map(k=>k.split('\u0000')[1])])]
    .sort((x,y)=>floorRank(y)-floorRank(x)||naturalCompare(x,y));
  const allFloors=[...new Set(buildings.flatMap(floorsOf))].sort((x,y)=>floorRank(y)-floorRank(x)||naturalCompare(x,y));
  // 跨建築物的線路經圖面上方的通道，每條線各一層（間距 CH）；線路多時圖面往下移，通道不壓到標題與說明。
  const buildingOf=id=>devices.get(id)?.buildingLabel,nodeSet=new Set(nodes.map(n=>n.id));
  const crossing=wires.filter(w=>nodeSet.has(w.target)&&buildingOf(w.target)!==w.g.building).length
    +visibleLinks.filter(l=>nodeSet.has(l.from_equipment_id)&&nodeSet.has(l.to_equipment_id)&&buildingOf(l.from_equipment_id)!==buildingOf(l.to_equipment_id)).length;
  const headLines=Math.max(1,buildings.length)*COL+60<RISER_SUMMARY_W?2:1,TOP=m.top(crossing,headLines);
  // 同一樓層在各建築物共用同一條樓層帶，方便跨建築物對照。
  // 方框大小依文字（riserBoxContent）；每個方框佔的高度為 pitch（方框高度＋線路標籤），展開的群組與文字換行而加高的方框佔較多。
  // 群組與「尚未指定配線目的地」的左緣固定，寬度依文字往右縮。
  const shape=new Map([...nodes.map(n=>[n.id,riserBoxContent({kind:'node',id:n.id,device:n},{},m)]),
    ...[...groups.values()].map(g=>[g.key,riserBoxContent({kind:'group',id:g.key,group:g,open:expanded.has(g.key)},{},m)]),
    ...[...unlinked].map(([key,list])=>{const id='unlinked:'+key.split('\u0000').join('');return [id,riserBoxContent({kind:'unlinked',id,devices:list},{},m)];})]);
  // 線路標籤：終端設備群組寫在方框上方、節點寫在方框下方；太長時換行，每個方框依標籤行數預留高度，標籤不被下一個方框蓋住。
  const labelText=(list,target,room)=>riserLabelLines(style.label(list,target),room,m),rowsUsed=new Map(),addRows=(id,n)=>rowsUsed.set(id,(rowsUsed.get(id)||0)+n);
  for(const w of wires)if(nodeSet.has(w.target)){w.text=labelText(w.links,w.target,m.labelW.group);addRows(w.g.key,w.text.length);}
  const backbone=visibleLinks.filter(l=>nodeSet.has(l.from_equipment_id)&&nodeSet.has(l.to_equipment_id)).map(link=>({link,text:labelText([link],link.to_equipment_id,m.labelW.node)}));
  for(const t of backbone)addRows(t.link.from_equipment_id,t.text.length);
  const rowsAt=id=>rowsUsed.get(id)||1,pendingId=(b,f)=>unlinked.has(`${b}\u0000${f}`)?'unlinked:'+b+f:'';
  // place(rows)：依每個方框預留的標籤行數排列。手動版面的位移以「各一行」的排列為基準（box.auto），之後增減線路、修改線材使標籤行數改變時，已排好的方框不會移動；
  // 還沒有移動過方框時，以實際行數排列。
  const place=rowsAt=>{
    const boxes=new Map(),bands=[],pitchOf=id=>m.pitch(shape.get(id).h,rowsAt(id));let y=TOP;
    for(const f of allFloors){
      let tall=m.pitch(NODE_H);
      for(const b of buildings){
        const n=nodes.filter(x=>x.buildingLabel===b&&x.floorLabel===f).reduce((sum,x)=>sum+pitchOf(x.id),0);
        const g=[...groups.values()].filter(x=>x.building===b&&x.floor===f).reduce((sum,x)=>sum+rowsAt(x.key)*m.lead+m.after(shape.get(x.key).h),-m.lead)+(pendingId(b,f)?m.lead+m.after(shape.get(pendingId(b,f)).h):0);
        tall=Math.max(tall,n,g);
      }
      const h=tall+PAD+m.padEnd;bands.push({floor:f,y,h});
      buildings.forEach((b,bi)=>{
        const x0=bi*COL+60;let ny=y+PAD,gy=y+PAD-m.lead;
        nodes.filter(x=>x.buildingLabel===b&&x.floorLabel===f).sort((p,q)=>naturalCompare(p.code,q.code)).forEach(n=>{boxes.set(n.id,{...shape.get(n.id),x:x0+NODE_X,y:ny,band:f,building:b});ny+=pitchOf(n.id);});
        [...groups.values()].filter(g=>g.building===b&&g.floor===f).sort((p,q)=>naturalCompare(p.devices[0].code,q.devices[0].code)).forEach(g=>{
          boxes.set(g.key,{...shape.get(g.key),x:x0+m.groupX,y:gy+=rowsAt(g.key)*m.lead,band:f,building:b});gy+=m.after(shape.get(g.key).h);
        });
        const pending=pendingId(b,f);
        if(pending)boxes.set(pending,{...shape.get(pending),x:x0+m.groupX,y:gy+m.lead,band:f,building:b});
      });
      y+=h;
    }
    return {boxes,bands,y};
  };
  const placed=riserPlaced(overrides),base=place(()=>1),{boxes,bands,y}=placed?base:place(rowsAt);
  // 只看部分建築物、樓層或系統時，手動版面的位移仍是相對整張圖：全部的方框都離左邊太遠（或超出左緣）時整體移回左側，相對位置不變。
  const lowest=placed&&(building||floor||system)&&boxes.size?Math.min(...[...boxes.values()].map(b=>b.x+(Number(overrides[b.id]?.dx)||0))):60+NODE_X,away=lowest<0||lowest>60+NODE_X+COL/2?lowest-60-NODE_X:0;
  if(away)for(const b of boxes.values())b.x-=away;
  riserApplyOverrides(boxes,overrides,'',m);for(const b of boxes.values()){const {x,y}=base.boxes.get(b.id);b.rows=rowsAt(b.id);if(boxes!==base.boxes)b.auto=[x,y];}
  riserMakeRoom(boxes,m);
  const bottom=riserFitBands(boxes,bands,b=>b.y+(b.kind==='node'?m.pitch(b.h,rowsAt(b.id)):m.after(b.h))+m.padEnd,m,b=>b.kind==='group'?rowsAt(b.id):1)||y;
  const titles=riserBuildingTitles(buildings,boxes,i=>i*COL+60+NODE_X-away,Math.max(TOP,bands[0]?.y||0)-8,m);
  // 線路：終端群組 → 節點（接在節點右側，經節點與群組之間的通道）；節點 ↔ 節點（接在節點左側，經左側骨幹通道）；跨建築物的線路經上方通道。
  // 線路不重疊：每條線在方框邊上各有自己的接點、各佔一條垂直通道、跨建築物時各佔一層上方通道（交叉可以，不共用線段）。
  const edges=[],colOf=box=>Math.floor((box.x-60)/COL);let across=0;const channel=()=>TOP-m.channel-(across++)*CH;
  // 走線方式：不同欄的方框經上方通道（3 個轉折段），同一欄直接相連（1 段）。已手動調整過轉折段的線路維持當時的走線方式，方框移到別欄時調整的位置仍適用。
  const crosses=(id,a,b)=>{const o=m.version>1&&overrides?.['edge:'+id],n=o&&!o.from&&!o.to&&Array.isArray(o.s)?o.s.length:0;return n===3||n!==1&&colOf(a)!==colOf(b);};
  const branches=wires.map(w=>({w,from:boxes.get(w.g.key),to:boxes.get(w.target)})).filter(e=>e.from&&e.to);
  riserSpreadAttach(branches,e=>e.w.target,e=>e.from.y,(e,t)=>{e.ty=e.to.y+e.to.h*t;});
  for(const e of branches){e.sy=e.from.y+NODE_H*(e.w.nth+1)/(e.w.count+1);e.cross=crosses(e.w.id,e.from,e.to);if(e.cross)e.ch=channel();}
  // 每棟建築物節點與群組之間的通道：接到本欄節點的線路從節點往外排（垂直距離越長越靠近節點），
  // 從本欄群組往其他建築物的線路從群組往內排（垂直距離越短越靠近群組），彼此不交叉。
  const gaps=new Map(),addGap=(col,entry)=>gaps.set(col,[...(gaps.get(col)||[]),entry]);
  for(const e of branches){
    addGap(colOf(e.to),{e,side:'target',len:Math.abs((e.cross?e.ch:e.sy)-e.ty)});
    if(e.cross)addGap(colOf(e.from),{e,side:'source',len:Math.abs(e.sy-e.ch)});
  }
  for(const list of gaps.values()){
    const step=Math.max(3,Math.min(10,(m.groupX-NODE_X-NODE_W-28)/Math.max(1,list.length-1)));
    list.filter(x=>x.side==='target').sort((p,q)=>q.len-p.len||p.e.ty-q.e.ty).forEach((x,i)=>{x.e.mid=x.e.to.x+x.e.to.w+14+i*step;});
    list.filter(x=>x.side==='source').sort((p,q)=>p.len-q.len||p.e.sy-q.e.sy).forEach((x,i)=>{x.e.out=x.e.from.x-14-i*step;});
  }
  const labelRow=new Map();
  for(const e of branches){
    const {w,from}=e,{g}=w,sx=from.x,tx=e.to.x+e.to.w,label=style.label(w.links,w.target);
    // 標籤放在終端設備群組上方的空隙（每個群組一個位置，不被方框遮住，也不與同一台交換器的其他線路疊在一起）；同一群組接到多個節點時由上往下各佔一行。
    const row=labelRow.get(g.key)||0;labelRow.set(g.key,row+w.text.length);
    edges.push({id:w.id,kind:'branch',links:w.links,color:style.color(w.cable,w.target),status:riserLinkStatus(w.links),label,labelLines:w.text,
      points:e.cross?[[sx,e.sy],[e.out,e.sy],[e.out,e.ch],[e.mid,e.ch],[e.mid,e.ty],[tx,e.ty]]:[[sx,e.sy],[e.mid,e.sy],[e.mid,e.ty],[tx,e.ty]],from:g.key,to:w.target,labelAt:[from.x+2,from.y-7-(rowsAt(g.key)-1-row)*m.line],
      route:{from:g.key,to:w.target,sides:['left','right'],start:[sx,e.sy],end:[tx,e.ty]}});
  }
  const trunks=[];
  for(const {link,text} of backbone)trunks.push({link,text,a:boxes.get(link.from_equipment_id),b:boxes.get(link.to_equipment_id)});
  // 節點之間的線路接在節點左側：同一節點的上聯與下聯一起分配接點（依另一端的高度），不共用同一點；左側骨幹通道每條線各一條。
  riserSpreadAttach(trunks.flatMap(e=>[{e,end:'a',node:e.a.id,other:e.b.y},{e,end:'b',node:e.b.id,other:e.a.y}]),p=>p.node,p=>p.other,(p,t)=>{if(p.end==='a')p.e.ay=p.e.a.y+p.e.a.h*t;else p.e.by=p.e.b.y+p.e.b.h*t;});
  const uplinks=new Map(),lane=new Map(),laneOf=(box,col)=>{const k=lane.get(col)||0;lane.set(col,k+1);return box.x-14-k*7;};
  for(const e of trunks){
    const {link,text,a,b,ay,by}=e;
    // 節點之間的線路標籤放在起點（下游）節點方框下方的空隙；同一節點有多條上聯時往下排。
    const row=uplinks.get(a.id)||0;uplinks.set(a.id,row+text.length);
    const col=colOf(a),colB=colOf(b),laneA=laneOf(a,col);let points;
    if(!crosses('l:'+link.id,a,b))points=[[a.x,ay],[laneA,ay],[laneA,by],[b.x,by]];
    else{const top=channel(),laneB=laneOf(b,colB);points=[[a.x,ay],[laneA,ay],[laneA,top],[laneB,top],[laneB,by],[b.x,by]];}
    edges.push({id:'l:'+link.id,kind:'trunk',links:[link],color:style.color(link.cable_type,link.to_equipment_id),status:link.status,label:style.label([link],link.to_equipment_id),labelLines:text,points,from:link.from_equipment_id,to:link.to_equipment_id,
      labelAt:[a.x+2,a.y+a.h+m.under+row*m.line],route:{from:link.from_equipment_id,to:link.to_equipment_id,sides:['left','left'],start:[a.x,ay],end:[b.x,by]}});
  }
  riserApplyEdgeOverrides(edges,boxes,overrides,'',m);
  // 沒有調整時寬度為各建築物的欄寬；移動或調整大小後改依內容（方框、線路、棟別標題），集中排列後不留空白，圖面可放大顯示。
  const adjusted=[...boxes.values()].some(b=>b.moved||b.resized),least=adjusted?Math.max(0,...titles.map(t=>t.x+t.w+60)):Math.max(1,buildings.length)*COL+60;
  const [width,height]=riserBounds(boxes,least,riserCoverEdges(bands,edges,bottom,m)+m.foot,edges,m);
  return {kind:'riser',width,height,headLines,buildings,titles,bands,boxes,edges,groups,nodes,unlinked,links:visibleLinks,TOP,COL,colorMode:style.byNode?'node':'cable',nodeColors:style.colors,colorOwners:style.owners};
}
// 系統拓樸：依線路上下游分層（無上游的節點為核心層），終端設備群組排在所連節點下方；線路兩端標示連接埠。
function riserTopology(devices,links,{system='',expanded=new Set(),overrides={},colorMode='node',geometry:m=RISER_GEOMETRY}={}){
  const visibleLinks=links.filter(l=>devices.has(l.from_equipment_id)&&devices.has(l.to_equipment_id)&&(!system||l.system===system)),style=riserEdgeStyle(devices,links,colorMode);
  // LEFT：左側保留層級標籤（核心層、第 N 層、尚未連線）的寬度，設備方塊不壓到標籤。
  const nodeIds=riserNodeIds(devices,visibleLinks),NODE_H=m.nodeH,SLOT=m.slot,PAD=m.pad,LEFT=m.left,byCode=(a,b)=>naturalCompare(a.code,b.code);
  const linked=new Set(visibleLinks.flatMap(l=>[l.from_equipment_id,l.to_equipment_id]));
  const nodes=[...nodeIds].map(id=>devices.get(id)).filter(d=>d&&linked.has(d.id)).sort(byCode),nodeSet=new Set(nodes.map(n=>n.id));
  // 上游節點：第一條由此節點連到其他節點的線路（其餘線路仍會畫出）。
  const parent=new Map();
  for(const l of visibleLinks)if(nodeSet.has(l.from_equipment_id)&&nodeSet.has(l.to_equipment_id)&&!parent.has(l.from_equipment_id))parent.set(l.from_equipment_id,l.to_equipment_id);
  const groups=new Map(),unlinked=[];
  for(const d of devices.values()){
    if(nodeSet.has(d.id))continue;
    const own=visibleLinks.filter(l=>l.from_equipment_id===d.id||l.to_equipment_id===d.id);
    if(!own.length){if(!system)unlinked.push(d);continue;}
    const link=own[0],target=link.from_equipment_id===d.id?link.to_equipment_id:link.from_equipment_id;
    const key=JSON.stringify([target,d.type||'',link.cable_type||'']);
    const g=groups.get(key)||{key,target,type:d.type||'',cable:link.cable_type||'',devices:[],links:[]};
    g.devices.push(d);g.links.push(...own);groups.set(key,g);
  }
  for(const g of groups.values())g.devices.sort(byCode);
  const childNodes=new Map(),childGroups=new Map();
  for(const n of nodes){const p=parent.get(n.id);if(p)childNodes.set(p,[...(childNodes.get(p)||[]),n.id]);}
  for(const g of [...groups.values()].sort((a,b)=>byCode(a.devices[0],b.devices[0])))childGroups.set(g.target,[...(childGroups.get(g.target)||[]),g.key]);
  // 由核心層往下排：葉節點依序佔一格，上層節點置於子節點中間。
  const level=new Map(),slot=new Map(),seen=new Set();let next=0;
  const place=(id,depth)=>{
    seen.add(id);level.set(id,depth);
    const kids=[...(childNodes.get(id)||[]),...(childGroups.get(id)||[])].filter(k=>!seen.has(k));
    if(!kids.length){slot.set(id,next++);return;}
    for(const k of kids)if(!seen.has(k))place(k,depth+1);
    const placed=kids.filter(k=>slot.has(k));slot.set(id,placed.length?(slot.get(placed[0])+slot.get(placed.at(-1)))/2:next++);
  };
  for(const n of nodes)if(!parent.has(n.id)&&!seen.has(n.id))place(n.id,0);
  for(const n of nodes)if(!seen.has(n.id))place(n.id,0);
  for(const g of groups.values())if(!seen.has(g.key))place(g.key,0);
  // 方框大小依文字（riserBoxContent），在所屬格位內置中；同一層的高度取該層最高的方框。
  const shapes=new Map(),shapeOf=id=>{
    if(!shapes.has(id)){const g=groups.get(id);shapes.set(id,riserBoxContent(g?{kind:'group',id,group:g,open:expanded.has(id)}:{kind:'node',id,device:devices.get(id)},{},m));}
    return shapes.get(id);
  };
  const depthMax=Math.max(0,...level.values()),rowH=Array.from({length:depthMax+1},()=>NODE_H);
  for(const [id,d] of level)rowH[d]=Math.max(rowH[d],shapeOf(id).h);
  // 兩層之間的高度：上層方框下方的水平段（每條線一層，有上游連接埠時每層放得下一行文字）＋下層方框上方的線路標籤與下游連接埠。
  const ports=list=>{const p=[...new Set(list.filter(Boolean))].sort(naturalCompare);return p.length<=1?p[0]||'':`${p[0]}～${p.at(-1)}`;};
  const wires=[...[...groups.values()].flatMap(g=>riserGroupWires(g).map(w=>({w,links:w.links,from:g.key,to:w.target}))),
    ...visibleLinks.filter(l=>nodeSet.has(l.from_equipment_id)&&nodeSet.has(l.to_equipment_id)).map(link=>({link,links:[link],from:link.from_equipment_id,to:link.to_equipment_id}))];
  const above=new Map(),below=new Map();
  for(const e of wires){
    e.text=riserLabelLines(style.label(e.links,e.to),m.labelW.topology,m);e.toPort=ports(e.links.map(l=>l.to_port||''));e.fromPort=ports(e.links.map(l=>l.from_port||''));
    const up=above.get(e.from)||{rows:0,port:0},down=below.get(e.to)||{left:0,right:0,port:false};
    above.set(e.from,{rows:up.rows+e.text.length,port:Math.max(up.port,e.fromPort?1:0)});
    if(slot.get(e.from)<slot.get(e.to))down.left++;else if(slot.get(e.from)>slot.get(e.to))down.right++;if(e.toPort)down.port=true;below.set(e.to,down);
  }
  const old=m.version===1,labelRoom=id=>old?16:8+((above.get(id)?.rows||0)+(above.get(id)?.port||0))*m.line,laneBase=id=>16+(!old&&below.get(id)?.port?m.line-6:0),laneStep=id=>!old&&below.get(id)?.port?m.line:14;
  const gapAfter=d=>{
    if(old||d>=depthMax)return m.gapEnd;const at=k=>[...level].filter(([,v])=>v===k).map(([id])=>id);
    const lanes=Math.max(0,...at(d).filter(id=>below.has(id)).map(id=>laneBase(id)+Math.min(8,Math.max(below.get(id).left,below.get(id).right,1))*laneStep(id)));
    return Math.max(84,lanes+Math.max(0,...at(d+1).map(labelRoom))+8);
  };
  const headLines=Math.max(1,next)*SLOT+LEFT+60<RISER_SUMMARY_W?2:1,TOP=m.top(0,headLines),bands=[],rowY=[];let y=TOP;
  if(level.size)for(let d=0;d<=depthMax;d++){rowY[d]=y+PAD;const h=rowH[d]+gapAfter(d);bands.push({floor:d===0?'核心層':`第 ${d+1} 層`,y,h});y+=h;}
  const boxes=new Map();
  for(const [id,d] of level){const s=shapeOf(id);boxes.set(id,{...s,x:Math.round(LEFT+slot.get(id)*SLOT+(SLOT-s.w)/2),y:rowY[d],band:bands[d].floor});}
  if(unlinked.length){
    unlinked.sort(byCode);const box=riserBoxContent({kind:'unlinked',id:'unlinked:topology',label:'尚未連線',x:LEFT,y:y+PAD,band:'尚未連線',devices:unlinked},{},m);
    bands.push({floor:'尚未連線',y,h:box.h+m.gapEnd});boxes.set(box.id,box);y+=box.h+m.gapEnd;
  }
  riserApplyOverrides(boxes,overrides,'topo:',m);riserMakeRoom(boxes,m);
  const bottom=riserFitBands(boxes,bands,b=>b.y+b.h+m.gapEnd-PAD,m,b=>(above.get(b.id)?.rows||0)+(above.get(b.id)?.port||0))||y;
  // 線路不重疊：同一個上游方框的線路在方框底邊各有自己的接點（依下游位置由左到右），水平段各在不同高度；
  // 左側下游越靠左越高、右側下游越靠右越高，彼此不交叉。下游有多條上聯時，頂邊也各有接點。
  const entries=wires.map(e=>({...e,a:boxes.get(e.from),b:boxes.get(e.to)})).filter(e=>e.a&&e.b);
  riserSpreadAttach(entries,e=>e.b.id,e=>e.a.x+e.a.w/2,(e,t)=>{e.px=e.b.x+e.b.w*t;});
  riserSpreadAttach(entries,e=>e.a.id,e=>e.b.x+e.b.w/2,(e,t)=>{e.cx=e.a.x+e.a.w*t;});
  const byParent=new Map();for(const e of entries)byParent.set(e.b.id,[...(byParent.get(e.b.id)||[]),e]);
  for(const list of byParent.values()){
    const left=list.filter(e=>e.cx<e.px-0.5).sort((p,q)=>p.cx-q.cx),right=list.filter(e=>e.cx>e.px+0.5).sort((p,q)=>q.cx-p.cx);
    left.forEach((e,i)=>{e.rank=i;});right.forEach((e,i)=>{e.rank=i;});
    const ranks=Math.max(left.length,right.length,1);
    for(const e of list){const py=e.b.y+e.b.h,cy=e.a.y,base=laneBase(e.b.id),step=Math.max(4,Math.min(laneStep(e.b.id),(cy-py-base-labelRoom(e.a.id))/ranks));e.mid=Math.min(cy-12,Math.round(py+base+(e.rank||0)*step));}
  }
  // 標籤：線材標示放在下游方框上方的垂直段旁（每個下游一欄，不與其他線路的標示重疊）；
  // 上游連接埠放在自己的水平段上方、靠近上游接點那一端（左側下游往左寫、右側往右寫），上下對齊的線路放在上游方框下方。
  const edges=[],labels=new Map();
  for(const e of entries){
    const {a,b,w,link,text,toPort,fromPort}=e,py=b.y+b.h,cy=a.y,bend=Math.abs(e.cx-e.px)>=0.5,left=e.cx<e.px;
    const points=bend?[[e.cx,cy],[e.cx,e.mid],[e.px,e.mid],[e.px,py]]:[[e.cx,cy],[e.cx,Math.round(py+(cy-py)/2)],[e.px,py]];
    const portLabels=[bend?{x:left?e.px-4:e.px+4,y:e.mid-4,text:toPort,anchor:left?'end':''}:{x:e.px+6,y:py+m.under,text:toPort},{x:e.cx+6,y:cy-8,text:fromPort}].filter(p=>p.text);
    // 同一個方框有多條上聯時，標籤依序往上排，不疊在一起。
    const row=labels.get(a.id)||0;labels.set(a.id,row+text.length);const labelAt=[e.cx+6,cy-8-((above.get(a.id)?.port||0)+row+text.length-1)*m.line];
    const route={from:a.id,to:b.id,sides:['top','bottom'],start:[e.cx,cy],end:[e.px,py]},portTexts={from:fromPort,to:toPort};
    edges.push(w?{id:w.id,kind:'branch',links:w.links,color:style.color(w.cable,w.target),status:riserLinkStatus(w.links),label:style.label(w.links,w.target),labelLines:text,points,from:w.g.key,to:w.target,ports:portLabels,labelAt,route,portTexts}
      :{id:'l:'+link.id,kind:'trunk',links:[link],color:style.color(link.cable_type,link.to_equipment_id),status:link.status,label:style.label([link],link.to_equipment_id),labelLines:text,points,from:link.from_equipment_id,to:link.to_equipment_id,ports:portLabels,labelAt,route,portTexts});
  }
  riserApplyEdgeOverrides(edges,boxes,overrides,'topo:',m);
  const adjusted=[...boxes.values()].some(b=>b.moved||b.resized),[width,height]=riserBounds(boxes,adjusted?0:Math.max(1,next)*SLOT+LEFT+60,riserCoverEdges(bands,edges,bottom,m)+m.foot,edges,m);
  return {kind:'topology',width,height,headLines,buildings:[],titles:[],bands,boxes,edges,groups,nodes,unlinked:new Map(unlinked.length?[['topology',unlinked]]:[]),links:visibleLinks,TOP,COL:SLOT,colorMode:style.byNode?'node':'cable',nodeColors:style.colors,colorOwners:style.owners};
}
// 上游／下游：線路方向為「終端 → 節點 → 上層節點」，to 為上游。
function riserRelated(links,id){
  const up=new Set(),down=new Set(),walk=(start,next,seen)=>{const queue=[start];while(queue.length){const cur=queue.shift();for(const l of links)for(const n of next(l,cur))if(!seen.has(n)){seen.add(n);queue.push(n);}}};
  walk(id,(l,cur)=>l.from_equipment_id===cur?[l.to_equipment_id]:[],up);
  walk(id,(l,cur)=>l.to_equipment_id===cur?[l.from_equipment_id]:[],down);
  return {up,down};
}
// 在圖面上拉線時的線路方向（起點為下游、終點為上游）：影音設備依「來源 → 分配器 → 接收器 → 顯示設備」；
// 終端設備接到配線節點時終端一律為起點；其餘（交換器之間等）依拉線的方向，先選的為起點。
const RISER_AV_RANK={source:0,splitter:1,receiver:2,display:3};
function riserLinkDirection(a,b,devices,links){
  const rank=id=>RISER_AV_RANK[equipmentAvRole(devices.get(id)?.type)],ra=rank(a),rb=rank(b);
  if(ra!==undefined&&rb!==undefined&&ra!==rb)return ra>rb?[a,b]:[b,a];
  const nodes=riserNodeIds(devices,links);
  return nodes.has(a)&&!nodes.has(b)?[b,a]:[a,b];
}
const riserNumber=value=>value===null||value===undefined||value===''?null:Number(value);
const riserFormat=value=>Number(value).toLocaleString('zh-TW',{maximumFractionDigits:2});
// 工程檢核（依資料可判定的項目；資料不足時標示「無法判定」或「待確認」，不視為已確認的設計）。
// specs：Map(設備識別碼 → 規格)。PoE 以交換器直接連接、非光纖與電源線的終端設備耗電合計；機櫃以安裝於該機櫃的設備高度合計。
// 影音延長設備的傳輸距離（公尺），依原廠公布的規格；沒有列出的型號標示「無法判定」，不套用其他型號的距離。
// ATEN VS1828KIT（VS1828T 分配器＋VE1821R 接收器）：產品規格頁，2026-12-23 查核。uhd 為 4K、fhd 為 1080p；hdmi 為設備端 HDMI 線的最長距離。
const RISER_AV_MODELS=[{name:'ATEN VS1828KIT',pattern:/VS1828|VE1821/i,hdmi:3,cat5e:{uhd:30,fhd:35},cat6:{uhd:40,fhd:50}}];
function riserAvModel(device){const text=[device?.model,device?.name,device?.type].join(' ');return RISER_AV_MODELS.find(m=>m.pattern.test(text))||null;}
// 影音線路檢核：接到網路交換器、線路方向、接收器重複、傳輸距離。沒有影音設備的案場不產生任何項目。
// measured：已依型號檢查距離的網路線（不再套用網路佈線的 90 公尺）。
function riserAvChecks(devices,links){
  const out=[],measured=new Set(),device=id=>devices.get(id),role=id=>equipmentAvRole(device(id)?.type),code=id=>device(id)?.code||'?',ends=l=>[l.from_equipment_id,l.to_equipment_id];
  const model=l=>riserAvModel(device(l.from_equipment_id))||riserAvModel(device(l.to_equipment_id)),extender=id=>['splitter','receiver'].includes(role(id))||Boolean(riserAvModel(device(id)));
  const name=l=>l.cable_no||`${code(l.from_equipment_id)}→${code(l.to_equipment_id)}`,list=items=>`${items.slice(0,10).join('、')}${items.length>10?' 等':''}`;
  const own=(links||[]).filter(l=>ends(l).some(extender)),isSwitch=l=>ends(l).some(id=>riserNodeRole(device(id)?.type)==='switch')&&['','網路線'].includes(l.cable_type||'');
  // 影音設備接到網路交換器。
  const switched=own.filter(isSwitch),wrong=switched.filter(model),ask=switched.filter(l=>!model(l));
  if(wrong.length)out.push({level:'warn',title:'影音設備接到網路交換器',detail:`${list(wrong.map(name))}：${model(wrong[0]).name} 的 RJ-45 埠是分配器與接收器直接對接用，不是網路埠，請改接分配器或接收器。`});
  if(ask.length)out.push({level:'pending',title:'影音設備接到網路交換器（待確認）',detail:`${list(ask.map(name))}：多數 HDMI 延長設備的 RJ-45 不是網路埠，只有網路型（AV over IP）可接交換器，請確認型號。`});
  // 線路方向：起點為下游、終點為上游（來源 → 分配器 → 接收器 → 顯示設備，越靠近來源越上游）。
  const rank=RISER_AV_RANK,reversed=(links||[]).filter(l=>rank[role(l.from_equipment_id)]<rank[role(l.to_equipment_id)]);
  if(reversed.length)out.push({level:'pending',title:'影音線路的起點與終點相反（待確認）',detail:`${list(reversed.map(l=>`${code(l.from_equipment_id)}→${code(l.to_equipment_id)}`))}：起點請填下游、終點填上游（例如 分配器→筆電、接收器→分配器、螢幕→接收器），系統拓樸才會由筆電往下分層。`});
  // 同一台接收器接了多台顯示設備。
  const shown=new Map();for(const l of links||[])if(role(l.from_equipment_id)==='display'&&role(l.to_equipment_id)==='receiver')shown.set(l.to_equipment_id,(shown.get(l.to_equipment_id)||0)+1);
  const twice=[...shown].filter(([,n])=>n>1).map(([id,n])=>`${code(id)} ${n} 台`).sort(naturalCompare);
  if(twice.length)out.push({level:'pending',title:'影像接收器接了多台顯示設備（待確認）',detail:`${list(twice)}：接收器一般只有 1 個 HDMI 輸出，請確認配線。`});
  // 傳輸距離。
  const text=spec=>/5e/i.test(spec)?'cat5e':/cat\.?\s*-?\s*[678]|2L-?2910/i.test(spec)?'cat6':'',meters=l=>Number(l.actual_length)||0,label=l=>`${name(l)} ${riserFormat(meters(l))} 公尺`;
  const copper=own.filter(l=>l.cable_type==='網路線'&&!isSwitch(l)),far=[],only1080=[],blank=[],unknown=new Set();let good=0;
  for(const l of copper){
    const m=model(l);if(!m){for(const id of ends(l))if(extender(id))unknown.add(code(id));continue;}
    measured.add(l);if(!meters(l)){blank.push(l);continue;}
    const reach=m[text(l.cable_spec||'')||'cat5e'];
    if(meters(l)>reach.fhd)far.push(l);else if(meters(l)>reach.uhd)only1080.push(l);else good++;
  }
  const limits=items=>[...new Set(items.map(model))].map(m=>`${m.name} 用 CAT.6 最遠 4K ${m.cat6.uhd}、1080p ${m.cat6.fhd} 公尺，用 CAT.5e 最遠 4K ${m.cat5e.uhd}、1080p ${m.cat5e.fhd} 公尺`).join('；')+(items.some(l=>!text(l.cable_spec||''))?'（線材規格待設定的線路以 CAT.5e 計算）':'');
  if(far.length)out.push({level:'warn',title:'影音線路超過最遠距離',detail:`${list(far.map(label))}：${limits(far)}，請縮短線路或改用其他延長設備。`});
  if(only1080.length)out.push({level:'pending',title:'影音線路超過 4K 距離（待確認）',detail:`${list(only1080.map(label))}：只能傳 1080p；${limits(only1080)}。`});
  if(blank.length)out.push({level:'pending',title:'影音線路未填實際長度',detail:`${blank.length} 條：${list(blank.map(name))}，無法檢查傳輸距離；${limits(blank)}。`});
  if(unknown.size)out.push({level:'unknown',title:'影音傳輸距離',detail:`無法判定：${list([...unknown].sort(naturalCompare))} 的型號沒有內建距離，請在清冊填寫設備型號或依原廠規格確認。`});
  const hdmi=own.filter(l=>l.cable_type!=='網路線'&&/hdmi/i.test(l.cable_spec||'')&&model(l)&&meters(l)>model(l).hdmi);
  if(hdmi.length)out.push({level:'warn',title:'HDMI 線超過最遠距離',detail:`${list(hdmi.map(label))}：${model(hdmi[0]).name} 的 HDMI 埠到設備最長 ${model(hdmi[0]).hdmi} 公尺。`});
  if(good&&!far.length&&!only1080.length&&!blank.length&&!unknown.size)out.push({level:'ok',title:'影音傳輸距離',detail:`${good} 條線路都在 4K 傳輸距離內。`});
  return {items:out,measured};
}
function riserChecks(devices,links,specs=new Map()){
  const out=[],nodes=riserNodeIds(devices,links),linked=new Set(links.flatMap(l=>[l.from_equipment_id,l.to_equipment_id])),spec=id=>specs.get(id)||{},code=id=>devices.get(id)?.code||'?';
  const loose=[...devices.values()].filter(d=>!nodes.has(d.id)&&!linked.has(d.id)).map(d=>d.code).sort(naturalCompare);
  if(loose.length)out.push({level:'warn',title:'設備尚未指定配線目的地',detail:`${loose.length} 台：${loose.slice(0,12).join('、')}${loose.length>12?' 等':''}`});
  const noSpec=links.filter(l=>!l.cable_type||!l.cable_spec);if(noSpec.length)out.push({level:'pending',title:'線材類型或規格待設定',detail:`${noSpec.length} 條線路`});
  const ports=new Map();for(const l of links)for(const [id,port] of [[l.from_equipment_id,l.from_port],[l.to_equipment_id,l.to_port]])if(port){const key=id+'\u0000'+port.toLowerCase();ports.set(key,[...(ports.get(key)||[]),l]);}
  const dup=[...ports.entries()].filter(([,v])=>v.length>1).map(([k])=>`${devices.get(k.split('\u0000')[0])?.code||'?'} ${k.split('\u0000')[1].toUpperCase()}`);
  if(dup.length)out.push({level:'warn',title:'連接埠重複使用',detail:dup.slice(0,10).join('、')});
  // 自訂的線路編號與其他線路（含依施工規劃清冊的編號）相同。
  const numbers=new Map();for(const l of links)if(l.cable_no){const key=String(l.cable_no).toLowerCase();numbers.set(key,[...(numbers.get(key)||[]),l]);}
  const sameNo=[...numbers.values()].filter(v=>v.length>1).map(v=>v[0].cable_no);
  if(sameNo.length)out.push({level:'warn',title:'線路編號重複',detail:`${sameNo.slice(0,10).join('、')}${sameNo.length>10?' 等':''}：請修改或清除自訂的線路編號（清除後依施工規劃清冊的設備編號）。`});
  const av=riserAvChecks(devices,links);out.push(...av.items);
  const far=links.filter(l=>l.cable_type==='網路線'&&Number(l.actual_length)>90&&!av.measured.has(l));
  if(far.length)out.push({level:'warn',title:'網路線長度超過 90 公尺（待確認）',detail:`${far.map(l=>l.cable_no||devices.get(l.from_equipment_id)?.code).join('、')}：銅纜水平佈線永久鏈路一般以 90 公尺為上限（TIA-568／ISO/IEC 11801），請確認設計或改用光纖。`});
  const cross=links.filter(l=>devices.get(l.from_equipment_id)?.buildingLabel!==devices.get(l.to_equipment_id)?.buildingLabel);
  if(cross.length)out.push({level:'pending',title:'跨建築物線路（待確認）',detail:`${cross.length} 條，請確認骨幹路徑、引進管路與線材等級。`});
  const nofloor=[...devices.values()].filter(d=>d.floorLabel===UNKNOWN_FLOOR);if(nofloor.length)out.push({level:'pending',title:'樓層未設定',detail:`${nofloor.length} 台設備無法放入樓層，請填寫「所屬樓層」（例如 2F）。`});
  // PoE 供電預算。
  const poe=[...devices.values()].filter(d=>riserNumber(spec(d.id).poe_budget_watts)>0).sort((a,b)=>naturalCompare(a.code,b.code)),poeOk=[];
  if(!poe.length)out.push({level:'unknown',title:'PoE 供電預算',detail:'無法判定：尚未在「設備規格」填寫交換器的 PoE 供電預算（W）。'});
  for(const sw of poe){
    const down=[...new Map(links.filter(l=>l.to_equipment_id===sw.id&&!['光纖','電源線'].includes(l.cable_type)&&!nodes.has(l.from_equipment_id)).map(l=>[l.from_equipment_id,devices.get(l.from_equipment_id)]).filter(([,d])=>d)).values()];
    const total=down.reduce((n,d)=>n+(riserNumber(spec(d.id).power_watts)||0),0),budget=riserNumber(spec(sw.id).poe_budget_watts),missing=down.filter(d=>riserNumber(spec(d.id).power_watts)===null).length;
    if(total>budget)out.push({level:'warn',title:`PoE 供電超出預算：${sw.code}`,detail:`下游 ${down.length} 台設備耗電合計 ${riserFormat(total)} W，超過 PoE 預算 ${riserFormat(budget)} W，請調整配線或改用較大預算的交換器。`});
    else if(missing)out.push({level:'pending',title:`PoE 供電待確認：${sw.code}`,detail:`已填耗電合計 ${riserFormat(total)} W／預算 ${riserFormat(budget)} W；${missing} 台下游設備未填耗電。`});
    else poeOk.push(`${sw.code} ${riserFormat(total)}／${riserFormat(budget)} W`);
  }
  if(poeOk.length)out.push({level:'ok',title:'PoE 供電預算',detail:poeOk.join('、')});
  // 連接埠數量：連接到此設備的線路數量（含上聯）不可超過連接埠數。
  const portDevices=[...devices.values()].filter(d=>riserNumber(spec(d.id).port_count)>0).sort((a,b)=>naturalCompare(a.code,b.code)),portOk=[];
  if(!portDevices.length)out.push({level:'unknown',title:'連接埠數量',detail:'無法判定：尚未在「設備規格」填寫交換器或配線架的連接埠數。'});
  for(const d of portDevices){
    const used=links.filter(l=>l.from_equipment_id===d.id||l.to_equipment_id===d.id).reduce((n,l)=>n+Number(l.quantity||1),0),total=riserNumber(spec(d.id).port_count);
    if(used>total)out.push({level:'warn',title:`連接埠不足：${d.code}`,detail:`已配置 ${used} 條線路，超過連接埠數 ${total}。`});else portOk.push(`${d.code} ${used}／${total}`);
  }
  if(portOk.length)out.push({level:'ok',title:'連接埠數量',detail:portOk.join('、')});
  // 機櫃容量（U）。
  const racks=[...devices.values()].filter(d=>riserNumber(spec(d.id).rack_units)>0).sort((a,b)=>naturalCompare(a.code,b.code)),rackOk=[],mounted=[...specs.values()].filter(s=>s.rack_equipment_id&&devices.has(s.equipment_id));
  if(!racks.length)out.push({level:'unknown',title:'機櫃容量',detail:'無法判定：尚未在「設備規格」填寫機櫃容量（U）。'});
  for(const rack of racks){
    const inside=mounted.filter(s=>s.rack_equipment_id===rack.id),used=inside.reduce((n,s)=>n+(riserNumber(s.height_units)||0),0),total=riserNumber(spec(rack.id).rack_units),missing=inside.filter(s=>riserNumber(s.height_units)===null).length;
    if(used>total)out.push({level:'warn',title:`機櫃容量不足：${rack.code}`,detail:`安裝 ${inside.length} 台設備共 ${used}U，超過機櫃容量 ${total}U。`});
    else if(missing)out.push({level:'pending',title:`機櫃容量待確認：${rack.code}`,detail:`已用 ${used}U／${total}U；${missing} 台設備未填設備高度。`});
    else rackOk.push(`${rack.code} ${used}／${total}U`);
  }
  const noRackSize=[...new Set(mounted.map(s=>s.rack_equipment_id).filter(id=>devices.has(id)&&!(riserNumber(spec(id).rack_units)>0)))];
  if(noRackSize.length)out.push({level:'pending',title:'機櫃容量未填',detail:`${noRackSize.map(code).sort(naturalCompare).join('、')} 已安裝設備但未填機櫃容量（U）。`});
  if(rackOk.length)out.push({level:'ok',title:'機櫃容量',detail:rackOk.join('、')});
  // 光纖芯數。
  const fiber=links.filter(l=>l.cable_type==='光纖'),noCores=fiber.filter(l=>!l.fiber_cores),odd=fiber.filter(l=>l.fiber_cores&&l.fiber_cores%2===1);
  const label=l=>l.cable_no||`${code(l.from_equipment_id)}→${code(l.to_equipment_id)}`;
  if(noCores.length)out.push({level:'pending',title:'光纖芯數待設定',detail:`${noCores.length} 條光纖線路：${noCores.slice(0,10).map(label).join('、')}${noCores.length>10?' 等':''}`});
  if(odd.length)out.push({level:'pending',title:'光纖芯數為奇數（待確認）',detail:`${odd.map(l=>`${label(l)} ${l.fiber_cores} 芯`).slice(0,10).join('、')}：光纖一般成對收發使用，請確認芯數。`});
  if(fiber.length&&!noCores.length&&!odd.length)out.push({level:'ok',title:'光纖芯數',detail:`${fiber.length} 條光纖已設定芯數，合計 ${fiber.reduce((n,l)=>n+Number(l.fiber_cores)*Number(l.quantity||1),0)} 芯。`});
  const order={warn:0,pending:1,unknown:2,ok:3};
  return out.map((c,i)=>[c,i]).sort((a,b)=>order[a[0].level]-order[b[0].level]||a[1]-b[1]).map(([c])=>c);
}
// 設備規格檢查（與資料庫條件一致），空白表示未填。
function riserSpecProblem(row){
  for(const [field,label,min,max,integer] of RISER_SPEC_FIELDS){
    const value=row?.[field];if(value===''||value===null||value===undefined)continue;const n=Number(value);
    if(!Number.isFinite(n)||n<min||n>max||integer&&!Number.isInteger(n))return `${label}須為 ${min} 至 ${max}${integer?' 的整數':''}。`;
  }
  if(String(row?.note||'').length>500)return '規格備註最多 500 字。';
  return '';
}
// 資料指紋：設備、線路、規格與版面版本相同時一致，用於標示圖面版本是否與目前資料不同（非安全用途）。
function riserHash(text){
  let h1=0xdeadbeef,h2=0x41c6ce57;
  for(let i=0;i<text.length;i++){const ch=text.charCodeAt(i);h1=Math.imul(h1^ch,2654435761);h2=Math.imul(h2^ch,1597334677);}
  h1=Math.imul(h1^(h1>>>16),2246822507)^Math.imul(h2^(h2>>>13),3266489909);h2=Math.imul(h2^(h2>>>16),2246822507)^Math.imul(h1^(h1>>>13),3266489909);
  return (h2>>>0).toString(16).padStart(8,'0')+(h1>>>0).toString(16).padStart(8,'0');
}
function riserFingerprint(devices,links,specs,layoutVersion){
  const byFirst=(a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0;
  return riserHash(JSON.stringify([[...devices.values()].map(d=>[d.id,d.code,d.name||'',d.type||'',d.model||'',d.buildingLabel,d.floorLabel,d.location||'']).sort(byFirst),
    links.map(l=>[l.id,l.row_version]).sort(byFirst),[...specs.values()].map(s=>[s.equipment_id,s.row_version]).sort(byFirst),layoutVersion??0]));
}
// 文字寬度估計（用於圖面寬度與方框文字換行）：中日韓與全形字等於字級，其餘依字元類別取思源黑體與微軟正黑體中較寬的約略值，寧可略寬也不讓文字超出方框。
function riserTextWidth(text,size,bold=false){
  let w=0;for(const ch of String(text))w+=ch.codePointAt(0)>0x1fff||ch==='×'?1:(ch===' '?0.26:/[0-9]/.test(ch)?0.6:/[MWmw@%]/.test(ch)?1:/[A-HJ-Z]/.test(ch)?0.72:/[ijlftrI.,:;!|'/()[\]-]/.test(ch)?0.44:0.63)*(bold?1.04:1);
  return Math.ceil(w*size);
}
// SVG：icons 為「圖示網址 → data URL」時，圖示只內嵌一次（defs），其餘以 use 引用，控制圖面大小。
// 圖面寬度至少容納標題、說明與圖例，設備少的系統拓樸不會把標題與圖例切掉。
// editing：調整版面時加上方框右下角的大小控點（data-riser-resize）與線路中段的拖曳控點（data-riser-route，axis 為拖曳方向）；
// selectedEdge：點選的線路加上醒目底色。輸出與儲存的圖面版本不含控點。
// moveTitles：建築物名稱可拖曳調整左右順序（data-riser-title）。
// 字級只設在最外層（RISER_FONT），所有文字大小一致；線路標籤與連接埠畫在所有線路之上並加上底色外框，線路經過時仍看得清楚。
function riserSvg(layout,{title='',heading=RISER_VIEWS.riser,selected=null,related=null,icons={},selectedEdge=null,editing=false,moveTitles=false}={}){
  const {bands,boxes,edges}=layout,now=new Date().toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
  const F=RISER_FONT,G=RISER_GEOMETRY,bold=text=>riserTextWidth(text,F,true),plain=text=>riserTextWidth(text,F),halo=' stroke="#fbfaf5" stroke-width="6" stroke-linejoin="round" paint-order="stroke"';
  const headline=`${title}｜${heading}`,summary=`產生時間 ${now}｜設備 ${layout.nodes.length} 個節點、${[...layout.groups.values()].reduce((n,g)=>n+g.devices.length,0)} 台終端｜線路 ${layout.links.length} 條`,notice='系統產生之規劃輔助圖，非正式施工圖或竣工圖',intro=layout.headLines===2?[summary,notice]:[`${summary}｜${notice}`];
  const dim=id=>selected&&related&&!(id===selected||related.up.has(id)||related.down.has(id)),used=new Map();
  const icon=(d,x,y)=>{
    const url=equipmentDeviceIconUrl(d?.type);
    if(icons[url]){if(!used.has(url))used.set(url,'riser-icon-'+used.size);const id=used.get(url);return `<use href="#${id}" xlink:href="#${id}" x="${x}" y="${y}"/>`;}
    return `<image href="${esc(url)}" x="${x}" y="${y}" width="${G.icon}" height="${G.icon}"/>`;
  };
  // 線路依交換器上色時：交換器方框左側加同色色條、終端設備群組外框用所接交換器的顏色，線路標籤用文字色（標籤已標示交換器編號）。
  const byNode=layout.colorMode==='node',nodeColor=id=>byNode?layout.nodeColors?.get(id)||'':'';
  // 圖例：依交換器時列出圖面線路連接的交換器（顏色＋編號，寬度不足時換行），依線材時列出線材類型；最後為未施工（虛線）。
  const legendTypes=[...new Set(edges.map(e=>e.links[0]?.cable_type||''))].filter(Boolean);
  const legendNode=id=>{const owner=layout.colorOwners?.get(id);return owner?[owner.id,owner.code]:[id,boxes.get(id)?.device?.code||''];};
  const legendItems=[...(byNode?[...new Map(edges.map(e=>legendNode(e.to))).entries()].filter(([id,text])=>text&&nodeColor(id)).sort((a,b)=>naturalCompare(a[1],b[1])).map(([id,text])=>({color:nodeColor(id),text}))
    :(legendTypes.length?legendTypes:['網路線','光纖']).map(t=>({color:cableColor(t),text:t}))),{color:'#5b6b74',text:'未施工（虛線）',dash:true}];
  // 圖例依序為說明、線路顏色、方框種類，由左到右排成一列，圖面較窄時換列。
  const legend=[{text:`圖例${byNode?'（線路顏色＝連接的交換器，交換器方框左側為同色色條）':''}`,title:true},...legendItems,
    {text:'配線節點（機房／機櫃／交換器）',look:'fill="#eef0e8" stroke="#5b6b74"'},{text:'終端設備群組',look:'fill="#eaf2fd" stroke="#2f6fd6"'},{text:'尚未指定配線目的地',look:'fill="#fff6e6" stroke="#c76b12" stroke-dasharray="5 4"'}];
  const ROW=RISER_LINE+3,itemWidth=item=>item.title?bold(item.text)+24:74+plain(item.text);
  const width=Math.max(layout.width,48+bold(headline),...intro.map(text=>48+plain(text)),...legend.map(item=>24+itemWidth(item)));
  const legendRows=[[]];let rowUsed=0;
  for(const item of legend){const w=itemWidth(item);if(legendRows.at(-1).length&&rowUsed+w>width-24){legendRows.push([]);rowUsed=0;}legendRows.at(-1).push(item);rowUsed+=w;}
  const legendExtra=(legendRows.length-1)*ROW,height=layout.height+legendExtra;
  const parts=[`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="'Noto Sans TC',sans-serif" font-size="${F}" class="riser-svg">`,
    `<rect width="${width}" height="${height}" fill="#fffefa"/>`,
    `<text x="24" y="38" font-weight="700" fill="#303b34">${esc(headline)}</text>`,
    ...intro.map((text,i)=>`<text x="24" y="${72+i*G.line}" fill="#66715b">${esc(text)}</text>`)];
  for(const band of bands)parts.push(`<rect x="0" y="${band.y}" width="${width}" height="${band.h}" fill="${bands.indexOf(band)%2?'#f7f6ef':'#fbfaf5'}"/><line x1="0" x2="${width}" y1="${band.y+band.h}" y2="${band.y+band.h}" stroke="#c8ccbc" stroke-dasharray="6 5"/>`);
  // 棟別標題畫在底色之上：方框移到標題以上的高度時，底色往上延伸也不會蓋住標題。
  for(const t of layout.titles)parts.push(`<text x="${t.x}" y="${t.y}" font-weight="700" fill="#4b6047"${moveTitles&&layout.titles.length>1?` data-riser-title="${esc(t.text)}"`:''}>${esc(t.text)}</text>`);
  const texts=[];
  for(const e of edges){
    // 線材標籤放在各線路指定的空隙（labelAt：昇位圖在方框旁、系統拓樸在下游方框上方），沒有指定時放在線路中段。
    const op=dim(e.from)&&dim(e.to)?0.18:1,pts=e.points.map(p=>p.join(',')).join(' '),[mx,my]=e.points[Math.max(0,Math.ceil(e.points.length/2)-1)]||e.points[0],[lx,ly]=e.labelAt||[mx+6,my-6];
    parts.push(`<g data-riser-edge="${esc(e.id)}" opacity="${op}"><polyline points="${pts}" fill="none" stroke="transparent" stroke-width="14"/>${e.id===selectedEdge?`<polyline points="${pts}" fill="none" stroke="#c76b12" stroke-opacity="0.35" stroke-width="10" stroke-linejoin="round"/>`:''}<polyline points="${pts}" fill="none" stroke="${e.color}" stroke-width="${e.kind==='trunk'?3.5:2.5}" ${e.status==='pending'?'stroke-dasharray="7 5"':''}/></g>`);
    texts.push(`<g data-riser-edge="${esc(e.id)}" data-riser-label="" opacity="${op}"${halo}><text x="${lx}" y="${ly}" fill="${byNode?'#303b34':e.color}">${(e.labelLines||[e.label]).map((text,i)=>i?`<tspan x="${lx}" y="${ly+i*G.line}">${esc(text)}</tspan>`:esc(text)).join('')}</text>${(e.ports||[]).map(p=>`<text x="${p.x}" y="${p.y}" fill="#4f5a49"${p.anchor?` text-anchor="${p.anchor}"`:''}>${esc(p.text)}</text>`).join('')}</g>`);
  }
  parts.push(...texts);
  // 樓層（層級）標示畫在線路之上並襯底色：左側骨幹線路多時仍看得到樓層；不攔截點選，線路照常可選取。
  bands.forEach((band,i)=>parts.push(`<g pointer-events="none"><rect x="10" y="${band.y+5}" width="${bold(band.floor)+8}" height="${G.line}" fill="${i%2?'#f7f6ef':'#fbfaf5'}"/><text x="14" y="${band.y+30}" font-weight="700" fill="#303b34">${esc(band.floor)}</text></g>`));
  for(const box of boxes.values()){
    const op=box.kind==='group'?(box.group.devices.every(d=>dim(d.id))?0.25:1):box.kind==='node'&&dim(box.id)?0.25:1;
    // 方框文字依 riserBoxContent 換行（方框已依行數加高、寬度依最長的一行）。
    const lines=box.lines||riserBoxContent({...box}).lines,role=r=>lines.filter(l=>l.role===r);
    // 調整版面：右下角的大小控點（拖曳調整寬高，雙擊還原自動大小）。
    const grip=editing?`<g class="riser-resize-handle" data-riser-resize="${esc(box.id)}"><rect x="${box.x+box.w-14}" y="${box.y+box.h-14}" width="14" height="14" rx="3" fill="#fff" stroke="#2f6fd6" stroke-width="1.5"/><path d="M${box.x+box.w-10} ${box.y+box.h-3}L${box.x+box.w-3} ${box.y+box.h-10}M${box.x+box.w-6} ${box.y+box.h-3}L${box.x+box.w-3} ${box.y+box.h-6}" stroke="#2f6fd6" stroke-width="1.5"/></g>`:'';
    if(box.kind==='node'){const d=box.device;parts.push(`<g data-riser-device="${esc(d.id)}" data-riser-box="${esc(box.id)}" opacity="${op}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="6" fill="#eef0e8" stroke="${selected===d.id?'#c76b12':'#5b6b74'}" stroke-width="${selected===d.id?3:1.5}"/>${nodeColor(d.id)?`<rect x="${box.x+2}" y="${box.y+3}" width="5" height="${box.h-6}" rx="2" fill="${nodeColor(d.id)}"/>`:''}${icon(d,box.x+11,box.y+8)}${riserTextLines(box,role('title'),'',' font-weight="700" fill="#303b34"')}${riserTextLines(box,role('sub'),'',' fill="#66715b"')}${grip}</g>`);}
    else if(box.kind==='group'){const g=box.group,d=g.devices[0];parts.push(`<g data-riser-group="${esc(g.key)}" data-riser-box="${esc(box.id)}" opacity="${op}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="8" fill="#eaf2fd" stroke="${g.devices.some(x=>x.id===selected)?'#c76b12':nodeColor(g.target)||'#2f6fd6'}" stroke-width="${byNode?2:1.5}"/>${icon(d,box.x+10,box.y+8)}${riserTextLines(box,role('title'),'',' font-weight="700" fill="#1f4f9a"')}${riserTextLines(box,role('sub'),'',' fill="#4b5d73"')}`);
      // 展開的設備清單：每台設備一個 text（點選即選取該設備），名稱換行的各行為 tspan。
      if(box.open){const rows=role('row');rows.forEach((l,i)=>{if(!l.first)return;let j=i+1;while(j<rows.length&&!rows[j].first)j++;
        parts.push(riserTextLines(box,rows.slice(i,j),` data-riser-device="${esc(l.device)}"`,` fill="${l.device===selected?'#c76b12':'#303b34'}"`));});}
      parts.push(grip+'</g>');}
    else parts.push(`<g data-riser-unlinked="${esc(box.id)}" data-riser-box="${esc(box.id)}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="8" fill="#fff6e6" stroke="#c76b12" stroke-dasharray="5 4"/>${riserTextLines(box,role('title'),'',' font-weight="700" fill="#8a4a0c"')}${riserTextLines(box,role('sub'),'',' fill="#8a4a0c"')}${grip}</g>`);
  }
  // 移到其他樓層高度的方框：旁邊標示設備實際的樓層（節點在右上方、群組在右下方，不與線路標籤重疊），避免誤認為底色所示的樓層。
  if(layout.kind==='riser')for(const box of boxes.values())if(box.offBand)parts.push(`<text data-riser-floor-tag="" pointer-events="none" x="${box.x+box.w}" y="${box.kind==='node'?box.y-8:box.y+box.h+F}" text-anchor="end" font-weight="700" fill="#8a4a0c"${halo}>${esc(box.band)}</text>`);
  // 調整版面：線路各轉折段的拖曳控點畫在最上層（點選控點即選取該線路，拖曳則移動該段）。
  if(editing)for(const e of edges)for(const h of e.handles||[]){
    const [x1,y1]=h.a,[x2,y2]=h.b,cx=(x1+x2)/2,cy=(y1+y2)/2;
    parts.push(`<g class="riser-route-handle riser-route-${h.axis}" data-riser-edge="${esc(e.id)}" data-riser-route="${esc(e.id)}" data-axis="${h.axis}" data-seg="${h.index}" data-segs="${e.segs}"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="transparent" stroke-width="14"/><circle cx="${cx}" cy="${cy}" r="6" fill="#fff" stroke="${e.id===selectedEdge?'#c76b12':e.color}" stroke-width="2.5"/></g>`);
  }
  parts.push(`<g transform="translate(24 ${height-G.foot+40-legendExtra})" data-riser-legend="">`);
  legendRows.forEach((row,r)=>{let lx=0;const y=ROW*r;
    for(const item of row){
      parts.push(item.title?`<text x="0" y="${y}" font-weight="700" fill="#303b34">${item.text}</text>`
        :(item.look?`<rect x="${lx}" y="${y-20}" width="34" height="23" rx="4" ${item.look}/>`:`<line x1="${lx}" x2="${lx+34}" y1="${y-9}" y2="${y-9}" stroke="${item.color}" stroke-width="${item.dash?2.5:3}" ${item.dash?'stroke-dasharray="7 5"':''}/>`)+`<text x="${lx+42}" y="${y}" fill="#303b34">${esc(item.text)}</text>`);
      lx+=itemWidth(item);
    }});
  parts.push('</g>');
  if(used.size)parts.splice(1,0,`<defs>${[...used].map(([url,id])=>`<image id="${id}" href="${esc(icons[url])}" xlink:href="${esc(icons[url])}" width="${G.icon}" height="${G.icon}"/>`).join('')}</defs>`);
  parts.push('</svg>');return parts.join('');
}

// onClose：視窗關閉後呼叫（新分頁開啟時用來還原分頁標題與網址）。
async function openConstructionRiser(projectId,{onClose}={}){
  const dialog=document.createElement('dialog');dialog.className='matrix-import-dialog roster-v2 riser-dialog';dialog.setAttribute('aria-label','弱電工程昇位圖與線路');
  const tabs=[['diagram','昇位圖'],['topology','系統拓樸'],['links','線路清冊與配線設定'],['specs','設備規格'],['checks','工程檢核'],['versions','圖面版本']];
  dialog.innerHTML=`<header class="roster-head"><div><h2>弱電工程昇位圖與線路</h2><p>由施工規劃清冊（設備與配線節點）、線路與設備規格自動產生；修改設備編號、樓層、配線或規格後重新產生即反映。</p></div><button type="button" class="roster-close" data-riser-close aria-label="關閉">×</button></header>
    <div class="roster-scroll"><div class="roster-item-chips" role="tablist">${tabs.map(([key,label],i)=>`<button type="button" class="outline" data-riser-tab="${key}" aria-pressed="${i===0}">${label}</button>`).join('')}</div>
    <div data-riser-body></div></div><output class="roster-status" role="status" aria-live="polite"></output>`;
  document.body.append(dialog);dialog.showModal();
  const body=dialog.querySelector('[data-riser-body]'),status=dialog.querySelector('output');
  let plans=[],devices=new Map(),links=[],specs=new Map(),layoutState={overrides:{},row_version:null},versions=[],canManage=false,tab='diagram',filters={building:'',floor:'',system:''},expanded=new Set(),
    selected=null,selectedEdge=null,busy=false,editingLink=null,editLayout=false,pending={},specDraft=new Map(),specFilter={type:'',floor:'',search:'',nodes:false},iconCache=null,suppressClickAt=0,
    linkImport=null,linkImportOpen=false,linkExportOpen=false,codeHistory=[],nodeLinkEdit=null;
  // nodeLinkEdit：圖面上正在設定的交換器連接 {node:選取的節點, link:線路識別碼（空白為新增）}。
  // 圖面檢視與工程圖相同（共用 drawingFit／drawingZoomAt／toggleDrawingFullscreen）：適應視窗置中、滾輪或雙指縮放、拖曳移動，
  // 全螢幕包含工具列與調整版面。檢視區在昇位圖／系統拓樸分頁內保留，重畫圖面時不中斷全螢幕，也保留縮放位置。
  const viewer={host:null,viewport:null,stage:null,layout:null,zoom:{scale:1,x:0,y:0,fit:0,width:0,height:0,maxScale:4},autoFit:true,resize:null};let boxDrag=null,handleDrag=null,titleDrag=null;
  // 調整版面的方框大小：sizeBox 為點選的圖塊；sizeTarget 為套用對象（box 為點選的圖塊，或同類、全部的圖塊）；sizeNote 為套用結果的說明。
  let sizeBox=null,sizeTarget='box',sizeNote='';
  // 直接拖曳（不需進入「調整版面」）：放開後自動儲存；moves 為可復原的移動（最近 50 次），moveNote 顯示在圖面標題旁，layoutSaving 為進行中的儲存。
  let moves=[],moveNote='',moveMessage='',layoutSaving=null,layoutDirty=false;
  // 在圖面上拉線：linkMode 為拉線模式；linkFrom 為已點選的第一個圖塊；linkDrag 為進行中的拖曳；
  // drawLink 為已選好兩端、正在填寫的線路 {a, b:{box 圖塊, ids 圖塊內的設備, id 選定的設備（'*' 為整組）}, swap 對調方向, values 已填的欄位}。
  let linkMode=false,linkFrom=null,linkDrag=null,drawLink=null;
  const project=byId(state.projects,projectId);
  async function load(){
    // 設備編號異動紀錄：線路編號依清冊時，修改過編號的設備沿用新編號（讀取失敗時只比對目前編號）。
    const [data,riser,codes]=await Promise.all([apiRequest({method:'GET',scope:'construction_plans',projectId}),apiRequest({method:'GET',scope:'construction_riser',projectId}),
      apiRequest({method:'GET',scope:'construction_equipment_history',projectId}).catch(()=>({history:[]}))]);
    if(!dialog.open)return;mergeConstructionContext(data,projectId);codeHistory=codes?.history||[];
    plans=(data.construction_plans||[]).filter(p=>p.project_id===projectId);devices=riserDevices(plans);links=riserEffectiveLinks(riser.links,plans,devices,codeHistory);
    specs=new Map((riser.specs||[]).map(s=>[s.equipment_id,s]));layoutState={overrides:riserLoadOverrides(devices,links,riser.layout?.overrides),row_version:riser.layout?.row_version??null};
    versions=riser.versions||[];canManage=Boolean(riser.can_manage);refreshLinkImport();render();
  }
  // Excel 匯入線路清冊：保留讀到的工作表列，每次重新讀取資料後依最新的線路與清冊重新比對，預覽一律反映目前資料。
  function refreshLinkImport(){
    if(!linkImport?.rows)return;
    try{linkImport.result=riserImportLinks(linkImport.rows,{links,devices,plans,history:codeHistory});linkImport.error='';}catch(error){linkImport.result=null;linkImport.error=error.message;}
  }
  const code=id=>devices.get(id)?.code||'（已移除的設備）';
  const options=(list,value,empty)=>`${empty?`<option value="">${esc(empty)}</option>`:''}${list.map(([v,t])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(t)}</option>`).join('')}`;
  const deviceOptions=(value,filter=()=>true,empty='請選擇設備')=>`${empty?`<option value="">${esc(empty)}</option>`:''}${riserDeviceOptionsHtml([...devices.values()].filter(filter),value)}`;
  const buildingList=()=>[...new Set([...devices.values()].map(d=>d.buildingLabel))].sort((a,b)=>a===UNKNOWN_BUILDING?1:b===UNKNOWN_BUILDING?-1:naturalCompare(a,b));
  const floorList=()=>[...new Set([...devices.values()].map(d=>d.floorLabel))].sort((x,y)=>floorRank(y)-floorRank(x));
  const typeList=()=>[...new Set([...devices.values()].map(d=>d.type||'未填類型'))].sort();
  // 施工子項目（線路可關聯配管、配線、測試等子項目）：取自此案施工規劃。
  const planItems=()=>plans.flatMap(p=>(p.items||[]).map(i=>({id:i.id,label:`${p.content}／${i.title}`})));
  const itemLabel=id=>planItems().find(i=>i.id===id)?.label||'（已移除的子項目）';
  // 線路的子項目與狀態標示來源：依施工規劃清冊／依設備進度（自動）或手動。
  // 子項目以標籤逐一顯示（主項目名稱本身可能含「、」，不以頓號串接）。
  const linkItemsText=l=>`${(l.construction_item_ids||[]).map(id=>`<span class="roster-chip">${esc(itemLabel(id))}</span>`).join('')||'—'}${l.items_source==='roster'?'<small>依施工規劃清冊</small>':''}`;
  const linkStatusText=l=>`${CABLE_STATUS[l.status]}${l.status_source==='progress'?'<small>依設備進度</small>':''}`;
  const linkNoText=l=>`${esc(l.cable_no||'—')}${l.cable_no_source==='roster'?'<small>依施工規劃清冊</small>':''}`;
  // 線路編號欄位：自訂編號才填入，依清冊的編號顯示為提示（留空即依清冊）。
  const cableNoField=l=>`<label>線路編號（留空依施工規劃清冊）<input name="cable_no" maxlength="80" value="${esc(l?.cable_no_source==='custom'?l.cable_no:'')}" placeholder="${esc(l?.cable_no_source==='roster'?l.cable_no:'起點設備編號')}"></label>`;
  // 光纖芯數只在線材類型選「光纖」時顯示與送出（syncFiberFields 依選擇切換）；其他線材送出空白。
  const fiberCoresField=(l,cableType=l?.cable_type||'')=>`<label data-fiber-only ${cableType==='光纖'?'':'hidden'}>光纖芯數<input name="fiber_cores" type="number" min="1" max="1000" step="1" value="${esc(l?.fiber_cores??'')}"></label>`;
  const actualLengthField=l=>`<label>實際長度（公尺）<input name="actual_length" type="number" min="0" max="100000" step="0.01" inputmode="decimal" value="${esc(l?.actual_length??'')}"></label>`;
  function syncFiberFields(form){const fiber=form.elements.namedItem('cable_type')?.value==='光纖';for(const el of form.querySelectorAll('[data-fiber-only]'))el.hidden=!fiber;}
  const fiberCores=form=>form.elements.namedItem('cable_type')?.value==='光纖'?form.elements.namedItem('fiber_cores')?.value.trim()||'':'';
  // 施工子項目與狀態依施工規劃清冊與設備施工進度（riserLinkWork），線路表單不再填寫，只說明目前的結果。
  const workHint=l=>esc(`施工子項目與施工狀態依施工規劃清冊與設備施工進度自動同步，不需在此填寫${l?`（目前：${(l.construction_item_ids||[]).map(id=>`「${itemLabel(id)}」`).join('')||'沒有子項目'}，${CABLE_STATUS[l.status]}）`:''}。`
    +(l&&l.items_source!=='roster'?'起點設備尚未在施工規劃清冊指派施工子項目，指派後狀態會依設備施工進度更新。':''));
  // 單筆新增與在圖面上拉線共用的線路欄位。l 為欄位的值（修改的線路，或拉線表單已填的欄位）；saved 為已存在的線路；
  // many 為一次建立多條，不填只屬於單一線路的編號與實際長度。
  const linkFields=(l,{saved=l,many=false}={})=>`<label>線材類型<select name="cable_type">${options(CABLE_TYPES.map(t=>[t,t]),l?.cable_type||'','待設定')}</select></label><label>線材規格<input name="cable_spec" maxlength="120" value="${esc(l?.cable_spec||'')}"></label>
        ${many?'':cableNoField(l)}<label>所屬系統<input name="system" maxlength="80" value="${esc(l?.system||'')}"></label>
        <label>數量<input name="quantity" type="number" min="1" max="1000" value="${esc(l?.quantity||1)}"></label>${fiberCoresField(l)}
        ${many?'':actualLengthField(l)}
        <p class="form-sync-hint span-all">${workHint(saved)}</p>
        <label class="span-all">備註<input name="note" maxlength="1000" value="${esc(l?.note||'')}"></label>`;
  // 表單填寫的編號：依清冊時存空白；自訂編號不可與其他線路（含依清冊的編號）相同。
  function formCableNo(value,fromId,linkId){
    const no=riserCustomCableNo(value,devices.get(fromId),codeHistory),clash=no&&links.find(x=>x.id!==linkId&&String(x.cable_no||'').toLowerCase()===no.toLowerCase());
    if(clash)throw Error(`線路編號 ${no} 已用於 ${code(clash.from_equipment_id)} → ${code(clash.to_equipment_id)}，請改用其他編號或留空依施工規劃清冊。`);
    return no;
  }
  const rackDevices=()=>[...devices.values()].filter(d=>equipmentIconKey(d.type)==='rack'||riserNumber(specs.get(d.id)?.rack_units)>0).sort((a,b)=>naturalCompare(a.code,b.code));
  const isView=()=>tab==='diagram'||tab==='topology',viewKey=()=>tab==='topology'?'topology':'riser',prefix=()=>tab==='topology'?'topo:':'';
  const buildLayout=(view,overrides)=>view==='topology'?riserTopology(devices,links,{system:filters.system,expanded,overrides,colorMode:riserColorMode}):riserLayout(devices,links,{...filters,expanded,overrides,colorMode:riserColorMode});
  const fingerprint=()=>riserFingerprint(devices,links,specs,layoutState.row_version);
  const time=value=>value?new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'';
  // 篩選列與輸出（不在全螢幕範圍內）；輸出區的展開狀態在重畫時保留。
  function diagramBar(view,outputOpen){
    const buildings=[...new Set([...devices.values()].map(d=>d.buildingLabel))].sort(naturalCompare),systems=[...new Set(links.map(l=>l.system).filter(Boolean))].sort();
    return `${view==='riser'?`<label>建築物<select data-riser-filter="building">${options(buildings.map(b=>[b,b]),filters.building,'全部建築物')}</select></label>
      <label>樓層<select data-riser-filter="floor">${options(floorList().map(f=>[f,f]),filters.floor,'全部樓層')}</select></label>`:''}<label>所屬系統<select data-riser-filter="system">${options(systems.map(s=>[s,s]),filters.system,'全部系統')}</select></label>
      <label>線路顏色<select data-riser-color>${options(RISER_COLOR_MODES,riserColorMode)}</select></label>
      <label>搜尋設備<input type="search" data-riser-search placeholder="設備編號或名稱" list="riserDeviceList"></label><datalist id="riserDeviceList">${[...devices.values()].map(d=>`<option value="${esc(d.code)}">`).join('')}</datalist>
      <details class="riser-output" ${outputOpen?'open':''}><summary>圖面尺寸與輸出</summary><div class="construction-plan-actions"><label>圖面尺寸<select data-riser-paper>${options(RISER_PAPERS,'A3')}</select></label><button type="button" class="outline" data-riser-export="svg">下載 SVG</button><button type="button" class="outline" data-riser-export="png">下載 PNG</button><button type="button" class="outline" data-riser-export="print">列印／PDF</button></div></details>`;
  }
  // 檢視區外框（與工程圖檢視相同的工具列、檢視區與全螢幕範圍），只在切換昇位圖／系統拓樸時建立。
  const viewerShell=view=>`<div class="drawing-filter-bar riser-toolbar" data-riser-bar></div>
    <section class="riser-viewer" data-riser-viewer data-view="${view}"><div class="construction-drawing-toolbar drawing-viewer-toolbar" data-riser-tools></div><div data-riser-layout-bar></div>
      <div class="drawing-viewport riser-canvas" data-riser-canvas tabindex="0" aria-label="${esc(RISER_VIEWS[view])}：滾輪或雙指縮放，拖曳移動"><div class="drawing-stage riser-stage"></div></div>
      <p class="form-sync-hint" data-riser-empty hidden>尚無可繪製的設備。請在施工規劃清冊建立設備與配線節點（例如網路機櫃、PoE 交換器），並在「線路清冊與配線設定」設定配線目的地。</p>
      <div class="riser-info" data-riser-info></div></section>`;
  const isFullscreen=()=>Boolean(viewer.host&&(document.fullscreenElement===viewer.host||viewer.host.classList.contains('is-pseudo-fullscreen')));
  function viewerTools(view){
    const moved=Object.keys(layoutState.overrides).some(k=>view==='topology'?k.startsWith('topo:'):!k.startsWith('topo:'));
    // 調整版面的結果寫在視窗下方的狀態列；全螢幕時看不到狀態列，改寫在標題旁。
    const note=editLayout?isFullscreen()&&sizeNote||'':moveNote||(moved?'已套用手動調整的版面。':'');
    return `<h3>${esc(RISER_VIEWS[view])}<small data-riser-note>${esc(note)}</small></h3>
      <div class="drawing-zoom-controls" role="group" aria-label="${esc(RISER_VIEWS[view])}工具">${canManage&&!editLayout?linkMode?'<button type="button" class="outline" data-riser-link-mode="off">結束拉線</button>':`${lastMove()<0?'':'<button type="button" class="outline" data-riser-undo>復原移動</button>'}<button type="button" class="outline" data-riser-link-mode="on">新增線路</button><button type="button" class="outline" data-riser-layout="edit">調整版面</button>`:''}<button type="button" class="outline" data-riser-zoom="out" aria-label="縮小">－</button><output data-zoom-level>100%</output><button type="button" class="outline" data-riser-zoom="in" aria-label="放大">＋</button><button type="button" class="outline" data-riser-zoom="fit">適應視窗</button><button type="button" class="outline" data-riser-zoom="reset">重設視角</button><button type="button" class="outline" data-riser-full>${isFullscreen()?'離開全螢幕':'全螢幕'}</button></div>`;
  }
  // 方框名稱（線路工具顯示起點、終點）：設備編號或群組的編號範圍。
  const boxName=(layout,id)=>devices.get(id)?.code||(layout.groups.get(id)?riserGroupLabel(layout.groups.get(id).devices.map(d=>d.code)):'');
  // 調整版面工具列：儲存與方框大小一列、建築物順序一列（操作說明在下方狀態列，全螢幕看不到狀態列時寫在工具列）；點選線路後，方框大小的位置改為該線路的接點邊（自動或上／右／下／左）與還原。
  function layoutBar(layout){
    if(canManage&&linkMode)return `<div class="construction-plan-actions riser-layout-tools"><span class="form-sync-hint">${linkFrom?`已選 <strong>${esc(endName(linkFrom))}</strong>，請點選要連接的另一個圖塊（可先拖曳空白處或縮放找到它）。`:'新增線路：在圖塊上按住並拖曳到另一個圖塊放開；也可依序點選兩個圖塊（手機、平板適用）。展開的群組可直接選其中一台設備。'}</span>${linkFrom?'<button type="button" class="outline" data-draw-link-clear>重新選擇</button>':''}</div>`;
    if(!canManage||!editLayout)return '';
    const edge=selectedEdge&&layout.edges.find(e=>e.id===selectedEdge&&e.route),o=edge?pending[prefix()+'edge:'+edge.id]||{}:{};
    const side=(end,auto)=>`<label>${end==='from'?'起點':'終點'}接在<select data-riser-side="${end}">${[['',`自動（${RISER_SIDE_LABELS[auto]}邊）`],...RISER_SIDES.map(s=>[s,RISER_SIDE_LABELS[s]+'邊'])].map(([v,t])=>`<option value="${v}" ${v===(o[end]||'')?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
    return `<div class="construction-plan-actions riser-layout-tools">${isFullscreen()?'<span class="form-sync-hint">拖曳方框移動，點選方框輸入寬高；點選線路改接點，拖曳圓點移動轉折；拖曳建築物名稱換順序。</span>':''}<button type="button" class="primary" data-riser-layout="save">儲存版面</button><button type="button" class="outline" data-riser-layout="reset">還原自動排列</button><button type="button" class="outline" data-riser-layout="cancel">取消</button>`
      +(edge?`<div class="construction-plan-actions riser-route-tools" data-riser-route-tools><strong>線路 ${esc(boxName(layout,edge.from))} → ${esc(boxName(layout,edge.to))}</strong>${side('from',edge.route.sides[0])}${side('to',edge.route.sides[1])}<button type="button" class="outline" data-riser-route-reset>還原這條線路</button><button type="button" class="outline" data-riser-route-close>取消選取</button></div>`:sizeTool(layout))+'</div>'+buildingTool();
  }
  // 方框大小：點選圖上的方框後輸入寬、高，或一次套用到同類或全部的方框（空白為不變更）。數值與圖面的格線同單位；高度不足時依文字加高。
  const sizeTargets=layout=>{
    const all=[...layout.boxes.values()],of=kind=>all.filter(b=>b.kind===kind).map(b=>b.id),box=layout.boxes.get(sizeBox);
    return [['box',box?`點選的方框 ${sizeName(layout,box.id)}`:'請點選圖上的方框',box?[box.id]:[]],...[['node','全部配線節點'],['group','全部終端設備群組'],['unlinked','全部未配線的方框']].map(([kind,label])=>[kind,label,of(kind)]).filter(([,,ids])=>ids.length),['all','圖上全部方框',all.map(b=>b.id)]]
      .map(([key,label,ids])=>({key,label:key==='box'?label:`${label}（${ids.length} 個）`,ids}));
  };
  const sizeName=(layout,id)=>boxName(layout,id)||'尚未指定配線目的地的設備';
  function sizeTool(layout){
    const list=sizeTargets(layout);if(!list.some(t=>t.key===sizeTarget))sizeTarget='box';
    const box=sizeTarget==='box'?layout.boxes.get(sizeBox):null,none=sizeTarget==='box'&&!box,field=(name,label,min,max,value)=>`<label>${label}<input name="${name}" type="number" min="${min}" max="${max}" step="1" inputmode="numeric" value="${value??''}" placeholder="${min}～${max}" ${none?'disabled':''}></label>`;
    return `<form class="construction-plan-actions riser-route-tools" data-riser-size-form><strong>方框大小</strong><select name="target" data-riser-size-target aria-label="要調整大小的方框">${options(list.map(t=>[t.key,t.label]),sizeTarget)}</select>
      ${field('width','寬',RISER_SIZE.minW,RISER_SIZE.maxW,box?.w)}${field('height','高',RISER_GEOMETRY.nodeH,RISER_SIZE.maxH,box?.h)}<button class="outline" ${none?'disabled':''}>套用大小</button><button type="button" class="outline" data-riser-size-auto ${none?'disabled':''}>還原自動大小</button></form>`;
  }
  // 建築物由左到右的順序（依整張圖目前看到的位置，不受篩選影響）。
  const buildingOrder=()=>riserBuildingSpans(riserLayout(devices,links,{overrides:editLayout?pending:layoutState.overrides}),riserGeometry(devices)).map(s=>s.name);
  function buildingTool(){
    if(tab==='topology')return '';const names=buildingOrder();if(names.length<2)return '';
    return `<div class="construction-plan-actions riser-route-tools" data-riser-building-tools><strong>建築物順序</strong><ol class="riser-building-order" aria-label="建築物由左到右的順序">${names.map((name,i)=>`<li><button type="button" class="outline" data-riser-building-move="-1" data-building="${esc(name)}" aria-label="${esc(name)} 往左移" ${i?'':'disabled'}>←</button><span>${esc(name)}</span><button type="button" class="outline" data-riser-building-move="1" data-building="${esc(name)}" aria-label="${esc(name)} 往右移" ${i<names.length-1?'':'disabled'}>→</button></li>`).join('')}</ol>
      <button type="button" class="outline" data-riser-building-default ${riserSortBuildings(names,{}).every((n,i)=>n===names[i])?'disabled':''}>依名稱排列</button></div>`;
  }
  // 目前檢視（昇位圖或系統拓樸）最近一次直接拖曳的移動，沒有時為 -1。
  const lastMove=()=>moves.map(m=>m.key.startsWith('topo:')===(tab==='topology')).lastIndexOf(true);
  // 圖面內容：選取的設備與上下游高亮、選取的線路與調整版面的控點。
  const diagramSvg=(layout,edgeId=selectedEdge)=>riserSvg(layout,{title:project?.name||'',heading:RISER_VIEWS[viewKey()],selected,related:selected?riserRelated(layout.links,selected):null,selectedEdge:edgeId,editing:editLayout,moveTitles:canManage&&!linkMode});
  function renderDiagram(){
    // 重新讀取後沒有管理權限時離開拉線模式；已選的設備被移除時重新選擇。
    if(!canManage)exitLinkMode();if([linkFrom,drawLink?.a,drawLink?.b].some(e=>e?.ids.some(id=>!devices.has(id)))){linkFrom=null;drawLink=null;}
    const view=viewKey(),layout=buildLayout(view,editLayout?pending:layoutState.overrides);
    let host=body.querySelector('[data-riser-viewer]');
    if(!host||host.dataset.view!==view){
      closeViewer();body.innerHTML=viewerShell(view);host=body.querySelector('[data-riser-viewer]');
      Object.assign(viewer,{host,viewport:host.querySelector('[data-riser-canvas]'),stage:host.querySelector('.riser-stage'),autoFit:true});bindViewer();
    }
    viewer.layout=layout;
    const bar=body.querySelector('[data-riser-bar]'),output=bar.querySelector('details.riser-output');
    bar.innerHTML=diagramBar(view,output?output.open:!window.matchMedia?.('(max-width: 650px)').matches);
    host.querySelector('[data-riser-tools]').innerHTML=viewerTools(view);host.querySelector('[data-riser-layout-bar]').innerHTML=layoutBar(layout);
    viewer.viewport.classList.toggle('editing',editLayout);viewer.viewport.classList.toggle('can-move',canManage&&!editLayout&&!linkMode);viewer.viewport.classList.toggle('linking',linkMode);viewer.viewport.hidden=!layout.boxes.size;host.querySelector('[data-riser-empty]').hidden=Boolean(layout.boxes.size);
    viewer.stage.innerHTML=layout.boxes.size?diagramSvg(layout):'';
    // 設定交換器連接時資訊區加高（全螢幕時圖面相應縮小），表單不必在小區塊內捲動。
    const info=host.querySelector('[data-riser-info]');info.innerHTML=infoPanel(layout);info.classList.toggle('is-editing',Boolean(info.querySelector('[data-node-link-form],[data-draw-link-form]')));
    markLinkEnds();markSizeBox();fitEditor();applyView();
  }
  // 調整版面時工具列較高：圖面縮到工具列下方剩餘的高度，工具與整張圖同時看得到（全螢幕由版面自動分配；畫面太矮時至少保留 340）。
  function fitEditor(){
    const {host,viewport}=viewer,room=host.closest('.roster-scroll')?.clientHeight;viewport.style.height='';if(!editLayout||isFullscreen()||!room)return;
    const box=viewport.getBoundingClientRect(),rest=room-(box.top-host.getBoundingClientRect().top)-16;if(rest<box.height)viewport.style.height=Math.max(Math.min(340,box.height),Math.floor(rest))+'px';
  }
  const markSizeBox=()=>{if(editLayout&&sizeTarget==='box'&&sizeBox)boxElement(sizeBox)?.classList.add('is-grabbed');};
  // 拖曳方框或線路中段時即時重畫圖面，線路跟著移動（每個畫格最多一次，只換圖面內容，工具列與資訊區在放開後才更新）。
  let previewFrame=0;
  function previewDiagram(){
    if(previewFrame)return;
    previewFrame=requestAnimationFrame(()=>{previewFrame=0;const d=boxDrag;if(!viewer.stage||!(d||handleDrag))return;const base=editLayout?pending:layoutState.overrides;
      viewer.stage.innerHTML=diagramSvg(buildLayout(viewKey(),d?.value?riserSetBox(devices,links,base,d.key,d.value):base),handleDrag?.id||selectedEdge);if(d)markGrabbed(d.id);else markSizeBox();});
  }
  // 拉線：圖塊（或展開群組中的一台設備）為線路的一端。ids 為圖塊內的設備，多台時於表單選擇其中一台或整組。
  function linkEnd(el){
    const box=el?.closest?.('[data-riser-box]'),item=box&&viewer.stage?.contains(box)&&viewer.layout?.boxes.get(box.dataset.riserBox);if(!item)return null;
    const row=item.kind==='group'&&el.closest('[data-riser-device]'),ids=row?[row.dataset.riserDevice]:item.kind==='node'?[item.id]:(item.kind==='group'?item.group.devices:item.devices).map(d=>d.id).sort((a,b)=>naturalCompare(code(a),code(b)));
    // 尚未配線的設備預設整組一起接；已有線路的群組由使用者選擇設備。
    return {box:item.id,ids,id:ids.length===1?ids[0]:item.kind==='unlinked'?'*':''};
  }
  const linkEndAt=event=>linkEnd(document.elementFromPoint(event.clientX,event.clientY));
  const endName=end=>end.id&&end.id!=='*'?code(end.id):riserGroupLabel(end.ids.map(code));
  const boxElement=id=>viewer.stage?.querySelector(`[data-riser-box="${CSS.escape(id)}"]`);
  // 拉線的預覽線由圖塊邊緣最靠近另一端的位置畫起；to 為圖面座標（拖曳中的指標位置，或另一個圖塊的中心）。
  function linkPreview(boxId,to){
    const svg=viewer.stage?.querySelector('svg'),b=viewer.layout?.boxes.get(boxId);if(!svg||!b)return;
    let line=svg.querySelector('[data-draw-preview]');
    if(!line){line=document.createElementNS('http://www.w3.org/2000/svg','line');for(const [k,v] of Object.entries({'data-draw-preview':'','pointer-events':'none',stroke:'#c76b12','stroke-width':4,'stroke-dasharray':'10 6','stroke-linecap':'round'}))line.setAttribute(k,v);svg.append(line);}
    const from=[Math.max(b.x,Math.min(b.x+b.w,to[0])),Math.max(b.y,Math.min(b.y+b.h,to[1]))];
    for(const [k,v] of Object.entries({x1:from[0],y1:from[1],x2:to[0],y2:to[1]}))line.setAttribute(k,Math.round(v));
  }
  // 標示已選的圖塊；兩端都選好時（正在填寫欄位）以虛線預覽要新增的線路。
  function markLinkEnds(){
    if(!linkMode)return;const [a,b]=drawLink?[drawLink.a,drawLink.b]:[linkFrom,null];
    for(const end of [a,b])if(end)boxElement(end.box)?.classList.add('is-link-end');
    const target=b&&viewer.layout?.boxes.get(b.box),source=a&&viewer.layout?.boxes.get(a.box);if(!target||!source||a.box===b.box)return;
    const cx=source.x+source.w/2,cy=source.y+source.h/2;linkPreview(a.box,[Math.max(target.x,Math.min(target.x+target.w,cx)),Math.max(target.y,Math.min(target.y+target.h,cy))]);
  }
  function exitLinkMode(){linkMode=false;linkFrom=null;linkDrag=null;drawLink=null;}
  // 選好兩端：同一台設備不可相連；同一個圖塊內的兩台設備請展開後分別選擇。
  function openDrawLink(a,b){
    if(a.ids.some(id=>b.ids.includes(id))){linkFrom=null;render();setMoveNote(a.ids.length===1&&b.ids.length===1?'起點與終點不可是同一台設備。':'同一個群組內的設備請先展開群組，再分別選擇兩台設備。');return;}
    drawLink={a,b:a.id==='*'&&b.id==='*'?{...b,id:''}:b,swap:false,values:{}};linkFrom=null;selected=null;selectedEdge=null;nodeLinkEdit=null;moveNote='';status.textContent='';render();
    const form=body.querySelector('[data-draw-link-form]');form?.scrollIntoView({block:'nearest'});(form?.querySelector('select[data-draw-end]')||form?.elements.namedItem('from_port')||form?.elements.namedItem('cable_type'))?.focus({preventScroll:true});
  }
  function pickLinkEnd(end){if(linkFrom){openDrawLink(linkFrom,end);return;}linkFrom=end;drawLink=null;selected=null;selectedEdge=null;nodeLinkEdit=null;moveNote='';status.textContent='';render();}
  // 進入拉線模式（上方多一列說明）、填完或取消表單後捲回圖面，可直接拉線。
  const showCanvas=()=>viewer.viewport?.scrollIntoView({block:'nearest'});
  // 要建立的線路 [[起點, 終點]…]：方向依 riserLinkDirection（可對調）；整組時每台設備各一條。尚未選擇設備時為空陣列。
  function drawPairs({a,b,swap}=drawLink,preview=false){
    const pick=end=>end.id==='*'?end.ids:end.id?[end.id]:preview?end.ids.slice(0,1):[];
    return pick(a).flatMap(x=>pick(b).map(y=>{const pair=riserLinkDirection(x,y,devices,links);return swap?pair.reverse():pair;}));
  }
  function stopPreview(){if(previewFrame){cancelAnimationFrame(previewFrame);previewFrame=0;}}
  const markGrabbed=id=>viewer.stage?.querySelector(`[data-riser-box="${CSS.escape(id)}"]`)?.classList.add('is-grabbed');
  function setMoveNote(text){moveNote=text;status.textContent=text;const note=viewer.host?.querySelector('[data-riser-note]');if(note&&!editLayout)note.textContent=text;}
  // 直接拖曳或復原後套用位移並自動儲存（沿用調整版面的整份儲存與版本檢查）。連續移動時依序儲存最後的結果；
  // 儲存失敗（例如其他人同時調整）時重新讀取，畫面回到已儲存的版面。
  function applyMove(key,value,message){applyOverrides(riserSetBox(devices,links,layoutState.overrides,key,value),message);}
  function applyOverrides(overrides,message){
    layoutState={...layoutState,overrides};moveMessage=message;moveNote=status.textContent='儲存版面中…';render();layoutDirty=true;
    layoutSaving??=(async()=>{
      try{
        while(layoutDirty){layoutDirty=false;const saved=(await apiRequest({operation:'save_construction_riser_layout',payload:{project_id:projectId,overrides:riserPackOverrides(layoutState.overrides,devices),row_version:layoutState.row_version}})).result;layoutState.row_version=saved.row_version;}
        setMoveNote(moveMessage);
      }catch(error){
        layoutDirty=false;moves=[];const text=`移動沒有儲存：${error.message}`;moveNote=text;try{await load();}catch{}setMoveNote(text);
      }finally{layoutSaving=null;}
    })();
  }
  function moveBox(id,key,value){
    const held=riserBoxKey(key)?riserHoldBoxes(devices,links,layoutState.overrides):layoutState.overrides,before=held[key];
    if(!before&&Object.keys(riserPackOverrides(held,devices)).length>=2000){render();setMoveNote('手動調整的元件過多（上限 2000 個）。');return;}
    moves=[...moves.slice(-49),{id,key,before}];applyMove(key,value,`已移動 ${boxName(viewer.layout,id)||'尚未指定配線目的地的設備'}，已自動儲存。`);
  }
  // 調整建築物順序：調整版面時先套用在畫面，按「儲存版面」後生效；一般檢視放開後自動儲存，可按「復原移動」還原。
  const riserPart=overrides=>Object.fromEntries(Object.entries(overrides).filter(([key])=>!key.startsWith('topo:'))),topologyPart=overrides=>Object.fromEntries(Object.entries(overrides).filter(([key])=>key.startsWith('topo:')));
  function reorderBuildings(names,message){
    const base=editLayout?pending:layoutState.overrides,next=riserReorderBuildings(devices,links,base,names);
    if(Object.keys(riserPackOverrides(next,devices)).length>2000){render();setMoveNote('手動調整的元件過多（上限 2000 個）。');return;}
    if(editLayout){pending=next;status.textContent=`${message}，按「儲存版面」後生效。`;render();return;}
    moves=[...moves.slice(-49),{id:'',key:RISER_BUILDING,before:riserPart(base)}];applyOverrides(next,`${message}，已自動儲存。`);
  }
  // 套用輸入的寬、高（size 為空值時還原自動大小），並說明文字放不下而加高的方框。
  function sizeBoxes(size){
    const layout=viewer.layout,target=layout&&sizeTargets(layout).find(t=>t.key===sizeTarget);if(!editLayout||!target?.ids.length)return;
    const next=riserSizeBoxes(devices,links,pending,viewKey(),target.ids,size);
    if(Object.keys(riserPackOverrides(next,devices)).length>2000){sizeNote='手動調整的元件過多（上限 2000 個）。';render();return;}
    pending=next;const boxes=buildLayout(viewKey(),pending).boxes,own=target.ids.map(id=>boxes.get(id)).filter(Boolean),tall=size?.h?own.filter(b=>b.h>size.h):[];
    const name=target.key==='box'?sizeName(layout,sizeBox):`${own.length} 個方框`;
    sizeNote=!size?`已還原 ${name} 的自動大小。`:`已調整 ${name}${target.key==='box'?`：寬 ${own[0].w}、高 ${own[0].h}`:''}。${tall.length?target.key==='box'?`文字需要高 ${own[0].h}，加寬後可以更矮。`:`其中 ${tall.length} 個的文字放不下，已自動加高。`:''}`;
    status.textContent=sizeNote+'按「儲存版面」後生效。';render();
  }
  function undoMove(){
    const at=lastMove();if(at<0)return;const {id,key,before}=moves[at];moves=moves.filter((_,i)=>i!==at);
    if(key===RISER_BUILDING){applyOverrides({...topologyPart(layoutState.overrides),...before},'已復原建築物順序，已自動儲存。');return;}
    applyMove(key,before,`已復原 ${boxName(viewer.layout,id)||'尚未指定配線目的地的設備'} 的位置，已自動儲存。`);
  }
  function specText(id){
    const s=specs.get(id);if(!s)return '';
    const parts=[s.power_watts!=null&&`耗電 ${riserFormat(s.power_watts)} W`,s.poe_budget_watts!=null&&`PoE 預算 ${riserFormat(s.poe_budget_watts)} W`,s.port_count!=null&&`連接埠 ${s.port_count}`,
      s.rack_units!=null&&`機櫃容量 ${s.rack_units}U`,s.height_units!=null&&`高度 ${s.height_units}U`,s.rack_equipment_id&&`安裝於 ${code(s.rack_equipment_id)}`].filter(Boolean);
    return parts.length?`<p>設備規格：${esc(parts.join('｜'))}</p>`:'';
  }
  // 設備所在的圖塊：節點為設備本身，終端設備為所屬的群組。
  const boxOf=(layout,id)=>layout.boxes.has(id)?id:[...layout.boxes.values()].find(b=>(b.group?.devices||b.devices||[]).some(d=>d.id===id))?.id;
  function infoPanel(layout){
    if(linkMode&&drawLink)return drawLinkForm();
    if(selectedEdge){const e=layout.edges.find(x=>x.id===selectedEdge);if(!e)return '';
      return `<h3>線路資訊</h3><table class="roster-table roster-preview"><thead><tr><th>線路編號</th><th>起點</th><th>終點</th><th>線材／規格</th><th>數量</th><th>實際長度（公尺）</th><th>施工子項目</th><th>狀態</th></tr></thead><tbody>${e.links.map(l=>`<tr><th scope="row" data-label="線路編號">${linkNoText(l)}</th><td data-label="起點">${esc(code(l.from_equipment_id))}${l.from_port?' '+esc(l.from_port):''}</td><td data-label="終點">${esc(code(l.to_equipment_id))}${l.to_port?' '+esc(l.to_port):''}</td><td data-label="線材／規格">${esc(l.cable_type||'待設定')}／${esc(l.cable_spec||'待設定')}${l.fiber_cores?`／${l.fiber_cores} 芯`:''}</td><td data-label="數量">${l.quantity}</td><td data-label="實際長度（公尺）">${l.actual_length??'—'}</td><td data-label="施工子項目">${linkItemsText(l)}</td><td data-label="狀態">${linkStatusText(l)}</td></tr>`).join('')}</tbody></table>
        ${e.kind==='trunk'&&canManage?`<div class="construction-plan-actions"><button type="button" class="outline" data-node-link-open="${esc(e.links[0].id)}">修改這條連接</button></div>`:''}`;}
    if(!selected&&linkMode)return '';
    if(!selected)return `<p class="form-sync-hint">點選設備可查看資料與上下游線路（會以高亮顯示）；點選線路可查看起點、終點與施工狀態；點選設備群組可展開個別設備。點選交換器等配線節點可${canManage?'設定':'查看'}它與其他交換器的連接（上聯、下聯與連接埠）。${canManage?'直接拖曳設備或設備群組即可調整位置（手機、平板先按住約半秒再拖曳），線路與樓層標示會跟著移動，放開後自動儲存並縮放到完整顯示圖面（已自行放大或移動圖面時保持不變，按「適應視窗」恢復），可按「復原移動」還原。用滑鼠拖曳建築物名稱可調整左右順序；要輸入方框的寬高、調整建築物順序或線路走向請按「調整版面」。要連接兩個圖塊請按「新增線路」。':''}</p>`;
    const d=devices.get(selected);if(!d)return '';const rel=riserRelated(layout.links,selected),own=links.filter(l=>l.from_equipment_id===d.id||l.to_equipment_id===d.id);
    return `<h3>${esc(d.code)} ${esc(equipmentOwnName(d))}</h3><p>${esc([d.type,d.model].filter(Boolean).join('／')||'未填類型')}｜${esc(d.buildingLabel)} ${esc(d.floorLabel)}${d.location&&d.location!==d.floorLabel?' '+esc(d.location):''}｜施工主項目：${esc([...new Set(d.plans)].join('、'))}</p>${specText(d.id)}
      <p>上游：${esc([...rel.up].map(code).join(' → ')||'無')}｜下游：${rel.down.size?esc([...rel.down].map(code).sort(naturalCompare).slice(0,20).join('、'))+(rel.down.size>20?` 等 ${rel.down.size} 台`:''):'無'}</p>
      <p>直接連接的線路 ${own.length} 條${own.length?'：'+own.map(l=>`${esc(l.cable_no||'未編號')}（${esc(l.cable_type||'線材待設定')}，${CABLE_STATUS[l.status]}）`).slice(0,8).join('、'):''}</p>
      ${canManage&&!editLayout&&!linkMode&&boxOf(layout,d.id)?`<div class="construction-plan-actions"><button type="button" class="outline" data-riser-layout="edit" data-riser-size-open="${esc(boxOf(layout,d.id))}">調整方框大小</button></div>`:''}
      ${riserNodeIds(devices,links).has(d.id)?nodeLinksPanel(d):''}`;
  }
  // 交換器連接：選取交換器、機櫃等配線節點時，列出它與其他節點之間的線路（上聯、下聯、連接埠、線材），管理權限可新增、修改、刪除。
  // 寫入同一份線路資料（construction_cable_links），昇位圖、系統拓樸與線路清冊同時更新；方向為「下游 → 上游」（起點為下游）。
  // 終端設備（攝影機等）的配線目的地仍在施工規劃清冊或「線路清冊與配線設定」設定。
  const peerOf=(l,id)=>l.from_equipment_id===id?l.to_equipment_id:l.from_equipment_id;
  function nodeLinks(id){
    const nodes=riserNodeIds(devices,links);
    return links.filter(l=>(l.from_equipment_id===id||l.to_equipment_id===id)&&peerOf(l,id)!==id&&nodes.has(peerOf(l,id)))
      .sort((a,b)=>(a.from_equipment_id===id?0:1)-(b.from_equipment_id===id?0:1)||naturalCompare(code(peerOf(a,id)),code(peerOf(b,id))));
  }
  function nodeLinksPanel(d){
    const list=nodeLinks(d.id),nodes=riserNodeIds(devices,links),port=(l,own)=>((l.from_equipment_id===d.id)===own?l.from_port:l.to_port)||'—';
    const terminals=[...new Set(links.filter(l=>l.to_equipment_id===d.id&&!nodes.has(l.from_equipment_id)).map(l=>code(l.from_equipment_id)))].sort(naturalCompare);
    const editing=canManage&&nodeLinkEdit?.node===d.id&&(!nodeLinkEdit.link||list.some(l=>l.id===nodeLinkEdit.link));
    const rows=list.map(l=>`<tr><td data-label="方向">${l.from_equipment_id===d.id?'上聯（往上游）':'下聯（下游接入）'}</td><th scope="row" data-label="連接設備">${esc(code(peerOf(l,d.id)))}</th><td data-label="本機連接埠">${esc(port(l,true))}</td><td data-label="對方連接埠">${esc(port(l,false))}</td>
      <td data-label="線材／規格">${esc(l.cable_type||'待設定')}<small>${esc(l.cable_spec||'規格待設定')}${l.fiber_cores?`｜${l.fiber_cores} 芯`:''}</small></td><td data-label="線路編號">${linkNoText(l)}</td><td data-label="狀態">${linkStatusText(l)}</td>
      ${canManage?`<td data-label="操作"><div class="construction-plan-actions"><button type="button" class="outline" data-node-link-edit="${esc(l.id)}">修改</button><button type="button" class="outline danger" data-link-delete="${esc(l.id)}">刪除</button></div></td>`:''}</tr>`).join('');
    return `<section class="riser-node-links" aria-label="${esc(d.code)} 的交換器連接"><h4>交換器連接<small>與其他交換器、機櫃等配線節點之間的線路</small></h4>
      ${list.length?`<div class="roster-table-scroll"><table class="roster-table roster-preview"><thead><tr><th>方向</th><th>連接設備</th><th>本機連接埠</th><th>對方連接埠</th><th>線材／規格</th><th>線路編號</th><th>狀態</th>${canManage?'<th>操作</th>':''}</tr></thead><tbody>${rows}</tbody></table></div>`
        :`<p class="form-sync-hint">尚未設定與其他交換器或節點的連接${canManage?'，可按「新增連接」設定上聯或下聯':''}。</p>`}
      ${terminals.length?`<p class="form-sync-hint">接入的終端設備 ${terminals.length} 台：${esc(terminals.slice(0,12).join('、'))}${terminals.length>12?' 等':''}；終端設備的配線目的地請在施工規劃清冊或「線路清冊與配線設定」修改。</p>`:''}
      ${editing?nodeLinkForm(d,list.find(l=>l.id===nodeLinkEdit.link)||null):canManage?'<div class="construction-plan-actions"><button type="button" class="outline" data-node-link-edit="">新增連接</button></div>':''}</section>`;
  }
  // 新連接的所屬系統：沿用此節點線路最常用的系統。
  function nodeSystem(id){
    const counts=new Map();for(const x of links)if(x.system&&(x.from_equipment_id===id||x.to_equipment_id===id))counts.set(x.system,(counts.get(x.system)||0)+1);
    return [...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]||'';
  }
  // 在圖面上拉線後填寫的表單：欄位與單筆新增相同（linkFields）。兩端依線路方向顯示為起點、終點；圖塊有多台設備時選擇其中一台或整組。
  function drawLinkForm(){
    const d=drawLink,[from,to]=drawPairs(d,true)[0],down=d.a.ids.includes(from)?'a':'b',up=down==='a'?'b':'a',many=d.a.id==='*'||d.b.id==='*';
    // 所屬系統預設：終端設備依同類設備，交換器等節點依該節點最常用的系統。
    const v={quantity:1,cable_no_source:'custom',system:riserNodeIds(devices,links).has(from)?nodeSystem(from)||nodeSystem(to):riserSuggestSystem(devices.get(from),links,devices),...d.values};
    const place=id=>`${devices.get(id).buildingLabel} ${devices.get(id).floorLabel}`;
    const device=(side,label)=>{const end=d[side],n=end.ids.length;
      return `<label>${label}${n===1?`<input value="${esc(`${code(end.id)}（${place(end.id)}）`)}" readonly>`:`<select data-draw-end="${side}" required>${end.id?'':'<option value="">請選擇設備</option>'}<option value="*" ${end.id==='*'?'selected':''}>整組 ${n} 台（各建立一條線路）</option>${riserDeviceOptionsHtml(end.ids.map(id=>devices.get(id)),end.id)}</select>`}</label>`;};
    const port=(name,label)=>many?'':`<label>${label}<input name="${name}" maxlength="80" value="${esc(v[name]||'')}"></label>`;
    return `<form class="roster-editor riser-node-link-form" data-draw-link-form><h4 class="span-all">新增線路：${esc(endName(d[down]))} → ${esc(endName(d[up]))}</h4>
      ${device(down,'起點設備')}${port('from_port','起點連接埠')}
      ${device(up,'終點設備')}${port('to_port','終點連接埠')}
      ${linkFields(v,{saved:null,many})}
      <p class="form-sync-hint span-all">線路方向由下游到上游：終端設備 → 交換器、樓層交換器 → 核心交換器，系統拓樸依此分層。</p>
      <p class="danger-text span-all" role="alert" data-draw-error hidden></p>
      <div class="construction-plan-actions span-all"><button class="primary">新增線路</button><button type="button" class="outline" data-draw-link-swap>對調起點與終點</button><button type="button" class="outline" data-draw-link-clear>取消</button></div></form>`;
  }
  // 拉線表單的錯誤顯示在表單內（全螢幕時看不到視窗下方的狀態列）。
  function drawError(text){status.textContent=text;const el=body.querySelector('[data-draw-error]');if(el){el.textContent=text;el.hidden=!text;}}
  function nodeLinkForm(d,l){
    const up=!l||l.from_equipment_id===d.id,nodes=riserNodeIds(devices,links),peers=[...devices.values()].filter(x=>x.id!==d.id&&nodes.has(x.id));
    const ownPort=l?(up?l.from_port:l.to_port):'',peerPort=l?(up?l.to_port:l.from_port):'';
    const system=l?l.system||'':nodeSystem(d.id);
    return `<form class="roster-editor riser-node-link-form" data-node-link-form><h4 class="span-all">${l?`修改連接：${esc(code(l.from_equipment_id))} → ${esc(code(l.to_equipment_id))}`:`新增 ${esc(d.code)} 的連接`}</h4>
      <label>連接方式<select name="direction"><option value="up" ${up?'selected':''}>本機上聯到（上游）</option><option value="down" ${up?'':'selected'}>下游設備接入本機</option></select></label>
      <label>連接設備<select name="peer" required><option value="">請選擇交換器或節點</option>${riserDeviceOptionsHtml(peers,l?peerOf(l,d.id):'')}</select></label>
      <label>本機連接埠<input name="own_port" maxlength="80" value="${esc(ownPort||'')}" placeholder="例如 G1、SFP1"></label><label>對方連接埠<input name="peer_port" maxlength="80" value="${esc(peerPort||'')}" placeholder="例如 G24"></label>
      <label>線材類型<select name="cable_type">${options(CABLE_TYPES.map(t=>[t,t]),l?.cable_type||'','待設定')}</select></label><label>線材規格<input name="cable_spec" maxlength="120" value="${esc(l?.cable_spec||'')}" placeholder="例如 單模、CAT.6"></label>
      ${fiberCoresField(l)}<label>數量<input name="quantity" type="number" min="1" max="1000" value="${l?.quantity||1}"></label>
      <label>所屬系統<input name="system" maxlength="80" value="${esc(system)}" placeholder="例如 網路系統"></label>${cableNoField(l)}
      ${actualLengthField(l)}
      <p class="form-sync-hint span-all">上聯為本機接到上游交換器（例如樓層交換器接核心交換器），系統拓樸依上聯分層。${workHint(l)}備註沿用線路原值，可在「線路清冊與配線設定」修改。</p>
      <div class="construction-plan-actions span-all"><button class="primary">${l?'儲存連接':'新增連接'}</button><button type="button" class="outline" data-node-link-cancel>取消</button></div></form>`;
  }
  // 線路清冊表格：點表頭（線路編號、起點、終點）切換小→大／大→小；手機版不顯示表頭，改用表格上方的「排序」選單。
  // 排序只重畫表格（updateLinkTable），保留上方表單已填的內容。
  const linkSortValue=()=>riserLinkSort?`${riserLinkSort.key}:${riserLinkSort.direction}`:'';
  function linkSortHead(key,label){
    const dir=riserLinkSort?.key===key?riserLinkSort.direction:'',next=dir==='asc'?'大→小':'小→大';
    return `<th aria-sort="${dir==='asc'?'ascending':dir==='desc'?'descending':'none'}"><button type="button" class="table-sort-button" data-link-sort-key="${key}" aria-label="${label}，點擊依${next}排序" title="${dir?`目前${dir==='asc'?'小→大':'大→小'}；`:''}點擊依${next}排序"><span>${label}</span><span class="table-sort-arrow" aria-hidden="true">${dir==='asc'?'↑':dir==='desc'?'↓':'↕'}</span></button></th>`;
  }
  function linkTable(){
    const head=Object.fromEntries(RISER_LINK_SORTS.map(([key,label])=>[key,linkSortHead(key,label)]));
    const rows=riserSortLinks(links,devices,riserLinkSort).map(l=>`<tr><th scope="row" data-label="線路編號">${linkNoText(l)}</th><td data-label="系統">${esc(l.system||'—')}</td><td data-label="起點">${esc(code(l.from_equipment_id))}${l.from_port?`<small>${esc(l.from_port)}</small>`:''}</td><td data-label="終點">${esc(code(l.to_equipment_id))}${l.to_port?`<small>${esc(l.to_port)}</small>`:''}</td><td data-label="線材／規格">${esc(l.cable_type||'待設定')}<small>${esc(l.cable_spec||'規格待設定')}${l.fiber_cores?`｜${l.fiber_cores} 芯`:''}</small></td><td data-label="數量">${l.quantity}</td><td data-label="實際長度（公尺）">${l.actual_length??'—'}</td><td data-label="施工子項目">${linkItemsText(l)}</td><td data-label="狀態">${linkStatusText(l)}</td>${canManage?`<td data-label="操作"><div class="construction-plan-actions"><button type="button" class="outline" data-link-edit="${esc(l.id)}">修改</button><button type="button" class="outline danger" data-link-delete="${esc(l.id)}">刪除</button></div></td>`:''}</tr>`).join('');
    return `<div class="roster-table-scroll" data-link-table><table class="roster-table"><thead><tr>${head.cable_no}<th>系統</th>${head.from}${head.to}<th>線材／規格</th><th>數量</th><th>實際長度（公尺）</th><th>施工子項目</th><th>狀態</th>${canManage?'<th>操作</th>':''}</tr></thead><tbody>${rows||`<tr><td colspan="${canManage?10:9}">尚未建立線路。</td></tr>`}</tbody></table></div>`;
  }
  function updateLinkTable(focusKey){
    const host=body.querySelector('[data-link-table]');if(!host)return;
    host.outerHTML=linkTable();const select=body.querySelector('[data-link-sort]');if(select)select.value=linkSortValue();
    if(focusKey)body.querySelector(`[data-link-sort-key="${focusKey}"]`)?.focus({preventScroll:true});
  }
  function linksTab(){
    const nodes=riserNodeIds(devices,links),isNode=d=>nodes.has(d.id);
    const l=editingLink?links.find(x=>x.id===editingLink):null;
    return `${canManage?`<details class="roster-panel" open><summary>批次設定配線目的地</summary><form class="roster-editor" data-link-form="batch">
        <label>所屬建築物<select name="building">${options(buildingList().map(b=>[b,b]),'','全部建築物')}</select></label>
        <label>設備類型<select name="type">${options(typeList().map(t=>[t,t]),'','全部類型')}</select></label><label>所屬樓層<select name="floor">${options(floorList().map(f=>[f,f]),'','全部樓層')}</select></label>
        <label>起始編號<input name="from" maxlength="80" placeholder="例如 CAM10"></label><label>結束編號<input name="to" maxlength="80" placeholder="例如 CAM20"></label>
        <label>配線目的地（節點）<select name="target" required>${deviceOptions('',isNode,'請選擇機櫃、交換器等節點')}</select></label>
        <label>線材類型<select name="cable_type">${options(CABLE_TYPES.map(t=>[t,t]),'網路線','待設定')}</select></label><label>線材規格<input name="cable_spec" maxlength="120" placeholder="例如 CAT.6，空白為待設定"></label>
        <label>所屬系統<input name="system" maxlength="80" placeholder="例如 監視系統"></label><label>自訂線路編號前綴（選填，留空依施工規劃清冊）<input name="prefix" maxlength="60" placeholder="例如 C2-"></label>
        <label>連接埠前綴（選填）<input name="port" maxlength="20" placeholder="例如 P，依序 P1、P2…"></label>${fiberCoresField(null,'網路線')}
        <label class="construction-item-check span-all"><input type="checkbox" name="skip_linked" checked>略過已有線路的設備（交換器等節點為已有上聯）</label>
        <output class="span-all" data-batch-count></output><div class="construction-plan-actions span-all"><button class="primary">建立線路</button></div></form>
        <p class="form-sync-hint">例如：類型「網路攝影機」、樓層 2F、編號 CAM10～CAM20，目的地 SW-02、網路線 CAT.6，會建立 11 條線路。線路編號依施工規劃清冊的設備編號（CAM10～CAM20），不需輸入；未填的規格、長度與連接埠會標示「待設定」，不會自動產生。施工子項目與施工狀態依施工規劃清冊與設備施工進度自動同步。已在施工規劃清冊填寫建築物的設備，也可在清冊用「依建築物自動配線」一次建立。</p>
        <p class="form-sync-hint">交換器之間也可批次設定：設備類型選「PoE 交換器」等節點類型，例如編號 SW02～SW04、目的地 CORE-SW01、線材光纖，會建立 3 條上聯線路（系統拓樸依上聯分層）；目的地在其下游的交換器會略過，避免形成迴圈。「全部類型」只包含攝影機等終端設備。</p>
        <p class="form-sync-hint">影音設備（例如 VS1828KIT）：起點填下游、終點填上游，依序為 分配器→筆電、接收器→分配器、螢幕或投影機→接收器；分配器到接收器的 RJ-45 是影像線路，不接網路交換器。</p></details>
      <details class="roster-panel" ${l?'open':''}><summary>${l?'修改線路':'新增單條線路（例如樓層交換器至核心交換器）'}</summary><form class="roster-editor" data-link-form="single">
        <label>起點設備<select name="from_equipment_id" required>${deviceOptions(l?.from_equipment_id||'')}</select></label><label>起點連接埠<input name="from_port" maxlength="80" value="${esc(l?.from_port||'')}"></label>
        <label>終點設備<select name="to_equipment_id" required>${deviceOptions(l?.to_equipment_id||'')}</select></label><label>終點連接埠<input name="to_port" maxlength="80" value="${esc(l?.to_port||'')}"></label>
        ${linkFields(l)}
        <div class="construction-plan-actions span-all"><button class="primary">${l?'儲存修改':'新增線路'}</button>${l?'<button type="button" class="outline" data-link-cancel>取消修改</button>':''}</div></form></details>
      ${linkImportPanel()}`:'<p class="form-sync-hint">目前為檢視權限，可查看線路與匯出。</p>'}
      ${linkExportPanel()}
      <div class="drawing-filter-bar riser-link-sort-bar"><p class="roster-total">線路共 <b>${links.length}</b> 條</p>
        <label>排序<select data-link-sort>${options(RISER_LINK_SORTS.flatMap(([key,,name])=>[[`${key}:asc`,`${name}（小→大）`],[`${key}:desc`,`${name}（大→小）`]]),linkSortValue())}</select></label></div>
      ${linkTable()}`;
  }
  // Excel 匯出線路清冊：勾選要匯出的欄位（預設全部，選擇在頁面開啟期間保留），檢視權限也可匯出。
  function linkExportPanel(){
    const chosen=new Set(riserExportKeys??RISER_LINK_COLUMNS.map(([key])=>key));
    return `<details class="roster-panel" data-link-export ${linkExportOpen?'open':''}><summary>匯出 Excel 線路清冊</summary>
      <fieldset class="riser-export-columns"><legend>選擇要匯出的欄位</legend>${RISER_LINK_COLUMNS.map(([key,label])=>`<label class="construction-item-check"><input type="checkbox" data-export-column value="${key}" ${chosen.has(key)?'checked':''}>${esc(label)}</label>`).join('')}</fieldset>
      <div class="construction-plan-actions riser-export-actions"><button type="button" class="outline" data-export-select="all">全選</button><button type="button" class="outline" data-export-select="none">全部取消</button>
        <output data-export-count>${exportCountText(chosen.size)}</output><button type="button" class="primary" data-riser-export="xlsx" ${chosen.size?'':'disabled'}>匯出 Excel</button></div>
      <p class="form-sync-hint">要修改後再匯入時，請保留「起點設備」「終點設備」（建議也保留「線路編號」）；匯入只更新檔案中有的欄位。施工子項目與施工狀態依施工規劃清冊與設備施工進度，只供參考，匯入時不套用。</p></details>`;
  }
  const exportCountText=n=>n?`已選 ${n} 個欄位`:'請至少勾選一個欄位';
  function updateExportCount(){
    const n=body.querySelectorAll('[data-export-column]:checked').length,out=body.querySelector('[data-export-count]'),button=body.querySelector('[data-link-export] [data-riser-export="xlsx"]');
    if(out)out.textContent=exportCountText(n);if(button)button.disabled=!n;
  }
  // Excel 匯入線路清冊（管理權限）：選擇檔案後完整預覽，確認後同一次儲存（任一條失敗則全部不寫入）。
  function linkImportPanel(){
    return `<details class="roster-panel" data-link-import ${linkImport||linkImportOpen?'open':''}><summary>Excel 匯入線路清冊</summary>
      <p class="form-sync-hint">${['欄位與「匯出 Excel 線路清冊」相同，可先匯出目前的線路，修改或新增列後再匯入；「起點設備」「終點設備」必填（填施工規劃清冊的設備編號），其他欄位可只匯出需要的欄位，檔案沒有的欄位保留原值。',
        '有填線路編號且系統已有該編號時更新該線路，否則依起點與終點對應既有線路，找不到才新增。線路編號留空或填起點設備編號時依施工規劃清冊，其他值為自訂編號。空白儲存格保留原值（不會清除），線材類型或規格填「待設定」表示清除；檔案沒有的線路不會刪除。',
        `施工子項目與施工狀態依施工規劃清冊與設備施工進度自動同步，檔案的值不套用。每次最多 ${RISER_LINK_IMPORT_LIMIT} 條。`].join('')}</p>
      <div class="construction-plan-actions"><label class="outline-file">選擇 Excel 檔案<input type="file" data-link-import-file accept=".xlsx"></label></div>
      <div data-link-import-preview>${linkImportPreview()}</div></details>`;
  }
  function linkImportPreview(){
    if(!linkImport)return '';
    if(!linkImport.result)return `<p class="danger-text" role="alert">${esc(linkImport.error)}</p>`;
    const rows=linkImport.result,count=action=>rows.filter(r=>r.action===action).length,errors=count('錯誤'),writes=count('新增')+count('更新');
    return `<div class="roster-import-summary"><p><b>已辨識欄位</b>（第 ${rows.headerRow} 列）：${rows.columns.map(c=>`${esc(c.label)}${riserHeaderKey(c.header)!==riserHeaderKey(c.label)?`＝「${esc(c.header)}」`:''}`).join('、')}${rows.ignored.length?`<br><small>未使用的欄位：${esc(rows.ignored.join('、'))}</small>`:''}</p>
      <p role="status">共 ${rows.length} 列：新增 ${count('新增')}、更新 ${count('更新')}、不變 ${count('不變')}${errors?`，<b class="danger-text">${errors} 列有錯誤，請修正後重新選擇檔案</b>`:writes?'':'，與系統相同，沒有需要匯入的變更'}。</p></div>
      <div class="roster-table-scroll is-preview"><table class="roster-table roster-preview"><thead><tr><th>列</th><th>線路編號</th><th>起點 → 終點</th><th>動作</th><th>變更內容</th><th>檢查結果</th></tr></thead><tbody>${rows.map(r=>`<tr class="${r.errors.length?'is-error':''}"><td data-label="列">${r.line}</td><td data-label="線路編號">${esc(r.cableNo||'—')}</td><td data-label="起點 → 終點">${esc(r.fromCode)} → ${esc(r.toCode)}</td><td data-label="動作">${r.action}</td><td data-label="變更內容">${esc(r.action==='更新'?r.changes.join('；'):'—')}</td><td data-label="檢查結果">${esc([...r.errors,...r.notes].join('；')||'✓')}</td></tr>`).join('')}</tbody></table></div>
      <div class="construction-plan-actions"><button type="button" class="primary" data-link-import-confirm ${errors||!writes?'disabled':''}>確認匯入</button><button type="button" class="outline" data-link-import-cancel>取消</button></div>`;
  }
  async function readLinkImport(input){
    const file=input.files[0];linkImportOpen=true;linkImport=null;
    const preview=body.querySelector('[data-link-import-preview]');if(preview)preview.textContent='正在讀取並檢查檔案…';
    try{const {rows}=await GucWorkbookReader.readSheet(file,{maxRows:RISER_LINK_IMPORT_LIMIT+11,maxColumns:40,maxBytes:5*1024*1024});linkImport={rows,result:null,error:''};refreshLinkImport();}
    catch(error){linkImport={rows:null,result:null,error:error.message};}
    finally{input.value='';}
    const host=body.querySelector('[data-link-import-preview]');if(host)host.innerHTML=linkImportPreview();
  }
  // 設備規格：未儲存的修改暫存在 specDraft（設備識別碼 → 欄位修改）。
  const specValue=(id,field)=>{const draft=specDraft.get(id);if(draft&&field in draft)return draft[field];const v=specs.get(id)?.[field];return v===null||v===undefined?'':String(v);};
  function specRows(){
    const nodes=riserNodeIds(devices,links),keyword=specFilter.search.trim().toLowerCase();
    return [...devices.values()].filter(d=>(!specFilter.type||(d.type||'未填類型')===specFilter.type)&&(!specFilter.floor||d.floorLabel===specFilter.floor)&&(!specFilter.nodes||nodes.has(d.id))
      &&(!keyword||[d.code,d.name,d.type,d.model].some(v=>String(v||'').toLowerCase().includes(keyword)))).sort((a,b)=>naturalCompare(a.code,b.code));
  }
  function specsTab(){
    const rows=specRows(),shown=rows.slice(0,300),racks=rackDevices(),fields=RISER_SPEC_FIELDS;
    const cell=(d,[field,label,min,max,integer])=>canManage?`<input type="number" min="${min}" max="${max}" step="${integer?1:0.1}" inputmode="decimal" data-spec-id="${esc(d.id)}" data-spec-field="${field}" value="${esc(specValue(d.id,field))}" aria-label="${esc(d.code)} ${esc(label)}">`:esc(specValue(d.id,field)||'—');
    const rack=d=>canManage?`<select data-spec-id="${esc(d.id)}" data-spec-field="rack_equipment_id" aria-label="${esc(d.code)} 安裝機櫃">${options(racks.filter(r=>r.id!==d.id).map(r=>[r.id,r.code]),specValue(d.id,'rack_equipment_id'),'未指定')}</select>`:esc(specValue(d.id,'rack_equipment_id')?code(specValue(d.id,'rack_equipment_id')):'—');
    const note=d=>canManage?`<input maxlength="500" data-spec-id="${esc(d.id)}" data-spec-field="note" value="${esc(specValue(d.id,'note'))}" aria-label="${esc(d.code)} 規格備註">`:esc(specValue(d.id,'note')||'—');
    return `<p class="form-sync-hint">設備規格以清冊設備識別碼關聯（不另建設備資料），用於工程檢核：PoE 供電（交換器預算與下游設備耗電）、連接埠數量、機櫃容量（U）。空白表示未填，檢核會標示「待確認」或「無法判定」。</p>
      ${canManage?`<details class="roster-panel"><summary>批次設定規格</summary><form class="roster-editor" data-spec-form="batch">
        <label>設備類型<select name="type">${options(typeList().map(t=>[t,t]),'','全部類型')}</select></label><label>所屬樓層<select name="floor">${options(floorList().map(f=>[f,f]),'','全部樓層')}</select></label>
        <label>起始編號<input name="from" maxlength="80" placeholder="例如 CAM10"></label><label>結束編號<input name="to" maxlength="80" placeholder="例如 CAM20"></label>
        ${fields.map(([field,label,min,max,integer])=>`<label>${esc(label)}<input name="${field}" type="number" min="${min}" max="${max}" step="${integer?1:0.1}" placeholder="空白為不變更"></label>`).join('')}
        <label>安裝於機櫃<select name="rack_equipment_id"><option value="__keep">不變更</option><option value="">清除</option>${racks.map(r=>`<option value="${esc(r.id)}">${esc(r.code)}</option>`).join('')}</select></label>
        <output class="span-all" data-spec-batch-count></output><div class="construction-plan-actions span-all"><button class="primary">套用到符合的設備</button></div></form>
        <p class="form-sync-hint">例如：類型「網路攝影機」、樓層 2F、編號 CAM10～CAM20、耗電 6.5，會更新 11 台設備的耗電；空白欄位不變更，未儲存的表格修改也會一併保留。</p></details>`:''}
      <div class="drawing-filter-bar riser-toolbar"><label>設備類型<select data-spec-filter="type">${options(typeList().map(t=>[t,t]),specFilter.type,'全部類型')}</select></label><label>所屬樓層<select data-spec-filter="floor">${options(floorList().map(f=>[f,f]),specFilter.floor,'全部樓層')}</select></label>
        <label>搜尋<input type="search" data-spec-filter="search" value="${esc(specFilter.search)}" placeholder="編號、名稱、類型"></label><label class="construction-item-check"><input type="checkbox" data-spec-filter="nodes" ${specFilter.nodes?'checked':''}>只顯示配線節點</label></div>
      ${canManage?`<div class="construction-plan-actions"><button type="button" class="primary" data-spec-save ${specDraft.size?'':'disabled'}>儲存規格變更（${specDraft.size} 台）</button>${specDraft.size?'<button type="button" class="outline" data-spec-discard>放棄變更</button>':''}</div>`:''}
      <p class="roster-total">符合 <b>${rows.length}</b> 台${rows.length>shown.length?`，顯示前 ${shown.length} 台，請以類型、樓層或搜尋縮小範圍`:''}</p>
      <div class="roster-table-scroll"><table class="roster-table riser-spec-table"><thead><tr><th>設備編號</th><th>名稱／類型</th><th>樓層</th>${fields.map(f=>`<th>${esc(f[1])}</th>`).join('')}<th>安裝機櫃</th><th>備註</th></tr></thead><tbody>
      ${shown.map(d=>`<tr><th scope="row" data-label="設備編號">${esc(d.code)}</th><td data-label="名稱／類型">${esc(equipmentOwnName(d))}<small>${esc(d.type||'未填類型')}</small></td><td data-label="樓層">${esc(d.floorLabel)}</td>${fields.map(f=>`<td data-label="${esc(f[1])}">${cell(d,f)}</td>`).join('')}<td data-label="安裝機櫃">${rack(d)}</td><td data-label="備註">${note(d)}</td></tr>`).join('')||`<tr><td colspan="${fields.length+5}">沒有符合條件的設備。</td></tr>`}</tbody></table></div>`;
  }
  function checksTab(){
    const labels={warn:'需處理',pending:'待確認',unknown:'無法判定',ok:'符合'};
    return `<p class="form-sync-hint">依現有資料可判定的工程檢核（PoE、連接埠、機櫃容量依「設備規格」計算）；資料不足時標示「無法判定」或「待確認」。法規與技術標準的適用性須依工程類型、契約與設計圖說確認，系統檢核不取代專業審查。</p>
      <div class="roster-table-scroll"><table class="roster-table"><thead><tr><th>結果</th><th>項目</th><th>說明</th></tr></thead><tbody>${riserChecks(devices,links,specs).map(c=>`<tr><td data-label="結果"><span class="riser-check ${c.level}">${labels[c.level]}</span></td><th scope="row" data-label="項目">${esc(c.title)}</th><td data-label="說明">${esc(c.detail)}</td></tr>`).join('')||'<tr><td colspan="3">目前沒有需要處理的項目。</td></tr>'}</tbody></table></div>`;
  }
  function versionsTab(){
    const current=fingerprint(),next=Math.max(0,...versions.map(v=>v.version_no))+1;
    const rows=versions.map(v=>{const s=v.data_summary||{};return `<tr><th scope="row" data-label="版本">v${v.version_no}</th><td data-label="名稱">${esc(v.title)}${v.note?`<small>${esc(v.note)}</small>`:''}</td><td data-label="圖面">${esc(RISER_VIEWS[s.view]||RISER_VIEWS.riser)}<small>${esc(v.paper)}｜${Math.max(1,Math.round(Number(v.svg_bytes||0)/1024))} KB</small></td>
      <td data-label="狀態"><span class="riser-check ${v.status==='approved'?'ok':'pending'}">${v.status==='approved'?'已核定':'草稿'}</span>${v.approved_at?`<small>${esc(v.approved_by||'')} ${esc(time(v.approved_at))}</small>`:''}</td>
      <td data-label="建立">${esc(v.created_by||'')}<small>${esc(time(v.created_at))}</small></td>
      <td data-label="與目前資料">${s.fingerprint===current?'相同':'<span class="riser-check pending">資料已異動</span>'}<small>節點 ${Number(s.nodes||0)}、終端 ${Number(s.terminals||0)}、線路 ${Number(s.links||0)}</small></td>
      <td data-label="操作"><div class="construction-plan-actions"><button type="button" class="outline" data-version-download="${esc(v.id)}">下載 SVG</button><button type="button" class="outline" data-version-print="${esc(v.id)}">列印</button>${canManage&&v.status!=='approved'?`<button type="button" class="primary" data-version-approve="${esc(v.id)}">核定</button>`:''}</div></td></tr>`;}).join('');
    return `${canManage?`<details class="roster-panel" ${versions.length?'':'open'}><summary>儲存目前圖面為新版本</summary><form class="roster-editor" data-version-form>
        <label>版本名稱<input name="title" maxlength="160" required value="${esc(`${project?.name||''} 弱電工程圖 v${next}`.trim())}"></label><label>圖面<select name="view">${options(Object.entries(RISER_VIEWS),'riser')}</select></label>
        <label>圖面尺寸<select name="paper">${options(RISER_PAPERS,'A3')}</select></label><label class="span-all">說明（選填）<input name="note" maxlength="1000" placeholder="例如：依會勘結果調整 2F 配線"></label>
        <p class="form-sync-hint span-all">依目前的篩選條件（建築物、樓層、系統）、展開狀態與已儲存的版面保存圖面快照（含圖示，上限 1.5 MB）與資料摘要。草稿可核定，核定後不可修改或刪除；之後的異動請儲存新版本。</p>
        <div class="construction-plan-actions span-all"><button class="primary">儲存新版本</button></div></form></details>`:''}
      <p class="roster-total">圖面版本共 <b>${versions.length}</b> 版${versions.some(v=>v.data_summary?.fingerprint!==current)?'；標示「資料已異動」的版本與目前的設備、線路、規格或版面不同':''}</p>
      <div class="construction-plan-actions"><button type="button" class="outline" data-site-views-project="${esc(projectId)}">同步到案場承攬系統</button><span class="form-sync-hint">選擇要在案場承攬系統顯示的昇位圖、系統拓樸版本與工程圖。</span></div>
      <div class="roster-table-scroll"><table class="roster-table"><thead><tr><th>版本</th><th>名稱</th><th>圖面</th><th>狀態</th><th>建立</th><th>與目前資料</th><th>操作</th></tr></thead><tbody>${rows||'<tr><td colspan="7">尚未儲存圖面版本。</td></tr>'}</tbody></table></div>`;
  }
  function render(){
    for(const b of dialog.querySelectorAll('[data-riser-tab]'))b.setAttribute('aria-pressed',String(b.dataset.riserTab===tab));
    if(isView()){renderDiagram();return;}
    closeViewer();body.innerHTML=tab==='links'?linksTab():tab==='specs'?specsTab():tab==='checks'?checksTab():versionsTab();
    if(tab==='links')updateBatchCount();if(tab==='specs')updateSpecBatchCount();
  }
  // 圖面重畫後：未手動縮放或移動時適應視窗置中；否則保留縮放與位置（只更新適應比例與百分比）。
  function applyView(){
    const z=viewer.zoom,svg=viewer.stage?.querySelector('svg');if(!svg)return;
    const [,,w,h]=svg.getAttribute('viewBox').split(' ').map(Number);z.width=w;z.height=h;viewer.stage.style.width=w+'px';viewer.stage.style.height=h+'px';
    if(viewer.autoFit){riserFit();return;}
    const box=viewer.viewport.getBoundingClientRect();if(box.width&&box.height)z.fit=Math.min(box.width/w,box.height/h);drawingZoomApply(viewer);
  }
  // 自動檢視：手機（寬度 650 以下）預設以圖面填滿檢視區，不留上下或左右的空白，由左上角開始，其餘部分拖曳查看（最多放大到實際尺寸）；
  // 桌機與按「適應視窗」（autoFit 為 'all'）時顯示整張圖。
  function riserFit(){
    drawingFit(viewer);
    const z=viewer.zoom,box=viewer.viewport?.getBoundingClientRect();
    if(viewer.autoFit==='all'||!z.fit||!box?.width||!box.height||!window.matchMedia?.('(max-width: 650px)').matches)return;
    Object.assign(z,riserCoverView(box,z.width,z.height,z.fit));drawingZoomApply(viewer);
  }
  function fitView(){viewer.autoFit='all';drawingFit(viewer);}
  // 搜尋設備：放大到至少實際尺寸並移到檢視區中央（與工程圖定位設備相同）。
  function focusDevice(id){
    const z=viewer.zoom,el=viewer.stage?.querySelector(`[data-riser-device="${CSS.escape(id)}"]`);if(!el||!z.fit)return;
    const b=el.getBBox(),box=viewer.viewport.getBoundingClientRect();viewer.autoFit=false;z.scale=Math.max(z.scale,1);drawingZoomApply(viewer);
    z.x=box.width/2-(b.x+b.width/2)*z.scale;z.y=box.height/2-(b.y+b.height/2)*z.scale;drawingZoomApply(viewer);
  }
  function closeViewer(){viewer.resize?.disconnect();Object.assign(viewer,{host:null,viewport:null,stage:null,layout:null,resize:null});boxDrag=null;handleDrag=null;linkDrag=null;titleDrag=null;stopPreview();}
  // 拖曳建築物名稱：指標越過另一棟的名稱就放到它的另一側，以直線標示；放開後整棟一起移動。
  // names 為整張圖的新順序（篩選後只看得到部分建築物時，放在看得到的那一棟旁邊）。
  function titleDrop(d,clientX){
    const svg=viewer.stage?.querySelector('svg');if(!svg||!viewer.layout)return null;
    const x=(clientX-svg.getBoundingClientRect().left)/viewer.zoom.scale,others=riserBuildingSpans(viewer.layout,riserGeometry(devices)).filter(s=>s.name!==d.name),middle=s=>{const t=viewer.layout.titles[s.i];return t.x+t.w/2;},at=others.filter(s=>middle(s)<x).length;if(!others.length)return null;
    const names=buildingOrder().filter(n=>n!==d.name);names.splice(at<others.length?names.indexOf(others[at].name):names.indexOf(others.at(-1).name)+1,0,d.name);
    return {x,names,line:Math.round(at===0?others[0].lo-20:at===others.length?others.at(-1).hi+20:(others[at-1].hi+others[at].lo)/2)};
  }
  function titlePreview(d,drop){
    const svg=viewer.stage?.querySelector('svg');if(!svg)return;svg.querySelector('[data-riser-drop]')?.remove();if(!drop)return;
    const make=(tag,values,parent)=>{const el=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(values))el.setAttribute(k,v);parent.append(el);return el;};
    const g=make('g',{'data-riser-drop':'','pointer-events':'none'},svg),title=viewer.layout.titles.find(t=>t.text===d.name),y=title?.y||0,w=(title?.w||0)+24,left=Math.round(drop.x-w/2);
    make('line',{x1:drop.line,x2:drop.line,y1:y-34,y2:viewer.layout.height-RISER_GEOMETRY.foot,stroke:'#c76b12','stroke-width':5,'stroke-dasharray':'14 8'},g);
    make('rect',{x:left,y:y-32,width:w,height:44,rx:8,fill:'#fff8ee',stroke:'#c76b12','stroke-width':2.5},g);make('text',{x:left+12,y,'font-weight':700,fill:'#8a4a0c'},g).textContent=d.name;
  }
  // 拖曳移動與雙指縮放與工程圖檢視相同；拖曳設備或群組為移動該元件（有管理權限時），依格線對齊並即時重畫線路。
  // 一般檢視：滑鼠直接拖曳；觸控先按住約 0.35 秒再拖曳（手指滑動仍為移動圖面），放開後自動儲存。只點一下仍為選取或展開。
  // 調整版面時另可拖曳：方框右下角的大小控點（放開後依新寬度重新換行）、線路中段的圓點（沿 axis 方向移動中段，圖面即時重畫）。
  function bindViewer(){
    const {viewport}=viewer,z=viewer.zoom,pointers=new Map();let start=null,holdTimer=0;
    const grab=(box,event,held=false)=>{
      // 拉線模式：拖曳為拉線，不移動圖塊。
      if(linkMode){const from=linkEndAt(event)||linkEnd(box);if(!from)return false;linkDrag={from,held,pointer:event.pointerId,x:event.clientX,y:event.clientY,moved:false,over:null};if(held)boxElement(from.box)?.classList.add('is-link-end');return true;}
      const id=box.dataset.riserBox,key=prefix()+id,item=viewer.layout?.boxes.get(id);if(!item)return false;
      boxDrag={id,key,item,base:(editLayout?pending:layoutState.overrides)[key],direct:!editLayout,held,pointer:event.pointerId,x:event.clientX,y:event.clientY,moved:false,value:null};return true;
    };
    const release=()=>{clearTimeout(holdTimer);holdTimer=0;};
    // 觸控長按拖曳時不出現瀏覽器的圖片或文字選單。
    viewport.addEventListener('contextmenu',event=>{if(boxDrag||linkDrag||holdTimer)event.preventDefault();});
    viewport.addEventListener('wheel',event=>{event.preventDefault();if(!z.fit||boxDrag||linkDrag||titleDrag)return;viewer.autoFit=false;const r=viewport.getBoundingClientRect();drawingZoomAt(viewer,event.deltaY<0?1.2:1/1.2,event.clientX-r.left,event.clientY-r.top);},{passive:false});
    viewport.addEventListener('pointerdown',event=>{
      release();if(event.pointerType==='mouse'&&event.button!==0||boxDrag||linkDrag||handleDrag||titleDrag)return;
      // 建築物名稱：滑鼠直接拖曳；觸控在調整版面時拖曳（一般檢視的手指滑動仍為移動圖面）。
      const title=canManage&&!busy&&!linkMode&&!pointers.size&&(editLayout||event.pointerType!=='touch')&&event.target.closest('[data-riser-title]');
      if(title){event.preventDefault();titleDrag={name:title.dataset.riserTitle,pointer:event.pointerId,x:event.clientX,y:event.clientY,moved:false,drop:null};return;}
      if(editLayout&&!pointers.size){
        const resize=event.target.closest('[data-riser-resize]'),route=!resize&&event.target.closest('[data-riser-route]');
        if(resize){const g=resize.closest('[data-riser-box]'),rect=g?.querySelector('rect');if(!rect)return;event.preventDefault();
          handleDrag={kind:'resize',id:resize.dataset.riserResize,rect,handle:resize,w0:Number(rect.getAttribute('width')),h0:Number(rect.getAttribute('height')),pointer:event.pointerId,x:event.clientX,y:event.clientY,moved:false};return;}
        // 開始拖曳後才擷取指標：只點一下時 click 仍落在控點上（點選線路）。
        if(route){event.preventDefault();const key=prefix()+'edge:'+route.dataset.riserRoute;
          handleDrag={kind:'route',id:route.dataset.riserRoute,key,axis:route.dataset.axis==='y'?'y':'x',seg:Number(route.dataset.seg)||0,segs:Number(route.dataset.segs)||0,base:pending[key]?{...pending[key]}:null,pointer:event.pointerId,x:event.clientX,y:event.clientY,moved:false};return;}
      }
      const box=canManage&&!busy&&!pointers.size&&event.target.closest('[data-riser-box]');
      if(box&&editLayout){event.preventDefault();if(grab(box,event))try{viewport.setPointerCapture(event.pointerId);}catch{}return;}
      // 一般檢視：開始拖曳後才擷取指標，只點一下時 click 仍落在方框上（選取設備、展開群組）。
      if(box&&event.pointerType!=='touch'){grab(box,event);return;}
      if(box)holdTimer=setTimeout(()=>{holdTimer=0;const at=pointers.get(event.pointerId);if(!at||pointers.size!==1||start?.moved||editLayout||busy)return;
        const live=viewer.stage?.querySelector(`[data-riser-box="${CSS.escape(box.dataset.riserBox)}"]`);if(!live||!grab(live,{pointerId:event.pointerId,clientX:at.x,clientY:at.y},true))return;
        pointers.clear();start=null;if(boxDrag)markGrabbed(boxDrag.id);try{viewport.setPointerCapture(event.pointerId);}catch{}},350);
      pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
      start={x:z.x,y:z.y,scale:z.scale,points:new Map([...pointers].map(([k,v])=>[k,{...v}])),moved:false};
    });
    viewport.addEventListener('pointermove',event=>{
      if(titleDrag){
        const d=titleDrag;if(event.pointerId!==d.pointer)return;
        if(!d.moved){if(Math.hypot(event.clientX-d.x,event.clientY-d.y)<6)return;d.moved=true;viewport.classList.add('is-dragging');try{viewport.setPointerCapture(event.pointerId);}catch{}}
        d.drop=titleDrop(d,event.clientX);titlePreview(d,d.drop);return;
      }
      if(handleDrag){
        const d=handleDrag;if(event.pointerId!==d.pointer)return;
        if(!d.moved){if(Math.hypot(event.clientX-d.x,event.clientY-d.y)<4)return;d.moved=true;try{viewport.setPointerCapture(event.pointerId);}catch{}}
        const mx=(event.clientX-d.x)/z.scale,my=(event.clientY-d.y)/z.scale;
        if(d.kind==='resize'){d.w=Math.min(RISER_SIZE.maxW,Math.max(RISER_SIZE.minW,riserSnap(d.w0+mx)));d.h=Math.min(RISER_SIZE.maxH,Math.max(40,riserSnap(d.h0+my)));
          d.rect.setAttribute('width',d.w);d.rect.setAttribute('height',d.h);d.handle.setAttribute('transform',`translate(${d.w-d.w0} ${d.h-d.h0})`);return;}
        // 轉折段位移：段數與目前走線不同的舊位移不套用（畫面上也未套用），由 0 開始。
        const o=d.base||{dx:0,dy:0},s=Array.isArray(o.s)&&o.s.length===d.segs?[...o.s]:Array(d.segs).fill(0);
        s[d.seg]=(Number(s[d.seg])||0)+riserSnap(d.axis==='x'?mx:my);pending[d.key]={...o,dx:0,dy:0,s};previewDiagram();return;
      }
      if(linkDrag){
        const d=linkDrag;if(event.pointerId!==d.pointer)return;
        if(!d.moved){if(Math.hypot(event.clientX-d.x,event.clientY-d.y)<6)return;d.moved=true;boxElement(d.from.box)?.classList.add('is-link-end');try{viewport.setPointerCapture(event.pointerId);}catch{}}
        // 預覽線跟著指標；指到的圖塊以外框標示，放開即選定。
        const r=viewer.stage.querySelector('svg').getBoundingClientRect();linkPreview(d.from.box,[(event.clientX-r.left)/z.scale,(event.clientY-r.top)/z.scale]);
        const over=linkEndAt(event)?.box||null;
        if(over!==d.over){if(d.over&&d.over!==d.from.box)boxElement(d.over)?.classList.remove('is-link-end');if(over)boxElement(over)?.classList.add('is-link-end');d.over=over;}
        return;
      }
      if(boxDrag){
        const d=boxDrag;if(event.pointerId!==d.pointer)return;const mx=event.clientX-d.x,my=event.clientY-d.y;
        // 拖曳中保持目前的縮放；放開後依調整後的圖面大小自動適應視窗（使用者自行縮放或移動過圖面時保留其檢視，見 applyView）。
        if(!d.moved){if(Math.hypot(mx,my)<6)return;d.moved=true;viewport.classList.add('is-dragging');markGrabbed(d.id);try{viewport.setPointerCapture(event.pointerId);}catch{}}
        d.value=riserMoveOverride(d.item,d.base,mx/z.scale,my/z.scale);previewDiagram();return;
      }
      if(!pointers.has(event.pointerId)||!start)return;
      pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
      const r=viewport.getBoundingClientRect();
      if(pointers.size===1){
        const begin=start.points.get(event.pointerId);if(!begin)return;
        const dx=event.clientX-begin.x,dy=event.clientY-begin.y;
        if(!start.moved&&Math.hypot(dx,dy)<6)return;
        if(!start.moved){start.moved=true;viewer.autoFit=false;try{viewport.setPointerCapture(event.pointerId);}catch{}viewport.classList.add('is-dragging');}
        z.x=start.x+dx;z.y=start.y+dy;drawingZoomApply(viewer);
      }else if(pointers.size===2){
        const [a,b]=[...pointers.values()],[a0,b0]=[...start.points.values()];if(!a0||!b0)return;
        start.moved=true;viewer.autoFit=false;
        const ratio=Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,Math.hypot(a0.x-b0.x,a0.y-b0.y));
        const mid0={x:(a0.x+b0.x)/2-r.left,y:(a0.y+b0.y)/2-r.top},mid={x:(a.x+b.x)/2-r.left,y:(a.y+b.y)/2-r.top};
        z.scale=start.scale*ratio;drawingZoomApply(viewer);
        const k=z.scale/start.scale;z.x=mid.x-(mid0.x-start.x)*k;z.y=mid.y-(mid0.y-start.y)*k;drawingZoomApply(viewer);
      }
    });
    const end=event=>{
      if(titleDrag&&event.pointerId===titleDrag.pointer){
        const d=titleDrag;titleDrag=null;if(!d.moved)return;suppressClickAt=Date.now();viewport.classList.remove('is-dragging');titlePreview(d,null);
        const names=d.drop?.names;if(event.type!=='pointercancel'&&names&&names.join('\u0000')!==buildingOrder().join('\u0000'))reorderBuildings(names,`已移動 ${d.name}`);
        return;
      }
      if(handleDrag&&event.pointerId===handleDrag.pointer){
        const d=handleDrag;handleDrag=null;
        if(d.kind==='resize'){
          // 放開大小控點不當作點選方框（群組不會因此展開或收合）；沒有拖曳時不重畫（保留雙擊還原）。
          suppressClickAt=Date.now();if(!d.moved)return;if(event.type==='pointercancel'){render();return;}
          const key=prefix()+d.id;if(riserBoxKey(key))pending=riserHoldBoxes(devices,links,pending);const o=pending[key]||{dx:0,dy:0};pending[key]={...o,dx:Number(o.dx)||0,dy:Number(o.dy)||0,w:d.w,h:d.h};sizeBox=d.id;sizeTarget='box';sizeNote='';render();return;
        }
        stopPreview();
        if(event.type==='pointercancel'){if(d.base)pending[d.key]=d.base;else delete pending[d.key];render();return;}
        // 沒有移動就是點選線路（由 click 選取）；拖曳後選取該線路並重畫工具列。
        if(d.moved){suppressClickAt=Date.now();selectedEdge=d.id;selected=null;nodeLinkEdit=null;render();}
        return;
      }
      if(linkDrag&&event.pointerId===linkDrag.pointer){
        const d=linkDrag;linkDrag=null;
        // 沒有拖曳就是點選（滑鼠由 click 處理；長按後放開在此選取）。
        if(!d.moved){if(d.held){suppressClickAt=Date.now();pickLinkEnd(d.from);}return;}
        suppressClickAt=Date.now();const to=event.type==='pointercancel'?null:linkEndAt(event);
        if(to&&to.box!==d.from.box||to&&to.ids.length===1&&d.from.ids.length===1&&to.id!==d.from.id){openDrawLink(d.from,to);return;}
        linkFrom=null;render();setMoveNote(to?'請拖曳到另一個圖塊再放開。':'放開的位置沒有圖塊，沒有新增線路。');return;
      }
      if(boxDrag&&event.pointerId===boxDrag.pointer){
        const d=boxDrag;boxDrag=null;stopPreview();viewport.classList.remove('is-dragging');
        // 沒有移動就是點選；長按後放開不當作點選。調整版面時點選方框為選取要輸入大小的方框。
        if(!d.moved){if(d.held||!d.direct)suppressClickAt=Date.now();if(!d.direct){sizeBox=d.id;sizeTarget='box';sizeNote='';selectedEdge=null;}if(d.held||!d.direct)render();return;}
        suppressClickAt=Date.now();
        if(event.type==='pointercancel'||!d.value)render();
        else if(d.direct)moveBox(d.id,d.key,d.value);
        else{pending=riserSetBox(devices,links,pending,d.key,d.value);render();}
        return;
      }
      release();if(!pointers.has(event.pointerId))return;
      pointers.delete(event.pointerId);
      if(start?.moved){suppressClickAt=Date.now();viewport.classList.remove('is-dragging');}
      start=pointers.size?{x:z.x,y:z.y,scale:z.scale,points:new Map([...pointers].map(([k,v])=>[k,{...v}])),moved:true}:null;
    };
    viewport.addEventListener('pointerup',end);viewport.addEventListener('pointercancel',end);
    viewer.resize=new ResizeObserver(()=>{if(viewer.autoFit)riserFit();});viewer.resize.observe(viewport);
  }
  // 全螢幕切換（含 iOS 以覆蓋視窗代替）：重新適應視窗並更新按鈕文字。
  const onFullscreen=()=>{if(!viewer.host)return;viewer.autoFit=true;if(editLayout){render();if(!isFullscreen())viewer.host.scrollIntoView({block:'start'});}requestAnimationFrame(()=>{if(viewer.host)riserFit();});const b=viewer.host.querySelector('[data-riser-full]');if(b)b.textContent=isFullscreen()?'離開全螢幕':'全螢幕';};
  document.addEventListener('fullscreenchange',onFullscreen);
  function batchTargets(form){
    const v=k=>form.elements.namedItem(k).value;
    return riserBatchSources(devices,links,{building:v('building'),type:v('type'),floor:v('floor'),from:v('from'),to:v('to'),target:v('target'),skipLinked:form.elements.skip_linked.checked});
  }
  function updateBatchCount(){const form=body.querySelector('[data-link-form="batch"]'),out=form?.querySelector('[data-batch-count]');if(!out)return;
    try{const {list,loops}=batchTargets(form);
      out.textContent=(list.length?`將建立 ${list.length} 條線路：${riserGroupLabel(list.map(d=>d.code))}`:'沒有符合條件的設備。')+(loops.length?`（略過 ${loops.map(d=>d.code).sort(naturalCompare).join('、')}：目的地在其下游，會形成迴圈）`:'');
      out.dataset.count=list.length;}catch(error){out.textContent=error.message;out.dataset.count=0;}}
  const specTargets=form=>{const v=k=>form.elements.namedItem(k).value;return riserPickDevices([...devices.values()],{type:v('type'),floor:v('floor'),from:v('from'),to:v('to')});};
  function updateSpecBatchCount(){const form=body.querySelector('[data-spec-form="batch"]'),out=form?.querySelector('[data-spec-batch-count]');if(!out)return;
    try{const list=specTargets(form);out.textContent=list.length?`將更新 ${list.length} 台設備：${riserGroupLabel(list.map(d=>d.code))}`:'沒有符合條件的設備。';}catch(error){out.textContent=error.message;}}
  // 共用：送出後重新讀取；失敗時保留畫面與暫存修改。
  async function run(task,message){
    if(busy)return false;busy=true;body.inert=true;status.textContent='處理中…';
    // 先等直接拖曳的自動儲存完成，版面的版本才是最新的。
    try{if(layoutSaving)await layoutSaving;await task();await load();status.textContent=message;return true;}catch(error){status.textContent=error.message;return false;}finally{busy=false;body.inert=false;}
  }
  const save=(payload,message)=>run(async()=>{await apiRequest({operation:'save_construction_cable_links',payload:{project_id:projectId,...payload}});editingLink=null;},message);
  // 規格送出：每台設備送完整一列（未修改的欄位沿用現有值），附版本以防覆寫他人修改。
  function specPayload(id,changes){
    const current=specs.get(id)||{},value=key=>key in changes?changes[key]:(current[key]??'');
    return {equipment_id:id,row_version:current.row_version??null,...Object.fromEntries(RISER_SPEC_FIELDS.map(([f])=>[f,value(f)])),rack_equipment_id:value('rack_equipment_id')||'',note:value('note')||''};
  }
  async function saveSpecs(entries,message){
    const rows=entries.map(([id,changes])=>specPayload(id,changes));
    for(const row of rows){const problem=riserSpecProblem(row);if(problem){status.textContent=`${code(row.equipment_id)}：${problem}`;return false;}}
    const ok=await run(async()=>{for(let i=0;i<rows.length;i+=1000)await apiRequest({operation:'save_construction_equipment_specs',payload:{project_id:projectId,specs:rows.slice(i,i+1000)}});for(const [id] of entries)specDraft.delete(id);},message);
    return ok;
  }
  // 匯出：圖示轉為內嵌資料（只內嵌一次），PNG／列印／圖面版本不需再讀取外部檔案。
  async function icons(){
    if(iconCache)return iconCache;const out={};
    for(const url of new Set([...devices.values()].map(d=>equipmentDeviceIconUrl(d.type)))){try{const blob=await (await fetch(url)).blob();out[url]=await new Promise(r=>{const reader=new FileReader();reader.onload=()=>r(reader.result);reader.readAsDataURL(blob);});}catch{}}
    return iconCache=out;
  }
  async function exportSvgText(view=viewKey(),overrides=editLayout?pending:layoutState.overrides){
    const layout=buildLayout(view,overrides);return {layout,svg:riserSvg(layout,{title:project?.name||'',heading:RISER_VIEWS[view],icons:await icons()})};
  }
  const fileBase=(view=viewKey())=>`${project?.code||'施工規劃'}_${RISER_VIEWS[view]}`;
  function printSvg(svg,paper,name){
    const win=window.open('','_blank');if(!win)throw Error('瀏覽器阻擋了列印視窗，請允許彈出視窗。');
    // ERP 的內容安全政策不允許行內樣式，列印版面以可建構樣式表（CSSOM）設定紙張大小。
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(name)}</title></head><body>${svg}</body></html>`);win.document.close();
    try{const sheet=new win.CSSStyleSheet();sheet.replaceSync(`@page{size:${paper} landscape;margin:8mm}body{margin:0}svg{width:100%;height:auto}`);win.document.adoptedStyleSheets=[sheet];}catch{win.document.querySelector('svg')?.setAttribute('width','100%');}win.focus();setTimeout(()=>win.print(),300);
  }
  async function exportAs(kind){
    if(kind==='xlsx'){if(riserExportKeys&&!riserExportKeys.length)throw Error('請至少勾選一個要匯出的欄位。');
      const chosen=riserExportColumns(riserExportKeys),columns=chosen.map(([,label])=>({label}));
      const rows=riserLinkSheetRows(links,devices,plans,chosen);
      await GucExcelExport.saveBytes(GucExcelExport.buildWorkbook(columns,rows,'線路清冊'),GucExcelExport.filenameFor(`${project?.code||'施工規劃'}_線路清冊`));return;}
    const {layout,svg}=await exportSvgText(),blob=new Blob([svg],{type:'image/svg+xml'});
    if(kind==='svg'){riserDownload(blob,fileBase()+'.svg');return;}
    const paper=body.querySelector('[data-riser-paper]')?.value||'A3',mm={A4:[297,210],A3:[420,297],A2:[594,420]}[paper];
    if(kind==='print'){printSvg(svg,paper,fileBase());return;}
    // PNG：依圖面尺寸以 150 dpi 輸出，維持比例置中。
    // ERP 內容安全政策只允許 self 與 data: 圖片，SVG 以 data URL 載入後繪製。
    const px=[Math.round(mm[0]/25.4*150),Math.round(mm[1]/25.4*150)],url='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
    const img=await new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error('圖面轉換失敗。'));i.src=url;});
    // 圖面寬度可能因標題與圖例而大於版面寬度，以 SVG 實際尺寸計算比例。
    const w=img.naturalWidth||layout.width,h=img.naturalHeight||layout.height,scale=Math.min(px[0]/w,px[1]/h);
    const canvas=document.createElement('canvas');canvas.width=px[0];canvas.height=px[1];const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,px[0],px[1]);
    ctx.drawImage(img,(px[0]-w*scale)/2,(px[1]-h*scale)/2,w*scale,h*scale);
    const png=await new Promise(r=>canvas.toBlob(r,'image/png'));riserDownload(png,`${fileBase()}_${paper}.png`);
  }
  async function saveVersion(form){
    if(layoutSaving)await layoutSaving;
    const view=form.elements.view.value==='topology'?'topology':'riser',{layout,svg}=await exportSvgText(view,layoutState.overrides),bytes=new TextEncoder().encode(svg).length;
    if(bytes>RISER_SVG_LIMIT){status.textContent=`圖面約 ${(bytes/1048576).toFixed(1)} MB，超過 1.5 MB 上限，請以建築物、樓層或系統篩選後分別儲存。`;return;}
    const summary={view,filters:{...filters},nodes:layout.nodes.length,terminals:[...layout.groups.values()].reduce((n,g)=>n+g.devices.length,0),links:layout.links.length,fingerprint:fingerprint()};
    await run(()=>apiRequest({operation:'save_construction_riser_version',payload:{project_id:projectId,title:form.elements.title.value.trim(),paper:form.elements.paper.value,note:form.elements.note.value.trim()||null,svg,data_summary:summary}}),'已儲存圖面版本（草稿）。');
  }
  // 版本快照另行讀取（清單不含圖檔）；附加查詢參數 version_id。
  const versionSvg=async id=>(await apiRequest({method:'GET',scope:'construction_riser_version',projectId,aliasFilters:{version_id:id}})).version;
  function cancelLayoutEdit(){if(!editLayout)return false;const changed=JSON.stringify(riserCleanOverrides(pending))!==JSON.stringify(riserCleanOverrides(layoutState.overrides));editLayout=false;pending={};return changed;}
  dialog.addEventListener('change',event=>{
    const filter=event.target.closest('[data-riser-filter]');if(filter){filters[filter.dataset.riserFilter]=filter.value;selected=null;selectedEdge=null;nodeLinkEdit=null;linkFrom=null;viewer.autoFit=true;render();return;}
    // 拉線表單：選擇圖塊中的設備或整組；已填的欄位保留。
    const drawEnd=event.target.closest('[data-draw-end]');if(drawEnd){if(!drawLink)return;const side=drawEnd.dataset.drawEnd,other=side==='a'?'b':'a';
      if(drawEnd.value==='*'&&drawLink[other].id==='*')drawLink[other]={...drawLink[other],id:''};drawLink[side]={...drawLink[side],id:drawEnd.value};render();body.querySelector(`[data-draw-end="${side}"]`)?.focus({preventScroll:true});return;}
    // 線路顏色只改變上色方式，保留選取、縮放與位置。
    const color=event.target.closest('[data-riser-color]');if(color){riserColorMode=color.value==='cable'?'cable':'node';render();return;}
    // 調整版面：選取線路的接點邊（空白為自動）；改變接點邊時清除轉折段位移（依新的接點重新走線）。
    const side=event.target.closest('[data-riser-side]');
    if(side){if(!editLayout||!selectedEdge)return;const key=prefix()+'edge:'+selectedEdge,{s,...rest}=pending[key]||{},o={...rest,dx:0,dy:0};
      if(RISER_DIR[side.value])o[side.dataset.riserSide]=side.value;else delete o[side.dataset.riserSide];
      if(o.from||o.to)pending[key]=o;else delete pending[key];render();return;}
    // 方框大小：更換套用對象時，單一方框帶入目前的寬高，多個方框留空（空白為不變更）。
    const sizeSelect=event.target.closest('[data-riser-size-target]');if(sizeSelect){sizeTarget=sizeSelect.value;sizeNote='';render();body.querySelector('[data-riser-size-target]')?.focus({preventScroll:true});return;}
    // 匯出欄位勾選：記住選擇（下次匯出沿用），並更新已選欄位數。
    if(event.target.closest('[data-export-column]')){riserExportKeys=[...body.querySelectorAll('[data-export-column]:checked')].map(i=>i.value);updateExportCount();return;}
    // 線路清冊排序選單（手機版沒有表頭時使用）：只重畫表格。
    const linkSort=event.target.closest('[data-link-sort]');if(linkSort){const [key,direction]=linkSort.value.split(':');riserLinkSort={key:RISER_LINK_SORTS.some(([k])=>k===key)?key:'cable_no',direction:direction==='desc'?'desc':'asc'};updateLinkTable();return;}
    const cableType=event.target.closest('[name="cable_type"]');if(cableType?.form)syncFiberFields(cableType.form);
    const specFilterInput=event.target.closest('[data-spec-filter]');if(specFilterInput){specFilter[specFilterInput.dataset.specFilter]=specFilterInput.type==='checkbox'?specFilterInput.checked:specFilterInput.value;render();return;}
    const importFile=event.target.closest('[data-link-import-file]');if(importFile?.files[0]){void readLinkImport(importFile);return;}
    if(event.target.closest('[data-link-form="batch"]'))updateBatchCount();
    if(event.target.closest('[data-spec-form="batch"]'))updateSpecBatchCount();
  });
  // 匯入區塊的展開狀態在重畫時保留（toggle 事件不會冒泡，以捕獲階段監聽）。
  dialog.addEventListener('toggle',event=>{if(event.target.matches?.('[data-link-import]'))linkImportOpen=event.target.open;if(event.target.matches?.('[data-link-export]'))linkExportOpen=event.target.open;},true);
  dialog.addEventListener('input',event=>{
    // 拉線表單：記住已填的欄位，選擇設備、對調方向或展開群組而重畫時不會清除。
    const drawForm=event.target.closest('[data-draw-link-form]');if(drawForm){if(drawLink&&event.target.name)drawLink.values[event.target.name]=event.target.value;return;}
    if(event.target.closest('[data-link-form="batch"]'))updateBatchCount();
    if(event.target.closest('[data-spec-form="batch"]'))updateSpecBatchCount();
    // 規格表格：記錄修改但不重畫，避免輸入焦點跳離。
    const field=event.target.closest('[data-spec-field]');
    if(field){
      const id=field.dataset.specId,key=field.dataset.specField,current=specs.get(id)?.[key],original=current===null||current===undefined?'':String(current),draft={...(specDraft.get(id)||{})};
      if(field.value===original)delete draft[key];else draft[key]=field.value;
      Object.keys(draft).length?specDraft.set(id,draft):specDraft.delete(id);
      const button=body.querySelector('[data-spec-save]');if(button){button.disabled=!specDraft.size;button.textContent=`儲存規格變更（${specDraft.size} 台）`;}
      return;
    }
    const search=event.target.closest('[data-riser-search]');if(search){const d=[...devices.values()].find(x=>x.code.toLowerCase()===search.value.trim().toLowerCase());if(d){selected=d.id;selectedEdge=null;nodeLinkEdit=null;filters={building:'',floor:'',system:''};
      for(const g of buildLayout(viewKey(),{}).groups.values())if(g.devices.some(x=>x.id===d.id))expanded.add(g.key);viewer.autoFit=true;render();focusDevice(d.id);}}
  });
  dialog.onsubmit=event=>{
    event.preventDefault();const form=event.target,v=k=>form.elements.namedItem(k)?.value.trim()??'';
    if(form.hasAttribute('data-riser-size-form')){
      // 單一方框沒有改動的欄位不送出（保留自動大小）；空白為不變更。
      const box=sizeTarget==='box'?viewer.layout?.boxes.get(sizeBox):null,value=(name,now)=>{const n=Math.round(Number(v(name)));return n>0&&n!==now?n:0;},size={w:value('width',box?.w),h:value('height',box?.h)};
      if(!size.w&&!size.h){sizeNote=status.textContent=v('width')||v('height')?'寬、高與目前相同，沒有變更。':'請輸入要調整的寬或高。';render();}else sizeBoxes(size);
      body.querySelector('[data-riser-size-form] [name="width"]')?.focus({preventScroll:true});return;
    }
    if(form.dataset.linkForm==='batch'){
      let list;try{list=batchTargets(form).list;}catch(error){status.textContent=error.message;return;}
      if(!list.length){status.textContent='沒有符合條件的設備。';return;}
      if(!confirm(`建立 ${list.length} 條線路到 ${code(v('target'))}？`))return;
      const prefix=v('prefix'),port=v('port'),start=links.filter(l=>prefix&&String(l.cable_no||'').startsWith(prefix)).length;
      // 子項目與狀態依施工規劃清冊與設備施工進度（起點設備沒有清冊指派時為空白、未施工）。
      const work=d=>riserLinkWork({from_equipment_id:d.id,construction_item_ids:[],status:'pending'},plans,devices);
      void save({links:list.map((d,i)=>({from_equipment_id:d.id,to_equipment_id:v('target'),via_equipment_ids:[],cable_type:v('cable_type'),cable_spec:v('cable_spec'),system:v('system'),
        cable_no:prefix?prefix+String(start+i+1).padStart(2,'0'):'',to_port:port?port+(i+1):'',status:work(d).status,fiber_cores:fiberCores(form),construction_item_ids:work(d).items}))},`已建立 ${list.length} 條線路。`);
    }else if(form.dataset.linkForm==='single'){
      // 新增或修改線路：子項目與狀態依施工規劃清冊與設備施工進度（riserLinkPayload），經過節點與預估長度沿用線路原值。
      const l=editingLink?links.find(x=>x.id===editingLink):null,from=v('from_equipment_id'),to=v('to_equipment_id');
      if(editingLink&&!l){status.textContent='此線路已不存在，請重新選擇。';editingLink=null;render();return;}
      let cableNo;try{cableNo=formCableNo(v('cable_no'),from,l?.id);}catch(error){status.textContent=error.message;return;}
      const link=riserLinkPayload(l||{from_equipment_id:from,to_equipment_id:to,status:'pending'},{from_equipment_id:from,to_equipment_id:to,from_port:v('from_port'),to_port:v('to_port'),
        cable_type:v('cable_type'),cable_spec:v('cable_spec'),cable_no:cableNo,system:v('system'),note:v('note'),actual_length:v('actual_length'),fiber_cores:fiberCores(form),quantity:v('quantity')||'1'},plans,devices);
      void save({links:[link]},l?'已儲存線路。':'已新增線路。');
    }else if(form.hasAttribute('data-node-link-form')){
      // 交換器連接：上聯為「本機 → 對方」，下聯為「對方 → 本機」；子項目與狀態依施工規劃清冊與設備施工進度，經過節點、預估長度與備註沿用線路原值。
      const node=nodeLinkEdit?.node,l=nodeLinkEdit?.link?links.find(x=>x.id===nodeLinkEdit.link):null,peer=v('peer'),up=v('direction')!=='down';
      if(!node||!devices.has(node)||nodeLinkEdit.link&&!l){status.textContent='此連接已不存在，請重新選取設備。';nodeLinkEdit=null;render();return;}
      if(!peer||peer===node){status.textContent='請選擇要連接的交換器或節點。';return;}
      const from=up?node:peer,to=up?peer:node;let cableNo;
      try{cableNo=formCableNo(v('cable_no'),from,l?.id);}catch(error){status.textContent=error.message;return;}
      if(!l&&links.some(x=>x.from_equipment_id===from&&x.to_equipment_id===to)&&!confirm(`${code(from)} → ${code(to)} 已有線路，仍要再新增一條嗎？`))return;
      if(up&&riserRelated(links.filter(x=>x.id!==l?.id),node).down.has(peer)&&!confirm(`${code(peer)} 目前在 ${code(node)} 的下游，設為上游會形成迴圈，確定要儲存嗎？`))return;
      const link=riserLinkPayload(l||{from_equipment_id:from,to_equipment_id:to,status:'pending'},{from_equipment_id:from,to_equipment_id:to,from_port:v(up?'own_port':'peer_port'),to_port:v(up?'peer_port':'own_port'),
        cable_type:v('cable_type'),cable_spec:v('cable_spec'),fiber_cores:fiberCores(form),quantity:v('quantity')||'1',system:v('system'),cable_no:cableNo,actual_length:v('actual_length')},plans,devices);
      void run(async()=>{await apiRequest({operation:'save_construction_cable_links',payload:{project_id:projectId,links:[link]}});nodeLinkEdit=null;},`已${l?'儲存':'新增'} ${code(from)} → ${code(to)} 的連接。`);
    }else if(form.hasAttribute('data-draw-link-form')){
      // 在圖面上拉線：與單筆新增相同的欄位、編號檢查與送出格式，寫入同一份線路資料；整組時每台設備各一條，同一次儲存。
      if(!drawLink)return;const pairs=drawPairs();if(!pairs.length){drawError('請選擇要連接的設備。');return;}
      let cableNo;try{cableNo=pairs.length===1?formCableNo(v('cable_no'),pairs[0][0]):'';}catch(error){drawError(error.message);return;}
      const text=([a,b])=>`${code(a)} → ${code(b)}`,list=items=>items.slice(0,10).map(text).join('、')+(items.length>10?` 等 ${items.length} 條`:'');
      const same=pairs.filter(([a,b])=>links.some(l=>l.from_equipment_id===a&&l.to_equipment_id===b)),loops=pairs.filter(([a,b])=>riserRelated(links,a).down.has(b));
      if(same.length&&!confirm(`${list(same)} 已有線路，仍要再新增嗎？`))return;
      if(loops.length&&!confirm(`${list(loops)}：終點目前在起點的下游，新增後會形成迴圈，確定要儲存嗎？`))return;
      const rows=pairs.map(([from,to])=>riserLinkPayload({from_equipment_id:from,to_equipment_id:to,status:'pending'},{from_equipment_id:from,to_equipment_id:to,from_port:v('from_port'),to_port:v('to_port'),
        cable_type:v('cable_type'),cable_spec:v('cable_spec'),cable_no:cableNo,system:v('system'),note:v('note'),actual_length:v('actual_length'),fiber_cores:fiberCores(form),quantity:v('quantity')||'1'},plans,devices));
      const known=new Set(links.map(l=>l.id)),done=pairs.length===1?text(pairs[0]):`${pairs.length} 條線路`;
      void run(async()=>{await apiRequest({operation:'save_construction_cable_links',payload:{project_id:projectId,links:rows}});drawLink=null;},`已新增 ${done}。`).then(ok=>{
        if(!ok){drawError(status.textContent);return;}
        // 留在拉線模式可繼續拉下一條；新線路以底色標示並顯示資訊。
        const edge=viewer.layout?.edges.find(e=>e.links.some(l=>!known.has(l.id)));if(edge)selectedEdge=edge.id;render();showCanvas();
        setMoveNote(`已新增 ${done}${edge?'':'（目前的篩選條件沒有顯示這條線路）'}，可繼續拉線或按「結束拉線」；要修改或刪除請到「線路清冊與配線設定」。`);
      });
    }else if(form.dataset.specForm==='batch'){
      let list;try{list=specTargets(form);}catch(error){status.textContent=error.message;return;}
      const changes={};for(const [field] of RISER_SPEC_FIELDS)if(v(field)!=='')changes[field]=v(field);
      const rack=form.elements.namedItem('rack_equipment_id').value;if(rack!=='__keep')changes.rack_equipment_id=rack;
      if(!list.length){status.textContent='沒有符合條件的設備。';return;}
      if(!Object.keys(changes).length){status.textContent='請至少填寫一個要設定的規格。';return;}
      if(!confirm(`更新 ${list.length} 台設備的規格（${riserGroupLabel(list.map(d=>d.code))}）？`))return;
      void saveSpecs(list.filter(d=>d.id!==changes.rack_equipment_id).map(d=>[d.id,{...(specDraft.get(d.id)||{}),...changes}]),`已更新 ${list.length} 台設備的規格。`);
    }else if(form.hasAttribute('data-version-form')){
      if(!form.elements.title.value.trim()){status.textContent='請填寫版本名稱。';return;}
      void saveVersion(form).catch(error=>{status.textContent=error.message;});
    }
  };
  // 調整版面：雙擊方框右下角的大小控點，還原為依文字的自動大小（保留位置）。
  dialog.addEventListener('dblclick',event=>{
    const grip=editLayout&&event.target.closest('[data-riser-resize]');if(!grip)return;
    const key=prefix()+grip.dataset.riserResize,o=pending[key];if(!o||!('w' in o||'h' in o))return;
    const {w,h,...rest}=o;pending[key]=rest;status.textContent='已還原方框大小，按「儲存版面」後生效。';sizeBox=grip.dataset.riserResize;sizeTarget='box';sizeNote='';render();
  });
  dialog.onclick=async event=>{
    // 拖曳移動圖面或設備後放開，不當作點選。
    if(Date.now()-suppressClickAt<400&&event.target.closest('[data-riser-canvas]')){suppressClickAt=0;return;}
    // 拉線模式：在圖面上點選圖塊為選擇線路的兩端，不展開群組、不選取設備或線路。
    if(linkMode&&event.target.closest('[data-riser-canvas]')){const end=!busy&&linkEnd(event.target);if(end)pickLinkEnd(end);return;}
    const target=event.target.closest('button,[data-riser-device],[data-riser-group],[data-riser-edge]');if(!target||busy)return;
    if(target.hasAttribute('data-riser-close')){dialog.close();return;}
    // 線路清冊表頭排序：第一次點小→大，再點同一欄切換大→小。
    if(target.hasAttribute('data-link-sort-key')){const key=target.dataset.linkSortKey;riserLinkSort={key,direction:riserLinkSort?.key===key&&riserLinkSort.direction==='asc'?'desc':'asc'};updateLinkTable(key);return;}
    if(target.hasAttribute('data-riser-tab')){if(cancelLayoutEdit())status.textContent='已取消未儲存的版面調整。';exitLinkMode();tab=target.dataset.riserTab;selected=null;selectedEdge=null;nodeLinkEdit=null;render();return;}
    // 調整版面：還原選取線路的走線（接點邊與中段位置都回到自動）。
    if(target.hasAttribute('data-riser-route-reset')){if(editLayout&&selectedEdge){delete pending[prefix()+'edge:'+selectedEdge];status.textContent='已還原這條線路的走線，按「儲存版面」後生效。';render();}return;}
    if(target.hasAttribute('data-riser-route-close')){selectedEdge=null;render();return;}
    if(target.hasAttribute('data-riser-size-auto')){sizeBoxes(null);return;}
    if(target.hasAttribute('data-riser-building-move')||target.hasAttribute('data-riser-building-default')){
      if(!editLayout)return;let names=buildingOrder();const name=target.dataset.building,at=names.indexOf(name),step=Number(target.dataset.riserBuildingMove)||0;
      if(!step)names=riserSortBuildings(names,{});else{if(at<0||at+step<0||at+step>=names.length)return;names.splice(at,1);names.splice(at+step,0,name);}
      reorderBuildings(names,step?`已將 ${name} 往${step<0?'左':'右'}移`:'建築物已依名稱排列');
      // 連續按時焦點留在同一棟的按鈕；移到最旁邊時改到另一個方向的按鈕。
      if(step){const own=[...body.querySelectorAll('[data-riser-building-move]')].filter(b=>b.dataset.building===name&&!b.disabled);(own.find(b=>Number(b.dataset.riserBuildingMove)===step)||own[0])?.focus({preventScroll:true});}
      return;}
    if(target.hasAttribute('data-riser-undo')){undoMove();return;}
    // 在圖面上新增線路：進入或結束拉線模式、重新選擇圖塊、對調起點與終點（連接埠一起對調）。
    if(target.hasAttribute('data-riser-link-mode')){exitLinkMode();linkMode=target.dataset.riserLinkMode==='on'&&canManage&&!editLayout;selected=null;selectedEdge=null;nodeLinkEdit=null;moveNote='';status.textContent='';render();showCanvas();return;}
    if(target.hasAttribute('data-draw-link-clear')){linkFrom=null;drawLink=null;moveNote='';status.textContent='';render();showCanvas();return;}
    if(target.hasAttribute('data-draw-link-swap')){if(!drawLink)return;const {from_port='',to_port='',...rest}=drawLink.values;drawLink={...drawLink,swap:!drawLink.swap,values:{...rest,from_port:to_port,to_port:from_port}};render();body.querySelector('[data-draw-link-swap]')?.focus({preventScroll:true});return;}
    if(target.hasAttribute('data-riser-layout')){
      const action=target.dataset.riserLayout;
      if(action==='edit'){if(layoutSaving)await layoutSaving;moveNote='';editLayout=true;pending=JSON.parse(JSON.stringify(layoutState.overrides||{}));selected=null;selectedEdge=null;nodeLinkEdit=null;
        sizeBox=target.dataset.riserSizeOpen||null;sizeTarget='box';sizeNote='';status.textContent='調整版面：拖曳設備或群組移動位置；點選方框可輸入寬、高，或拖曳右下角調整大小；點選線路可指定接點邊，拖曳線路上的圓點移動該段轉折。';render();
        viewer.host?.scrollIntoView({block:'start'});if(sizeBox){const input=body.querySelector('[data-riser-size-form] [name="width"]');input?.focus({preventScroll:true});input?.select();}return;}
      if(action==='cancel'){cancelLayoutEdit();status.textContent='';render();return;}
      if(action==='reset'){const ordered=tab!=='topology'&&Object.keys(riserBuildingKeys(pending)).length;for(const key of Object.keys(pending))if(tab==='topology'?key.startsWith('topo:'):!key.startsWith('topo:')&&!key.startsWith(RISER_BUILDING))delete pending[key];sizeNote='';status.textContent=`已還原自動排列${ordered?'（保留建築物順序，可按「依名稱排列」還原）':''}，按「儲存版面」後生效。`;render();return;}
      if(action==='save'){const overrides=riserPackOverrides(pending,devices);if(Object.keys(overrides).length>2000){status.textContent='手動調整的元件過多（上限 2000 個）。';return;}
        void run(async()=>{await apiRequest({operation:'save_construction_riser_layout',payload:{project_id:projectId,overrides,row_version:layoutState.row_version}});editLayout=false;pending={};moves=[];},'已儲存版面。');return;}
    }
    if(target.hasAttribute('data-riser-device')){selected=selected===target.dataset.riserDevice?null:target.dataset.riserDevice;selectedEdge=null;nodeLinkEdit=null;render();return;}
    if(target.hasAttribute('data-riser-group')){const key=target.dataset.riserGroup;expanded.has(key)?expanded.delete(key):expanded.add(key);render();return;}
    // 點選線路：一般檢視捲到線路資訊；調整版面時留在圖面（線路工具列在圖面上方）。
    if(target.hasAttribute('data-riser-edge')){selectedEdge=target.dataset.riserEdge;selected=null;nodeLinkEdit=null;render();if(!editLayout)body.querySelector('[data-riser-info]')?.scrollIntoView({block:'nearest'});return;}
    // 交換器連接：新增（空白）或修改選取節點的連接；從線路資訊「修改這條連接」時改選起點節點。
    if(target.hasAttribute('data-node-link-edit')||target.hasAttribute('data-node-link-open')){
      if(target.hasAttribute('data-node-link-open')){const l=links.find(x=>x.id===target.dataset.nodeLinkOpen);if(!l)return;selected=l.from_equipment_id;selectedEdge=null;nodeLinkEdit={node:selected,link:l.id};}
      else if(selected)nodeLinkEdit={node:selected,link:target.dataset.nodeLinkEdit||''};
      render();const form=body.querySelector('[data-node-link-form]');form?.scrollIntoView({block:'nearest'});form?.elements.namedItem('peer')?.focus({preventScroll:true});return;}
    if(target.hasAttribute('data-node-link-cancel')){nodeLinkEdit=null;render();return;}
    if(target.hasAttribute('data-riser-zoom')){if(!viewer.zoom.fit)return;
      const kind=target.dataset.riserZoom,box=viewer.viewport.getBoundingClientRect();
      if(kind==='in'||kind==='out'){viewer.autoFit=false;drawingZoomAt(viewer,kind==='in'?1.4:1/1.4,box.width/2,box.height/2);return;}
      if(kind==='reset'&&(selected||selectedEdge)){selected=null;selectedEdge=null;nodeLinkEdit=null;viewer.autoFit=true;render();return;}
      // 重設視角回到預設檢視（手機為填滿檢視區），適應視窗顯示整張圖。
      if(kind==='reset'){viewer.autoFit=true;riserFit();return;}
      fitView();return;}
    if(target.hasAttribute('data-riser-full')){if(viewer.host)await toggleDrawingFullscreen(viewer);return;}
    if(target.hasAttribute('data-riser-export')){try{await exportAs(target.dataset.riserExport);}catch(error){status.textContent=error.message;}return;}
    if(target.hasAttribute('data-export-select')){const all=target.dataset.exportSelect==='all';for(const input of body.querySelectorAll('[data-export-column]'))input.checked=all;
      riserExportKeys=all?RISER_LINK_COLUMNS.map(([key])=>key):[];updateExportCount();return;}
    if(target.hasAttribute('data-link-edit')){editingLink=target.dataset.linkEdit;render();body.querySelector('[data-link-form="single"]')?.scrollIntoView({block:'nearest'});return;}
    if(target.hasAttribute('data-link-cancel')){editingLink=null;render();return;}
    if(target.hasAttribute('data-link-delete')){const l=links.find(x=>x.id===target.dataset.linkDelete);if(!l||!confirm(`刪除線路 ${l.cable_no||''}（${code(l.from_equipment_id)} → ${code(l.to_equipment_id)}）？`))return;
      void save({delete:[{id:l.id,row_version:l.row_version}]},'已刪除線路。');return;}
    if(target.hasAttribute('data-link-import-confirm')){
      const rows=linkImport?.result;if(!rows||rows.some(r=>r.errors.length))return;
      const write=rows.filter(r=>r.action==='新增'||r.action==='更新'),adds=write.filter(r=>r.action==='新增').length,summary=`${write.length} 條線路（新增 ${adds}、更新 ${write.length-adds}）`;
      if(!write.length||!confirm(`匯入 ${summary}？`))return;
      void run(async()=>{await apiRequest({operation:'save_construction_cable_links',payload:{project_id:projectId,links:write.map(r=>r.payload)}});linkImport=null;linkImportOpen=false;editingLink=null;},`已匯入 ${summary}。`);return;}
    if(target.hasAttribute('data-link-import-cancel')){linkImport=null;render();return;}
    if(target.hasAttribute('data-spec-save')){if(specDraft.size)void saveSpecs([...specDraft.entries()],`已儲存 ${specDraft.size} 台設備的規格。`);return;}
    if(target.hasAttribute('data-spec-discard')){specDraft.clear();render();return;}
    if(target.hasAttribute('data-version-approve')){const v=versions.find(x=>x.id===target.dataset.versionApprove);if(!v||!confirm(`核定 v${v.version_no}「${v.title}」？核定後不可修改或刪除。`))return;
      void run(()=>apiRequest({operation:'approve_construction_riser_version',payload:{project_id:projectId,version_id:v.id}}),`已核定 v${v.version_no}。`);return;}
    if(target.hasAttribute('data-version-download')||target.hasAttribute('data-version-print')){
      const id=target.dataset.versionDownload||target.dataset.versionPrint,v=versions.find(x=>x.id===id);if(!v)return;
      try{status.textContent='讀取圖面版本…';const snapshot=await versionSvg(id),name=`${project?.code||'施工規劃'}_${RISER_VIEWS[v.data_summary?.view]||RISER_VIEWS.riser}_v${v.version_no}${v.status==='approved'?'_核定':''}`;
        if(target.hasAttribute('data-version-download'))riserDownload(new Blob([snapshot.svg],{type:'image/svg+xml'}),name+'.svg');else printSvg(snapshot.svg,v.paper,name);status.textContent='';}
      catch(error){status.textContent=error.message;}
    }
  };
  const endSession=()=>dialog.close();window.addEventListener('guc:session-changed',endSession);
  // Esc：拉線時先取消目前的拉線，再按一次結束拉線模式；覆蓋視窗式全螢幕（iOS）時先離開全螢幕，不關閉視窗。
  dialog.oncancel=event=>{if(busy){event.preventDefault();return;}
    if(linkMode){event.preventDefault();if(linkDrag||linkFrom||drawLink){linkDrag=null;linkFrom=null;drawLink=null;}else exitLinkMode();moveNote='';status.textContent='';render();return;}
    if(viewer.host?.classList.contains('is-pseudo-fullscreen')){event.preventDefault();void toggleDrawingFullscreen(viewer);}};
  dialog.onclose=()=>{window.removeEventListener('guc:session-changed',endSession);document.removeEventListener('fullscreenchange',onFullscreen);closeViewer();dialog.remove();onClose?.();};
  // 開啟時圖面適應視窗並置中（與工程圖相同）；滾輪、雙指或＋／－可放大閱讀。
  try{status.textContent='讀取中…';await load();status.textContent='';}
  catch(error){status.textContent=error.message;}
}
// 昇位圖／線路在新的瀏覽器分頁開啟（openConstructionView）；無法開新分頁時在目前頁面開啟。
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-open-riser]');
  if(!button)return;
  if(typeof openConstructionView==='function'&&openConstructionView('riser',button.dataset.openRiser))return;
  openConstructionRiser(button.dataset.openRiser).catch(error=>showToast(error.message));
});
