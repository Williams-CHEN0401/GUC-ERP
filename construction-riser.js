// 弱電工程昇位圖與線路清冊（概念驗證）。
// 資料來源只有兩個：施工規劃清冊（設備與配線節點，以設備識別碼 id 關聯）與 construction_cable_links（線路）。
// 圖面以建築物 → 樓層為主要結構：配線節點在左、終端設備群組在右；同節點、同類型的終端設備合併為「CAM10～CAM20 × 11」，可展開。
// 系統產生的圖面為規劃與製圖輔助，正式施工圖、竣工圖及須專業簽證的圖說仍須依規定審查。
const CABLE_TYPES=['網路線','光纖','控制線','訊號線','電源線','同軸線','其他'];
const CABLE_COLORS={'網路線':'#2f6fd6','光纖':'#c76b12','控制線':'#7a4fc2','訊號線':'#178a6b','電源線':'#c0392b','同軸線':'#5b6b74'};
const CABLE_STATUS={pending:'未施工',in_progress:'施工中',completed:'已完成'};
const UNKNOWN_FLOOR='未指定樓層',UNKNOWN_BUILDING='未指定建築物';

// SVG／PNG 下載（以正確的檔案類型）；Excel 沿用共用匯出。
function riserDownload(blob,name){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function cableColor(type){return CABLE_COLORS[type]||'#5b6b74';}
// 自然排序：CAM2 在 CAM10 之前。
function naturalCompare(a,b){return String(a).localeCompare(String(b),'zh-Hant',{numeric:true,sensitivity:'base'});}
// 同一台設備可能出現在多個施工主項目，依識別碼合併；各欄位取第一個非空白值。
function riserDevices(plans){
  const map=new Map();
  for(const plan of plans||[])for(const p of plan.drawing_points||[]){
    if(!p.id)continue;const current=map.get(p.id)||{id:p.id,code:p.code,plans:[]};
    for(const key of ['name','type','model','building','floor','location','note'])if(!current[key]&&p[key])current[key]=p[key];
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
// 群組標籤：CAM10～CAM20 × 11（單台時只顯示編號）。
function riserGroupLabel(codes){
  const sorted=[...codes].sort(naturalCompare);
  return sorted.length===1?sorted[0]:`${sorted[0]}～${sorted.at(-1)} × ${sorted.length}`;
}
// 版面計算：回傳節點、群組、線路的座標與正交折線。filters：building、floor、system；expanded：展開的群組鍵。
function riserLayout(devices,links,{building='',floor='',system='',expanded=new Set()}={}){
  const visibleLinks=links.filter(l=>devices.has(l.from_equipment_id)&&devices.has(l.to_equipment_id)&&(!system||l.system===system));
  const nodeIds=riserNodeIds(devices,visibleLinks),COL=600,NODE_W=180,NODE_H=50,GROUP_W=230,ROW=64,TOP=96,PAD=24;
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
  const nodes=[...nodeIds].map(id=>devices.get(id)).filter(d=>d&&(inScope(d)||[...groups.values()].some(g=>g.target===d.id)));
  const buildings=[...new Set([...nodes.map(n=>n.buildingLabel),...[...groups.values()].map(g=>g.building),...[...unlinked.keys()].map(k=>k.split('\u0000')[0])])].sort((a,b)=>a===UNKNOWN_BUILDING?1:b===UNKNOWN_BUILDING?-1:naturalCompare(a,b));
  const floorsOf=b=>[...new Set([...nodes.filter(n=>n.buildingLabel===b).map(n=>n.floorLabel),...[...groups.values()].filter(g=>g.building===b).map(g=>g.floor),...[...unlinked.keys()].filter(k=>k.startsWith(b+'\u0000')).map(k=>k.split('\u0000')[1])])]
    .sort((x,y)=>floorRank(y)-floorRank(x)||naturalCompare(x,y));
  const allFloors=[...new Set(buildings.flatMap(floorsOf))].sort((x,y)=>floorRank(y)-floorRank(x)||naturalCompare(x,y));
  // 同一樓層在各建築物共用同一條樓層帶，方便跨建築物對照。
  const boxes=new Map(),bands=[];let y=TOP;
  for(const f of allFloors){
    let rows=1;
    for(const b of buildings){
      const n=nodes.filter(x=>x.buildingLabel===b&&x.floorLabel===f).length;
      const g=[...groups.values()].filter(x=>x.building===b&&x.floor===f).reduce((sum,x)=>sum+(expanded.has(x.key)?Math.ceil((x.devices.length*22+30)/ROW):1),0)+(unlinked.has(`${b}\u0000${f}`)?1:0);
      rows=Math.max(rows,n,g);
    }
    const h=rows*ROW+PAD*2;bands.push({floor:f,y,h});
    buildings.forEach((b,bi)=>{
      const x0=bi*COL+60;let ny=y+PAD,gy=y+PAD;
      nodes.filter(x=>x.buildingLabel===b&&x.floorLabel===f).sort((p,q)=>naturalCompare(p.code,q.code)).forEach(n=>{boxes.set(n.id,{kind:'node',id:n.id,x:x0+30,y:ny,w:NODE_W,h:NODE_H,device:n});ny+=ROW;});
      [...groups.values()].filter(g=>g.building===b&&g.floor===f).sort((p,q)=>naturalCompare(p.devices[0].code,q.devices[0].code)).forEach(g=>{
        const open=expanded.has(g.key),h2=open?g.devices.length*22+30:NODE_H;
        boxes.set(g.key,{kind:'group',id:g.key,x:x0+COL-GROUP_W-40,y:gy,w:GROUP_W,h:h2,group:g,open});gy+=open?Math.ceil((h2+14)/ROW)*ROW:ROW;
      });
      const pending=unlinked.get(`${b}\u0000${f}`);
      if(pending)boxes.set('unlinked:'+b+f,{kind:'unlinked',id:'unlinked:'+b+f,x:x0+COL-GROUP_W-40,y:gy,w:GROUP_W,h:NODE_H,devices:pending});
    });
    y+=h;
  }
  // 線路：終端群組 → 節點（同樓層水平，跨樓層經節點右側通道）；節點 ↔ 節點（左側骨幹通道，跨建築物經上方通道）。
  const edges=[],lane=new Map();
  for(const g of groups.values()){
    const from=boxes.get(g.key),to=boxes.get(g.target);if(!from||!to)continue;
    const sy=from.y+NODE_H/2,ty=to.y+to.h/2,sx=from.x,tx=to.x+to.w,mid=tx+Math.max(24,(sx-tx)/2);
    const status=g.links.every(l=>l.status==='completed')?'completed':g.links.some(l=>l.status!=='pending')?'in_progress':'pending';
    const spec=[...new Set(g.links.map(l=>l.cable_spec||''))];
    edges.push({id:'g:'+g.key,kind:'branch',links:g.links,color:cableColor(g.cable),status,label:[g.cable||'線材待設定',spec.length===1&&spec[0]?spec[0]:spec.some(Boolean)?'多種規格':'規格待設定'].join(' '),
      points:Math.abs(sy-ty)<1?[[sx,sy],[tx,ty]]:[[sx,sy],[mid,sy],[mid,ty],[tx,ty]],from:g.key,to:g.target});
  }
  for(const link of visibleLinks){
    if(!nodeIds.has(link.from_equipment_id)||!nodeIds.has(link.to_equipment_id))continue;
    const a=boxes.get(link.from_equipment_id),b=boxes.get(link.to_equipment_id);if(!a||!b)continue;
    const ay=a.y+a.h/2,by=b.y+b.h/2,col=Math.floor((a.x-60)/COL),k=lane.get(col)||0;lane.set(col,k+1);
    const laneA=a.x-14-k*7;let points;
    if(Math.floor((b.x-60)/COL)===col)points=[[a.x,ay],[laneA,ay],[laneA,by],[b.x,by]];
    else{const top=TOP-24-k*7,laneB=b.x-14-k*7;points=[[a.x,ay],[laneA,ay],[laneA,top],[laneB,top],[laneB,by],[b.x,by]];}
    edges.push({id:'l:'+link.id,kind:'trunk',links:[link],color:cableColor(link.cable_type),status:link.status,label:[link.cable_type||'線材待設定',link.cable_spec||'規格待設定'].join(' '),points,from:link.from_equipment_id,to:link.to_equipment_id});
  }
  const width=Math.max(1,buildings.length)*COL+60,height=y+120;
  return {width,height,buildings,bands,boxes,edges,groups,nodes,unlinked,links:visibleLinks,TOP,COL};
}
// 上游／下游：線路方向為「終端 → 節點 → 上層節點」，to 為上游。
function riserRelated(links,id){
  const up=new Set(),down=new Set(),walk=(start,next,seen)=>{const queue=[start];while(queue.length){const cur=queue.shift();for(const l of links)for(const n of next(l,cur))if(!seen.has(n)){seen.add(n);queue.push(n);}}};
  walk(id,(l,cur)=>l.from_equipment_id===cur?[l.to_equipment_id]:[],up);
  walk(id,(l,cur)=>l.to_equipment_id===cur?[l.from_equipment_id]:[],down);
  return {up,down};
}
// 工程檢核（依資料可判定的項目；資料不足時標示「無法判定」或「待確認」，不視為已確認的設計）。
function riserChecks(devices,links){
  const out=[],nodes=riserNodeIds(devices,links),linked=new Set(links.flatMap(l=>[l.from_equipment_id,l.to_equipment_id]));
  const loose=[...devices.values()].filter(d=>!nodes.has(d.id)&&!linked.has(d.id)).map(d=>d.code).sort(naturalCompare);
  if(loose.length)out.push({level:'warn',title:'設備尚未指定配線目的地',detail:`${loose.length} 台：${loose.slice(0,12).join('、')}${loose.length>12?' 等':''}`});
  const noSpec=links.filter(l=>!l.cable_type||!l.cable_spec);if(noSpec.length)out.push({level:'pending',title:'線材類型或規格待設定',detail:`${noSpec.length} 條線路`});
  const ports=new Map();for(const l of links)for(const [id,port] of [[l.from_equipment_id,l.from_port],[l.to_equipment_id,l.to_port]])if(port){const key=id+'\u0000'+port.toLowerCase();ports.set(key,[...(ports.get(key)||[]),l]);}
  const dup=[...ports.entries()].filter(([,v])=>v.length>1).map(([k])=>`${devices.get(k.split('\u0000')[0])?.code||'?'} ${k.split('\u0000')[1].toUpperCase()}`);
  if(dup.length)out.push({level:'warn',title:'連接埠重複使用',detail:dup.slice(0,10).join('、')});
  const far=links.filter(l=>l.cable_type==='網路線'&&Number(l.estimated_length||l.actual_length)>90);
  if(far.length)out.push({level:'warn',title:'網路線長度超過 90 公尺（待確認）',detail:`${far.map(l=>l.cable_no||devices.get(l.from_equipment_id)?.code).join('、')}：銅纜水平佈線永久鏈路一般以 90 公尺為上限（TIA-568／ISO/IEC 11801），請確認設計或改用光纖。`});
  const cross=links.filter(l=>devices.get(l.from_equipment_id)?.buildingLabel!==devices.get(l.to_equipment_id)?.buildingLabel);
  if(cross.length)out.push({level:'pending',title:'跨建築物線路（待確認）',detail:`${cross.length} 條，請確認骨幹路徑、引進管路與線材等級。`});
  const nofloor=[...devices.values()].filter(d=>d.floorLabel===UNKNOWN_FLOOR);if(nofloor.length)out.push({level:'pending',title:'樓層未設定',detail:`${nofloor.length} 台設備無法放入樓層，請填寫「所屬樓層」或設置區域（例如 2F）。`});
  out.push({level:'unknown',title:'PoE 供電、機櫃容量、光纖芯數',detail:'無法判定：清冊尚未記錄設備功耗、機櫃 U 數與光纖芯數。'});
  return out;
}
function riserSvg(layout,{title='',selected=null,related=null,icons={}}={}){
  const {width,height,bands,boxes,edges,buildings,COL}=layout,now=new Date().toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
  const dim=id=>selected&&related&&!(id===selected||related.up.has(id)||related.down.has(id));
  const icon=(d,x,y)=>`<image href="${esc(icons[equipmentIconUrl(equipmentIconKey(d?.type))]||equipmentIconUrl(equipmentIconKey(d?.type)))}" x="${x}" y="${y}" width="30" height="30"/>`;
  const legendTypes=[...new Set(edges.map(e=>e.links[0]?.cable_type||''))].filter(Boolean);
  const parts=[`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="'Noto Sans TC',sans-serif" font-size="13" class="riser-svg">`,
    `<rect width="${width}" height="${height}" fill="#fffefa"/>`,
    `<text x="24" y="30" font-size="20" font-weight="700" fill="#303b34">${esc(title)}｜弱電工程昇位圖（概念驗證）</text>`,
    `<text x="24" y="52" fill="#66715b">產生時間 ${esc(now)}｜設備 ${layout.nodes.length} 個節點、${[...layout.groups.values()].reduce((n,g)=>n+g.devices.length,0)} 台終端｜線路 ${layout.links.length} 條｜系統產生之規劃輔助圖，非正式施工圖或竣工圖</text>`];
  buildings.forEach((b,i)=>parts.push(`<text x="${i*COL+90}" y="${layout.TOP-8}" font-weight="700" fill="#4b6047">${esc(b)}</text>`));
  for(const band of bands)parts.push(`<rect x="0" y="${band.y}" width="${width}" height="${band.h}" fill="${bands.indexOf(band)%2?'#f7f6ef':'#fbfaf5'}"/><line x1="0" x2="${width}" y1="${band.y+band.h}" y2="${band.y+band.h}" stroke="#c8ccbc" stroke-dasharray="6 5"/><text x="14" y="${band.y+30}" font-size="22" font-weight="700" fill="#303b34">${esc(band.floor)}</text>`);
  for(const e of edges){
    const op=dim(e.from)&&dim(e.to)?0.18:1,pts=e.points.map(p=>p.join(',')).join(' '),[lx,ly]=e.points[Math.floor(e.points.length/2)-1]||e.points[0];
    parts.push(`<g data-riser-edge="${esc(e.id)}" opacity="${op}"><polyline points="${pts}" fill="none" stroke="transparent" stroke-width="14"/><polyline points="${pts}" fill="none" stroke="${e.color}" stroke-width="${e.kind==='trunk'?3.5:2.5}" ${e.status==='pending'?'stroke-dasharray="7 5"':''}/><text x="${lx+6}" y="${ly-6}" font-size="11" fill="${e.color}">${esc(e.label)}</text></g>`);
  }
  for(const box of boxes.values()){
    const op=box.kind==='group'?(box.group.devices.every(d=>dim(d.id))?0.25:1):box.kind==='node'&&dim(box.id)?0.25:1;
    if(box.kind==='node'){const d=box.device;parts.push(`<g data-riser-device="${esc(d.id)}" opacity="${op}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="6" fill="#eef0e8" stroke="${selected===d.id?'#c76b12':'#5b6b74'}" stroke-width="${selected===d.id?3:1.5}"/>${icon(d,box.x+8,box.y+10)}<text x="${box.x+46}" y="${box.y+21}" font-weight="700" fill="#303b34">${esc(d.code)}</text><text x="${box.x+46}" y="${box.y+39}" font-size="11" fill="#66715b">${esc((d.name||d.type||'').slice(0,14))}</text></g>`);}
    else if(box.kind==='group'){const g=box.group,d=g.devices[0];parts.push(`<g data-riser-group="${esc(g.key)}" opacity="${op}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="8" fill="#eaf2fd" stroke="${g.devices.some(x=>x.id===selected)?'#c76b12':'#2f6fd6'}" stroke-width="1.5"/>${icon(d,box.x+8,box.y+10)}<text x="${box.x+46}" y="${box.y+21}" font-weight="700" fill="#1f4f9a">${esc(riserGroupLabel(g.devices.map(x=>x.code)))}</text><text x="${box.x+46}" y="${box.y+39}" font-size="11" fill="#4b5d73">${esc(g.type||'終端設備')}｜${box.open?'點選收合':'點選展開'}</text>`);
      if(box.open)[...g.devices].sort((p,q)=>naturalCompare(p.code,q.code)).forEach((x,i)=>parts.push(`<text data-riser-device="${esc(x.id)}" x="${box.x+52}" y="${box.y+64+i*22}" font-size="12" fill="${x.id===selected?'#c76b12':'#303b34'}">${esc(x.code)} ${esc((x.name&&x.name!==x.code?x.name:x.location||'').slice(0,16))}</text>`));
      parts.push('</g>');}
    else parts.push(`<g data-riser-unlinked="${esc(box.id)}"><rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="8" fill="#fff6e6" stroke="#c76b12" stroke-dasharray="5 4"/><text x="${box.x+12}" y="${box.y+21}" font-weight="700" fill="#8a4a0c">尚未指定配線目的地 × ${box.devices.length}</text><text x="${box.x+12}" y="${box.y+39}" font-size="11" fill="#8a4a0c">${esc(riserGroupLabel(box.devices.map(d=>d.code)).split(' × ')[0])}</text></g>`);
  }
  const ly=height-92;parts.push(`<g transform="translate(24 ${ly})"><text font-weight="700" fill="#303b34">圖例</text>`);
  let lx=0;for(const t of legendTypes.length?legendTypes:['網路線','光纖']){parts.push(`<line x1="${lx}" x2="${lx+34}" y1="20" y2="20" stroke="${cableColor(t)}" stroke-width="3"/><text x="${lx+40}" y="24" font-size="12">${esc(t)}</text>`);lx+=110;}
  parts.push(`<line x1="${lx}" x2="${lx+34}" y1="20" y2="20" stroke="#5b6b74" stroke-width="2.5" stroke-dasharray="7 5"/><text x="${lx+40}" y="24" font-size="12">未施工（虛線）</text>`);
  parts.push(`<rect x="0" y="36" width="30" height="20" rx="4" fill="#eef0e8" stroke="#5b6b74"/><text x="36" y="51" font-size="12">配線節點（機房／機櫃／交換器）</text><rect x="260" y="36" width="30" height="20" rx="4" fill="#eaf2fd" stroke="#2f6fd6"/><text x="296" y="51" font-size="12">終端設備群組</text><rect x="420" y="36" width="30" height="20" rx="4" fill="#fff6e6" stroke="#c76b12" stroke-dasharray="5 4"/><text x="456" y="51" font-size="12">尚未指定配線目的地</text></g>`);
  parts.push('</svg>');return parts.join('');
}

async function openConstructionRiser(projectId){
  const dialog=document.createElement('dialog');dialog.className='matrix-import-dialog roster-v2 riser-dialog';dialog.setAttribute('aria-label','弱電工程昇位圖與線路');
  dialog.innerHTML=`<header class="roster-head"><div><h2>弱電工程昇位圖與線路</h2><p>由施工規劃清冊（設備與配線節點）與線路關聯自動產生；修改設備編號、樓層或配線後重新產生即反映。</p></div><button type="button" class="roster-close" data-riser-close aria-label="關閉">×</button></header>
    <div class="roster-scroll"><div class="roster-item-chips" role="tablist"><button type="button" class="outline" data-riser-tab="diagram" aria-pressed="true">昇位圖</button><button type="button" class="outline" data-riser-tab="links" aria-pressed="false">線路清冊與配線設定</button><button type="button" class="outline" data-riser-tab="checks" aria-pressed="false">工程檢核</button></div>
    <div data-riser-body></div></div><output class="roster-status" role="status" aria-live="polite"></output>`;
  document.body.append(dialog);dialog.showModal();
  const body=dialog.querySelector('[data-riser-body]'),status=dialog.querySelector('output');
  let plans=[],devices=new Map(),links=[],canManage=false,tab='diagram',filters={building:'',floor:'',system:''},expanded=new Set(),selected=null,selectedEdge=null,zoom=1,busy=false,editingLink=null;
  const project=byId(state.projects,projectId);
  async function load(){
    const [data,cables]=await Promise.all([apiRequest({method:'GET',scope:'construction_plans',projectId}),apiRequest({method:'GET',scope:'construction_cables',projectId})]);
    if(!dialog.open)return;mergeConstructionContext(data);
    plans=(data.construction_plans||[]).filter(p=>p.project_id===projectId);devices=riserDevices(plans);links=cables.links||[];canManage=Boolean(cables.can_manage);render();
  }
  const code=id=>devices.get(id)?.code||'（已移除的設備）';
  const options=(list,value,empty)=>`${empty?`<option value="">${esc(empty)}</option>`:''}${list.map(([v,t])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(t)}</option>`).join('')}`;
  const deviceOptions=(value,filter=()=>true,empty='請選擇設備')=>options([...devices.values()].filter(filter).sort((a,b)=>naturalCompare(a.code,b.code)).map(d=>[d.id,`${d.code}${d.name&&d.name!==d.code?' '+d.name:''}（${d.floorLabel}）`]),value,empty);
  function diagram(){
    const layout=riserLayout(devices,links,{...filters,expanded}),related=selected?riserRelated(layout.links,selected):null;
    const buildings=[...new Set([...devices.values()].map(d=>d.buildingLabel))].sort(naturalCompare),floors=[...new Set([...devices.values()].map(d=>d.floorLabel))].sort((x,y)=>floorRank(y)-floorRank(x)),systems=[...new Set(links.map(l=>l.system).filter(Boolean))].sort();
    const svg=riserSvg(layout,{title:project?.name||'',selected,related});
    return `<div class="drawing-filter-bar riser-toolbar"><label>建築物<select data-riser-filter="building">${options(buildings.map(b=>[b,b]),filters.building,'全部建築物')}</select></label>
      <label>樓層<select data-riser-filter="floor">${options(floors.map(f=>[f,f]),filters.floor,'全部樓層')}</select></label><label>所屬系統<select data-riser-filter="system">${options(systems.map(s=>[s,s]),filters.system,'全部系統')}</select></label>
      <label>搜尋設備<input type="search" data-riser-search placeholder="設備編號或名稱" list="riserDeviceList"></label><datalist id="riserDeviceList">${[...devices.values()].map(d=>`<option value="${esc(d.code)}">`).join('')}</datalist>
      <div class="construction-plan-actions"><button type="button" class="outline" data-riser-zoom="out" aria-label="縮小">－</button><button type="button" class="outline" data-riser-zoom="fit">適應視窗</button><button type="button" class="outline" data-riser-zoom="in" aria-label="放大">＋</button><button type="button" class="outline" data-riser-full>全螢幕</button></div>
      <details class="riser-output" ${window.matchMedia?.('(max-width: 650px)').matches?'':'open'}><summary>圖面尺寸與輸出</summary><div class="construction-plan-actions"><label>圖面尺寸<select data-riser-paper>${options([['A4','A4 橫式'],['A3','A3 橫式'],['A2','A2 橫式']],'A3')}</select></label><button type="button" class="outline" data-riser-export="svg">下載 SVG</button><button type="button" class="outline" data-riser-export="png">下載 PNG</button><button type="button" class="outline" data-riser-export="print">列印／PDF</button></div></details></div>
      ${layout.boxes.size?`<div class="riser-canvas" data-riser-canvas tabindex="0" aria-label="昇位圖，可拖曳平移">${svg}</div>`:'<p class="form-sync-hint">尚無可繪製的設備。請在施工規劃清冊建立設備與配線節點（例如網路機櫃、PoE 交換器），並在「線路清冊與配線設定」設定配線目的地。</p>'}
      <div class="riser-info" data-riser-info>${infoPanel(layout)}</div>`;
  }
  function infoPanel(layout){
    if(selectedEdge){const e=layout.edges.find(x=>x.id===selectedEdge);if(!e)return '';
      return `<h3>線路資訊</h3><table class="roster-table roster-preview"><thead><tr><th>線路編號</th><th>起點</th><th>終點</th><th>線材／規格</th><th>數量</th><th>預估／實際長度</th><th>狀態</th></tr></thead><tbody>${e.links.map(l=>`<tr><th scope="row" data-label="線路編號">${esc(l.cable_no||'—')}</th><td data-label="起點">${esc(code(l.from_equipment_id))}${l.from_port?' '+esc(l.from_port):''}</td><td data-label="終點">${esc(code(l.to_equipment_id))}${l.to_port?' '+esc(l.to_port):''}</td><td data-label="線材／規格">${esc(l.cable_type||'待設定')}／${esc(l.cable_spec||'待設定')}</td><td data-label="數量">${l.quantity}</td><td data-label="長度">${l.estimated_length??'待設定'}／${l.actual_length??'—'}</td><td data-label="狀態">${CABLE_STATUS[l.status]}</td></tr>`).join('')}</tbody></table>`;}
    if(!selected)return '<p class="form-sync-hint">點選設備可查看資料與上下游線路（會以高亮顯示）；點選線路可查看起點、終點與施工狀態；點選設備群組可展開個別設備。</p>';
    const d=devices.get(selected);if(!d)return '';const rel=riserRelated(layout.links,selected),own=links.filter(l=>l.from_equipment_id===d.id||l.to_equipment_id===d.id);
    return `<h3>${esc(d.code)} ${esc(d.name&&d.name!==d.code?d.name:'')}</h3><p>${esc([d.type,d.model].filter(Boolean).join('／')||'未填類型')}｜${esc(d.buildingLabel)} ${esc(d.floorLabel)}${d.location&&d.location!==d.floorLabel?' '+esc(d.location):''}｜施工主項目：${esc([...new Set(d.plans)].join('、'))}</p>
      <p>上游：${esc([...rel.up].map(code).join(' → ')||'無')}｜下游：${rel.down.size?esc([...rel.down].map(code).sort(naturalCompare).slice(0,20).join('、'))+(rel.down.size>20?` 等 ${rel.down.size} 台`:''):'無'}</p>
      <p>直接連接的線路 ${own.length} 條${own.length?'：'+own.map(l=>`${esc(l.cable_no||'未編號')}（${esc(l.cable_type||'線材待設定')}，${CABLE_STATUS[l.status]}）`).slice(0,8).join('、'):''}</p>`;
  }
  function linksTab(){
    const nodes=riserNodeIds(devices,links),isNode=d=>nodes.has(d.id),types=[...new Set([...devices.values()].map(d=>d.type||'未填類型'))].sort();
    const rows=links.map(l=>`<tr><th scope="row" data-label="線路編號">${esc(l.cable_no||'—')}</th><td data-label="系統">${esc(l.system||'—')}</td><td data-label="起點">${esc(code(l.from_equipment_id))}${l.from_port?`<small>${esc(l.from_port)}</small>`:''}</td><td data-label="終點">${esc(code(l.to_equipment_id))}${l.to_port?`<small>${esc(l.to_port)}</small>`:''}</td><td data-label="經過節點">${esc((l.via_equipment_ids||[]).map(code).join('、')||'—')}</td><td data-label="線材／規格">${esc(l.cable_type||'待設定')}<small>${esc(l.cable_spec||'規格待設定')}</small></td><td data-label="數量">${l.quantity}</td><td data-label="長度（預估／實際）">${l.estimated_length??'待設定'}／${l.actual_length??'—'}</td><td data-label="狀態">${CABLE_STATUS[l.status]}</td>${canManage?`<td data-label="操作"><div class="construction-plan-actions"><button type="button" class="outline" data-link-edit="${esc(l.id)}">修改</button><button type="button" class="outline danger" data-link-delete="${esc(l.id)}">刪除</button></div></td>`:''}</tr>`).join('');
    const l=editingLink?links.find(x=>x.id===editingLink):null;
    return `${canManage?`<details class="roster-panel" open><summary>批次設定配線目的地</summary><form class="roster-editor" data-link-form="batch">
        <label>設備類型<select name="type">${options(types.map(t=>[t,t]),'','全部類型')}</select></label><label>所屬樓層<select name="floor">${options([...new Set([...devices.values()].map(d=>d.floorLabel))].sort((x,y)=>floorRank(y)-floorRank(x)).map(f=>[f,f]),'','全部樓層')}</select></label>
        <label>起始編號<input name="from" maxlength="80" placeholder="例如 CAM10"></label><label>結束編號<input name="to" maxlength="80" placeholder="例如 CAM20"></label>
        <label>配線目的地（節點）<select name="target" required>${deviceOptions('',isNode,'請選擇機櫃、交換器等節點')}</select></label><label>經過節點（選填）<select name="via">${deviceOptions('',isNode,'不指定')}</select></label>
        <label>線材類型<select name="cable_type">${options(CABLE_TYPES.map(t=>[t,t]),'網路線','待設定')}</select></label><label>線材規格<input name="cable_spec" maxlength="120" placeholder="例如 CAT.6，空白為待設定"></label>
        <label>所屬系統<input name="system" maxlength="80" placeholder="例如 監視系統"></label><label>線路編號前綴（選填）<input name="prefix" maxlength="60" placeholder="例如 C2-"></label>
        <label>連接埠前綴（選填）<input name="port" maxlength="20" placeholder="例如 P，依序 P1、P2…"></label><label class="construction-item-check span-all"><input type="checkbox" name="skip_linked" checked>略過已有線路的設備</label>
        <output class="span-all" data-batch-count></output><div class="construction-plan-actions span-all"><button class="primary">建立線路</button></div></form>
        <p class="form-sync-hint">例如：類型「網路攝影機」、樓層 2F、編號 CAM10～CAM20，目的地 SW-02、經過 RACK-02、網路線 CAT.6，會建立 11 條線路。未填的規格、長度與連接埠會標示「待設定」，不會自動產生。</p></details>
      <details class="roster-panel" ${l?'open':''}><summary>${l?'修改線路':'新增單條線路（例如樓層交換器至核心交換器）'}</summary><form class="roster-editor" data-link-form="single">
        <label>起點設備<select name="from_equipment_id" required>${deviceOptions(l?.from_equipment_id||'')}</select></label><label>起點連接埠<input name="from_port" maxlength="80" value="${esc(l?.from_port||'')}"></label>
        <label>終點設備<select name="to_equipment_id" required>${deviceOptions(l?.to_equipment_id||'')}</select></label><label>終點連接埠<input name="to_port" maxlength="80" value="${esc(l?.to_port||'')}"></label>
        <label>線材類型<select name="cable_type">${options(CABLE_TYPES.map(t=>[t,t]),l?.cable_type||'','待設定')}</select></label><label>線材規格<input name="cable_spec" maxlength="120" value="${esc(l?.cable_spec||'')}"></label>
        <label>線路編號<input name="cable_no" maxlength="80" value="${esc(l?.cable_no||'')}"></label><label>所屬系統<input name="system" maxlength="80" value="${esc(l?.system||'')}"></label>
        <label>數量<input name="quantity" type="number" min="1" max="1000" value="${l?.quantity||1}"></label><label>預估長度（公尺）<input name="estimated_length" type="number" min="0" step="0.1" value="${l?.estimated_length??''}"></label>
        <label>實際長度（公尺）<input name="actual_length" type="number" min="0" step="0.1" value="${l?.actual_length??''}"></label><label>施工狀態<select name="status">${options(Object.entries(CABLE_STATUS),l?.status||'pending')}</select></label>
        <label class="span-all">備註<input name="note" maxlength="1000" value="${esc(l?.note||'')}"></label>
        <div class="construction-plan-actions span-all"><button class="primary">${l?'儲存修改':'新增線路'}</button>${l?'<button type="button" class="outline" data-link-cancel>取消修改</button>':''}</div></form></details>`:'<p class="form-sync-hint">目前為檢視權限，可查看線路與匯出。</p>'}
      <div class="construction-plan-actions"><button type="button" class="outline" data-riser-export="xlsx">匯出 Excel 線路清冊</button></div>
      <p class="roster-total">線路共 <b>${links.length}</b> 條</p>
      <div class="roster-table-scroll"><table class="roster-table"><thead><tr><th>線路編號</th><th>系統</th><th>起點</th><th>終點</th><th>經過節點</th><th>線材／規格</th><th>數量</th><th>長度（預估／實際）</th><th>狀態</th>${canManage?'<th>操作</th>':''}</tr></thead><tbody>${rows||`<tr><td colspan="10">尚未建立線路。</td></tr>`}</tbody></table></div>`;
  }
  function checksTab(){
    const labels={warn:'需處理',pending:'待確認',unknown:'無法判定'};
    return `<p class="form-sync-hint">依現有資料可判定的工程檢核；資料不足時標示「無法判定」或「待確認」。法規與技術標準的適用性須依工程類型、契約與設計圖說確認，系統檢核不取代專業審查。</p>
      <div class="roster-table-scroll"><table class="roster-table"><thead><tr><th>結果</th><th>項目</th><th>說明</th></tr></thead><tbody>${riserChecks(devices,links).map(c=>`<tr><td data-label="結果"><span class="riser-check ${c.level}">${labels[c.level]}</span></td><th scope="row" data-label="項目">${esc(c.title)}</th><td data-label="說明">${esc(c.detail)}</td></tr>`).join('')||'<tr><td colspan="3">目前沒有需要處理的項目。</td></tr>'}</tbody></table></div>`;
  }
  function render(){
    for(const b of dialog.querySelectorAll('[data-riser-tab]'))b.setAttribute('aria-pressed',String(b.dataset.riserTab===tab));
    body.innerHTML=tab==='diagram'?diagram():tab==='links'?linksTab():checksTab();
    if(tab==='diagram')applyZoom();if(tab==='links')updateBatchCount();
  }
  function applyZoom(){const svg=body.querySelector('.riser-svg');if(!svg)return;const w=Number(svg.getAttribute('viewBox').split(' ')[2]),h=Number(svg.getAttribute('viewBox').split(' ')[3]);svg.style.width=Math.round(w*zoom)+'px';svg.style.height=Math.round(h*zoom)+'px';}
  function batchTargets(form){
    const v=k=>form.elements.namedItem(k).value,nodes=riserNodeIds(devices,links),linked=new Set(links.map(l=>l.from_equipment_id));
    let list=[...devices.values()].filter(d=>!nodes.has(d.id)&&(!v('type')||(d.type||'未填類型')===v('type'))&&(!v('floor')||d.floorLabel===v('floor'))&&(!form.elements.skip_linked.checked||!linked.has(d.id)));
    if(v('from')||v('to')){const range=new Set(equipmentCodeRange(list.map(d=>d.code),v('from')||v('to'),v('to')||v('from')));list=list.filter(d=>range.has(d.code));}
    return list.filter(d=>d.id!==v('target')&&d.id!==v('via')).sort((a,b)=>naturalCompare(a.code,b.code));
  }
  function updateBatchCount(){const form=body.querySelector('[data-link-form="batch"]'),out=form?.querySelector('[data-batch-count]');if(!out)return;
    try{const list=batchTargets(form);out.textContent=list.length?`將建立 ${list.length} 條線路：${riserGroupLabel(list.map(d=>d.code))}`:'沒有符合條件的設備。';out.dataset.count=list.length;}catch(error){out.textContent=error.message;out.dataset.count=0;}}
  async function save(payload,message){
    if(busy)return;busy=true;body.inert=true;status.textContent='處理中…';
    try{await apiRequest({operation:'save_construction_cable_links',payload:{project_id:projectId,...payload}});editingLink=null;await load();status.textContent=message;}
    catch(error){status.textContent=error.message;}finally{busy=false;body.inert=false;}
  }
  // 匯出：圖示轉為內嵌資料，PNG／列印時不需再讀取外部檔案。
  async function exportSvgText(){
    const layout=riserLayout(devices,links,{...filters,expanded}),icons={};
    for(const url of new Set([...devices.values()].map(d=>equipmentIconUrl(equipmentIconKey(d.type))))){try{const blob=await (await fetch(url)).blob();icons[url]=await new Promise(r=>{const reader=new FileReader();reader.onload=()=>r(reader.result);reader.readAsDataURL(blob);});}catch{}}
    return {layout,svg:riserSvg(layout,{title:project?.name||'',icons})};
  }
  const fileBase=()=>`${project?.code||'施工規劃'}_弱電工程昇位圖`;
  async function exportAs(kind){
    if(kind==='xlsx'){const columns=['線路編號','所屬系統','起點設備','起點連接埠','終點設備','終點連接埠','經過節點','線材類型','線材規格','數量','預估長度（公尺）','實際長度（公尺）','施工狀態','備註'].map(label=>({label}));
      const rows=links.map(l=>[l.cable_no||'',l.system||'',code(l.from_equipment_id),l.from_port||'',code(l.to_equipment_id),l.to_port||'',(l.via_equipment_ids||[]).map(code).join('、'),l.cable_type||'待設定',l.cable_spec||'待設定',l.quantity,l.estimated_length??'',l.actual_length??'',CABLE_STATUS[l.status],l.note||'']);
      await GucExcelExport.saveBytes(GucExcelExport.buildWorkbook(columns,rows,'線路清冊'),GucExcelExport.filenameFor(`${project?.code||'施工規劃'}_線路清冊`));return;}
    const {layout,svg}=await exportSvgText(),blob=new Blob([svg],{type:'image/svg+xml'});
    if(kind==='svg'){riserDownload(blob,fileBase()+'.svg');return;}
    const paper=body.querySelector('[data-riser-paper]')?.value||'A3',mm={A4:[297,210],A3:[420,297],A2:[594,420]}[paper];
    if(kind==='print'){const win=window.open('','_blank');if(!win)throw Error('瀏覽器阻擋了列印視窗，請允許彈出視窗。');
      // ERP 的內容安全政策不允許行內樣式，列印版面以可建構樣式表（CSSOM）設定紙張大小。
      win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(fileBase())}</title></head><body>${svg}</body></html>`);win.document.close();
      try{const sheet=new win.CSSStyleSheet();sheet.replaceSync(`@page{size:${paper} landscape;margin:8mm}body{margin:0}svg{width:100%;height:auto}`);win.document.adoptedStyleSheets=[sheet];}catch{win.document.querySelector('svg')?.setAttribute('width','100%');}win.focus();setTimeout(()=>win.print(),300);return;}
    // PNG：依圖面尺寸以 150 dpi 輸出，維持比例置中。
    // ERP 內容安全政策只允許 self 與 data: 圖片，SVG 以 data URL 載入後繪製。
    const px=[Math.round(mm[0]/25.4*150),Math.round(mm[1]/25.4*150)],scale=Math.min(px[0]/layout.width,px[1]/layout.height),url='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
    const img=await new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error('圖面轉換失敗。'));i.src=url;});
    const canvas=document.createElement('canvas');canvas.width=px[0];canvas.height=px[1];const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,px[0],px[1]);
    ctx.drawImage(img,(px[0]-layout.width*scale)/2,(px[1]-layout.height*scale)/2,layout.width*scale,layout.height*scale);
    const png=await new Promise(r=>canvas.toBlob(r,'image/png'));riserDownload(png,`${fileBase()}_${paper}.png`);
  }
  dialog.addEventListener('change',event=>{
    const filter=event.target.closest('[data-riser-filter]');if(filter){filters[filter.dataset.riserFilter]=filter.value;selected=null;selectedEdge=null;render();return;}
    if(event.target.closest('[data-link-form="batch"]'))updateBatchCount();
  });
  dialog.addEventListener('input',event=>{
    if(event.target.closest('[data-link-form="batch"]'))updateBatchCount();
    const search=event.target.closest('[data-riser-search]');if(search){const d=[...devices.values()].find(x=>x.code.toLowerCase()===search.value.trim().toLowerCase());if(d){selected=d.id;selectedEdge=null;filters={building:'',floor:'',system:''};
      for(const g of riserLayout(devices,links).groups.values())if(g.devices.some(x=>x.id===d.id))expanded.add(g.key);render();body.querySelector(`[data-riser-device="${CSS.escape(d.id)}"]`)?.scrollIntoView({block:'center',inline:'center'});}}
  });
  dialog.onsubmit=event=>{
    event.preventDefault();const form=event.target,v=k=>form.elements.namedItem(k)?.value.trim()??'';
    if(form.dataset.linkForm==='batch'){
      let list;try{list=batchTargets(form);}catch(error){status.textContent=error.message;return;}
      if(!list.length){status.textContent='沒有符合條件的設備。';return;}
      if(!confirm(`建立 ${list.length} 條線路到 ${code(v('target'))}？`))return;
      const prefix=v('prefix'),port=v('port'),start=links.filter(l=>prefix&&String(l.cable_no||'').startsWith(prefix)).length;
      void save({links:list.map((d,i)=>({from_equipment_id:d.id,to_equipment_id:v('target'),via_equipment_ids:v('via')?[v('via')]:[],cable_type:v('cable_type'),cable_spec:v('cable_spec'),system:v('system'),
        cable_no:prefix?prefix+String(start+i+1).padStart(2,'0'):'',to_port:port?port+(i+1):'',status:'pending'}))},`已建立 ${list.length} 條線路。`);
    }else if(form.dataset.linkForm==='single'){
      const l=editingLink?links.find(x=>x.id===editingLink):null;
      const link={...(l?{id:l.id,row_version:l.row_version,via_equipment_ids:l.via_equipment_ids}:{}),...Object.fromEntries(['from_equipment_id','to_equipment_id','from_port','to_port','cable_type','cable_spec','cable_no','system','status','note','estimated_length','actual_length'].map(k=>[k,v(k)])),quantity:v('quantity')||'1'};
      void save({links:[link]},l?'已儲存線路。':'已新增線路。');
    }
  };
  // 拖曳平移（滑鼠與觸控皆可，觸控另可用原生捲動）。
  let drag=null;
  dialog.addEventListener('pointerdown',event=>{const canvas=event.target.closest('[data-riser-canvas]');if(canvas&&event.pointerType==='mouse'&&event.button===0)drag={canvas,x:event.clientX,y:event.clientY,left:canvas.scrollLeft,top:canvas.scrollTop,moved:false};});
  dialog.addEventListener('pointermove',event=>{if(!drag)return;const dx=event.clientX-drag.x,dy=event.clientY-drag.y;if(Math.abs(dx)+Math.abs(dy)>4)drag.moved=true;drag.canvas.scrollLeft=drag.left-dx;drag.canvas.scrollTop=drag.top-dy;});
  dialog.addEventListener('pointerup',()=>{setTimeout(()=>{drag=null;},0);});
  dialog.onclick=async event=>{
    if(drag?.moved)return;
    const target=event.target.closest('button,[data-riser-device],[data-riser-group],[data-riser-edge]');if(!target||busy)return;
    if(target.hasAttribute('data-riser-close')){dialog.close();return;}
    if(target.hasAttribute('data-riser-tab')){tab=target.dataset.riserTab;render();return;}
    if(target.hasAttribute('data-riser-device')){selected=selected===target.dataset.riserDevice?null:target.dataset.riserDevice;selectedEdge=null;render();return;}
    if(target.hasAttribute('data-riser-group')){const key=target.dataset.riserGroup;expanded.has(key)?expanded.delete(key):expanded.add(key);render();return;}
    if(target.hasAttribute('data-riser-edge')){selectedEdge=target.dataset.riserEdge;selected=null;render();body.querySelector('[data-riser-info]')?.scrollIntoView({block:'nearest'});return;}
    if(target.hasAttribute('data-riser-zoom')){const canvas=body.querySelector('[data-riser-canvas]'),svg=canvas?.querySelector('svg');if(!svg)return;
      const kind=target.dataset.riserZoom;zoom=kind==='in'?Math.min(3,zoom*1.25):kind==='out'?Math.max(0.2,zoom/1.25):Math.min(1.5,(canvas.clientWidth-8)/Number(svg.getAttribute('viewBox').split(' ')[2]));applyZoom();return;}
    if(target.hasAttribute('data-riser-full')){const canvas=body.querySelector('[data-riser-canvas]');if(document.fullscreenElement)await document.exitFullscreen();else await canvas?.requestFullscreen?.().catch(()=>{status.textContent='此瀏覽器不支援全螢幕。';});return;}
    if(target.hasAttribute('data-riser-export')){try{await exportAs(target.dataset.riserExport);}catch(error){status.textContent=error.message;}return;}
    if(target.hasAttribute('data-link-edit')){editingLink=target.dataset.linkEdit;render();body.querySelector('[data-link-form="single"]')?.scrollIntoView({block:'nearest'});return;}
    if(target.hasAttribute('data-link-cancel')){editingLink=null;render();return;}
    if(target.hasAttribute('data-link-delete')){const l=links.find(x=>x.id===target.dataset.linkDelete);if(!l||!confirm(`刪除線路 ${l.cable_no||''}（${code(l.from_equipment_id)} → ${code(l.to_equipment_id)}）？`))return;
      void save({delete:[{id:l.id,row_version:l.row_version}]},'已刪除線路。');}
  };
  const endSession=()=>dialog.close();window.addEventListener('guc:session-changed',endSession);
  dialog.oncancel=event=>{if(busy)event.preventDefault();};
  dialog.onclose=()=>{window.removeEventListener('guc:session-changed',endSession);dialog.remove();};
  try{status.textContent='讀取中…';await load();status.textContent='';
    // 開啟時適應視窗寬度，但不小於 60%，避免多棟建築時文字過小（可拖曳或縮小檢視全圖）。
    const canvas=body.querySelector('[data-riser-canvas]'),svg=canvas?.querySelector('svg');if(svg){zoom=Math.max(0.6,Math.min(1,(canvas.clientWidth-8)/Number(svg.getAttribute('viewBox').split(' ')[2])));applyZoom();}}
  catch(error){status.textContent=error.message;}
}
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-open-riser]');
  if(button)openConstructionRiser(button.dataset.openRiser).catch(error=>showToast(error.message));
});
