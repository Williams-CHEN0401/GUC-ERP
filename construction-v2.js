// 工作管理第二版共用功能：設備圖示、子項目日期排程與甘特圖、子項目設備指派。
// 資料仍以既有施工規劃（主項目）、子項目與清冊為唯一來源；權限由 Gateway 與 RPC 驗證。

/* ---------- 設備圖示：沿用案場承攬系統的承攬項目圖示（透明背景版本） ---------- */
const EQUIPMENT_ICON_KEYS=['monitoring','audio','phone','network','barrier','emergency','access','rack','ap','fiber','box'];
// 配線節點（機房、配線架、機櫃、弱電箱、交換器、控制主機）與終端設備共用同一份清冊與圖示資源。
const WIRING_NODE_TYPES=['主機房','電信室','弱電機房','MDF 主配線架','IDF 中間配線架','網路機櫃','壁掛式機櫃','弱電箱','接線箱','光纖收容箱','光纖配線架','網路配線架','網路交換器','PoE 交換器','門禁控制器','廣播控制主機','錄影主機','影像分配器','影像接收器'];
const EQUIPMENT_TYPE_SUGGESTIONS=['監視攝影機','廣播喇叭','門禁讀卡機','網路設備','對講設備','電話','柵欄機','緊急求救按鈕','無線基地台','筆記型電腦','螢幕','投影機',...WIRING_NODE_TYPES];
// 與案場系統 serviceNavigationIcon 相同的判斷順序，另加入常見設備類型關鍵字；配線節點（機櫃、光纖、弱電箱、AP）優先判斷，
// 避免「網路機櫃」「光纖配線架」被歸為一般網路設備。案場承攬系統以同一份 /assets/equipment-icons 圖示顯示（不另存圖檔）。
function equipmentIconKey(text){
  const value=String(text||'').toLocaleLowerCase('zh-Hant');
  if(!value.trim())return '';
  if(value.includes('籃球場投幣機'))return 'access';
  if(/(emergency|\bsos\b|求救|緊急)/.test(value))return 'emergency';
  if(/(barrier|parking|柵欄|栅栏|停車|閘門)/.test(value))return 'barrier';
  if(/(phone|telephone|電話|話機)/.test(value))return 'phone';
  if(/(光纖|fiber|\bodf\b)/.test(value))return 'fiber';
  if(/(機櫃|rack|\bmdf\b|\bidf\b|配線架|機房|電信室)/.test(value))return 'rack';
  if(/(弱電箱|接線箱|端子箱|配線箱|\bbox\b)/.test(value))return 'box';
  if(/(無線基地台|無線網路|wi-?fi|\bap\b|access point)/.test(value))return 'ap';
  if(/(surveillance|monitor|cctv|camera|監控|監視|攝影|錄影)/.test(value))return 'monitoring';
  if(/(cabling|network|switch|弱電|網路|佈線|布線|交換器|集線器)/.test(value))return 'network';
  if(/(audio|speaker|broadcast|音響|廣播|喇叭|擴音)/.test(value))return 'audio';
  if(/(access|door|card|門禁|刷卡|讀卡|卡機)/.test(value))return 'access';
  return '';
}
const EQUIPMENT_SVG_ICONS=new Set(['rack','ap','fiber','box']);
function equipmentIconUrl(key){return key?`/assets/equipment-icons/${key}.${EQUIPMENT_SVG_ICONS.has(key)?'svg':'png'}`:'/assets/equipment-icons/default.svg';}
// 設備類型圖示：每種設備類型各自一個圖示（/assets/equipment-icons/types），盡量不重複。
// 只影響畫面上的設備圖示；承攬項目判斷、同步與昇位圖機櫃判斷仍用上方 equipmentIconKey 的分類，不受影響。
// 依序比對，較具體的類型在前（例如「閃光喇叭」先於「喇叭」、「PoE 交換器」先於「交換器」、「壁掛式機櫃」先於「機櫃」）。
const EQUIPMENT_TYPE_ICON_RULES=[
  // 影音設備放在最前面：「HDMI switch」是影像切換器，不是網路交換器；「閉路電視」仍是攝影機。
  ['camera',/閉路電視/],
  ['av-splitter',/(影像|影音|視訊).*(分配|切換|矩陣)|(hdmi|displayport|\bdvi\b|\bvga\b).*(分配|切換|矩陣|splitter|matrix|switch)/],
  ['av-receiver',/(影像|影音|視訊|hdmi).*(接收|延長|receiver|extender)/],
  ['projector',/(投影機|projector)/],
  ['laptop',/(筆記型電腦|筆電|notebook|laptop)/],
  ['display',/(螢幕|顯示器|顯示幕|電視|display(?!port))/],
  ['strobe-speaker',/(閃光喇叭|閃光揚聲|strobe)/],
  ['amplifier',/(擴大機|擴音機|功放|amplifier|\bamp\b)/],
  ['broadcast-controller',/(廣播.*(主機|控制)|broadcast.*(host|controller)|廣播盤)/],
  ['speaker',/(喇叭|揚聲器|speaker|horn)/],
  ['nvr',/(錄影主機|錄影機|\bnvr\b|\bdvr\b)/],
  ['camera',/(攝影機|攝影|監視|camera|cctv|\bipc\b)/],
  ['access-controller',/(門禁.*控制|access.*controller|門禁主機)/],
  ['card-reader',/(讀卡|刷卡|卡機|card.?reader|門禁|投幣機)/],
  ['sos-button',/((求救|緊急|sos).*(按鈕|按鍵|押扣|button)|緊急押扣)/],
  ['sos-system',/(求救|緊急|\bsos\b|emergency)/],
  ['intercom',/(對講|intercom|門口機)/],
  ['phone',/(電話|話機|phone)/],
  ['barrier',/(柵欄|栅栏|閘門|barrier|停車)/],
  ['ap',/(無線基地台|無線網路|wi-?fi|\bap\b|access point)/],
  ['fiber-box',/(光纖收容|光纖盒|光纖終端箱|fiber.*box)/],
  ['fiber-panel',/(光纖|fiber|\bodf\b)/],
  ['mdf',/(\bmdf\b|主配線架)/],
  ['idf',/(\bidf\b|中間配線架)/],
  ['patch-panel',/(配線架|patch.?panel)/],
  ['poe-switch',/\bpoe\b/],
  ['switch',/(交換器|集線器|switch|\bhub\b)/],
  ['wall-rack',/(壁掛.*機櫃|wall.*(rack|cabinet))/],
  ['rack',/(機櫃|rack|cabinet)/],
  ['lv-room',/弱電機房/],
  ['telecom-room',/(電信室|telecom)/],
  ['server-room',/(機房|server.?room)/],
  ['junction-box',/(接線箱|端子箱|配線箱|junction)/],
  ['weak-box',/(弱電箱|\bbox\b)/],
  ['network-device',/(網路|network|router|路由|佈線|布線|弱電)/],
];
// 只知道承攬項目（分類）時使用的代表圖示。
const EQUIPMENT_CATEGORY_TYPE_ICON={monitoring:'camera',audio:'speaker',phone:'phone',network:'network-device',barrier:'barrier',emergency:'sos-button',access:'card-reader',rack:'rack',ap:'ap',fiber:'fiber-panel',box:'weak-box'};
function equipmentTypeIconKey(text){
  const value=String(text||'').toLocaleLowerCase('zh-Hant');if(!value.trim())return '';
  for(const [key,pattern] of EQUIPMENT_TYPE_ICON_RULES)if(pattern.test(value))return key;
  return EQUIPMENT_CATEGORY_TYPE_ICON[equipmentIconKey(value)]||'';
}
// 影音設備在訊號路徑上的角色：來源（筆電）→ 分配器 → 接收器 → 顯示設備（螢幕、投影機）；不是影音設備時為空白。
const EQUIPMENT_AV_ROLES={laptop:'source','av-splitter':'splitter','av-receiver':'receiver',display:'display',projector:'display'};
function equipmentAvRole(type){return EQUIPMENT_AV_ROLES[equipmentTypeIconKey(type)]||'';}
function equipmentTypeIconUrl(key){return `/assets/equipment-icons/types/${key||'default'}.svg`;}
function equipmentDeviceIconUrl(type){return equipmentTypeIconUrl(equipmentTypeIconKey(type));}
// 配線節點：機房、配線架、機櫃、弱電箱、交換器、控制器與主機，以及影像分配器與接收器（昇位圖中作為線路匯集點）。
function isWiringNodeType(type){return /(機房|電信室|配線架|機櫃|rack|\bmdf\b|\bidf\b|弱電箱|接線箱|收容箱|交換器|switch|集線器|控制器|控制主機|錄影主機|\bnvr\b|主機|擴大機)/i.test(String(type||''))||['splitter','receiver'].includes(equipmentAvRole(type));}
// 所屬樓層：使用清冊的「所屬樓層」。設置區域已停用，只有先前發布的圖面快照仍可能帶有該欄，沿用原本的辨識（例如「2F 走廊」「B1F」「RF」「屋頂」）。
function equipmentFloor(point){
  const explicit=String(point?.floor||'').trim();if(explicit)return explicit.toUpperCase();
  const match=String(point?.location||'').normalize('NFKC').toUpperCase().match(/(B\d{1,2}F?|\d{1,3}F|RF|屋頂)/);
  if(!match)return '';const value=match[1];return value==='屋頂'?'RF':/^B\d+$/.test(value)?value+'F':value;
}
// 樓層排序值：RF 最高、地上樓層依數字、地下樓層最低；未知樓層排最後。
function floorRank(floor){
  const value=String(floor||'').toUpperCase();if(value==='RF')return 1000;
  const basement=value.match(/^B(\d+)F?$/);if(basement)return -Number(basement[1]);
  const above=value.match(/^(\d+)F$/);if(above)return Number(above[1]);return -1000;
}
// 優先順序：設備類型 → 工程圖的承攬內容（工程類型）→ 施工規劃標題 → 預設圖示。
function equipmentIconFor(point,service,planTitle){
  const key=equipmentTypeIconKey(point?.type)||EQUIPMENT_CATEGORY_TYPE_ICON[equipmentIconKey(service?`${service.code||''} ${service.name||''}`:'')||equipmentIconKey(planTitle)];
  return equipmentTypeIconUrl(key);
}
// 設備位置（建築物＋樓層）與自訂名稱：系統暫時名稱由建築物、樓層與編號組成，和編號並列時不重複顯示。
function equipmentPlace(point){return [point?.building,point?.floor||equipmentFloor(point)].map(v=>String(v||'').trim()).filter(Boolean).join(' ');}
function equipmentOwnName(point){return point?.name&&point.name_source!=='auto'&&point.name!==point.code?point.name:'';}
function equipmentLabel(point){return [point.code,equipmentOwnName(point),point.type,equipmentPlace(point)].filter(Boolean).join(' · ');}

