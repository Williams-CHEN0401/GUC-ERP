// 施工規劃清冊（第二版）：設備基本資料、系統自動批次建立、Excel／CSV 匯入，以及設備與施工子項目的指派。
// 同一案件內「設備編號」即同一台設備；名稱、類型、型號、建築物、樓層、備註由伺服器依編號同步各施工規劃。
// 設備編號可由系統依設備類型縮寫產生；沒有自訂名稱時使用暫時名稱「建築物＋樓層-編號」（name_source＝auto），使用者改寫後為自訂（custom）。
const ROSTER_FIELDS=[['code','設備編號',80],['name','設備名稱',160],['type','設備類型',160],['model','設備型號',160],['building','所屬建築物',160],['floor','所屬樓層',40],['note','備註',500]];
const ROSTER_HEADERS={
  code:['設備編號','編號','設備代號'],name:['設備名稱','名稱'],type:['設備類型','類型'],model:['設備型號','型號'],name_source:['名稱來源'],
  // 已停用的欄位：舊檔案仍有內容時，樓層空白就帶入樓層，其餘放到備註，不直接丟棄。
  area:['設置區域','位置','區域','設置位置','施工區域','所屬區域'],
  building:['所屬建築物','建築物','大樓'],floor:['所屬樓層','樓層'],plan:['對應施工主項目','施工主項目','主項目','施工規劃','施工主項目名稱','施工項目'],item:['對應施工子項目','施工子項目','子項目','施工子項目名稱'],
  drawing:['對應工程圖','工程圖','工程圖名稱','圖檔'],note:['備註','說明']
};
const ROSTER_HEADER_LABELS={code:'設備編號',name:'設備名稱',name_source:'名稱來源',type:'設備類型',model:'設備型號',area:'設置區域（已停用，併入樓層或備註）',building:'所屬建築物',floor:'所屬樓層',plan:'施工主項目',item:'施工子項目',drawing:'對應工程圖',note:'備註'};
// 欄名與主項目名稱比對時忽略空白、全形／半形符號與「（選填）」等附註，避免欄位沒被辨識而整批落到下拉選單的主項目。
function rosterNormalize(value){
  return String(value??'').normalize('NFKC').replace(/[（(【\[][^）)】\]]*[）)】\]]/g,'').replace(/[\s*:：]/g,'').toLowerCase();
}
// 名稱（主項目、子項目、工程圖）只忽略空白與全形／半形差異，保留括號內容（例如「設備安裝（一樓）」與「（二樓）」不同）。
function rosterNameKey(value){
  return String(value??'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
}
const ROSTER_TEMPLATE_HEADERS=['設備編號','設備名稱','名稱來源','設備類型','設備型號','所屬建築物','所屬樓層','對應施工主項目','對應施工子項目','對應工程圖','備註'];

// 批次設定建築物／樓層：只更新選取的設備，空白欄位不變更；回傳新的清冊與實際變更台數。
function rosterApplyPlacement(points,codes,{building='',floor=''}={}){
  building=String(building||'').trim();floor=String(floor||'').trim().toUpperCase();
  if(!building&&!floor)throw Error('請填寫要設定的建築物或樓層。');
  if(building.length>160||floor.length>40||/[\u0000-\u001f\u007f]/.test(building+floor))throw Error('建築物最多 160 字、樓層最多 40 字，且不可含控制字元。');
  const chosen=new Set([...codes].map(code=>String(code).toLowerCase()));let changed=0;
  const next=points.map(p=>{
    if(!chosen.has(String(p.code).toLowerCase()))return p;
    const point={...p};if(building)point.building=building;if(floor)point.floor=floor;
    if((point.building||'')!==(p.building||'')||(point.floor||'')!==(p.floor||''))changed++;
    return point;
  });
  return {points:next,changed,building,floor};
}
function rosterPointFrom(values,existing={}){
  const point={...existing};
  for(const [key,label,limit] of ROSTER_FIELDS){
    let value=String(values[key]??'').trim();
    // 樓層寫法一致（2f、２Ｆ → 2F）；沒有變更的既有內容不動。
    if(key==='floor'&&value!==(existing.floor||''))value=value.normalize('NFKC').toUpperCase();
    if(value.length>limit||/[\u0000-\u001f\u007f]/.test(value))throw Error(`${label}格式錯誤或超過 ${limit} 字。`);
    if(key==='code')point[key]=value;
    else if(value||Object.hasOwn(existing,key))point[key]=value;
  }
  if(!point.code)throw Error('請輸入設備編號。');
  return point;
}
/* ---------- 自動編號與暫時名稱 ---------- */
const ROSTER_NAME_SOURCES={auto:'暫時名稱',custom:'自訂名稱'};
// 系統暫時名稱：本主項目沒有填建築物或樓層時，採用同一台設備在其他主項目的值（與伺服器相同）；這次清空的欄位視為空白。
function rosterTempName(plans,plan,point,existing={}){
  const value=key=>point[key]||(existing[key]?'':rosterSiblingValue(plans,plan,existing.code||point.code,key));
  return equipmentTempName(value('building'),value('floor'),point.code);
}
// 名稱空白、或暫時名稱沒有被改寫時由系統產生；改寫後標記為自訂。沒有變更名稱時維持原狀（既有沒有標記的名稱視為自訂，不補標記）。
function rosterNamedPoint(point,existing,temp,source=''){
  const name=String(point.name||'').trim(),before=String(existing.name||'').trim(),next={...point};
  if(!name||existing.name_source==='auto'&&name===before&&source!=='custom'||source==='auto'&&(name===before||name===temp)||!existing.code&&name===temp&&source!=='custom'){next.name=temp;next.name_source='auto';}
  else if(name!==before||source==='custom'&&existing.name_source==='auto')next.name_source='custom';
  return next;
}
// 批次建立：每列一種設備類型、數量、建築物與樓層；編號依類型縮寫接在目前最大號之後。回傳每列的編號或錯誤，以及要建立的設備。
function rosterBatchPlan(lines,{types=[],sequences={},codes=[],name='',model=''}={}){
  const allocator=equipmentCodeAllocator(sequences,codes),points=[],rows=[];
  for(const line of lines){
    const text=key=>String(line[key]??'').replace(/\s+/g,' ').trim(),type=text('type'),building=text('building'),floor=text('floor').normalize('NFKC').toUpperCase(),prefix=text('prefix')||equipmentTypePrefix(types,type);
    try{
      if(!type)throw Error('請填寫設備類型。');
      if(type.length>160||building.length>160||floor.length>40)throw Error('設備類型、建築物最多 160 字，樓層最多 40 字。');
      if(!prefix)throw Error(`「${type}」尚未設定編號縮寫，請填寫編號開頭，或到「設備類型縮寫設定」新增。`);
      const after=allocator.last(prefix),made=allocator.take(prefix,line.count,text('start')||null);
      if(points.length+made.length>1000)throw Error('一次最多建立 1000 台設備，請分次建立。');
      for(const code of made)points.push({code,type,...(building?{building}:{}),...(floor?{floor}:{}),...(model?{model}:{}),...(name?{name,name_source:'custom'}:{name:equipmentTempName(building,floor,code),name_source:'auto'})});
      rows.push({codes:made,prefix,after:text('start')?null:after});
    }catch(error){rows.push({codes:[],prefix,error:error.message});}
  }
  return {rows,points,codes:points.map(p=>p.code),errors:rows.filter(r=>r.error).length};
}
function rosterCodeSummary(codes){return codes.length>1?`${codes[0]}～${codes.at(-1)}`:codes[0]||'';}
// 補上暫時名稱：只處理名稱空白或與編號相同的設備；已自訂的名稱不變。
function rosterFillTempNames(plans,plan,codes){
  const chosen=new Set([...codes].map(code=>String(code).toLowerCase()));let changed=0,kept=0;
  const points=plan.drawing_points.map(p=>{
    if(!chosen.has(String(p.code).toLowerCase())||p.name_source==='auto')return p;
    if(p.name&&p.name!==p.code){kept++;return p;}
    changed++;return {...p,name:rosterTempName(plans,plan,p,p),name_source:'auto'};
  });
  return {points,changed,kept};
}
// 舊檔案的「設置區域」：樓層空白時帶入可辨識的樓層；去除建築物與樓層後仍有內容時，原文放到備註。
function rosterAreaValues(area,{building='',floor='',note=''}={}){
  const text=String(area||'').normalize('NFKC').replace(/\s+/g,' ').trim();if(!text)return {floor,note};
  const found=text.toUpperCase().match(/(B\d{1,2}F?|\d{1,3}F|RF|屋頂)/)?.[1]||'';
  let rest=found?text.slice(0,text.toUpperCase().indexOf(found))+' '+text.slice(text.toUpperCase().indexOf(found)+found.length):text;
  const place=String(building||'').normalize('NFKC').replace(/\s+/g,' ').trim();if(place)rest=rest.replaceAll(place,' ');
  rest=rest.replace(/[\s\-_/、,，.()（）：:~～]+/g,'');
  const level=equipmentFloor({location:text});
  return {floor:floor||level,note:rest&&!note.includes(text)?`${note?note+'；':''}原設置區域：${text}`:note};
}
// 由「適用全部」改為指定設備時，保留已有施工紀錄的設備，與伺服器規則一致。
function itemAssignmentBase(plan,item){
  if(Array.isArray(item.equipment_codes))return item.equipment_codes;
  return [...new Set((plan.equipment_state||[]).filter(e=>e.item===item.id).map(e=>e.code))];
}
function rosterRelations(plan,code){
  const items=(plan.items||[]).filter(item=>Array.isArray(item.equipment_codes)&&item.equipment_codes.includes(code)).map(i=>i.title);
  const records=(plan.equipment_state||[]).filter(e=>e.code===code);
  return {items,records};
}
// 同一台設備（同案同編號）在其他施工主項目已填的欄位值；本主項目空白時沿用。
function rosterSiblingValue(plans,plan,code,key){
  for(const other of plans||[]){
    if(other.id===plan?.id)continue;
    const value=other.drawing_points?.find(p=>p.code===code)?.[key];
    if(value)return value;
  }
  return '';
}
// 從本案其他主項目加入設備：列出不在目前主項目清冊的設備（同編號＝同一台），帶入識別碼與名稱、類型、型號、建築物、樓層、備註
// （各欄取第一個有值的主項目），以及設備目前所屬的主項目名稱。
const ROSTER_COPY_FIELDS=['name','type','model','building','floor','note'];
function rosterOtherPlanDevices(plans,current){
  const have=new Set((current?.drawing_points||[]).map(p=>String(p.code).toLowerCase())),found=new Map();
  for(const other of plans||[]){
    if(other.id===current?.id)continue;
    for(const p of other.drawing_points||[]){
      const key=String(p.code).toLowerCase();if(have.has(key))continue;
      let row=found.get(key);
      if(!row){row={point:{code:p.code},plans:[]};found.set(key,row);}
      if(!row.point.id&&p.id)row.point.id=p.id;
      for(const field of ROSTER_COPY_FIELDS)if(!row.point[field]&&p[field]){row.point[field]=p[field];if(field==='name'&&p.name_source)row.point.name_source=p.name_source;}
      if(!row.plans.includes(other.content))row.plans.push(other.content);
    }
  }
  return [...found.values()];
}
function rosterTypeLabel(point){return String(point.type||'').trim()||'未填類型';}
// 設備清冊排序（只改變畫面順序）：點表頭或用表格上方的「排序」選單（手機版不顯示表頭）。
// 未選擇排序時維持清冊原本的順序；選擇在頁面開啟期間保留（關閉再開啟清冊仍沿用）。
const ROSTER_SORTS=[['code','設備編號'],['name','名稱'],['type','類型／型號'],['building','建築物'],['floor','樓層'],['wiring','配線目的地'],['item','施工子項目']];
let rosterSort=null;
// 依欄位值自然排序（CAM2 在 CAM10 之前），沒有值的排最後；相同時依設備編號，仍相同的維持原順序。
function rosterSortPoints(points,sort,value){
  const list=[...(points||[])];
  if(!ROSTER_SORTS.some(([key])=>key===sort?.key))return list;
  const dir=sort.direction==='desc'?-1:1,blank=v=>!String(v??'').trim();
  const compare=(a,b)=>blank(a)||blank(b)?blank(a)-blank(b):dir*String(a).trim().localeCompare(String(b).trim(),'zh-Hant',{numeric:true,sensitivity:'base'});
  return list.map((p,i)=>({p,i,k:[value(p,sort.key),p.code]})).sort((a,b)=>compare(a.k[0],b.k[0])||compare(a.k[1],b.k[1])||a.i-b.i).map(x=>x.p);
}
function rosterMatches(point,keyword,plan,oldCodes=[]){
  if(!keyword)return true;
  if(oldCodes.some(code=>String(code).toLowerCase().includes(keyword)))return true;
  const items=(plan.items||[]).filter(item=>Array.isArray(item.equipment_codes)&&item.equipment_codes.includes(point.code)).map(i=>i.title);
  return [point.code,point.name,point.type,point.model,point.building,point.floor,point.note,...items].some(v=>String(v||'').toLowerCase().includes(keyword));
}

/* ---------- Excel／CSV 匯入解析與驗證（寫入前完整預覽） ---------- */
function rosterHeaderIndex(headers){
  const index={},names=headers.map(rosterNormalize),used=new Set();
  for(const [key,aliases] of Object.entries(ROSTER_HEADERS)){
    const at=names.findIndex((h,i)=>!used.has(i)&&aliases.map(rosterNormalize).includes(h));
    if(at>=0){index[key]=at;used.add(at);}
  }
  // 欄名含「主項目」「子項目」但不在別名清單時，仍視為對應欄位。
  for(const [key,word] of [['plan','主項目'],['item','子項目']]){
    if(index[key]!==undefined)continue;
    const at=names.findIndex((h,i)=>!used.has(i)&&h.includes(word));
    if(at>=0){index[key]=at;used.add(at);}
  }
  return index;
}
function findRosterPlan(plans,name){
  const key=rosterNameKey(name);
  return plans.find(p=>rosterNameKey(p.content)===key);
}
// Excel 第一列常是標題（例如「土庫國小設備清冊」），在前 10 列中找出含「設備編號」的標題列；
// 沒有設備編號欄時（由系統編號），改找含「設備類型」且至少再有一個已知欄位的列。
function rosterHeaderRow(rows){
  const found=rows.slice(0,10).map(row=>rosterHeaderIndex((row||[]).map(h=>String(h??'').trim())));
  let at=found.findIndex(index=>index.code!==undefined);
  if(at<0)at=found.findIndex(index=>index.type!==undefined&&Object.keys(index).length>1);
  return at<0?0:at;
}
async function readRosterFile(file){
  if(file.size>5*1024*1024)throw Error('清冊檔案請小於 5 MB。');
  if(/\.xlsx$/i.test(file.name)){
    const {rows}=await GucWorkbookReader.readSheet(file,{maxRows:1001,maxColumns:20,maxBytes:5*1024*1024});
    return rows.map(row=>Array.from(row||[],v=>String(v??'').trim()));
  }
  const text=(await file.text()).replace(/^﻿/,'');
  const lines=text.split(/\r?\n/,10),first=lines.find(line=>/設備編號|編號|設備代號/.test(line))||lines.find(line=>/設備類型/.test(line))||lines[0]||'';
  if(!/設備編號|編號|設備代號|設備類型/.test(first)){
    // 舊格式（無標題的「設備編號,位置,設備名稱」）沿用既有解析規則。
    return [['設備編號','設置區域','設備名稱'],...parseDrawingPoints(text).map(p=>[p.code,p.location,p.name||''])];
  }
  const delimiter=first.includes('\t')?'\t':',';
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;continue;}
    if(c==='"'&&!cell)quoted=true;
    else if(c===delimiter){row.push(cell.trim());cell='';}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell.trim());rows.push(row);row=[];cell='';}
    else cell+=c;
  }
  if(cell||row.length){row.push(cell.trim());rows.push(row);}
  return rows;
}
function validateRosterImport(rows,{plans,current,drawings=null,types=[],sequences={}}){
  const start=rosterHeaderRow(rows),headers=(rows[start]||[]).map(h=>String(h??'').trim()),index=rosterHeaderIndex(headers);
  if(index.code===undefined&&index.type===undefined)throw Error('找不到「設備編號」或「設備類型」欄（前 10 列內）。可下載範本參考欄位。');
  const seen=new Set(),result=[];
  // 沒有填設備編號的列由系統編號：先保留檔案內已填的編號，再依各列設備類型的縮寫接在最大號之後。
  const allocator=equipmentCodeAllocator(sequences,[...plans.flatMap(p=>(p.drawing_points||[]).map(pt=>pt.code)),
    ...(index.code===undefined?[]:rows.slice(start+1).map(raw=>String(raw[index.code]??'').trim()).filter(Boolean))]);
  for(const [i,raw] of rows.slice(start+1).entries()){
    if(!raw.some(v=>String(v||'').trim()))continue;
    if(result.length>=1000)throw Error('每次最多匯入 1000 筆設備。');
    const line=start+i+2,read=key=>index[key]===undefined?'':String(raw[index[key]]??'').trim(),errors=[];
    // 只有施工主項目、沒有編號與類型的列（例如範本的說明列）視為錯誤，由使用者確認。
    let code=read('code');const generated=!code;
    if(generated){
      const type=read('type'),prefix=equipmentTypePrefix(types,type);
      if(!type)errors.push('沒有設備編號時須填寫設備類型');
      else if(!prefix)errors.push(`「${type}」尚未設定編號縮寫，請填寫設備編號或先新增縮寫`);
      else try{code=allocator.take(prefix,1)[0];}catch(error){errors.push(error.message);}
    }
    const cell=key=>key==='code'?code:read(key);
    // 檔案有主項目時一律依檔案內容；只有欄位不存在或該列空白才加入目前選取的主項目。
    const planName=cell('plan'),plan=planName?findRosterPlan(plans,planName):current;
    if(!plan)errors.push(`找不到施工主項目「${planName}」`);
    else if(!plan.can_manage)errors.push(`沒有「${plan.content}」的清冊管理權限`);
    const existing=plan?.drawing_points?.find(p=>p.code.toLowerCase()===cell('code').toLowerCase());
    let point=null;
    // 檔案沒有的欄位或空白儲存格都保留清冊原值（不清除）；建築物、樓層原值也空白時沿用同編號在其他主項目的值，
    // 避免每次下載／上傳範本都要重新填寫。舊檔案的設置區域併入樓層或備註。
    const valueOf=key=>{
      if(key==='code')return cell('code');
      const value=index[key]===undefined?'':cell(key);
      if(value)return value;
      if(existing?.[key])return existing[key];
      return ['building','floor'].includes(key)?rosterSiblingValue(plans,plan,cell('code'),key):'';
    };
    if(code)try{
      const values=Object.fromEntries(ROSTER_FIELDS.map(([key])=>[key,valueOf(key)]));
      Object.assign(values,rosterAreaValues(cell('area'),values));
      point=rosterPointFrom(values,existing||{});
      const shared=!existing&&plans.some(p=>p.id!==plan?.id&&(p.drawing_points||[]).some(pt=>pt.code===code&&pt.name)),source={暫時名稱:'auto',系統暫時名稱:'auto',自訂名稱:'custom'}[cell('name_source')]||'';
      // 其他主項目已有這台設備且檔案沒有名稱：沿用該設備的名稱與來源（由伺服器帶入）。
      if(shared&&!point.name)delete point.name;
      else point=rosterNamedPoint(point,existing||{},rosterTempName(plans,plan,point,existing||{}),source);
    }catch(error){errors.push(error.message);}
    if(existing&&point&&existing.code!==point.code)errors.push('設備編號大小寫與清冊不同');
    const key=(plan?.id||'')+'\0'+cell('code').toLowerCase();
    if(cell('code')&&seen.has(key))errors.push('檔案內設備編號重複');
    seen.add(key);
    const itemNames=cell('item').split(/[、,，;；\n]/).map(s=>s.trim()).filter(Boolean),items=[];
    for(const name of itemNames){const item=plan?.items?.find(it=>rosterNameKey(it.title)===rosterNameKey(name));if(item)items.push(item);else errors.push(`找不到施工子項目「${name}」`);}
    // 對應工程圖：依工程圖名稱（或檔名）比對本案工程圖；設備須在工程圖所屬規劃的清冊內（同列的主項目或已存在）。
    const drawingNames=cell('drawing').split(/[、,，;；\n]/).map(s=>s.trim()).filter(Boolean),drawingRows=[];
    if(drawingNames.length&&drawings){
      for(const name of drawingNames){
        const row=drawings.find(d=>[d.title,d.original_name,d.stored_name].some(v=>v&&rosterNameKey(v)===rosterNameKey(name)));
        if(!row){errors.push(`找不到工程圖「${name}」`);continue;}
        const owner=plans.find(p=>p.id===row.construction_plan_id);
        if(owner?.id!==plan?.id&&!owner?.drawing_points?.some(p=>p.code===cell('code')))errors.push(`工程圖「${name}」屬於「${owner?.content||'其他規劃'}」，此設備不在該清冊內`);
        else drawingRows.push(row);
      }
    }
    const changed=existing&&point?[...ROSTER_FIELDS,['name_source']].some(([k])=>(existing[k]||'')!==(point[k]||'')):true;
    result.push({line,plan,point,generated:generated&&Boolean(code),existing,items,drawing:cell('drawing'),drawings:drawingRows,errors,action:errors.length?'錯誤':existing?(changed?'更新':'不變'):'新增'});
  }
  if(!result.length)throw Error('檔案沒有設備資料。');
  // 讓使用者在預覽確認哪些欄位被辨識，特別是施工主項目。
  result.columns=Object.entries(index).map(([key,at])=>({key,label:ROSTER_HEADER_LABELS[key],header:headers[at]}));
  result.ignored=headers.filter((h,i)=>h&&!Object.values(index).includes(i));
  result.planColumn=index.plan!==undefined;result.headerRow=start+1;
  return result;
}