/* ---------- 子項目指派 ---------- */
// equipment_codes 為 null：未指派。整個規劃都沒有指派時沿用舊行為（適用清冊全部設備）；
// 只要規劃內有任一子項目已指派設備，未指派的子項目就不套用到任何設備，避免誤列在每台設備下。
function planUsesAssignment(plan){return (plan?.items||[]).some(item=>Array.isArray(item.equipment_codes));}
function itemCoversAll(plan,item){return !Array.isArray(item?.equipment_codes)&&!planUsesAssignment(plan);}
function itemEquipmentCodes(plan,item){
  const roster=(plan?.drawing_points||[]).map(p=>p.code);
  if(Array.isArray(item?.equipment_codes))return item.equipment_codes.filter(code=>roster.includes(code));
  return itemCoversAll(plan,item)?roster:[];
}
function itemAppliesTo(item,code,plan){return Array.isArray(item?.equipment_codes)?item.equipment_codes.includes(code):itemCoversAll(plan,item);}
function itemsForCode(plan,code){return (plan?.items||[]).filter(item=>Array.isArray(item.equipment_codes)&&item.equipment_codes.includes(code));}
// 依設備編號區間選取（例如 CAM10～CAM20）：同前綴且數字落在區間內，或依清冊順序。
function equipmentCodeRange(codes,from,to){
  const parse=code=>{const m=String(code).trim().match(/^(.*?)(\d+)$/);return m?{prefix:m[1].toLowerCase(),number:Number(m[2])}:null;};
  const a=parse(from),b=parse(to);
  if(a&&b&&a.prefix===b.prefix){
    const low=Math.min(a.number,b.number),high=Math.max(a.number,b.number);
    return codes.filter(code=>{const c=parse(code);return c&&c.prefix===a.prefix&&c.number>=low&&c.number<=high;});
  }
  const lower=codes.map(c=>c.toLowerCase()),i=lower.indexOf(String(from).trim().toLowerCase()),j=lower.indexOf(String(to).trim().toLowerCase());
  if(i<0||j<0)throw Error('找不到起訖設備編號，請確認清冊內有這兩個編號。');
  return codes.slice(Math.min(i,j),Math.max(i,j)+1);
}
// 系統自動編號：前綴 + 起始編號 + 位數，例如 CAM + 01 + 2 位 × 79 = CAM01～CAM79。
function generateEquipmentCodes({prefix,start,count,digits}){
  prefix=String(prefix||'').trim();start=Number(start);count=Number(count);digits=Number(digits);
  if(!prefix||prefix.length>60||/[\u0000-\u001f\u007f]/.test(prefix))throw Error('請填寫設備編號前綴（60 字內）。');
  if(!Number.isInteger(start)||start<0||start>999999)throw Error('起始編號須為 0 以上的整數。');
  if(!Number.isInteger(count)||count<1||count>1000)throw Error('設備數量須為 1 至 1000。');
  if(!Number.isInteger(digits)||digits<1||digits>8)throw Error('編號位數須為 1 至 8。');
  return Array.from({length:count},(_,i)=>prefix+String(start+i).padStart(digits,'0'));
}