// 修改設備編號前的畫面檢查（伺服器會再檢查一次）：新編號不可與此案其他設備重複（只改大小寫可以）。已有施工紀錄的設備也可以修改，日誌保留填報時的原始編號（依異動紀錄推得）。
function rosterRenameProblem(plans,from,to){
  if(plans.some(p=>(p.drawing_points||[]).some(pt=>pt.code!==from&&pt.code.toLowerCase()===to.toLowerCase())))return `設備編號 ${to} 已存在於此案清冊。`;
  return '';
}

/* ---------- 同步到案場承攬系統（預覽確認後寫入，伺服器判斷權限與既有設備） ---------- */
// 可寫入（新增或補空白欄位）的設備預設全選；使用者在選擇視窗取消勾選的編號記在 excluded（不分大小寫）。
function siteSyncWritable(row){return row.action==='insert'||row.action==='fill';}
// 會寫入的欄位：新增的設備寫入有值的欄位，補空白的設備只寫入案場承攬系統空白的欄位（fields）。
// 更新：案場的暫時名稱，以及案場沒有改過的建築物、樓層，會跟著清冊更新（updates）；其餘只補空白。
function siteSyncWrites(row,field){return row.action==='insert'?!!row[field]:row.action==='fill'&&(row.fields||[]).includes(field);}
function siteSyncSelection(rows,excluded){
  const chosen=(rows||[]).filter(r=>siteSyncWritable(r)&&!excluded.has(String(r.code).toLowerCase()));
  return {rows:chosen,codes:chosen.map(r=>r.code),insert:chosen.filter(r=>r.action==='insert').length,fill:chosen.filter(r=>r.action==='fill').length,update:chosen.filter(r=>r.action==='fill'&&r.updates?.length).length,writable:(rows||[]).filter(siteSyncWritable).length,
    cable:chosen.filter(r=>siteSyncWrites(r,'network_cable_no')).length,cabinet:chosen.filter(r=>siteSyncWrites(r,'cabinet')).length,
    place:chosen.filter(r=>['building_name','floor'].some(field=>siteSyncWrites(r,field))).length};
}
const SITE_SYNC_ACTIONS={insert:'新增',fill:'補空白或更新',unchanged:'已同步',skipped:'略過'};
const SITE_SYNC_FIELDS={device_name:'名稱',device_model:'型號',notes:'備註',device_type:'設備種類',link:'建立關聯',device_no:'設備編號',equipment_type:'設備類型',network_cable_no:'網路線號',cabinet:'機櫃',building_name:'建築物',floor:'樓層'};
// 依設備類型建議承攬項目：沿用設備圖示的分類（攝影機→監控、喇叭→廣播、讀卡機→門禁…），只在此客戶有承攬的項目中挑選；
// 同分類有多個承攬項目時，取名稱與設備類型有共同關鍵字者（例如「廣播喇叭」→「廣播系統」），仍無法判斷則留給使用者選擇。
function siteSyncSuggestions(types,services,mapping){
  const result={};
  for(const {type} of types||[]){
    if(Object.hasOwn(mapping,type))continue;
    const key=equipmentIconKey(type);if(!key)continue;
    const candidates=(services||[]).filter(s=>equipmentIconKey(`${s.code} ${s.name}`)===key);
    const named=candidates.filter(s=>{const stem=String(s.name||'').replace(/系統$/,'');return Array.from({length:Math.max(0,stem.length-1)},(_,i)=>stem.slice(i,i+2)).some(pair=>type.includes(pair));});
    const pick=candidates.length===1?candidates[0]:named.length===1?named[0]:null;
    if(pick)result[type]=pick.id;
  }
  return result;
}

async function openConstructionRoster(projectId){
  const dialog=document.createElement('dialog');
  dialog.className='matrix-import-dialog project-roster roster-v2';
  dialog.setAttribute('aria-label','施工規劃清冊');
  dialog.innerHTML=`<header class="roster-head"><div><h2>施工規劃設備清冊</h2><p>依施工主項目管理設備，並指派到施工子項目與工程圖。</p></div><button type="button" class="roster-close" data-roster-close aria-label="關閉">×</button></header>
    <div class="roster-scroll"><div class="roster-top"><label>施工主項目<select data-roster-plan></select></label><label>搜尋設備<input type="search" data-roster-search placeholder="編號、名稱、類型、建築物、樓層、子項目"></label></div>
    <datalist id="rosterTypeOptions"></datalist>
    <div data-roster-body></div></div><output class="roster-status" role="status" aria-live="polite"></output>`;
  document.body.append(dialog);
  dialog.showModal();
  const status=dialog.querySelector('output'),picker=dialog.querySelector('[data-roster-plan]'),body=dialog.querySelector('[data-roster-body]'),search=dialog.querySelector('[data-roster-search]');
  let plans=[],busy=false,editing=null,selected=new Set(),itemFilter='',typeFilter='',importRows=null,openPanels=new Set(),transferPlan='',transferItem='';
  // 設備類型縮寫表與各編號開頭目前的最大號（伺服器提供）；讀取失敗時仍可自行填寫編號，但不自動產生。
  let numbering={types:[],sequences:{},can_manage:false,error:''},typeEditing=null;
  // 批次建立的輸入內容：重新繪製（搜尋、切換篩選）時保留；加入的主項目預設為目前主項目。
  const batchLine=(from={})=>({type:from.type||'',count:'1',building:from.building||'',floor:'',prefix:from.prefix||'',start:''});
  let batchDraft={lines:[batchLine()],model:'',name:'',plans:null,assign:'',advanced:false};
  const projectCodes=()=>plans.flatMap(p=>(p.drawing_points||[]).map(pt=>pt.code));
  const nextCode=type=>{
    const prefix=equipmentTypePrefix(numbering.types,type);if(!prefix||numbering.error)return '';
    try{return equipmentCodeAllocator(numbering.sequences,projectCodes()).take(prefix,1)[0];}catch{return '';}
  };
  const batchResult=()=>rosterBatchPlan(batchDraft.lines,{types:numbering.types,sequences:numbering.sequences,codes:projectCodes(),name:batchDraft.name.trim(),model:batchDraft.model.trim()});
  // 從其他主項目加入設備：勾選的設備編號（小寫）與列表篩選條件，重新繪製時保留。
  const fromPlans={picked:new Set(),keyword:'',type:''};
  // 同步到案場承攬系統：mapping 記錄使用者（或系統建議）為各設備類型選的承攬項目，null 代表不同步。
  const siteSync={data:null,mapping:{},loading:false,error:'',sequence:0,excluded:new Set()};
  // 配線（第二階段）：配線目的地與所屬系統讀寫昇位圖的線路（construction_cable_links），不另存一份；
  // wiringDraft 記錄「依建築物自動配線」每台設備選的節點、系統與是否勾選（設備識別碼 → {target,system,on}）。
  let wiring={devices:new Map(),links:[],canManage:false,error:''};
  const wiringDraft=new Map();
  const outgoingLinks=id=>wiring.links.filter(l=>l.from_equipment_id===id);
  const wiringCode=id=>wiring.devices.get(id)?.code||'（已移除的設備）';
  const saveLinks=payload=>apiRequest({operation:'save_construction_cable_links',payload:{project_id:projectId,...payload}});
  // 設備編號異動紀錄：搜尋可用舊編號找到設備，列表顯示原編號。
  let codeHistory=[];
  const oldCodesOf=point=>[...new Set(codeHistory.filter(h=>h.equipment_id===point.id).map(h=>h.old_code))].filter(code=>code!==point.code);
  const plan=()=>plans.find(p=>p.id===picker.value);
  const versions=()=>Object.fromEntries(plans.map(p=>[p.id,p.row_version]));
  const visiblePoints=()=>{
    const current=plan(),keyword=search.value.trim().toLowerCase(),item=current?.items?.find(i=>i.id===itemFilter);
    return (current?.drawing_points||[]).filter(p=>rosterMatches(p,keyword,current,oldCodesOf(p))&&(!item||itemAppliesTo(item,p.code,current))&&(!typeFilter||rosterTypeLabel(p)===typeFilter));
  };
  // 設備類型篩選（例如只看廣播喇叭）；下載範本只匯出目前列表的設備。
  // 本主項目空白時，顯示同一台設備在其他主項目的值（灰字），下載範本與匯入也會沿用。
  function rosterCell(current,p,key){const sibling=p[key]?'':rosterSiblingValue(plans,current,p.code,key);return p[key]?esc(p[key]):sibling?`<small title="沿用其他主項目">${esc(sibling)}（沿用）</small>`:'';}
  function typeChips(current){
    const counts=new Map();for(const p of current.drawing_points||[])counts.set(rosterTypeLabel(p),(counts.get(rosterTypeLabel(p))||0)+1);
    if(counts.size<2)return '';
    if(typeFilter&&!counts.has(typeFilter))typeFilter='';
    return `<div class="roster-item-chips" role="group" aria-label="依設備類型篩選"><button type="button" class="outline" data-roster-type-filter="" aria-pressed="${!typeFilter}">全部類型<small>${current.drawing_points.length} 台</small></button>${[...counts].map(([type,n])=>`<button type="button" class="outline" data-roster-type-filter="${esc(type)}" aria-pressed="${typeFilter===type}">${esc(type)}<small>${n} 台</small></button>`).join('')}</div>`;
  }
  function itemChips(current){
    const items=current.items||[];
    if(!items.length)return '<p class="form-sync-hint">此施工規劃尚未建立子項目；可先在「修改規劃」新增子項目，再指派設備。</p>';
    return `<div class="roster-item-chips" role="group" aria-label="依施工子項目篩選"><button type="button" class="outline" data-roster-item-filter="" aria-pressed="${!itemFilter}">全部設備</button>${items.map(item=>`<button type="button" class="outline" data-roster-item-filter="${esc(item.id)}" aria-pressed="${itemFilter===item.id}">${esc(item.title)}<small>${Array.isArray(item.equipment_codes)?`指派 ${item.equipment_codes.length} 台`:itemCoversAll(current,item)?'適用全部':'未指派'}</small></button>`).join('')}</div>`;
  }
  function singleForm(current){
    const point=editing?current.drawing_points.find(p=>p.code===editing):null;
    const extra={code:editing?' required':' placeholder="空白＝依設備類型自動編號"',name:` placeholder="${esc(point?rosterTempName(plans,current,point,point):'空白＝使用暫時名稱')}"`,type:' list="rosterTypeOptions"',building:' list="rosterBuildingOptions"',floor:' list="rosterFloorOptions" placeholder="例如 1F"'};
    return `<details class="roster-panel" data-panel="single" ${openPanels.has('single')||editing?'open':''}><summary>${editing?'修改設備資料':'新增單筆設備'}</summary><form class="roster-editor" data-form="single">
      ${ROSTER_FIELDS.map(([key,label,limit])=>`<label${key==='note'?' class="span-all"':''}>${label}<input name="${key}" maxlength="${limit}"${extra[key]||''}></label>`).join('')}
      ${wiringFields(current)}
      ${editing?'<label class="span-all">編號異動原因（修改設備編號時填寫，會記錄在異動紀錄）<input name="rename_reason" maxlength="500" placeholder="例如：依竣工圖重新編號"></label>':''}
      <output class="span-all" data-single-preview></output>
      <div class="construction-plan-actions"><button class="primary" data-roster-save>${editing?'儲存修改':'新增設備'}</button>${editing?'<button type="button" class="outline" data-roster-reset>取消修改</button>':''}</div></form>
      <p class="form-sync-hint">設備名稱空白時使用暫時名稱「建築物＋樓層-編號」，變更建築物、樓層或編號會自動更新；填寫後就是自訂名稱，不會被覆蓋，清空可改回暫時名稱。名稱、類型、型號、建築物、樓層、備註會同步此案各施工規劃的同編號設備。${wiring.canManage?'配線目的地與所屬系統直接寫入昇位圖的線路（同一筆資料），線材、規格、連接埠與長度請到昇位圖設定。':''}修改設備編號會一併更新此案各施工規劃、子項目指派、工程圖定位、施工日誌設備進度與已同步到案場承攬系統的設備，並留下異動紀錄；可用舊編號搜尋。實體設備汰換請新增設備，不要以修改編號代替。</p></details>`;
  }
  // 批次建立：每列填設備類型、數量、建築物與樓層，一次建立多種設備；編號與暫時名稱由系統產生，其他設定收在「進階設定」。
  function batchForm(current){
    const manageable=plans.filter(p=>p.can_manage),chosen=batchDraft.plans||[current.id];
    const line=(row,i)=>`<div class="roster-batch-line" data-batch-line="${i}" role="group" aria-label="第 ${i+1} 列">
        <label>設備類型<input name="type" list="rosterTypeOptions" maxlength="160" value="${esc(row.type)}" placeholder="例如：監視攝影機"></label>
        <label>數量<input name="count" type="number" min="1" max="1000" step="1" value="${esc(row.count)}"></label>
        <label>建築物<input name="building" list="rosterBuildingOptions" maxlength="160" value="${esc(row.building)}"></label>
        <label>樓層<input name="floor" list="rosterFloorOptions" maxlength="40" value="${esc(row.floor)}" placeholder="例如 1F"></label>
        <label>編號開頭<input name="prefix" maxlength="60" value="${esc(row.prefix)}" placeholder="依類型帶入"></label>
        <label>起始編號<input name="start" type="number" min="1" max="99999" step="1" value="${esc(row.start)}" placeholder="自動接續"></label>
        <button type="button" class="outline" data-batch-remove="${i}" aria-label="移除第 ${i+1} 列" ${batchDraft.lines.length>1?'':'disabled'}>移除</button>
        <output data-line-result></output></div>`;
    return `<details class="roster-panel" data-panel="batch" ${openPanels.has('batch')?'open':''}><summary>系統自動批次建立設備</summary><form class="roster-batch-form" data-form="batch">
      ${numbering.error?`<p class="danger-text" role="alert">${esc(numbering.error)}</p>`:''}
      ${batchDraft.lines.map(line).join('')}
      <div class="construction-plan-actions"><button type="button" class="outline" data-batch-add>新增一列</button></div>
      <details class="roster-batch-advanced" data-batch-advanced ${batchDraft.advanced?'open':''}><summary>進階設定（型號、名稱、其他施工規劃、子項目）</summary><div class="roster-editor">
        <label>設備型號<input name="model" maxlength="160" value="${esc(batchDraft.model)}"></label>
        <label>設備名稱<input name="name" maxlength="160" value="${esc(batchDraft.name)}" placeholder="空白＝使用暫時名稱"></label>
        <fieldset class="span-all"><legend>加入施工規劃（可複選，同一設備可對應多個施工階段）</legend>${manageable.map(p=>`<label class="construction-item-check"><input type="checkbox" name="plans" value="${esc(p.id)}" ${chosen.includes(p.id)?'checked':''}>${esc(p.content)}</label>`).join('')}</fieldset>
        <label class="span-all">同時指派至施工子項目（選填，限目前施工規劃）<select name="assign"><option value="">不指派</option>${(current.items||[]).map(i=>`<option value="${esc(i.id)}" ${i.id===batchDraft.assign?'selected':''}>${esc(i.title)}</option>`).join('')}</select></label></div></details>
      <output data-batch-preview></output>
      <div class="construction-plan-actions"><button class="primary" data-roster-batch>建立設備清冊</button></div></form>
      <p class="form-sync-hint">編號依設備類型的縮寫自動產生（例如監視攝影機為 CAM01、CAM02…），同一案場接續目前最大號，刪除或插入設備不會重排。設備名稱先使用「建築物＋樓層-編號」（例如 采菊樓1F-CAM01），之後可在清冊改成自訂名稱。尚未設定工程圖位置的設備會列在工程圖的「待配置設備」。</p></details>`;
  }
  // 設備類型縮寫（編號開頭）維護：各工作內容共用；停用後不再自動帶入，既有設備編號不變。
  function typesPanel(){
    const row=typeEditing&&numbering.types.find(t=>t.id===typeEditing),value=key=>esc(row?.[key]??'');
    return `<details class="roster-panel" data-panel="types" ${openPanels.has('types')?'open':''}><summary>設備類型縮寫設定<small>（${numbering.types.filter(t=>t.is_active).length} 種）</small></summary>
      <p class="form-sync-hint">縮寫是設備編號的開頭，各工作內容共用；多種類型可使用相同縮寫，流水號會一起接續。修改縮寫只影響之後建立的設備，已產生的編號不變。</p>
      ${numbering.can_manage?`<form class="roster-editor" data-form="type"><label>設備類型<input name="name" maxlength="160" required value="${value('name')}"></label><label>編號縮寫<input name="code_prefix" maxlength="20" required value="${value('code_prefix')}" placeholder="例如 CAM"></label>
        <label class="span-all">依據或說明（選填）<input name="basis" maxlength="300" value="${value('basis')}"></label>
        <label class="construction-item-check"><input type="checkbox" name="is_standard" ${row?.is_standard?'checked':''}>業界常見縮寫</label><label class="construction-item-check"><input type="checkbox" name="is_active" ${row&&!row.is_active?'':'checked'}>啟用</label>
        <div class="construction-plan-actions"><button class="primary">${row?'儲存縮寫':'新增設備類型'}</button>${row?'<button type="button" class="outline" data-type-reset>取消修改</button>':''}</div></form>`:'<p class="form-sync-hint">你可以查看縮寫；新增或修改需要施工規劃修改權限，且不是限定工作內容的帳號。</p>'}
      <div class="roster-table-scroll is-preview"><table class="roster-table roster-preview"><thead><tr><th>設備類型</th><th>縮寫</th><th>此案場目前最大號</th><th>依據</th>${numbering.can_manage?'<th>操作</th>':''}</tr></thead><tbody>${numbering.types.map(t=>{const last=numbering.sequences[equipmentPrefixKey(t.code_prefix)];
        return `<tr${t.is_active?'':' class="is-inactive"'}><th scope="row" data-label="設備類型">${esc(t.name)}${t.is_active?'':'<small>已停用</small>'}</th><td data-label="縮寫">${esc(t.code_prefix)}</td><td data-label="此案場目前最大號">${last?`${last.number}<small>${esc(EQUIPMENT_CODE_SOURCES[last.source]||'')}</small>`:'—'}</td><td data-label="依據">${t.is_standard?'':'<span class="roster-chip">建議值</span>'}${esc(String(t.basis||'').replace(/^建議值：/,''))}</td>${numbering.can_manage?`<td data-label="操作"><button type="button" class="outline" data-type-edit="${esc(t.id)}">修改</button></td>`:''}</tr>`;}).join('')||`<tr><td colspan="5">${esc(numbering.error||'尚未設定設備類型縮寫。')}</td></tr>`}</tbody></table></div></details>`;
  }
  // 從本案其他主項目加入設備：勾選已建檔的設備加入目前主項目，免去重新輸入；可同時指派到一個施工子項目。
  function fromPlansPanel(current){
    if(plans.length<2)return '';
    const rows=rosterOtherPlanDevices(plans,current),codes=new Set(rows.map(r=>r.point.code.toLowerCase()));
    fromPlans.picked=new Set([...fromPlans.picked].filter(code=>codes.has(code)));
    const types=[...new Set(rows.map(r=>rosterTypeLabel(r.point)))];
    if(fromPlans.type&&!types.includes(fromPlans.type))fromPlans.type='';
    // 子項目都「適用全部」時，加入的設備自動套用；改為指定設備會讓其他子項目變成未指派，因此只在已使用指派的主項目提供。
    const assign=planUsesAssignment(current)?`<label class="span-all">同時指派至施工子項目（選填）<select name="assign"><option value="">不指派</option>${(current.items||[]).map(i=>`<option value="${esc(i.id)}" ${i.id===itemFilter?'selected':''}>${esc(i.title)}</option>`).join('')}</select></label>`
      :(current.items||[]).length?'<p class="form-sync-hint span-all">此主項目的子項目適用全部設備，加入後會自動套用。</p>':'';
    const content=rows.length?`<form class="roster-editor" data-form="from-plans">
      <div class="roster-top span-all"><label>搜尋設備<input type="search" data-from-search value="${esc(fromPlans.keyword)}" placeholder="編號、名稱、類型、建築物、樓層、主項目"></label><label>設備類型<select data-from-type><option value="">全部類型</option>${types.map(t=>`<option value="${esc(t)}" ${t===fromPlans.type?'selected':''}>${esc(t)}</option>`).join('')}</select></label></div>
      <div class="construction-plan-actions"><button type="button" class="outline" data-from-all>全選目前列表</button><button type="button" class="outline" data-from-none>取消目前列表</button></div>
      <p class="span-all" role="status" data-from-count></p>
      <div class="roster-table-scroll is-preview span-all"><table class="roster-table roster-preview"><thead><tr><th><span class="visually-hidden">選取</span></th><th>圖示</th><th>設備編號</th><th>名稱</th><th>類型／型號</th><th>建築物／樓層</th><th>目前所屬主項目</th></tr></thead><tbody>${rows.map(({point:p,plans:owners})=>{
        const key=p.code.toLowerCase(),on=fromPlans.picked.has(key),text=[p.code,p.name,p.type,p.model,p.building,p.floor,...owners].filter(Boolean).join(' ').toLowerCase();
        return `<tr data-from-row data-type-label="${esc(rosterTypeLabel(p))}" data-from-text="${esc(text)}"${on?' class="is-selected"':''}><td data-label="選取"><input type="checkbox" data-from-pick="${esc(key)}" ${on?'checked':''} aria-label="選取 ${esc(p.code)}"></td><td data-label="圖示"><img class="roster-icon" alt="" src="${esc(equipmentIconFor(p,null,owners[0]||''))}"></td><th scope="row" data-label="設備編號">${esc(p.code)}</th><td data-label="名稱">${esc(p.name||'')}</td><td data-label="類型／型號">${esc([p.type,p.model].filter(Boolean).join('／'))}</td><td data-label="建築物／樓層">${esc([p.building,p.floor].filter(Boolean).join(' '))}</td><td data-label="目前所屬主項目">${esc(owners.join('、'))}</td></tr>`;}).join('')}</tbody></table></div>
      ${assign}
      <div class="construction-plan-actions"><button class="primary" data-roster-from>加入選取設備</button></div></form>`
      :'<p class="form-sync-hint">本案其他主項目的設備都已在此主項目的清冊中。</p>';
    return `<details class="roster-panel" data-panel="from-plans" ${openPanels.has('from-plans')?'open':''}><summary>從本案其他主項目加入設備${rows.length?`<small>（可加入 ${rows.length} 台）</small>`:''}</summary>${content}
      <p class="form-sync-hint">同一台設備（同編號）會帶入名稱、類型、型號、建築物、樓層與備註，並沿用同一個設備識別碼；之後修改這些欄位會同步各主項目。昇位圖的線路會依起點設備在清冊的子項目指派帶出施工子項目。</p></details>`;
  }
  // 單筆設備的配線目的地與所屬系統：讀寫該設備（起點）的線路；有多條線路時請到昇位圖修改。
  function wiringFields(current){
    if(!wiring.canManage)return '';
    const point=editing?current.drawing_points.find(p=>p.code===editing):null,own=point?.id?outgoingLinks(point.id):[];
    if(own.length>1)return `<p class="form-sync-hint span-all">此設備有 ${own.length} 條線路（${esc(own.map(l=>wiringCode(l.to_equipment_id)).join('、'))}），配線目的地請到「弱電工程昇位圖與線路」修改。</p>`;
    const link=own[0],nodes=riserNodeIds(wiring.devices,wiring.links),device=point?.id?wiring.devices.get(point.id):null;
    const list=[...wiring.devices.values()].filter(d=>nodes.has(d.id)&&d.id!==point?.id);
    const hint=!link&&device?riserWiringCandidates(device,wiring.devices,nodes,wiring.links).candidates:[];
    return `<label>配線目的地（節點）<select name="wiring_target"><option value="">不配線</option>${riserDeviceOptionsHtml(list,link?.to_equipment_id||'')}</select>${hint.length?`<small>依建築物建議：${esc(hint.map(d=>d.code).join('、'))}</small>`:''}</label>
      <label>所屬系統<input name="wiring_system" maxlength="80" value="${esc(link?.system||(device?riserSuggestSystem(device,wiring.links,wiring.devices):''))}" placeholder="例如 監視系統"></label>`;
  }
  // 列表的「配線目的地」欄：起點線路的目的地與系統；配線節點顯示接入的線路數。
  function wiringCell(p,nodes){
    if(!p.id)return '';
    const own=outgoingLinks(p.id);
    if(own.length){const systems=[...new Set(own.map(l=>l.system).filter(Boolean))];return own.map(l=>`<span class="roster-chip">${esc(wiringCode(l.to_equipment_id))}</span>`).join('')+(systems.length?`<small>${esc(systems.join('、'))}</small>`:'');}
    const incoming=wiring.links.filter(l=>l.to_equipment_id===p.id).length;
    return nodes.has(p.id)?`<small>配線節點${incoming?`，接入 ${incoming} 條`:''}</small>`:'<small>尚未配線</small>';
  }
  // 依建築物自動配線：列出本案全部主項目尚未配線的設備；一台候選的預設勾選，多台候選的由使用者選擇節點。
  function wiringPanel(){
    if(!wiring.canManage)return '';
    const groups=riserAutoWiringPlan(wiring.devices,wiring.links),rows=[...groups.auto,...groups.choose].sort((a,b)=>naturalCompare(a.device.buildingLabel,b.device.buildingLabel)||naturalCompare(a.device.code,b.device.code));
    const ids=new Set(rows.map(r=>r.device.id));
    for(const id of [...wiringDraft.keys()])if(!ids.has(id))wiringDraft.delete(id);
    for(const r of rows)if(!wiringDraft.has(r.device.id))wiringDraft.set(r.device.id,{target:r.auto?r.candidates[0].id:'',system:r.system,on:r.auto});
    const codes=list=>esc(list.slice(0,20).map(r=>r.device.code).join('、'))+(list.length>20?` 等 ${list.length} 台`:'');
    const table=rows.length?`<div class="roster-table-scroll is-preview"><table class="roster-table roster-preview"><thead><tr><th><span class="visually-hidden">選取</span></th><th>設備編號</th><th>類型</th><th>建築物／樓層</th><th>配線目的地（節點）</th><th>所屬系統</th></tr></thead><tbody>${rows.map(r=>{
      const d=r.device,draft=wiringDraft.get(d.id);
      return `<tr data-wiring-row="${esc(d.id)}"${draft.on?' class="is-selected"':''}><td data-label="選取"><input type="checkbox" data-wiring-pick ${draft.on?'checked':''} ${draft.target?'':'disabled'} aria-label="選取 ${esc(d.code)}"></td><th scope="row" data-label="設備編號">${esc(d.code)}</th><td data-label="類型">${esc(d.type||'未填類型')}</td><td data-label="建築物／樓層">${esc(d.buildingLabel)} ${esc(d.floorLabel)}</td>
        <td data-label="配線目的地（節點）"><select data-wiring-target aria-label="${esc(d.code)} 配線目的地">${r.auto?'<option value="">不建立</option>':'<option value="">請選擇節點</option>'}${riserDeviceOptionsHtml(r.candidates,draft.target)}</select>${r.candidates.length>1?`<small>同建築物有 ${r.candidates.length} 台可接</small>`:''}</td>
        <td data-label="所屬系統"><input data-wiring-system maxlength="80" value="${esc(draft.system)}" aria-label="${esc(d.code)} 所屬系統"></td></tr>`;}).join('')}</tbody></table></div>`:'<p class="form-sync-hint">目前沒有可依建築物自動配線的設備。</p>';
    return `<details class="roster-panel" data-panel="wiring" ${openPanels.has('wiring')?'open':''}><summary>依建築物自動配線${rows.length?`<small>（可配線 ${rows.length} 台）</small>`:''}</summary>
      <p class="form-sync-hint">本案全部主項目中尚未配線的設備，依「所屬建築物」找同建築物的配線節點（攝影機等網路設備接交換器、喇叭接擴大機或廣播主機、影像接收器接分配器），同樓層優先。只有一台可接時自動帶入並勾選；有多台時請選擇；螢幕與投影機請各選一台接收器。建立的線路會出現在昇位圖，線材類型、規格、連接埠與長度請到昇位圖設定（標示待設定）。</p>
      <p role="status" data-wiring-count></p>${table}
      ${groups.building.length?`<p class="form-sync-hint">缺少建築物 ${groups.building.length} 台：${codes(groups.building)}。<button type="button" class="outline" data-wiring-select="building">在列表選取這些設備</button>（再用「設定建築物／樓層」補上）</p>`:''}
      ${groups.node.length?`<p class="form-sync-hint">同建築物沒有適合的配線節點 ${groups.node.length} 台：${codes(groups.node)}。請在清冊加入該建築物的交換器、擴大機、影像分配器等節點並填寫建築物，或到昇位圖手動設定。<button type="button" class="outline" data-wiring-select="node">在列表選取這些設備</button></p>`:''}
      ${groups.source.length?`<p class="form-sync-hint">影像來源 ${groups.source.length} 台：${codes(groups.source)}，不自動配線。請到昇位圖的「線路清冊與配線設定」新增線路，起點填影像分配器、終點填影像來源。</p>`:''}
      ${rows.length?'<div class="construction-plan-actions"><button type="button" class="primary" data-wiring-create>建立選取的線路</button></div>':''}</details>`;
  }
  function updateWiringCount(){
    const out=body.querySelector('[data-wiring-count]');if(!out)return;
    const chosen=[...wiringDraft.values()].filter(d=>d.on&&d.target).length,waiting=[...wiringDraft.values()].filter(d=>!d.target).length;
    out.textContent=`已選 ${chosen} 條線路${waiting?`；${waiting} 台尚未選擇節點`:''}。`;
    const button=body.querySelector('[data-wiring-create]');if(button){button.textContent=chosen?`建立選取的 ${chosen} 條線路`:'建立選取的線路';button.disabled=!chosen;}
  }
  // 單筆設備儲存後套用配線：重新讀取（新設備要取得識別碼），再新增、修改或刪除該設備的線路。
  async function applyWiring(code,target,system){
    await load(plan()?.id);
    const device=[...wiring.devices.values()].find(d=>d.code===code);if(!device)return '';
    const own=outgoingLinks(device.id);if(own.length>1)return '';
    const link=own[0];
    if(!link&&!target)return '';
    if(link&&!target){await saveLinks({delete:[{id:link.id,row_version:link.row_version}]});return `已刪除 ${code} 的線路。`;}
    if(link&&link.to_equipment_id===target&&(link.system||'')===system)return '';
    await saveLinks({links:[link?riserLinkPayload(link,{to_equipment_id:target,system},plans,wiring.devices):riserNewLink(device.id,target,system,plans,wiring.devices)]});
    return link?`已更新 ${code} 的配線（${wiringCode(target)}）。`:`已建立 ${code} 到 ${wiringCode(target)} 的線路。`;
  }
  // 依搜尋與類型顯示／隱藏列（不重新繪製，避免輸入時失去焦點），並更新勾選數。
  function filterFromPlans(){
    const form=body.querySelector('[data-form="from-plans"]');if(!form)return;
    const keyword=fromPlans.keyword.trim().toLowerCase();let shown=0,total=0;
    for(const row of form.querySelectorAll('[data-from-row]')){
      const visible=(!fromPlans.type||row.dataset.typeLabel===fromPlans.type)&&(!keyword||row.dataset.fromText.includes(keyword));
      row.hidden=!visible;total++;if(visible)shown++;
    }
    form.querySelector('[data-from-count]').textContent=`已選 ${fromPlans.picked.size} 台；目前列表 ${shown}／${total} 台。`;
    form.querySelector('[data-roster-from]').textContent=fromPlans.picked.size?`加入選取的 ${fromPlans.picked.size} 台設備`:'加入選取設備';
  }
  function importPanel(){
    return `<details class="roster-panel" data-panel="import" ${openPanels.has('import')?'open':''}><summary>Excel／CSV 匯入設備清冊</summary>
      <p class="form-sync-hint">欄位：${ROSTER_TEMPLATE_HEADERS.join('、')}。「設備編號」空白時依「設備類型」的縮寫自動編號，「設備名稱」空白時使用暫時名稱「建築物＋樓層-編號」，因此至少要填設備編號或設備類型其中一項。每列依「對應施工主項目」匯入到該主項目，空白時才加入目前選取的主項目；「對應施工子項目」「對應工程圖」可用「、」分隔多個。空白儲存格會保留清冊原值（不會清除），建築物與樓層空白時沿用同一台設備在其他主項目的值。「名稱來源」填「暫時名稱」可把名稱改回系統暫時名稱。「設置區域」欄已停用，舊檔案仍可匯入：樓層空白時帶入樓層，其餘內容放到備註。</p>
      <div class="construction-plan-actions"><label class="outline-file">選擇檔案<input type="file" data-roster-file accept=".xlsx,.csv,.tsv,.txt"></label><button type="button" class="outline" data-roster-template>下載範本（目前列表 ${visiblePoints().length} 台）</button></div>
      <p class="form-sync-hint">範本只包含目前列表的設備：可先用上方的設備類型、子項目或搜尋篩選（例如只下載廣播喇叭）。</p>
      <div data-roster-preview></div></details>`;
  }
  function nameCell(p){return `${esc(p.name||'')}${p.name_source==='auto'?'<span class="roster-chip">暫時名稱</span>':''}`;}
  function previewTable(){
    if(!importRows)return '';
    const errors=importRows.filter(r=>r.errors.length).length,adds=importRows.filter(r=>r.action==='新增').length,updates=importRows.filter(r=>r.action==='更新').length;
    const assigns=importRows.reduce((n,r)=>n+r.items.length,0),drawingLinks=importRows.reduce((n,r)=>n+(r.drawings?.length||0),0);
    const generated=importRows.filter(r=>r.generated);
    const byPlan=[...importRows.reduce((m,r)=>m.set(r.plan?.content||'（無法對應）',(m.get(r.plan?.content||'（無法對應）')||0)+1),new Map())];
    const columns=importRows.columns||[];
    return `<div class="roster-import-summary"><p><b>已辨識欄位</b>（第 ${importRows.headerRow||1} 列）：${columns.map(c=>`${esc(c.label)}${c.header!==c.label?`＝「${esc(c.header)}」`:''}`).join('、')}${importRows.ignored?.length?`<br><small>未使用的欄位：${esc(importRows.ignored.join('、'))}</small>`:''}</p>
      <p><b>匯入到的施工主項目</b>：${byPlan.map(([name,n])=>`${esc(name)} ${n} 筆`).join('、')}${importRows.planColumn?'':`<br><b class="danger-text">檔案沒有「施工主項目」欄，全部加入目前選取的「${esc(plan()?.content||'')}」。</b>`}</p>
      <p role="status">共 ${importRows.length} 列：新增 ${adds}、更新 ${updates}、子項目指派 ${assigns}、工程圖指定 ${drawingLinks}${errors?`，<b class="danger-text">${errors} 列有錯誤，請修正後重新選擇檔案</b>`:''}。</p>${generated.length?`<p><b>自動編號 ${generated.length} 台</b>：${esc(generated.slice(0,12).map(r=>r.point?.code||'').join('、'))}${generated.length>12?' 等':''}。這些列沒有設備編號，會建立為新設備；同一個檔案再匯入一次會重複建立，之後修改請先下載範本。</p>`:''}</div>
      <div class="roster-table-scroll is-preview"><table class="roster-preview"><thead><tr><th>列</th><th>設備編號</th><th>設備名稱</th><th>建築物／樓層</th><th>施工主項目</th><th>子項目</th><th>工程圖</th><th>動作</th><th>檢查結果</th></tr></thead><tbody>${importRows.map(r=>`<tr class="${r.errors.length?'is-error':''}"><td>${r.line}</td><td>${esc(r.point?.code||'')}${r.generated?'<small>自動編號</small>':''}</td><td>${nameCell(r.point||{})}</td><td>${esc([r.point?.building,r.point?.floor].filter(Boolean).join(' '))}</td><td>${esc(r.plan?.content||'')}</td><td>${esc(r.items.map(i=>i.title).join('、'))}</td><td>${esc((r.drawings||[]).map(d=>d.title||d.original_name).join('、'))}</td><td>${r.action}</td><td>${esc(r.errors.join('；')||'✓')}</td></tr>`).join('')}</tbody></table></div>
      <div class="construction-plan-actions"><button type="button" class="primary" data-roster-import-confirm ${errors||!importRows.some(r=>r.action!=='不變'||r.items.length||r.drawings?.length)?'disabled':''}>確認匯入</button><button type="button" class="outline" data-roster-import-cancel>取消</button></div>`;
  }
  function sitePanel(){
    return `<details class="roster-panel" data-panel="site-sync" ${openPanels.has('site-sync')?'open':''}><summary>同步到案場承攬系統</summary>
      <p class="form-sync-hint">將本案全部施工主項目的設備（同編號視為同一台）同步到案場承攬系統的設備清單，免去重複建檔。案場承攬系統沒有的設備會新增為「已規劃」；已有的設備只補空白的名稱、型號、備註、建築物、樓層、網路線號與機櫃；先前由清冊帶入、案場沒有改過的建築物與樓層，以及系統暫時名稱，會跟著清冊更新。案場承攬系統內自行填寫或改過的內容（包含自訂名稱）不會被覆寫。網路線號為昇位圖的線路編號（以這台設備為起點的線路）；機櫃為設備規格的「安裝機櫃」，攝影機等終端設備沒有指定時帶所接交換器的安裝機櫃。IP、帳密、序號等細部資料請在案場承攬系統填寫。清冊刪除的設備不會刪除案場資料。</p>
      <div data-site-sync>${siteSyncBody()}</div>
      <p class="form-sync-hint">工程圖、昇位圖與系統拓樸另外選擇要顯示在案場承攬系統的圖面（不複製檔案，案場只能檢視與下載）。</p>
      <div class="construction-plan-actions"><button type="button" class="outline" data-site-views-project="${esc(projectId)}">同步圖面（工程圖、昇位圖、系統拓樸）</button></div></details>`;
  }
  function siteSyncBody(){
    if(siteSync.loading)return '<p role="status">正在比對案場承攬系統的設備…</p>';
    if(siteSync.error)return `<p class="danger-text" role="alert">${esc(siteSync.error)}</p><div class="construction-plan-actions"><button type="button" class="outline" data-site-sync-load>重新比對</button></div>`;
    const data=siteSync.data;
    if(!data)return '<div class="construction-plan-actions"><button type="button" class="outline" data-site-sync-load>比對案場承攬系統</button></div>';
    const services=data.services||[],summary=data.summary||{},byId=new Map(services.map(s=>[s.id,s]));
    const option=(s,selected)=>`<option value="${esc(s.id)}" ${selected?'selected':''}>${esc(s.name)}${!s.can_create&&!s.can_update?'（沒有案場設備權限）':''}</option>`;
    const types=(data.types||[]).map(t=>`<tr><th scope="row" data-label="設備類型">${esc(t.type||'未填類型')}</th><td data-label="台數">${t.count} 台</td><td data-label="同步到承攬項目"><select data-site-sync-type="${esc(t.type)}" aria-label="${esc(t.type||'未填類型')}同步到的承攬項目"${services.length?'':' disabled'}><option value="">不同步</option>${services.map(s=>option(s,siteSync.mapping[t.type]===s.id)).join('')}</select></td></tr>`).join('');
    const phone=(data.types||[]).some(t=>equipmentIconKey(t.type)==='phone');
    const chosen=siteSyncSelection(data.rows,siteSync.excluded);
    return `<div class="roster-import-summary"><p><b>客戶</b>：${esc(data.customer?.name||'')}${services.length?'':'<br><b class="danger-text">此客戶沒有可同步的承攬項目（電話系統除外），請先在客戶資料設定承攬內容。</b>'}</p></div>
      <div class="roster-table-scroll is-preview"><table class="roster-table roster-preview"><thead><tr><th>設備類型</th><th>台數</th><th>同步到承攬項目</th></tr></thead><tbody>${types||'<tr><td colspan="3">此案清冊尚未建立設備。</td></tr>'}</tbody></table></div>
      ${phone?'<p class="form-sync-hint">電話類設備在案場承攬系統使用電話系統的分機資料，請在案場承攬系統的電話設備管理建立。</p>':''}
      <p role="status">共 ${summary.total||0} 台：新增 ${summary.insert||0}、補空白或更新 ${summary.fill||0}、已同步 ${summary.unchanged||0}、略過 ${summary.skipped||0}。</p>
      <p data-site-sync-selected>已選擇同步 <b>${chosen.codes.length}</b>／${chosen.writable} 台（新增 ${chosen.insert}、補空白或更新 ${chosen.fill}${chosen.update?`，其中更新暫時名稱或位置 ${chosen.update}`:''}）。</p>
      <p class="form-sync-hint" data-site-sync-riser>依昇位圖帶入：網路線號 ${chosen.cable} 台、機櫃 ${chosen.cabinet} 台。依清冊帶入：建築物或樓層 ${chosen.place} 台。可在「選擇要同步的設備」查看每台設備的值。</p>
      <div class="construction-plan-actions"><button type="button" class="outline" data-site-sync-pick ${data.rows?.length?'':'disabled'}>選擇要同步的設備</button><button type="button" class="primary" data-site-sync-confirm ${chosen.codes.length?'':'disabled'}>確認同步 ${chosen.codes.length} 台</button><button type="button" class="outline" data-site-sync-load>重新比對</button></div>`;
  }
  // 選擇要同步的設備：小視窗內可搜尋、依類型篩選、全選／取消目前列表；只有可新增、補空白或更新的設備可以勾選。
  function openSiteSyncPicker(){
    const data=siteSync.data;if(!data)return;
    const byId=new Map((data.services||[]).map(s=>[s.id,s])),types=[...new Set((data.rows||[]).map(r=>r.type||''))];
    const picker=document.createElement('dialog');picker.className='matrix-import-dialog roster-v2 roster-site-picker';picker.setAttribute('aria-label','選擇要同步的設備');
    picker.innerHTML=`<header class="roster-head"><div><h2>選擇要同步的設備</h2><p>${esc(data.customer?.name||'')}：只有可新增、補空白或更新的設備可以勾選。</p></div><button type="button" class="roster-close" data-picker-close aria-label="關閉">×</button></header>
      <div class="roster-scroll"><div class="roster-top"><label>搜尋設備<input type="search" data-picker-search placeholder="編號、名稱、類型、建築物、樓層"></label><label>設備類型<select data-picker-type><option value="*">全部類型</option>${types.map(t=>`<option value="${esc(t)}">${esc(t||'未填類型')}</option>`).join('')}</select></label></div>
      <label class="construction-item-check"><input type="checkbox" data-picker-writable checked>只顯示可同步的設備</label>
      <div class="construction-plan-actions"><button type="button" class="outline" data-picker-all>全選目前列表</button><button type="button" class="outline" data-picker-none>取消目前列表</button></div>
      <p role="status" data-picker-count></p><div class="roster-table-scroll" data-picker-table></div></div>
      <footer class="construction-plan-actions roster-picker-footer"><button type="button" class="primary" data-picker-close>完成</button></footer>`;
    document.body.append(picker);picker.showModal();
    const search=picker.querySelector('[data-picker-search]'),type=picker.querySelector('[data-picker-type]'),writableOnly=picker.querySelector('[data-picker-writable]');
    const visible=()=>{const keyword=search.value.trim().toLowerCase();return (data.rows||[]).filter(r=>(!writableOnly.checked||siteSyncWritable(r))&&(type.value==='*'||(r.type||'')===type.value)
      &&(!keyword||[r.code,r.name,r.type,r.model,r.location,r.network_cable_no,r.cabinet].some(v=>String(v||'').toLowerCase().includes(keyword))));};
    // 網路線號、機櫃：顯示依昇位圖的值；新增或補空白時會寫入的值加粗，案場已填寫（不覆寫）的值以一般字顯示。
    const riserValue=(r,field)=>r[field]?(siteSyncWrites(r,field)?`<b>${esc(r[field])}</b>`:esc(r[field])):'—';
    const labels=list=>esc(list.map(f=>SITE_SYNC_FIELDS[f]||f).join('、'));
    const filled=r=>{if(r.action!=='fill')return '';const updates=r.updates||[],blanks=(r.fields||[]).filter(f=>!updates.includes(f));return (blanks.length?`<small>補：${labels(blanks)}</small>`:'')+(updates.length?`<small>更新：${labels(updates)}</small>`:'');};
    const draw=()=>{
      const rows=visible(),chosen=siteSyncSelection(data.rows,siteSync.excluded);
      picker.querySelector('[data-picker-count]').textContent=`已選 ${chosen.codes.length}／${chosen.writable} 台可同步設備；目前列表 ${rows.length} 台。`;
      picker.querySelector('[data-picker-table]').innerHTML=`<table class="roster-table roster-preview"><thead><tr><th><span class="visually-hidden">選取</span></th><th>設備編號</th><th>名稱</th><th>類型／型號</th><th>建築物／樓層</th><th>網路線號／機櫃</th><th>承攬項目</th><th>動作</th></tr></thead><tbody>${rows.map(r=>{const can=siteSyncWritable(r),on=can&&!siteSync.excluded.has(String(r.code).toLowerCase());
        return `<tr class="${on?'is-selected':''}"><td data-label="選取"><input type="checkbox" data-picker-code="${esc(r.code)}" ${on?'checked':''} ${can?'':'disabled'} aria-label="選取 ${esc(r.code)}"></td><th scope="row" data-label="設備編號">${esc(r.code)}</th><td data-label="名稱">${nameCell(r)}</td><td data-label="類型／型號">${esc([r.type,r.model].filter(Boolean).join('／'))}</td><td data-label="建築物／樓層">${esc(r.location||'')}</td><td data-label="網路線號／機櫃">${riserValue(r,'network_cable_no')}<small>機櫃 ${riserValue(r,'cabinet')}</small></td><td data-label="承攬項目">${esc(byId.get(r.service_id)?.name||'')}</td><td data-label="動作">${SITE_SYNC_ACTIONS[r.action]||esc(r.action)}${r.reason?`<small>${esc(r.reason)}</small>`:''}${filled(r)}</td></tr>`;}).join('')||'<tr><td colspan="8">沒有符合條件的設備。</td></tr>'}</tbody></table>`;
    };
    picker.addEventListener('input',event=>{if(event.target===search)draw();});
    picker.addEventListener('change',event=>{
      const box=event.target.closest('[data-picker-code]');
      if(box){const key=box.dataset.pickerCode.toLowerCase();box.checked?siteSync.excluded.delete(key):siteSync.excluded.add(key);box.closest('tr').classList.toggle('is-selected',box.checked);
        const chosen=siteSyncSelection(data.rows,siteSync.excluded);picker.querySelector('[data-picker-count]').textContent=`已選 ${chosen.codes.length}／${chosen.writable} 台可同步設備；目前列表 ${visible().length} 台。`;return;}
      if(event.target===type||event.target===writableOnly)draw();
    });
    picker.addEventListener('click',event=>{
      const button=event.target.closest('button');if(!button)return;
      if(button.hasAttribute('data-picker-close')){picker.close();return;}
      const rows=visible().filter(siteSyncWritable);
      if(button.hasAttribute('data-picker-all'))for(const r of rows)siteSync.excluded.delete(String(r.code).toLowerCase());
      if(button.hasAttribute('data-picker-none'))for(const r of rows)siteSync.excluded.add(String(r.code).toLowerCase());
      draw();
    });
    picker.addEventListener('close',()=>{picker.remove();renderSiteSync();});
    draw();search.focus();
  }
  function renderSiteSync(){const host=body.querySelector('[data-site-sync]');if(host)host.innerHTML=siteSyncBody();}
  async function loadSiteSync(){
    const sequence=++siteSync.sequence;
    siteSync.loading=true;siteSync.error='';renderSiteSync();
    const preview=mapping=>apiRequest({operation:'sync_construction_roster_site',payload:{project_id:projectId,dry_run:true,mapping}}).then(r=>r.result);
    try{
      let data=await preview(siteSync.mapping);
      const suggested=siteSyncSuggestions(data.types,data.services,siteSync.mapping);
      if(Object.keys(suggested).length){siteSync.mapping={...siteSync.mapping,...suggested};data=await preview(siteSync.mapping);}
      if(sequence===siteSync.sequence)siteSync.data=data;
    }catch(error){if(sequence===siteSync.sequence){siteSync.data=null;siteSync.error=error.message;}}
    finally{if(sequence===siteSync.sequence){siteSync.loading=false;renderSiteSync();}}
  }
  function transferTargets(current){
    const targets=plans.filter(p=>p.can_manage),planId=targets.some(p=>p.id===transferPlan)?transferPlan:current.id,target=plans.find(p=>p.id===planId);
    if(!target?.items?.some(i=>i.id===transferItem))transferItem='';
    return {targets,planId,target};
  }
  function selectionBar(current){
    if(!current.can_manage)return '';
    const {targets,planId,target}=transferTargets(current);
    return `<section class="roster-actions" aria-label="設備批次操作">
      <div class="roster-action-group"><h3>選取設備<span class="roster-count">已選 <b data-selected-count>${selected.size}</b> 台</span></h3>
        <div class="roster-action-row"><button type="button" class="outline" data-roster-select-visible>全選目前列表</button><button type="button" class="outline" data-roster-select-clear>清除選取</button></div>
        <div class="roster-action-row"><label>編號區間<span class="roster-range"><input data-range-from placeholder="CAM10" maxlength="80" aria-label="起始編號"><span aria-hidden="true">～</span><input data-range-to placeholder="CAM20" maxlength="80" aria-label="結束編號"></span></label><button type="button" class="outline" data-roster-select-range>依區間選取</button></div></div>
      ${(current.items||[]).length?`<div class="roster-action-group"><h3>指派到施工子項目</h3>
        <div class="roster-action-row"><label>施工子項目<select data-assign-item>${current.items.map(i=>`<option value="${esc(i.id)}" ${i.id===itemFilter?'selected':''}>${esc(i.title)}</option>`).join('')}</select></label></div>
        <div class="roster-action-row"><button type="button" class="primary" data-assign-add>指派選取設備</button><button type="button" class="outline" data-assign-remove>移出選取設備</button><button type="button" class="outline" data-assign-all>改為適用全部設備</button></div></div>`:''}
      <div class="roster-action-group"><h3>設定建築物／樓層</h3>
        <div class="roster-action-row"><label>所屬建築物<input data-place-building maxlength="160" list="rosterBuildingOptions" placeholder="空白為不變更"></label><label>所屬樓層<input data-place-floor maxlength="40" list="rosterFloorOptions" placeholder="例如 2F，空白為不變更"></label></div>
        <div class="roster-action-row"><button type="button" class="primary" data-place-apply>套用到選取設備</button></div>
        <p class="form-sync-hint">一次設定選取設備的建築物或樓層（空白欄位不變更），並同步此案各施工規劃的同一台設備；昇位圖依此分建築物與樓層，暫時名稱會一併更新。</p></div>
      <div class="roster-action-group"><h3>補上暫時名稱</h3>
        <div class="roster-action-row"><button type="button" class="outline" data-name-fill>補上選取設備的暫時名稱</button></div>
        <p class="form-sync-hint">只處理名稱空白或與設備編號相同的設備，改用「建築物＋樓層-編號」；已自訂的名稱不變。</p></div>
      <div class="roster-action-group"><h3>轉移設備</h3>
        <div class="roster-action-row"><label>目標主項目<select data-transfer-plan>${targets.map(p=>`<option value="${esc(p.id)}" ${p.id===planId?'selected':''}>${esc(p.content)}${p.id===current.id?'（目前）':''}</option>`).join('')}</select></label>
          <label>目標子項目<select data-transfer-item><option value="">${planId===current.id?'請選擇子項目':'不指派子項目'}</option>${(target?.items||[]).map(i=>`<option value="${esc(i.id)}" ${i.id===transferItem?'selected':''}>${esc(i.title)}</option>`).join('')}</select></label></div>
        <div class="roster-action-row"><button type="button" class="outline" data-transfer-run>轉移選取設備</button></div>
        <p class="form-sync-hint">轉到其他主項目會從目前清冊移出；轉到同主項目的另一個子項目，會從其他子項目的指派移出。</p></div>
    </section>`;
  }
  // 設備清冊表格：點表頭切換小→大／大→小；手機版不顯示表頭，改用表格上方的「排序」選單。
  // 排序只重畫表格（updateListTable），保留上方表單已填的內容與勾選。配線目的地欄沒有顯示時不提供該排序。
  const listSort=()=>!wiring.error||rosterSort?.key!=='wiring'?rosterSort:null;
  const listSortValue=()=>{const sort=listSort();return sort?`${sort.key}:${sort.direction}`:'';};
  function sortValue(current,p,key){
    if(key==='type')return [p.type,p.model].filter(Boolean).join('／');
    if(key==='building')return p[key]||rosterSiblingValue(plans,current,p.code,key);
    // 樓層依實際高低排序（B1F → 1F → 10F → RF），不是文字順序；無法辨識的樓層排在最低樓層之前。
    if(key==='floor'){const floor=p[key]||rosterSiblingValue(plans,current,p.code,key);return floor?String(floorRank(floor)+1000).padStart(5,'0'):'';}
    if(key==='wiring')return p.id?outgoingLinks(p.id).map(l=>wiringCode(l.to_equipment_id)).join('、'):'';
    if(key==='item')return rosterRelations(current,p.code).items.join('、');
    return p[key];
  }
  function sortHead(key){
    const label=ROSTER_SORTS.find(([k])=>k===key)[1],sort=listSort(),dir=sort?.key===key?sort.direction:'',next=dir==='asc'?'大→小':'小→大';
    return `<th aria-sort="${dir==='asc'?'ascending':dir==='desc'?'descending':'none'}"><button type="button" class="table-sort-button" data-roster-sort-key="${key}" aria-label="${label}，點擊依${next}排序" title="${dir?`目前${dir==='asc'?'小→大':'大→小'}；`:''}點擊依${next}排序"><span>${label}</span><span class="table-sort-arrow" aria-hidden="true">${dir==='asc'?'↑':dir==='desc'?'↓':'↕'}</span></button></th>`;
  }
  function sortBar(points,total){
    const keys=ROSTER_SORTS.filter(([key])=>key!=='wiring'||!wiring.error),value=listSortValue();
    const choices=[['','清冊原本順序'],...keys.flatMap(([key,label])=>[[`${key}:asc`,`${label}（小→大）`],[`${key}:desc`,`${label}（大→小）`]])];
    return `<div class="drawing-filter-bar roster-sort-bar"><p class="roster-total">設備共 <b>${total}</b> 筆${points.length!==total?`，符合篩選 ${points.length} 筆`:''}</p>
      <label>排序<select data-roster-sort>${choices.map(([v,label])=>`<option value="${v}" ${v===value?'selected':''}>${esc(label)}</option>`).join('')}</select></label></div>`;
  }
  function listTable(current,points){
    const editable=current.can_manage,total=current.drawing_points?.length||0,showWiring=!wiring.error,nodes=riserNodeIds(wiring.devices,wiring.links);
    points=rosterSortPoints(points,listSort(),(p,key)=>sortValue(current,p,key));
    return `<div class="roster-table-scroll" data-roster-list><table class="roster-table"><thead><tr>${editable?'<th><span class="visually-hidden">選取</span></th>':''}<th>圖示</th>${sortHead('code')}${sortHead('name')}${sortHead('type')}${sortHead('building')}${sortHead('floor')}${showWiring?sortHead('wiring'):''}${sortHead('item')}${editable?'<th>操作</th>':''}</tr></thead>
      <tbody>${points.map(p=>{const rel=rosterRelations(current,p.code);return `<tr${selected.has(p.code)?' class="is-selected"':''}>${editable?`<td data-label="選取"><input type="checkbox" data-roster-pick="${esc(p.code)}" ${selected.has(p.code)?'checked':''} aria-label="選取 ${esc(p.code)}"></td>`:''}<td data-label="圖示"><img class="roster-icon" alt="" src="${esc(equipmentIconFor(p,null,current.content))}"></td><th scope="row" data-label="設備編號">${esc(p.code)}${oldCodesOf(p).length?`<small title="設備編號異動紀錄">原編號：${esc(oldCodesOf(p).join('、'))}</small>`:''}</th><td data-label="名稱">${nameCell(p)}${p.note?`<small>${esc(p.note)}</small>`:''}</td><td data-label="類型／型號">${esc([p.type,p.model].filter(Boolean).join('／'))}</td><td data-label="建築物">${rosterCell(current,p,'building')}</td><td data-label="樓層">${rosterCell(current,p,'floor')}</td>${showWiring?`<td data-label="配線目的地">${wiringCell(p,nodes)}</td>`:''}<td data-label="施工子項目">${rel.items.length?rel.items.map(t=>`<span class="roster-chip">${esc(t)}</span>`).join(''):(current.items?.length?`<small>${planUsesAssignment(current)?'未指派子項目':'未指定（適用全部）'}</small>`:'')}</td>${editable?`<td data-label="操作"><div class="construction-plan-actions"><button type="button" class="outline" data-roster-edit="${esc(p.code)}">修改</button><button type="button" class="outline danger" data-roster-delete="${esc(p.code)}">刪除</button></div></td>`:''}</tr>`;}).join('')||`<tr><td colspan="10">${total?'沒有符合篩選的設備。':'尚未建立設備清冊。'}</td></tr>`}</tbody></table></div>`;
  }
  function updateListTable(focusKey){
    const current=plan(),host=body.querySelector('[data-roster-list]');if(!current||!host)return;
    host.outerHTML=listTable(current,visiblePoints());
    const select=body.querySelector('[data-roster-sort]');if(select)select.value=listSortValue();
    if(focusKey)body.querySelector(`[data-roster-sort-key="${focusKey}"]`)?.focus({preventScroll:true});
  }
  function render(){
    const current=plan();
    if(!current){body.textContent='請先新增施工規劃，再建立設備清冊。';return;}
    const editable=current.can_manage,points=visiblePoints(),total=current.drawing_points?.length||0;
    body.innerHTML=itemChips(current)+typeChips(current)+(editable?`<div class="roster-tools">${batchForm(current)+singleForm(current)+fromPlansPanel(current)+wiringPanel()+importPanel()+sitePanel()+typesPanel()}</div>${optionLists()}`:'')+selectionBar(current)+
      sortBar(points,total)+listTable(current,points);
    if(editing){
      const point=current.drawing_points.find(p=>p.code===editing),form=body.querySelector('[data-form="single"]');
      if(point&&form){for(const [key] of ROSTER_FIELDS)form.elements.namedItem(key).value=key==='name'&&point.name_source==='auto'?'':point[key]||'';form.elements.name.focus();}
    }
    const preview=body.querySelector('[data-roster-preview]');if(preview)preview.innerHTML=previewTable();
    updateBatchPreview();updateSinglePreview();filterFromPlans();updateWiringCount();
  }
  // 建築物、樓層輸入建議：本案清冊已使用的值。
  function optionLists(){
    const values=key=>[...new Set(plans.flatMap(p=>(p.drawing_points||[]).map(pt=>pt[key]).filter(Boolean)))],option=v=>`<option value="${esc(v)}">`;
    return `<datalist id="rosterBuildingOptions">${values('building').sort(naturalCompare).map(option).join('')}</datalist><datalist id="rosterFloorOptions">${values('floor').sort((a,b)=>floorRank(a)-floorRank(b)).map(option).join('')}</datalist>`;
  }
  // 單筆表單：即時顯示系統會使用的編號與暫時名稱。
  function updateSinglePreview(){
    const form=body.querySelector('[data-form="single"]'),out=form?.querySelector('[data-single-preview]'),current=plan();if(!out||!current)return;
    const value=key=>form.elements.namedItem(key).value.trim(),existing=editing?current.drawing_points.find(p=>p.code===editing)||{}:{};
    const automatic=!editing&&!value('code'),code=value('code')||(editing?'':nextCode(value('type')));
    const temp=code?rosterTempName(plans,current,{code,building:value('building'),floor:value('floor')},existing):'';
    form.elements.namedItem('name').placeholder=temp||'空白＝使用暫時名稱';
    if(!editing)form.elements.namedItem('code').placeholder=automatic&&code?`自動：${code}`:'空白＝依設備類型自動編號';
    out.textContent=automatic&&value('type')&&!code?`「${value('type')}」尚未設定編號縮寫，請填寫設備編號，或到「設備類型縮寫設定」新增。`
      :code&&!value('name')?`${automatic?`設備編號 ${code}，`:''}設備名稱使用暫時名稱「${temp}」。`:automatic&&code?`設備編號 ${code}。`:'';
  }
  function updateBatchPreview(){
    const form=body.querySelector('[data-form="batch"]'),out=form?.querySelector('[data-batch-preview]');if(!out)return;
    const result=batchResult(),targets=batchTargets();
    for(const [i,row] of result.rows.entries()){
      const host=form.querySelector(`[data-batch-line="${i}"]`);if(!host)continue;
      const prefix=equipmentTypePrefix(numbering.types,batchDraft.lines[i].type),line=host.querySelector('[data-line-result]'),blank=!batchDraft.lines[i].type.trim();
      host.querySelector('[name=prefix]').placeholder=prefix?`${prefix}（自動）`:'依類型帶入';
      line.textContent=blank?'':row.error||`編號 ${rosterCodeSummary(row.codes)}${row.after?`（接在 ${row.prefix}${String(row.after.number).padStart(row.after.width||2,'0')} 之後，來自${EQUIPMENT_CODE_SOURCES[row.after.source]||'目前最大號'}）`:''}`;
      line.dataset.invalid=String(Boolean(row.error)&&!blank);
    }
    const first=result.points[0];
    out.textContent=numbering.error?'無法自動編號，請重新開啟清冊。':result.errors?'請完成每一列的設備類型與數量。'
      :!targets.length?'請在進階設定選擇至少一筆施工規劃。':`將建立 ${result.points.length} 台，加入 ${targets.length} 筆施工規劃。第一台：${first.code}，名稱「${first.name}」。`;
    out.dataset.invalid=String(Boolean(numbering.error||result.errors||!targets.length));
    const button=form.querySelector('[data-roster-batch]');button.disabled=out.dataset.invalid==='true';button.textContent=button.disabled?'建立設備清冊':`建立 ${result.points.length} 台設備`;
  }
  const batchTargets=()=>(batchDraft.plans||[plan()?.id]).filter(id=>plans.some(p=>p.id===id&&p.can_manage));
  // 表單內容寫回批次草稿，讓重新繪製後仍保留輸入。
  function readBatchDraft(form){
    for(const host of form.querySelectorAll('[data-batch-line]')){const row=batchDraft.lines[Number(host.dataset.batchLine)];for(const key of ['type','count','building','floor','prefix','start'])row[key]=host.querySelector(`[name=${key}]`).value;}
    batchDraft.model=form.elements.namedItem('model').value;batchDraft.name=form.elements.namedItem('name').value;batchDraft.assign=form.elements.namedItem('assign').value;
    batchDraft.plans=[...form.querySelectorAll('[name=plans]:checked')].map(box=>box.value);
  }
  async function load(preferred){
    const [data,history,riser,types]=await Promise.all([apiRequest({method:'GET',scope:'construction_plans',projectId}),apiRequest({method:'GET',scope:'construction_equipment_history',projectId}).catch(()=>({history:[]})),
      apiRequest({method:'GET',scope:'construction_riser',projectId}).catch(error=>({error:error.message||'無法讀取線路。'})),
      apiRequest({method:'GET',scope:'construction_equipment_types',projectId}).catch(error=>({error:`無法讀取設備類型縮寫與流水號（${error.message||'連線失敗'}），暫時不能自動編號。`}))]);
    codeHistory=history.history||[];
    if(!dialog.open)return;
    mergeConstructionContext(data,projectId);
    plans=(data.construction_plans||[]).filter(p=>p.project_id===projectId);
    numbering={types:types.types||[],sequences:types.sequences||{},can_manage:Boolean(types.can_manage),error:types.error||''};
    dialog.querySelector('#rosterTypeOptions').innerHTML=[...new Set([...numbering.types.filter(t=>t.is_active).map(t=>t.name),...EQUIPMENT_TYPE_SUGGESTIONS])].map(name=>`<option value="${esc(name)}">`).join('');
    const devices=riserDevices(plans);
    wiring={devices,links:riser.error?[]:riserEffectiveLinks(riser.links||[],plans,devices,codeHistory),canManage:!riser.error&&Boolean(riser.can_manage),error:riser.error||''};
    picker.innerHTML=plans.map(p=>`<option value="${esc(p.id)}">${esc(p.content)}</option>`).join('');
    if(plans.some(p=>p.id===preferred))picker.value=preferred;
    const current=plan();
    if(current){const codes=new Set((current.drawing_points||[]).map(p=>p.code));selected=new Set([...selected].filter(c=>codes.has(c)));if(itemFilter&&!current.items?.some(i=>i.id===itemFilter))itemFilter='';}
    render();
  }
  async function run(task,done){
    if(busy)return;
    busy=true;body.inert=true;picker.disabled=true;status.textContent='處理中…';
    const keep=plan()?.id;let saved=false;
    try{const message=await task();saved=true;await load(keep);await refreshConstructionProgressViews();status.textContent=message||done||'已儲存。';
      // 清冊變更後重新比對案場承攬系統（面板開啟時），避免以舊預覽同步。
      siteSync.data=null;if(openPanels.has('site-sync'))void loadSiteSync();}
    catch(error){status.textContent=saved?'已儲存，請重新開啟以讀取最新資料。':error.message;if(!saved)await load(keep).catch(()=>{});}
    finally{busy=false;body.inert=false;picker.disabled=false;}
  }
  const saveRoster=(current,points,extra={})=>apiRequest({operation:'save_construction_roster',payload:{plan_id:current.id,versions:versions(),points,...extra}});
  const assign=(item,codes)=>apiRequest({operation:'assign_construction_item_equipment',payload:{item_id:item.id,row_version:item.row_version,codes}});
  picker.onchange=()=>{status.textContent='';selected.clear();itemFilter='';editing=null;importRows=null;transferPlan='';transferItem='';fromPlans.picked.clear();batchDraft.plans=null;batchDraft.assign='';render();};
  // 匯入的「對應工程圖」需要本案工程圖清單；沒有工程圖權限時仍可匯入清冊，只是不能指定工程圖。
  async function projectDrawingRows(){
    try{return (await projectDrawingContext(projectId)).drawings||[];}catch{return null;}
  }
  search.oninput=()=>render();
  dialog.addEventListener('toggle',event=>{if(event.target.matches?.('[data-batch-advanced]')){batchDraft.advanced=event.target.open;return;}
    const panel=event.target.closest?.('[data-panel]');if(panel)panel.open?openPanels.add(panel.dataset.panel):openPanels.delete(panel.dataset.panel);
    if(panel?.dataset.panel==='site-sync'&&panel.open&&!siteSync.data&&!siteSync.loading&&!siteSync.error)void loadSiteSync();},true);
  const wiringRow=element=>{const row=element.closest('[data-wiring-row]');return row?{row,draft:wiringDraft.get(row.dataset.wiringRow)}:null;};
  dialog.addEventListener('input',event=>{
    if(event.target.matches('[data-wiring-system]')){const hit=wiringRow(event.target);if(hit?.draft)hit.draft.system=event.target.value;return;}
    if(event.target.matches('[data-from-search]')){fromPlans.keyword=event.target.value;filterFromPlans();return;}
    updateForms(event.target);});
  // 批次與單筆表單：保留輸入並即時更新編號與名稱預覽。
  function updateForms(target){
    const batch=target.closest('[data-form="batch"]');if(batch){readBatchDraft(batch);updateBatchPreview();}
    if(target.closest('[data-form="single"]'))updateSinglePreview();
  }
  function drawBatch(focus){
    const host=body.querySelector('[data-panel="batch"]');if(!host)return;host.outerHTML=batchForm(plan());updateBatchPreview();
    if(focus!==undefined)body.querySelector(`[data-batch-line="${focus}"] [name=type]`)?.focus();
  }
  dialog.addEventListener('change',async event=>{
    if(event.target.matches('[data-roster-sort]')){const [key,direction]=event.target.value.split(':');rosterSort=ROSTER_SORTS.some(([k])=>k===key)?{key,direction:direction==='desc'?'desc':'asc'}:null;updateListTable();return;}
    if(event.target.matches('[data-wiring-target],[data-wiring-pick]')){
      const hit=wiringRow(event.target);if(!hit?.draft)return;const box=hit.row.querySelector('[data-wiring-pick]');
      if(event.target.matches('[data-wiring-target]')){hit.draft.target=event.target.value;hit.draft.on=Boolean(event.target.value);box.checked=hit.draft.on;box.disabled=!hit.draft.target;}
      else hit.draft.on=box.checked&&Boolean(hit.draft.target);
      hit.row.classList.toggle('is-selected',hit.draft.on);updateWiringCount();return;
    }
    if(event.target.matches('[data-wiring-system]'))return;
    const fromPick=event.target.closest('[data-from-pick]');
    if(fromPick){fromPick.checked?fromPlans.picked.add(fromPick.dataset.fromPick):fromPlans.picked.delete(fromPick.dataset.fromPick);fromPick.closest('tr').classList.toggle('is-selected',fromPick.checked);filterFromPlans();return;}
    if(event.target.matches('[data-from-type]')){fromPlans.type=event.target.value;filterFromPlans();return;}
    const pick=event.target.closest('[data-roster-pick]');
    if(pick){pick.checked?selected.add(pick.dataset.rosterPick):selected.delete(pick.dataset.rosterPick);pick.closest('tr').classList.toggle('is-selected',pick.checked);body.querySelector('[data-selected-count]').textContent=selected.size;return;}
    if(event.target.matches('[data-transfer-plan]')){transferPlan=event.target.value;transferItem='';render();return;}
    if(event.target.matches('[data-transfer-item]')){transferItem=event.target.value;return;}
    if(event.target.matches('[data-site-sync-type]')){siteSync.mapping={...siteSync.mapping,[event.target.dataset.siteSyncType]:event.target.value||null};void loadSiteSync();return;}
    updateForms(event.target);
    const file=event.target.closest('[data-roster-file]');
    if(file?.files[0]){
      const preview=body.querySelector('[data-roster-preview]');importRows=null;preview.textContent='正在讀取並檢查檔案…';
      try{const rows=await readRosterFile(file.files[0]),drawings=await projectDrawingRows();
        importRows=validateRosterImport(rows,{plans,current:plan(),drawings,types:numbering.types,sequences:numbering.sequences});
        if(!drawings&&importRows.some(r=>r.drawing))for(const r of importRows)if(r.drawing){r.errors.push('無法讀取本案工程圖，不能指定工程圖');r.action='錯誤';}
        preview.innerHTML=previewTable();}
      catch(error){preview.textContent=error.message;}
      finally{file.value='';}
    }
  });
  dialog.onsubmit=event=>{
    event.preventDefault();const current=plan();if(busy||!current?.can_manage)return;
    const form=event.target;
    if(form.dataset.form==='single'){
      let point;const values=Object.fromEntries(ROSTER_FIELDS.map(([k])=>[k,form.elements.namedItem(k).value.trim()]));
      if(!editing&&!values.code){
        values.code=nextCode(values.type);
        if(!values.code){status.textContent=numbering.error||(values.type?`「${values.type}」尚未設定編號縮寫，請填寫設備編號，或到「設備類型縮寫設定」新增。`:'請填寫設備編號，或填寫設備類型由系統編號。');return;}
      }
      // 新增的編號已在其他主項目：同編號就是同一台設備，空白欄位沿用該設備的資料。
      const shared=editing?null:rosterOtherPlanDevices(plans,current).find(r=>r.point.code.toLowerCase()===values.code.toLowerCase());
      if(shared&&!confirm(`${shared.point.code} 已在「${shared.plans.join('、')}」的清冊，會視為同一台設備加入「${current.content}」。\n要建立另一台設備時請取消，並清空設備編號由系統編號。確定加入嗎？`))return;
      try{
        const existing=editing?current.drawing_points.find(p=>p.code===editing):shared?.point||{};
        if(shared)for(const [key] of ROSTER_FIELDS)values[key]=key==='code'?shared.point.code:values[key]||shared.point[key]||'';
        point=rosterPointFrom(values,existing);
        point=rosterNamedPoint(point,existing,rosterTempName(plans,current,point,existing));
      }catch(error){status.textContent=error.message;return;}
      const points=[...current.drawing_points],previousCode=editing,renamed=Boolean(editing&&point.code!==editing),renameReason=form.elements.namedItem('rename_reason')?.value.trim()||'';
      // 配線目的地與所屬系統（有線路管理權限時）：沒有變更就不讀寫線路；清除目的地會刪除該線路，先確認。
      const targetField=form.elements.namedItem('wiring_target'),target=targetField?.value||'',system=form.elements.namedItem('wiring_system')?.value.trim()||'';
      const before=point.id?outgoingLinks(point.id):[],link=before.length===1?before[0]:null;
      const wire=Boolean(targetField)&&(link?(link.to_equipment_id!==target||(link.system||'')!==system):Boolean(target));
      if(wire&&link&&!target&&!confirm(`清除配線目的地會刪除 ${point.code} 到 ${wiringCode(link.to_equipment_id)} 的線路（含線材、長度等設定），確定嗎？`))return;
      if(!editing){
        if(points.some(p=>p.code.toLowerCase()===point.code.toLowerCase())){status.textContent='設備編號已存在。';return;}
        points.push(point);
      }else points[points.findIndex(p=>p.code===editing)]=point;
      if(renamed){
        // 修改編號：同編號是同一台設備，伺服器一次更新各施工規劃、子項目指派、工程圖定位與已同步的案場設備，再儲存其他欄位變更。
        const message=rosterRenameProblem(plans,previousCode,point.code);
        if(message){status.textContent=message;return;}
        if(!confirm(`將設備編號 ${previousCode} 改為 ${point.code}？\n此案各施工規劃、子項目指派、工程圖定位、施工日誌設備進度與已同步到案場承攬系統的設備會一併更新，並留下異動紀錄。\n（實體設備汰換請新增設備，不要以修改編號代替。）`))return;
      }
      const isNew=!editing&&!shared;
      editing=null;
      if(renamed){
        void run(async()=>{
          const r=(await apiRequest({operation:'rename_construction_equipment',payload:{project_id:projectId,from:previousCode,to:point.code,reason:renameReason||null,versions:versions()}})).result;
          selected.delete(previousCode);await load(current.id);
          const fresh=plan(),freshPoints=[...(fresh?.drawing_points||[])],at=freshPoints.findIndex(p=>p.code===point.code);
          if(fresh&&at>=0&&[...ROSTER_FIELDS,['name_source']].some(([k])=>(freshPoints[at][k]||'')!==(point[k]||''))){freshPoints[at]=point;await saveRoster(fresh,freshPoints);}
          const wired=wire?await applyWiring(point.code,target,system):'';
          return `已將設備編號 ${previousCode} 改為 ${point.code}（${r.plan_count} 筆施工規劃${r.item_count?`、${r.item_count} 個子項目指派`:''}${r.drawing_count?`、${r.drawing_count} 張工程圖`:''}${r.site_device_count?`、案場承攬系統 ${r.site_device_count} 台`:''}）。${wired}`;
        });
        return;
      }
      void run(async()=>{const r=await saveRoster(current,points,isNew?{new_codes:[point.code]}:{}),wired=wire?await applyWiring(point.code,target,system):'';return `已儲存 ${point.code}，同步更新 ${r.result.plan_count} 筆規劃。${wired}`;});
    }else if(form.dataset.form==='type'){
      const row=typeEditing&&numbering.types.find(x=>x.id===typeEditing),field=key=>form.elements.namedItem(key);
      const payload={...(row?{id:row.id,row_version:row.row_version}:{}),name:field('name').value.trim(),code_prefix:field('code_prefix').value.trim(),basis:field('basis').value.trim(),is_standard:field('is_standard').checked,is_active:field('is_active').checked};
      void run(async()=>{const r=(await apiRequest({operation:'save_construction_equipment_type',payload})).result;typeEditing=null;return `已儲存「${r.name}」的編號縮寫 ${r.code_prefix}${r.is_active?'':'（已停用）'}。`;});
    }else if(form.dataset.form==='batch'){
      readBatchDraft(form);
      const result=batchResult(),targets=batchTargets(),assignItem=batchDraft.assign;
      if(numbering.error||result.errors||!targets.length){updateBatchPreview();status.textContent=numbering.error||result.rows.find(r=>r.error)?.error||'請選擇要加入的施工規劃。';return;}
      const summary=result.rows.map((r,i)=>`${batchDraft.lines[i].type.trim()} ${rosterCodeSummary(r.codes)}（${r.codes.length} 台）`).join('\n');
      if(!confirm(`建立 ${result.points.length} 台設備，加入 ${targets.length} 筆施工規劃${assignItem?'，並指派至所選子項目':''}？\n${summary}`))return;
      void run(async()=>{
        const r=await apiRequest({operation:'batch_construction_roster',payload:{project_id:projectId,plans:targets,versions:versions(),points:result.points,new_codes:result.codes,assign_item_id:assignItem||null}});
        batchDraft={...batchDraft,lines:[batchLine()],model:'',name:''};
        return `已建立 ${r.result.point_count} 台設備（${result.rows.map(x=>rosterCodeSummary(x.codes)).join('、')}），加入 ${r.result.plan_count} 筆施工規劃。`;
      });
    }else if(form.dataset.form==='from-plans'){
      // 沿用批次建立設備的伺服器流程：只加入目前主項目，帶入同一台設備的識別碼與基本資料，可同時指派子項目。
      const points=rosterOtherPlanDevices(plans,current).filter(r=>fromPlans.picked.has(r.point.code.toLowerCase())).map(r=>r.point);
      if(!points.length){status.textContent='請先勾選要加入的設備。';return;}
      if((current.drawing_points||[]).length+points.length>1000){status.textContent='每筆施工主項目最多 1000 台設備，請減少勾選。';return;}
      const assignItem=form.elements.namedItem('assign')?.value||'',item=current.items?.find(i=>i.id===assignItem);
      if(!confirm(`將 ${points.length} 台設備加入「${current.content}」${item?`，並指派至「${item.title}」`:''}？\n名稱、類型、型號、建築物、樓層與備註沿用其他主項目的資料。`))return;
      void run(async()=>{
        const r=await apiRequest({operation:'batch_construction_roster',payload:{project_id:projectId,plans:[current.id],versions:versions(),points,assign_item_id:item?.id||null}});
        fromPlans.picked.clear();
        return `已從其他主項目加入 ${r.result.point_count} 台設備到「${current.content}」${item?`，並指派至「${item.title}」`:''}。`;
      });
    }
  };
  dialog.onclick=async event=>{
    const target=event.target.closest('button');if(!target||busy)return;
    if(target.hasAttribute('data-roster-close')){dialog.close();return;}
    const current=plan();if(!current)return;
    if(target.hasAttribute('data-roster-item-filter')){itemFilter=target.dataset.rosterItemFilter;render();return;}
    if(target.hasAttribute('data-roster-type-filter')){typeFilter=target.dataset.rosterTypeFilter;render();return;}
    if(target.hasAttribute('data-roster-sort-key')){const key=target.dataset.rosterSortKey,sort=listSort();rosterSort={key,direction:sort?.key===key&&sort.direction==='asc'?'desc':'asc'};updateListTable(key);return;}
    if(!current.can_manage)return;
    if(target.matches('[data-batch-add],[data-batch-remove]')){
      readBatchDraft(target.closest('form'));
      if(target.hasAttribute('data-batch-add')){batchDraft.lines.push(batchLine(batchDraft.lines.at(-1)));drawBatch(batchDraft.lines.length-1);}
      else{const at=Number(target.dataset.batchRemove);batchDraft.lines.splice(at,1);drawBatch(Math.max(0,at-1));}
      return;
    }
    if(target.hasAttribute('data-type-edit')||target.hasAttribute('data-type-reset')){
      typeEditing=target.dataset.typeEdit||null;const host=body.querySelector('[data-panel="types"]');host.outerHTML=typesPanel();
      body.querySelector('[data-form="type"] [name=name]')?.focus();body.querySelector('[data-panel="types"]').scrollIntoView({block:'nearest'});return;
    }
    if(target.hasAttribute('data-name-fill')){
      if(!selected.size){status.textContent='請先勾選設備，或使用「依區間選取」。';return;}
      const result=rosterFillTempNames(plans,current,selected);
      if(!result.changed){status.textContent=`選取的設備都已有名稱${result.kept?`（${result.kept} 台為自訂名稱）`:''}，沒有需要補上的設備。`;return;}
      if(!confirm(`將 ${result.changed} 台名稱空白或與編號相同的設備改用暫時名稱「建築物＋樓層-編號」？${result.kept?`\n${result.kept} 台已有自訂名稱，維持不變。`:''}`))return;
      void run(async()=>{const r=await saveRoster(current,result.points);selected.clear();return `已補上 ${result.changed} 台設備的暫時名稱${result.kept?`，${result.kept} 台自訂名稱不變`:''}，同步更新 ${r.result.plan_count} 筆規劃。`;});
      return;
    }
    if(target.matches('[data-from-all],[data-from-none]')){
      const add=target.hasAttribute('data-from-all');
      for(const box of body.querySelectorAll('[data-form="from-plans"] tr[data-from-row]:not([hidden]) [data-from-pick]')){
        add?fromPlans.picked.add(box.dataset.fromPick):fromPlans.picked.delete(box.dataset.fromPick);box.checked=add;box.closest('tr').classList.toggle('is-selected',add);
      }
      filterFromPlans();return;
    }
    if(target.hasAttribute('data-wiring-select')){
      // 缺建築物或沒有適合節點的設備：在目前主項目的列表選取（清除篩選），方便接著設定建築物／樓層。
      const groups=riserAutoWiringPlan(wiring.devices,wiring.links),ids=new Set(groups[target.dataset.wiringSelect].map(r=>r.device.id));
      const codes=(current.drawing_points||[]).filter(p=>ids.has(p.id)).map(p=>p.code);
      selected=new Set(codes);itemFilter='';typeFilter='';search.value='';render();
      body.querySelector('.roster-actions')?.scrollIntoView({block:'nearest'});
      status.textContent=codes.length?`已在列表選取 ${codes.length} 台${codes.length<ids.size?`（另有 ${ids.size-codes.length} 台不在「${current.content}」，請切換主項目）`:''}，可用「設定建築物／樓層」套用。`:`這些設備不在「${current.content}」，請切換主項目。`;
      return;
    }
    if(target.hasAttribute('data-wiring-create')){
      const chosen=[...wiringDraft].filter(([,d])=>d.on&&d.target);
      if(!chosen.length){status.textContent='請先勾選要建立的線路。';return;}
      const long=chosen.find(([,d])=>d.system.trim().length>80);if(long){status.textContent=`${wiringCode(long[0])} 的所屬系統最多 80 字。`;return;}
      const twice=riserReceiverTwice(chosen.map(([,d])=>d.target),wiring.devices);if(twice){status.textContent=`接收器 ${twice} 被選了兩次以上：一台接收器接一台螢幕或投影機，請改選其他接收器。`;return;}
      const targets=[...new Set(chosen.map(([,d])=>wiringCode(d.target)))];
      if(!confirm(`建立 ${chosen.length} 條線路（目的地：${targets.slice(0,8).join('、')}${targets.length>8?' 等':''}）？\n線材類型、規格、連接埠與長度標示待設定，可到昇位圖設定。`))return;
      void run(async()=>{
        const list=chosen.map(([id,d])=>riserNewLink(id,d.target,d.system,plans,wiring.devices));
        for(let i=0;i<list.length;i+=1000)await saveLinks({links:list.slice(i,i+1000)});
        for(const [id] of chosen)wiringDraft.delete(id);
        return `已建立 ${list.length} 條線路，可在「弱電工程昇位圖與線路」查看與設定線材。`;
      });
      return;
    }
    if(target.hasAttribute('data-roster-edit')){editing=target.dataset.rosterEdit;openPanels.add('single');render();body.querySelector('[data-panel="single"]').scrollIntoView({block:'nearest'});return;}
    if(target.hasAttribute('data-roster-reset')){editing=null;render();return;}
    if(target.hasAttribute('data-roster-delete')){
      const code=target.dataset.rosterDelete,rel=rosterRelations(current,code);
      // 設備不在其他主項目時，昇位圖上以它為起點或終點的線路會由伺服器一併刪除。
      const point=current.drawing_points.find(p=>p.code===code),elsewhere=Boolean(point?.id)&&plans.some(p=>p.id!==current.id&&(p.drawing_points||[]).some(x=>x.id===point.id));
      const lines=point?.id&&!elsewhere?wiring.links.filter(l=>l.from_equipment_id===point.id||l.to_equipment_id===point.id).length:0;
      // 已有施工紀錄時，伺服器一併刪除本主項目中此設備的設備進度紀錄與施工日誌中此設備的進度（日誌本身保留）；其他主項目的紀錄不受影響。
      if(!confirm(`從「${current.content}」清冊刪除 ${code}？${rel.records.length?`\n${code} 已有 ${rel.records.length} 筆設備施工紀錄，會一併刪除此設備在本主項目的施工紀錄（設備進度紀錄與施工日誌中此設備的進度，日誌本身保留），刪除後無法復原。`:''}${rel.items.length?`\n已指派子項目：${rel.items.join('、')}（會一併移除指派）`:''}${lines?`\n此設備不在其他主項目，昇位圖上的 ${lines} 條線路會一併刪除。`:''}\n若工程圖上已有此設備的定位，系統會要求先移除定位。`))return;
      selected.delete(code);
      void run(async()=>{
        const result=(await saveRoster(current,current.drawing_points.filter(p=>p.code!==code),{delete_records:[code]})).result||{};
        const removed=[result.deleted_record_count?`${result.deleted_record_count} 筆設備進度紀錄`:'',result.updated_log_count?`${result.updated_log_count} 篇施工日誌中的進度`:''].filter(Boolean);
        return `已刪除 ${code}${removed.length?`，並刪除 ${removed.join('、')}`:''}。`;
      });
      return;
    }
    if(target.hasAttribute('data-roster-select-visible')){for(const p of visiblePoints())selected.add(p.code);render();return;}
    if(target.hasAttribute('data-roster-select-clear')){selected.clear();render();return;}
    if(target.hasAttribute('data-roster-select-range')){
      try{const codes=equipmentCodeRange(current.drawing_points.map(p=>p.code),body.querySelector('[data-range-from]').value,body.querySelector('[data-range-to]').value);
        for(const code of codes)selected.add(code);render();status.textContent=`已依區間選取 ${codes.length} 台設備。`;}
      catch(error){status.textContent=error.message;}
      return;
    }
    if(target.matches('[data-assign-add],[data-assign-remove],[data-assign-all]')){
      const item=current.items.find(i=>i.id===body.querySelector('[data-assign-item]').value);if(!item)return;
      let codes;
      if(target.hasAttribute('data-assign-all')){
        if(!confirm(`「${item.title}」改為適用本規劃全部 ${current.drawing_points.length} 台設備？`))return;
        // 其他子項目已指派設備時，未指派（null）代表不套用任何設備，因此改為明確指派清冊全部編號。
        codes=current.items.some(i=>i.id!==item.id&&Array.isArray(i.equipment_codes))?current.drawing_points.map(p=>p.code):null;
      }else{
        if(!selected.size){status.textContent='請先勾選設備，或使用「依編號區間選取」。';return;}
        const base=target.hasAttribute('data-assign-remove')&&itemCoversAll(current,item)?current.drawing_points.map(p=>p.code):itemAssignmentBase(current,item);
        codes=target.hasAttribute('data-assign-add')?[...new Set([...base,...selected])]:base.filter(c=>!selected.has(c));
        const note=itemCoversAll(current,item)&&target.hasAttribute('data-assign-add')?'\n此子項目目前適用全部設備，指派後填寫日誌只會列出指派的設備（已有紀錄的設備會保留）。':'';
        if(!confirm(`${target.hasAttribute('data-assign-add')?'指派':'移出'} ${selected.size} 台設備${target.hasAttribute('data-assign-add')?'至':'自'}「${item.title}」？指派後共 ${codes.length} 台。${note}`))return;
      }
      void run(async()=>{
        const saved=(await assign(item,codes)).result;if(codes)selected.clear();itemFilter=item.id;
        const count=saved?.equipment_codes?.length??codes?.length;
        return codes?`「${item.title}」已指派 ${count} 台設備${count>codes.length?`（含 ${count-codes.length} 台已有施工紀錄的設備，自動保留）`:''}。`:`「${item.title}」已改為適用全部設備。`;
      });
      return;
    }
    if(target.hasAttribute('data-place-apply')){
      if(!selected.size){status.textContent='請先勾選設備，或使用「依編號區間選取」。';return;}
      let result;
      try{result=rosterApplyPlacement(current.drawing_points,selected,{building:body.querySelector('[data-place-building]').value,floor:body.querySelector('[data-place-floor]').value});}
      catch(error){status.textContent=error.message;return;}
      if(!result.changed){status.textContent='選取的設備已是這個建築物／樓層，沒有需要更新的設備。';return;}
      const label=[result.building&&`建築物「${result.building}」`,result.floor&&`樓層「${result.floor}」`].filter(Boolean).join('、');
      if(!confirm(`將 ${result.changed} 台設備設定為${label}？\n此案其他施工規劃的同一台設備會一併更新。`))return;
      void run(async()=>{const r=await saveRoster(current,result.points);selected.clear();return `已將 ${result.changed} 台設備設定為${label}，同步更新 ${r.result.plan_count} 筆規劃。`;});
      return;
    }
    if(target.hasAttribute('data-transfer-run')){
      const {target:toPlan,planId}=transferTargets(current),toItem=toPlan?.items?.find(i=>i.id===transferItem);
      if(!selected.size){status.textContent='請先勾選要轉移的設備。';return;}
      if(planId===current.id&&!toItem){status.textContent='同一主項目內轉移，請選擇目標子項目。';return;}
      const codes=[...selected];
      const recorded=planId!==current.id?codes.filter(c=>rosterRelations(current,c).records.length):[];
      if(recorded.length){status.textContent=`已有施工紀錄的設備不能轉移到其他主項目：${recorded.slice(0,10).join('、')}${recorded.length>10?' 等':''}`;return;}
      const leaving=planId===current.id?[...new Set(codes.flatMap(c=>rosterRelations(current,c).items))].filter(t=>t!==toItem.title):[];
      const message=planId===current.id
        ?`將 ${codes.length} 台設備轉到子項目「${toItem.title}」？${leaving.length?`\n會從這些子項目移出：${leaving.join('、')}`:''}`
        :`將 ${codes.length} 台設備從「${current.content}」轉到「${toPlan.content}」${toItem?`並指派「${toItem.title}」`:''}？\n設備會從「${current.content}」清冊與其子項目指派移出；設備資料（名稱、類型、建築物、樓層等）保留。`;
      if(!confirm(message))return;
      void run(async()=>{
        await apiRequest({operation:'transfer_construction_equipment',payload:{project_id:projectId,from_plan_id:current.id,to_plan_id:planId,to_item_id:toItem?.id||null,codes}});
        selected.clear();
        return planId===current.id?`已將 ${codes.length} 台設備轉到「${toItem.title}」。`:`已將 ${codes.length} 台設備轉到「${toPlan.content}」${toItem?`／「${toItem.title}」`:''}。`;
      });
      return;
    }
    if(target.hasAttribute('data-roster-template')){
      try{
        // 只匯出目前列表（設備類型、子項目、搜尋篩選後）；建築物與樓層空白時帶入同一台設備在其他主項目的值。
        const fill=(p,key)=>p[key]||rosterSiblingValue(plans,current,p.code,key);
        const rows=visiblePoints().map(p=>[p.code,p.name||'',p.name?ROSTER_NAME_SOURCES[p.name_source]||ROSTER_NAME_SOURCES.custom:'',p.type||'',p.model||'',fill(p,'building'),fill(p,'floor'),current.content,rosterRelations(current,p.code).items.join('、'),'',p.note||'']);
        await GucExcelExport.saveBytes(GucExcelExport.buildWorkbook(ROSTER_TEMPLATE_HEADERS.map(label=>({label})),rows.length?rows:[['','','','監視攝影機','','采菊樓','1F',current.content,'','','']],'設備清冊'),GucExcelExport.filenameFor((byId(state.projects,projectId)?.code||'施工規劃')+'_'+current.content+(typeFilter?'_'+typeFilter:'')+'_設備清冊'));
      }catch(error){status.textContent=error.message;}
      return;
    }
    if(target.hasAttribute('data-roster-import-cancel')){importRows=null;render();return;}
    if(target.hasAttribute('data-site-sync-load')){void loadSiteSync();return;}
    if(target.hasAttribute('data-site-sync-pick')&&siteSync.data&&!siteSync.loading){openSiteSyncPicker();return;}
    if(target.hasAttribute('data-site-sync-confirm')&&siteSync.data&&!siteSync.loading){
      const {customer}=siteSync.data,mapping=siteSync.mapping,chosen=siteSyncSelection(siteSync.data.rows,siteSync.excluded);
      if(!chosen.codes.length)return;
      if(!confirm(`同步到案場承攬系統（${customer?.name||''}）：已選 ${chosen.codes.length} 台，新增 ${chosen.insert} 台、補空白或更新 ${chosen.fill} 台？\n案場承攬系統內自行填寫或改過的內容不會被覆寫。`))return;
      void run(async()=>{
        const r=(await apiRequest({operation:'sync_construction_roster_site',payload:{project_id:projectId,dry_run:false,mapping,codes:chosen.codes}})).result;
        return `已同步到案場承攬系統：新增 ${r.summary.insert} 台、補空白或更新 ${r.summary.fill} 台${r.summary.skipped?`，略過 ${r.summary.skipped} 台`:''}。`;
      });
      return;
    }
    if(target.hasAttribute('data-roster-import-confirm')&&importRows&&!importRows.some(r=>r.errors.length)){
      const rows=importRows;
      void run(async()=>{
        const touched=[...new Set(rows.map(r=>r.plan.id))],messages=[];
        for(const planId of touched){
          const fresh=plans.find(p=>p.id===planId),points=[...fresh.drawing_points];
          for(const r of rows.filter(r=>r.plan.id===planId&&r.action!=='不變')){
            const at=points.findIndex(p=>p.code===r.point.code);
            if(at>=0)points[at]=r.point;else points.push(r.point);
          }
          if(points.length>1000)throw Error(`「${fresh.content}」超過 1000 台設備。`);
          if(rows.some(r=>r.plan.id===planId&&r.action!=='不變')){
            const created=rows.filter(r=>r.plan.id===planId&&r.generated).map(r=>r.point.code);
            await saveRoster(fresh,points,created.length?{new_codes:created}:{});messages.push(fresh.content);}
          await load(plan()?.id);
        }
        const byItem=new Map();
        for(const r of rows)for(const item of r.items){const key=r.plan.id+'\0'+item.id;byItem.set(key,[...(byItem.get(key)||[]),r.point.code]);}
        let assigned=0;
        for(const [key,codes] of byItem){
          const [planId,itemId]=key.split('\0'),fresh=plans.find(p=>p.id===planId),item=fresh?.items?.find(i=>i.id===itemId);
          if(!item)continue;
          await assign(item,[...new Set([...itemAssignmentBase(fresh,item),...codes])]);assigned++;await load(plan()?.id);
        }
        // 工程圖指定：重新讀取工程圖版本，加入檔案列出的設備。
        const byDrawing=new Map();
        for(const r of rows)for(const d of r.drawings||[])byDrawing.set(d.id,{plan:d.construction_plan_id,codes:[...(byDrawing.get(d.id)?.codes||[]),r.point.code]});
        let drawn=0;
        for(const [id,{plan:owner,codes}] of byDrawing){
          const latest=(await apiRequest({method:'GET',scope:'construction_drawings',planId:owner})).drawings?.find(d=>d.id===id);
          if(!latest)throw Error('工程圖已被刪除或變更，請重新匯入工程圖指定。');
          await apiRequest({operation:'assign_construction_drawing_equipment',payload:{asset_id:id,row_version:latest.row_version,codes:[...new Set([...(latest.drawing_codes||[]),...codes])]}});drawn++;
        }
        importRows=null;
        // 匯入後直接開啟「同步到案場承攬系統」預覽，確認後即可省去在案場承攬系統再建一次設備。
        openPanels.delete('import');openPanels.add('site-sync');
        return `匯入完成：更新 ${messages.length} 筆施工規劃清冊、${assigned} 個子項目指派${drawn?`、${drawn} 張工程圖指定設備`:''}。請在下方確認是否同步到案場承攬系統。`;
      });
    }
  };
  const endSession=()=>dialog.close();
  window.addEventListener('guc:session-changed',endSession);
  dialog.oncancel=event=>{if(busy)event.preventDefault();};
  dialog.onclose=()=>{window.removeEventListener('guc:session-changed',endSession);dialog.remove();
    // 若此案的施工規劃視窗仍開著，重新讀取以反映清冊變更。
    const modal=document.querySelector('#simpleModal.open');
    if(modal?.dataset.type==='constructionPlanListModal'&&modal.dataset.id===projectId&&state.currentUser)openConstructionPlans(projectId).catch(e=>showToast(e.message));
  };
  try{await load();}catch(error){status.textContent=error.message;}
}