/* ---------- 設備自動編號與暫時名稱（規則與資料庫 20270102090000_equipment_type_codes_name_source.sql 相同） ---------- */
// 編號＝設備類型縮寫＋流水號：同一案場、相同開頭連續編號，至少兩位，超過 99 自然進位為三位；已產生的編號不重排，新設備接在最大號之後。
const EQUIPMENT_CODE_SOURCES={roster:'此案清冊',project:'同客戶其他工作內容',history:'曾使用的舊編號',site:'案場承攬系統'};
function equipmentTypeKey(value){return String(value??'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();}
// 縮寫表中的編號開頭；沒有設定或已停用時回傳空字串，由使用者自行填寫。
function equipmentTypePrefix(types,type){
  const key=equipmentTypeKey(type);
  return key?(types||[]).find(t=>t.is_active!==false&&equipmentTypeKey(t.name)===key)?.code_prefix||'':'';
}
const equipmentPrefixKey=prefix=>String(prefix??'').trim().replace(/-+$/,'').toUpperCase();
// 編號拆成開頭與流水號（CAM01 → CAM＋1、SPK-C-08 → SPK-C＋8）；不是以 1～5 位數字結尾的編號不列入流水號。
function equipmentCodeParts(code){
  const match=String(code??'').trim().match(/^(.*[^0-9-]|.*[0-9](?=-))-*([0-9]{1,5})$/);
  return match?{prefix:match[1].toUpperCase(),number:Number(match[2]),width:match[2].length}:null;
}
// 依伺服器提供的各開頭最大號（sequences）與已使用的編號產生新編號；同一次操作中連續取號不會重複。
function equipmentCodeAllocator(sequences={},codes=[]){
  const last=new Map(Object.entries(sequences||{}).map(([key,value])=>[key,{...value}])),used=new Set();
  const note=code=>{
    used.add(String(code).toLowerCase());const part=equipmentCodeParts(code);if(!part)return;
    const current=last.get(part.prefix);if(!current||part.number>current.number)last.set(part.prefix,{number:part.number,width:Math.max(2,part.width),source:'roster'});
  };
  for(const code of codes)note(code);
  return {
    last:prefix=>last.get(equipmentPrefixKey(prefix))||null,
    take(prefix,count=1,start=null){
      const current=last.get(equipmentPrefixKey(prefix)),from=start===null||start===''?(current?.number||0)+1:Number(start);
      const list=generateEquipmentCodes({prefix,start:from,count,digits:Math.max(2,current?.width||2)});
      if(from+list.length-1>99999)throw Error('流水號最多到 99999，請改用其他編號開頭。');
      const taken=list.filter(code=>used.has(code.toLowerCase()));
      if(taken.length)throw Error(`編號 ${taken.slice(0,5).join('、')}${taken.length>5?' 等':''} 已在此案清冊，請調整起始編號。`);
      for(const code of list)note(code);
      return list;
    }
  };
}
// 系統暫時名稱「建築物＋樓層-編號」（采菊樓1F-CAM01）；缺建築物或樓層時省略該段，兩者都沒有時只用編號。
function equipmentTempName(building,floor,code){
  const clean=value=>String(value??'').replace(/\s+/g,' ').trim(),place=[...clean(building)],level=clean(floor).normalize('NFKC').toUpperCase(),own=String(code??'').trim();
  if(!place.length&&!level)return own;
  return place.slice(0,Math.max(0,159-[...level].length-[...own].length)).join('')+level+'-'+own;
}

/* ---------- 日期排程：預計開始日期＝施工日期＋(起始日−1)，天數以日曆天且含開工當日計算 ---------- */
const DAY_MS=86400000;
function scheduleDate(value){return value?new Date(String(value).slice(0,10)+'T00:00:00Z'):null;}
function scheduleText(date){return date?date.toISOString().slice(0,10):'';}
function addScheduleDays(value,days){const date=scheduleDate(value);return date?scheduleText(new Date(date.getTime()+days*DAY_MS)):'';}
function scheduleDiff(from,to){return Math.round((scheduleDate(to)-scheduleDate(from))/DAY_MS);}
function taipeiToday(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function taipeiDate(timestamp){return timestamp?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(timestamp)):'';}
function shortDate(value){return value?value.slice(5).replace('-','/'):'—';}
function itemSchedule(plan,item){
  const start=addScheduleDays(plan.construction_date,Number(item.start_day||1)-1),days=Number(item.planned_days||1),end=addScheduleDays(start,days-1);
  const logs=(item.log_dates||[]).slice().sort(),actualStart=logs[0]||'';
  const actualEnd=item.is_completed?(taipeiDate(item.completed_at)||logs.at(-1)||''):'';
  const today=taipeiToday();
  const status=item.is_completed?'done':end<today?'overdue':logs.length?'working':'pending';
  const codes=itemEquipmentCodes(plan,item),cells=new Map((plan.equipment_state||[]).filter(e=>e.item===item.id).map(e=>[e.code,e.status]));
  let applicable=0,done=0;
  for(const code of codes){const s=cells.get(code);if(s==='na')continue;applicable++;if(s==='done')done++;}
  const progress=item.is_completed?100:applicable&&cells.size?Math.round(done/applicable*100):Math.min(99,Math.round(Number(item.worked_days||0)/days*100));
  return {start,end,days,actualStart,actualEnd,status,progress,equipment:{done,applicable,assigned:Array.isArray(item.equipment_codes)}};
}
const SCHEDULE_STATUS={done:'已完成',working:'施工中',pending:'未開始',overdue:'逾期'};
function planSchedule(plan){
  const items=(plan.items||[]).map(item=>({item,...itemSchedule(plan,item)}));
  const start=items.length?items.map(i=>i.start).sort()[0]:plan.construction_date;
  const end=items.length?items.map(i=>i.end).sort().at(-1):addScheduleDays(plan.construction_date,Math.max(1,Number(plan.planned_days||1))-1);
  const done=items.filter(i=>i.status==='done').length;
  const status=plan.status==='completed'||items.length&&done===items.length?'done':items.some(i=>i.status==='overdue')?'overdue':items.some(i=>i.status==='working')||(plan.worked_days>0)?'working':'pending';
  const progress=items.length?Math.round(items.reduce((sum,i)=>sum+i.progress,0)/items.length):Number(plan.completion_percent||0);
  return {start,end,items,status,progress};
}

/* ---------- 甘特圖：日／週／月時間尺度、主項目展開收合、今日標示、狀態與進度 ---------- */
const ganttState={scale:'day',collapsed:new Set()};
const GANTT_SCALES={day:{width:44,label:'日'},week:{width:14,label:'週'},month:{width:4,label:'月'}};
function ganttTicks(start,days,scale){
  const ticks=[];
  for(let i=0;i<days;i++){
    const date=addScheduleDays(start,i),d=scheduleDate(date),weekday=d.getUTCDay();
    const title=`${scheduleText(d)}（${'日一二三四五六'[weekday]}）`;
    if(scale==='day')ticks.push({i,label:String(d.getUTCDate()),title,weekend:weekday===0||weekday===6});
    else if(scale==='week'&&(weekday===1||i===0))ticks.push({i,label:String(d.getUTCDate()),title});
    else if(scale==='month'&&(d.getUTCDate()===1||i===0))ticks.push({i,label:`${d.getUTCMonth()+1}月`,title});
  }
  return ticks;
}
// 表頭上層：日／週尺度顯示年月，月尺度顯示年份，讓日期列只需放日數。
function ganttPeriods(start,days,scale,width){
  const periods=[];
  for(let i=0;i<days;i++){
    const d=scheduleDate(addScheduleDays(start,i)),label=scale==='month'?`${d.getUTCFullYear()}`:`${d.getUTCFullYear()}/${d.getUTCMonth()+1}`;
    if(periods.at(-1)?.label===label)periods.at(-1).w+=width;else periods.push({label,x:i*width,w:width});
  }
  return periods;
}
function ganttBar(range,origin,width,status,progress,title,kind){
  const left=scheduleDiff(origin,range.start)*width,size=(scheduleDiff(range.start,range.end)+1)*width;
  return `<div class="v2-gantt-bar is-${kind}" data-status="${status}" data-gx="${left}" data-gw="${Math.max(size,4)}" title="${esc(title)}"><span class="v2-gantt-fill" data-gp="${Math.max(0,Math.min(100,progress))}"></span>${size>=48?`<span class="v2-gantt-text">${progress}%</span>`:''}</div>`;
}
function constructionScheduleGantt(plans,{key,title='工程排程甘特圖',open=true}={}){
  const rows=plans.map(plan=>({plan,schedule:planSchedule(plan)}));
  if(!rows.some(r=>r.schedule.items.length))return '';
  const today=taipeiToday();
  const actual=rows.flatMap(r=>r.schedule.items.flatMap(i=>i.item.log_dates||[]));
  const starts=[...rows.map(r=>r.schedule.start),...actual].sort(),ends=[...rows.map(r=>r.schedule.end),...actual].sort();
  const origin=addScheduleDays(starts[0],-1),last=addScheduleDays(ends.at(-1),2);
  const days=scheduleDiff(origin,last)+1,scale=ganttState.scale,width=GANTT_SCALES[scale].width,total=days*width;
  const todayOffset=scheduleDiff(origin,today);
  const ticks=ganttTicks(origin,days,scale);
  const todayMark=todayOffset>=0&&todayOffset<days?`<i class="v2-gantt-today" data-gx="${todayOffset*width+width/2}" title="今日 ${today}"></i>`:'';
  const periods=ganttPeriods(origin,days,scale,width);
  const header=`<div class="v2-gantt-row v2-gantt-head"><div class="v2-gantt-label">施工項目</div><div class="v2-gantt-track" data-gw="${total}">${todayMark}${periods.map(p=>`<span class="v2-gantt-period" data-gx="${p.x}" data-gw="${p.w}">${esc(p.label)}</span>`).join('')}${ticks.map(t=>`<span class="v2-gantt-tick${t.weekend?' is-weekend':''}" data-gx="${t.i*width}" ${scale==='day'?`data-gw="${width}"`:''} title="${esc(t.title)}">${esc(t.label)}</span>`).join('')}</div></div>`;
  // 左欄只保留名稱與預計日期；實際日期、狀態與設備完成數放在滑鼠提示，避免擠成多行。
  const body=rows.map(({plan,schedule})=>{
    const collapsed=ganttState.collapsed.has(plan.id);
    const planTitle=`${plan.content}：${schedule.start}～${schedule.end}・${SCHEDULE_STATUS[schedule.status]}・進度 ${schedule.progress}%`;
    const planRow=`<div class="v2-gantt-row is-plan" data-status="${schedule.status}"><div class="v2-gantt-label" title="${esc(planTitle)}"><button type="button" class="v2-gantt-toggle" data-gantt-toggle="${esc(plan.id)}" aria-expanded="${!collapsed}" aria-label="${collapsed?'展開':'收合'} ${esc(plan.content)}">${collapsed?'▸':'▾'}</button><span><b>${esc(plan.content)}</b><small>${shortDate(schedule.start)}～${shortDate(schedule.end)}</small></span></div><div class="v2-gantt-track" data-gw="${total}">${todayMark}${ganttBar(schedule,origin,width,schedule.status,schedule.progress,planTitle,'plan')}</div></div>`;
    const itemRows=collapsed?'':schedule.items.map(s=>{
      const itemTitle=`${s.item.title}：預計 ${s.start}～${s.end}（${s.days} 天）・實際 ${s.actualStart||'未開始'}～${s.actualEnd||'—'}・${SCHEDULE_STATUS[s.status]}・進度 ${s.progress}%${s.equipment.applicable?`・設備完成 ${s.equipment.done}／${s.equipment.applicable}`:''}`;
      return `<div class="v2-gantt-row is-item" data-status="${s.status}"><div class="v2-gantt-label" title="${esc(itemTitle)}"><span><b>${esc(s.item.title)}</b><small>${shortDate(s.start)}～${shortDate(s.end)}・${s.days}天</small></span></div><div class="v2-gantt-track" data-gw="${total}">${todayMark}${ganttBar(s,origin,width,s.status,s.progress,itemTitle,'item')}${(s.item.log_dates||[]).map(date=>`<i class="v2-gantt-log" data-gx="${scheduleDiff(origin,date)*width+width/2}" title="${esc(s.item.title)}：${esc(date)} 有施工日誌"></i>`).join('')}</div></div>`;
    }).join('');
    return planRow+itemRows;
  }).join('');
  return `<details class="v2-gantt" data-v2-gantt="${esc(key||'')}" ${open?'open':''}><summary>${esc(title)}</summary>
    <div class="v2-gantt-toolbar"><div role="group" aria-label="時間尺度">${Object.entries(GANTT_SCALES).map(([value,{label}])=>`<button type="button" class="outline" data-gantt-scale="${value}" aria-pressed="${value===scale}">${label}</button>`).join('')}</div><button type="button" class="outline" data-gantt-today>今日</button>
    <div class="v2-gantt-legend" title="長條深色為完成進度；預計完成日＝開始日＋天數−1（日曆天）">${Object.entries(SCHEDULE_STATUS).map(([value,label])=>`<span data-status="${value}">${label}</span>`).join('')}<span class="is-log">日誌</span></div></div>
    <div class="v2-gantt-scroll" tabindex="0" aria-label="可左右捲動的工程排程甘特圖" data-gantt-scroll><div class="v2-gantt-grid">${header}${body}</div></div></details>`;
}
function rerenderGantt(host){
  const key=host.dataset.v2Gantt,plans=(state.constructionPlans||[]).filter(p=>key.startsWith('plan:')?p.id===key.slice(5):p.project_id===key);
  const scroll=host.querySelector('[data-gantt-scroll]')?.scrollLeft||0;
  const html=constructionScheduleGantt(plans.sort((a,b)=>a.construction_date.localeCompare(b.construction_date)||a.id.localeCompare(b.id)),{key,title:host.querySelector('summary')?.textContent,open:true});
  if(!html)return;
  host.insertAdjacentHTML('afterend',html);
  const next=host.nextElementSibling;host.remove();
  next.querySelector('[data-gantt-scroll]').scrollLeft=scroll;
  return next;
}
function scrollGanttToToday(host){
  const scroll=host.querySelector('[data-gantt-scroll]'),line=host.querySelector('.v2-gantt-today');
  if(scroll&&line)scroll.scrollLeft=Math.max(0,Number(line.dataset.gx)-scroll.clientWidth/2+(host.querySelector('.v2-gantt-label')?.offsetWidth||0));
}
document.addEventListener('click',event=>{
  const host=event.target.closest('[data-v2-gantt]');if(!host)return;
  const scale=event.target.closest('[data-gantt-scale]'),toggle=event.target.closest('[data-gantt-toggle]');
  if(scale){ganttState.scale=scale.dataset.ganttScale;const next=rerenderGantt(host);if(next)scrollGanttToToday(next);}
  else if(toggle){const id=toggle.dataset.ganttToggle;ganttState.collapsed.has(id)?ganttState.collapsed.delete(id):ganttState.collapsed.add(id);rerenderGantt(host);}
  else if(event.target.closest('[data-gantt-today]'))scrollGanttToToday(host);
});
// 網站 CSP 不允許 HTML 內的 style 屬性，甘特圖位置以 data 屬性輸出，加入頁面後再由程式設定。
function applyGanttLayout(root){
  for(const el of root.querySelectorAll('[data-gx]:not([data-laid]),[data-gw]:not([data-laid]),[data-gp]:not([data-laid])')){
    if(el.dataset.gx!==undefined)el.style.left=el.dataset.gx+'px';
    if(el.dataset.gw!==undefined)el.style.width=el.dataset.gw+'px';
    if(el.dataset.gp!==undefined)el.style.width=el.dataset.gp+'%';
    el.dataset.laid='1';
  }
}
if(typeof MutationObserver!=='undefined'&&document.documentElement)new MutationObserver(records=>{
  for(const record of records)for(const node of record.addedNodes)if(node.nodeType===1&&(node.matches?.('.v2-gantt')||node.querySelector?.('.v2-gantt')))applyGanttLayout(node);
}).observe(document.documentElement,{childList:true,subtree:true});