import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function load(...files){
  const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,uid:()=>'id',state:{},canModule:()=>true});
  for(const file of files)vm.runInContext(readFileSync(new URL(file,import.meta.url),'utf8'),c);
  return c;
}
test('acceptance 3: automatic numbering builds CAM01～CAM79 without duplicates',()=>{
  const c=load('../construction-v2.js'),codes=c.generateEquipmentCodes({prefix:'CAM',start:1,count:79,digits:2});
  assert.equal(codes.length,79);assert.equal(codes[0],'CAM01');assert.equal(codes.at(-1),'CAM79');assert.equal(new Set(codes).size,79);
  assert.equal(c.generateEquipmentCodes({prefix:'SP-',start:8,count:3,digits:3}).join(','),'SP-008,SP-009,SP-010');
  assert.throws(()=>c.generateEquipmentCodes({prefix:'',start:1,count:2,digits:2}),/前綴/);
  assert.throws(()=>c.generateEquipmentCodes({prefix:'C',start:1,count:1001,digits:2}),/1 至 1000/);
});
test('acceptance 4: CAM10～CAM20 range selection returns 11 devices, numerically, in any order',()=>{
  const c=load('../construction-v2.js'),roster=c.generateEquipmentCodes({prefix:'CAM',start:1,count:79,digits:2});
  assert.equal(c.equipmentCodeRange(roster,'CAM10','CAM20').length,11);
  assert.deepEqual([...c.equipmentCodeRange(roster,'cam20','CAM10')].slice(0,2),['CAM10','CAM11']);
  assert.deepEqual([...c.equipmentCodeRange(['A','B-1','C'],'B-1','C')],['B-1','C']);
  assert.throws(()=>c.equipmentCodeRange(['A'],'X','Y'),/找不到起訖/);
});
test('acceptance 1: equipment icons use the device type first, then the contract service, then a default',()=>{
  const c=load('../construction-v2.js'),t=key=>`/assets/equipment-icons/types/${key}.svg`;
  assert.equal(c.equipmentIconFor({type:'監視攝影機'}),t('camera'));
  assert.equal(c.equipmentIconFor({type:'廣播喇叭'}),t('speaker'));
  assert.equal(c.equipmentIconFor({type:'讀卡機'}),t('card-reader'));
  assert.equal(c.equipmentIconFor({},{code:'basketball_coin_machine',name:'門禁系統'}),t('card-reader'));
  assert.equal(c.equipmentIconFor({},{code:'custom_6286',name:'廣播系統'}),t('speaker'));
  assert.equal(c.equipmentIconFor({},{code:'emergency_call',name:'緊急求救系統'}),t('sos-button'));
  assert.equal(c.equipmentIconFor({type:'自訂設備'},null,'設備安裝'),t('default'));
  // 類型比服務優先：錄影主機在監控工程圖上仍顯示錄影主機圖示
  assert.equal(c.equipmentIconFor({type:'錄影主機'},{code:'surveillance',name:'監控系統'}),t('nvr'));
  // 承攬項目分類（同步與昇位圖用）不變
  assert.equal(c.equipmentIconKey('閃光喇叭'),'audio');assert.equal(c.equipmentIconKey('錄影主機'),'monitoring');assert.equal(c.equipmentIconKey('PoE 交換器'),'network');
  for(const key of ['monitoring','audio','phone','network','barrier','emergency','access'])assert.ok(readFileSync(new URL(`../assets/equipment-icons/${key}.png`,import.meta.url)).length>1000);
});
test('every suggested and in-use device type gets its own icon file',()=>{
  const c=load('../construction-v2.js');
  const expected={'監視攝影機':'camera','錄影主機':'nvr','廣播喇叭':'speaker','閃光喇叭':'strobe-speaker','擴大機':'amplifier','廣播控制主機':'broadcast-controller','門禁讀卡機':'card-reader','門禁控制器':'access-controller','緊急求救按鈕':'sos-button','緊急求救系統':'sos-system','對講設備':'intercom','電話':'phone','柵欄機':'barrier','無線基地台':'ap','網路交換器':'switch','PoE 交換器':'poe-switch','網路設備':'network-device','網路配線架':'patch-panel','光纖配線架':'fiber-panel','光纖收容箱':'fiber-box','MDF 主配線架':'mdf','IDF 中間配線架':'idf','網路機櫃':'rack','壁掛式機櫃':'wall-rack','弱電箱':'weak-box','接線箱':'junction-box','主機房':'server-room','電信室':'telecom-room','弱電機房':'lv-room'};
  for(const [type,key] of Object.entries(expected))assert.equal(c.equipmentTypeIconKey(type),key,type);
  for(const type of vm.runInContext('EQUIPMENT_TYPE_SUGGESTIONS',c))assert.ok(c.equipmentTypeIconKey(type),'no icon for suggested type '+type);
  assert.equal(new Set(Object.values(expected)).size,Object.keys(expected).length,'each type has a distinct icon');
  for(const key of [...Object.values(expected),'default']){const svg=readFileSync(new URL(`../assets/equipment-icons/types/${key}.svg`,import.meta.url),'utf8');assert.match(svg,/^<svg [^>]*viewBox="0 0 96 96"/);assert.doesNotMatch(svg,/<script|href="http/i);}
  assert.equal(c.equipmentDeviceIconUrl('光纖收容箱'),'/assets/equipment-icons/types/fiber-box.svg');assert.equal(c.equipmentDeviceIconUrl(''),'/assets/equipment-icons/types/default.svg');
});
test('acceptance 5/6: once any sub-item is assigned, unassigned sub-items cover no equipment',()=>{
  const c=load('../construction-v2.js'),plan={drawing_points:[{code:'CAM10'},{code:'CAM11'},{code:'CAM30'}],items:[{id:'office',equipment_codes:['CAM10','CAM11','GONE']},{id:'parking',equipment_codes:null}]};
  assert.deepEqual([...c.itemEquipmentCodes(plan,plan.items[0])],['CAM10','CAM11']);
  assert.deepEqual([...c.itemEquipmentCodes(plan,plan.items[1])],[]);
  assert.equal(c.itemAppliesTo(plan.items[0],'CAM30',plan),false);assert.equal(c.itemAppliesTo(plan.items[1],'CAM10',plan),false);
});
test('legacy plans without any assignment keep every sub-item on the whole roster',()=>{
  const c=load('../construction-v2.js'),plan={drawing_points:[{code:'A'},{code:'B'}],items:[{id:'x',equipment_codes:null},{id:'y'}]};
  assert.deepEqual([...c.itemEquipmentCodes(plan,plan.items[1])],['A','B']);assert.equal(c.itemAppliesTo(plan.items[0],'B',plan),true);
});
test('device note on the drawing grid lists only sub-items assigned to that device',()=>{
  const c=load('../construction-v2.js');
  const plan={drawing_points:[{code:'B1F'},{code:'1F'}],equipment_state:[],items:[{id:'net1',title:'1號梯網路配線',equipment_codes:['B1F','1F']},{id:'net2',title:'2號梯網路配線',equipment_codes:null},{id:'hub',title:'校史室集線器安裝',equipment_codes:null}]};
  assert.deepEqual(plan.items.filter(i=>c.itemAppliesTo(i,'B1F',plan)).map(i=>i.title),['1號梯網路配線']);
});
test('Gantt keeps labels to one compact line and drops the long explanation',()=>{
  const c=load('../construction-v2.js');
  const plan={id:'p',content:'行政大樓讀卡機施工',construction_date:'2026-11-12',drawing_points:[],equipment_state:[],items:[{id:'i',title:'網路配線',start_day:1,planned_days:4,log_dates:['2026-11-14']}]};
  const html=c.constructionScheduleGantt([plan],{key:'k'});
  assert.doesNotMatch(html,/form-sync-hint|預計完成日期＝/);
  assert.match(html,/<small>11\/12～11\/15・4天<\/small>/);
  assert.match(html,/class="v2-gantt-period"[^>]*>2026\/11</);
  assert.doesNotMatch(html,/<b>11\/1[0-9]<\/b>/);
  assert.match(html,/實際 2026-11-14～—/);
});
test('schedule status, overdue and progress use equipment cells when assigned',()=>{
  const c=load('../construction-v2.js');
  const plan={construction_date:'2020-01-01',drawing_points:[{code:'A'},{code:'B'}],equipment_state:[{code:'A',item:'i',status:'done'}],items:[]};
  const s=c.itemSchedule(plan,{id:'i',start_day:3,planned_days:2,log_dates:['2020-01-03'],equipment_codes:['A','B']});
  assert.equal(s.start,'2020-01-03');assert.equal(s.end,'2020-01-04');assert.equal(s.status,'overdue');assert.equal(s.progress,50);
  assert.equal(c.itemSchedule(plan,{id:'i',start_day:1,planned_days:1,is_completed:true,completed_at:'2020-01-01T10:00:00Z',log_dates:[]}).status,'done');
});
test('matrix marks cells outside a sub-item assignment and keeps their totals out',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js');
  const html=c.equipmentMatrix({items:[{id:'i',title:'總務處大樓配管施工',equipment_codes:['A']}],drawing_points:[{code:'A',location:''},{code:'B',location:''}],equipment_state:[{code:'A',item:'i',status:'done'}]});
  assert.match(html,/data-cell-status="unassigned"/);assert.match(html,/1／1/);
});
test('drawing point colour counts only sub-items assigned to that device (土庫國小)',()=>{
  const c=load('../construction-v2.js','../construction-drawings.js');
  const plans=[
    {id:'pipe',drawing_points:[{code:'CAM01'},{code:'CAM02'},{code:'CAM03'},{code:'CAM04'},{code:'SPK01'}],
      items:[{id:'cam',equipment_codes:['CAM01','CAM02','CAM03']},{id:'spk',equipment_codes:['SPK01']},{id:'later',equipment_codes:null}],
      equipment_state:[{code:'CAM01',item:'cam',status:'done'},{code:'CAM02',item:'cam',status:'working'},{code:'SPK01',item:'spk',status:'na'},{code:'CAM03',item:'spk',status:'done'}]},
    {id:'install',drawing_points:[{code:'CAM01'},{code:'CAM03'}],items:[{id:'mount',equipment_codes:['CAM01','CAM03']}],
      equipment_state:[{code:'CAM01',item:'mount',status:'done'}]},
    {id:'legacy',drawing_points:[{code:'OLD1'},{code:'OLD2'}],items:[{id:'x',equipment_codes:null},{id:'y'}],
      equipment_state:[{code:'OLD1',item:'x',status:'done'},{code:'OLD1',item:'y',status:'done'},{code:'OLD2',item:'x',status:'done'}]},
    {id:'empty',drawing_points:[{code:'BOX1'}],items:[],equipment_state:[]}];
  const progress=c.drawingProgressByCode(plans);
  assert.equal(progress.get('CAM01'),'done','done on every assigned sub-item in both main items, unassigned sub-items ignored');
  assert.equal(progress.get('CAM02'),'working');
  assert.equal(progress.get('CAM03'),'working','a recorded cell always counts, the other assigned sub-item is still open');
  assert.equal(progress.get('CAM04'),'pending','a device no sub-item is assigned to stays 未開始');
  assert.equal(progress.get('SPK01'),'na');
  assert.equal(progress.get('OLD1'),'done','legacy plans without assignment still need every sub-item');
  assert.equal(progress.get('OLD2'),'working');
  assert.equal(progress.get('BOX1'),'na','a main item without sub-items keeps 不適用');
});
test('drawing markers use the transparent icon set generated from the type icons',async()=>{
  const {plainEquipmentIcon,iconFiles,iconDir,plainDir}=await import('./build-plain-equipment-icons.mjs');
  for(const name of iconFiles()){
    const source=readFileSync(new URL(name,iconDir),'utf8'),plain=readFileSync(new URL(name,plainDir),'utf8');
    assert.equal(plain,plainEquipmentIcon(source),name+' is up to date (run node scripts/build-plain-equipment-icons.mjs)');
    assert.doesNotMatch(plain,/<rect x="3" y="3" width="90" height="90"|fill="url\(#tg\)"/,name+' has no plate');
    assert.match(plain,/^<svg [^>]*viewBox="0 0 96 96"/);assert.doesNotMatch(plain,/<script|href="http/i);
  }
  const c=load('../construction-v2.js','../construction-drawings.js');
  vm.runInContext(`constructionDrawingContext={plans:[{id:'p',content:'監視',drawing_points:[{code:'CAM1',type:'監視攝影機'}],items:[]}],contract_service_types:[],drawings:[]};`,c);
  assert.equal(c.drawingMarkerIcon('CAM1',null),'/assets/equipment-icons/types/plain/camera.svg');
  assert.equal(c.drawingIcon('CAM1',null),'/assets/equipment-icons/types/camera.svg','lists outside the drawing keep the plate');
  assert.match(readFileSync(new URL('../construction-drawings.js',import.meta.url),'utf8'),/icon\.src=drawingMarkerIcon\(code,view\.row\)/);
  // 點位圓圈內透明（不再有白底），只留狀態色外圈。
  const css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8'),marker=css.match(/\.drawing-viewport \.drawing-marker, \.drawing-stage \.drawing-marker\[data-point-state\] \{[^}]*\}/)[0];
  assert.match(marker,/background:transparent;/);assert.match(marker,/border:3px solid var\(--point-color,#126445\);/);
});
test('drawing window has a 設備進度紀錄 tab for every viewer; the upload tab still needs upload permission',()=>{
  const c=load('../construction-v2.js','../construction-progress-batch.js','../construction-drawings.js');
  Object.assign(c,{byId:(rows,id)=>(rows||[]).find(row=>row.id===id),MAX_WORKLOG_ATTACHMENT_FILES:20,MAX_ATTACHMENT_BYTES:1,formatBytes:()=>'1 B',safePathPart:v=>v});
  vm.runInContext(`state.projects=[{id:'proj',code:'P1',name:'土庫國小'}];state.customers=[];
    constructionDrawingContext={project_id:'proj',construction_plan_id:'p1',customer_id:'c',can_upload:false,contract_service_types:[],customer_contract_services:[],
      plans:[{id:'p1',content:'配管作業'},{id:'p2',content:'設備安裝'}],contexts:[{construction_plan_id:'p1',can_upload:false}],drawings:[]};`,c);
  const viewer=c.constructionDrawingFields(),tabs=html=>[...html.matchAll(/data-drawing-tab="([a-z]+)"/g)].map(m=>m[1]);
  assert.deepEqual(tabs(viewer),['view','history']);
  assert.match(viewer,/data-drawing-pane="history" role="tabpanel" hidden/);
  assert.match(viewer,/<option value="p1">配管作業<\/option><option value="p2">設備安裝<\/option>/);
  assert.match(viewer,/<option value="drawing">工程圖<\/option><option value="work_log">工作日誌後填報<\/option><option value="excel">Excel 匯入<\/option><option value="log">施工日誌<\/option>/);
  assert.doesNotMatch(viewer,/data-drawing-pane="upload"/);
  // 只能查看的人員說明屬於「工程圖與點位」分頁，切到設備進度紀錄時隱藏。
  assert.match(viewer,/<p class="span-2 form-sync-hint drawing-tab-panel" data-drawing-pane="view">目前為檢視權限，可查看與下載工程圖/);
  vm.runInContext(`constructionDrawingContext.can_upload=true;constructionDrawingContext.contexts[0].can_upload=true;`,c);
  assert.deepEqual(tabs(c.constructionDrawingFields()),['view','upload','history']);
  const source=readFileSync(new URL('../construction-drawings.js',import.meta.url),'utf8');
  // 切到分頁才讀取；在工程圖更新設備進度後重新讀取。
  assert.match(source,/if \(name === 'history'\) loadDrawingProgressHistory\(\)/);
  assert.match(source,/onSaved:async\(\)=>\{\n    markDrawingProgressHistoryStale\(\);/);
  assert.match(source,/scope:'construction_equipment_progress'/);
});
test('drawing note shows the date of the latest progress whether it came from a work log or a progress record',()=>{
  assert.match(readFileSync(new URL('../construction-drawings.js',import.meta.url),'utf8'),/const day=record\?\.log_date\|\|record\?\.record_date;/);
});
test('roster import follows the file main item, finds a header below a title row and keeps parenthesised names distinct',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const plans=[{id:'one',content:'設備安裝（一樓）',can_manage:true,drawing_points:[],items:[]},{id:'two',content:'設備安裝（二樓）',can_manage:true,drawing_points:[],items:[{id:'i2',title:'二樓攝影機安裝'}]}];
  const rows=[['土庫國小二樓設備清冊'],['設備編號','設備名稱','施工主項目（請填寫）','子項目'],['CAM2F-09','二樓攝影機','設備安裝 （二樓）','二樓攝影機安裝'],['CAM1F-01','一樓','',''],['X','x','設備安裝','']];
  const result=c.validateRosterImport(rows,{plans,current:plans[0]});
  assert.equal(result.headerRow,2);assert.equal(result.planColumn,true);
  assert.equal(result[0].plan.id,'two');assert.equal(result[0].items[0].id,'i2');assert.equal(result[0].line,3);
  assert.equal(result[1].plan.id,'one','blank main item falls back to the selected one');
  assert.match(result[2].errors.join(),/找不到施工主項目「設備安裝」/);
  const noPlan=c.validateRosterImport([['設備編號'],['A1']],{plans,current:plans[1]});assert.equal(noPlan.planColumn,false);assert.equal(noPlan[0].plan.id,'two');
});
test('roster import keeps blank cells and fills building/floor from the same device in another main item (土庫國小廣播喇叭)',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const plans=[{id:'pipe',content:'配管作業',can_manage:true,drawing_points:[{code:'SPK-C-01',floor:'1F',building:'行政大樓',type:'廣播喇叭'}],items:[]},
    {id:'install',content:'設備安裝',can_manage:true,drawing_points:[{code:'SPK-C-01',building:'行政大樓',type:'廣播喇叭',name:'喇叭'}],items:[]}];
  const r=c.validateRosterImport([['設備編號','設備名稱','所屬樓層','所屬建築物','對應施工主項目'],['SPK-C-01','','','','設備安裝'],['SPK-C-09','新喇叭','','','設備安裝']],{plans,current:plans[1]});
  assert.equal(r[0].point.floor,'1F','blank floor takes the value from 配管作業');assert.equal(r[0].point.building,'行政大樓');assert.equal(r[0].point.name,'喇叭','blank cell keeps the existing value');
  assert.equal(r[0].action,'更新');assert.equal(r[1].point.floor,undefined);assert.equal(r[1].point.name_source,'custom');assert.equal(r[0].point.name_source,undefined,'既有沒有標記的名稱不補標記');
  assert.equal(c.rosterSiblingValue(plans,plans[1],'SPK-C-01','floor'),'1F');
});
test('roster import links devices to drawings by title within the drawing owner roster',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const plans=[{id:'p',content:'配管作業',can_manage:true,drawing_points:[{code:'CAM10',location:''}],items:[]},{id:'q',content:'設備安裝',can_manage:true,drawing_points:[],items:[]}];
  const drawings=[{id:'d1',title:'1F 平面圖',original_name:'1f.png',construction_plan_id:'p'}];
  const r=c.validateRosterImport([['設備編號','對應施工主項目','對應工程圖'],['CAM10','配管作業','1F平面圖'],['CAM20','設備安裝','1F 平面圖'],['CAM30','配管作業','2F 平面圖']],{plans,current:plans[0],drawings});
  assert.equal(r[0].drawings[0].id,'d1');assert.match(r[1].errors.join(),/不在該清冊內/);assert.match(r[2].errors.join(),/找不到工程圖/);
});
test('drawing device lists: explicit codes plus markers, legacy drawings show the whole roster, services inferred from type',()=>{
  const c=load('../construction-v2.js','../construction-drawings.js');
  vm.runInContext(`constructionDrawingContext={plans:[{id:'p',content:'監視配管',drawing_points:[{code:'CAM10',type:'監視攝影機'},{code:'CAM11'},{code:'CAM60'},{code:'SPK1',type:'廣播喇叭'}],items:[]}],
    contract_service_types:[{id:'mon',code:'monitoring',name:'監視系統'},{id:'pa',code:'broadcast',name:'廣播系統'}],
    drawings:[{id:'f1',construction_plan_id:'p',original_name:'1F.png',contract_service_type_id:'mon',drawing_codes:['CAM10'],drawing_markers:{CAM11:{x:.5,y:.5}}},
      {id:'f2',construction_plan_id:'p',original_name:'2F.png',contract_service_type_id:'mon',drawing_codes:null,drawing_markers:{}}]};`,c);
  const [f1,f2]=vm.runInContext('constructionDrawingContext.drawings',c);
  assert.deepEqual([...c.drawingCodes(f1)],['CAM10','CAM11']);
  assert.deepEqual([...c.drawingCodes(f2)],['CAM10','CAM60'],'monitoring drawing hides speakers and CAM11, which is already positioned on 1F');
  vm.runInContext("constructionDrawingContext.drawings.push({id:'f3',construction_plan_id:'p',original_name:'2F廣播.png',contract_service_type_id:'pa',drawing_codes:null,drawing_markers:{CAM60:{x:.1,y:.1}}})",c);
  assert.deepEqual([...c.drawingCodes(vm.runInContext('constructionDrawingContext.drawings[2]',c))],['CAM60','SPK1'],'broadcast drawing hides cameras; its own positioned devices always stay');
  assert.deepEqual([...c.drawingCodes(f2)],['CAM10'],'CAM60 positioned on the broadcast drawing disappears from 2F monitoring');
  vm.runInContext("constructionDrawingContext.drawings[0].drawing_codes=['CAM10','CAM60']",c);
  assert.deepEqual([...c.drawingCodes(f1)],['CAM10','CAM11'],'explicitly listed devices positioned elsewhere are hidden too');
  assert.equal(c.drawingAssigned(f1,'CAM60'),false);
  vm.runInContext("constructionDrawingContext.drawings[0].drawing_codes=['CAM10'];constructionDrawingContext.drawings.pop()",c);
  assert.deepEqual([...c.unplacedCodes(vm.runInContext('constructionDrawingContext.plans',c))],['SPK1'],'devices shown on a drawing (including one without its own list) are placed');
  assert.deepEqual([...c.deviceServiceIds('CAM10')],['mon']);assert.deepEqual([...c.deviceServiceIds('SPK1')],['pa']);assert.deepEqual([...c.deviceServiceIds('CAM60')],['mon'],'service follows the drawing it shows on');
});
test('point overview groups exactly the devices each drawing shows (鳳山高中: 14 cameras on a drawing without its own list)',()=>{
  const c=load('../construction-v2.js','../construction-drawings.js');
  vm.runInContext(`constructionDrawingFilter.service='';constructionDrawingContext={plans:[
      {id:'pipe',content:'綜合大樓監視器配管拉線',drawing_points:Array.from({length:14},(_,i)=>({code:'CAM'+String(i+1).padStart(2,'0'),type:'監視攝影機'})),items:[]},
      {id:'peace',content:'和平樓&信義樓監視器安裝',drawing_points:Array.from({length:10},(_,i)=>({code:'CAM'+(i+15),type:'監視攝影機'})),items:[]}],
    contract_service_types:[{id:'mon',code:'monitoring',name:'監控系統'}],
    drawings:[{id:'img',construction_plan_id:'pipe',original_name:'IMG_3280.jpeg',contract_service_type_id:'mon',drawing_codes:null,drawing_markers:{}}]};`,c);
  const [row]=vm.runInContext('constructionDrawingContext.drawings',c),plans=vm.runInContext('constructionDrawingContext.plans',c);
  const shown=[...c.drawingCodes(row)];assert.equal(shown.length,14);
  for(const code of shown){assert.equal(c.drawingAssigned(row,code),true);assert.equal(c.drawingPlacements(code).length,1);}
  assert.deepEqual([...c.unplacedCodes(plans)],Array.from({length:10},(_,i)=>'CAM'+(i+15)),'only devices of plans without drawings wait for a drawing');
  // 同一輪計算中新增其他工程圖的定位，下一次查詢必須立即反映（不可沿用舊結果）。
  vm.runInContext(`globalThis.queueMicrotask=fn=>Promise.resolve().then(fn);constructionDrawingContext.drawings.push({id:'other',construction_plan_id:'pipe',original_name:'2F.png',contract_service_type_id:'mon',drawing_codes:null,drawing_markers:{CAM03:{x:.5,y:.5}}})`,c);
  assert.equal(c.drawingCodes(row).includes('CAM03'),false,'a device positioned on another drawing disappears immediately');
  assert.equal(c.drawingAssigned(row,'CAM03'),false);
});
test('roster import validates headers, duplicate codes, unknown plans and sub-items before writing',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const plans=[{id:'p',content:'配管作業',can_manage:true,drawing_points:[{code:'CAM10',location:'1F',name:'舊名'}],items:[{id:'o',title:'總務處大樓配管施工'}]}];
  const rows=[['設備編號','設備名稱','設備類型','對應施工主項目','對應施工子項目'],['CAM10','總務處走廊','監視攝影機','配管作業','總務處大樓配管施工'],['CAM80','新設備','','','']];
  const result=c.validateRosterImport(rows,{plans,current:plans[0]});
  assert.equal(result[0].action,'更新');assert.equal(result[0].point.location,'1F','舊資料的欄位在搬移前保留');assert.equal(result[0].items[0].id,'o');
  assert.equal(result[1].action,'新增');
  const partial=c.validateRosterImport([['設備編號','設備類型'],['CAM10','監視攝影機']],{plans,current:plans[0]});
  assert.equal(partial[0].point.name,'舊名');assert.equal(partial[0].point.type,'監視攝影機');
  const bad=c.validateRosterImport([...rows,['cam80','dup'],['X1','','','不存在的主項目',''],['X2','','','配管作業','不存在的子項目']],{plans,current:plans[0]});
  assert.match(bad[2].errors.join(),/重複/);assert.match(bad[3].errors.join(),/找不到施工主項目/);assert.match(bad[4].errors.join(),/找不到施工子項目/);
  assert.throws(()=>c.validateRosterImport([['名稱'],['x']],{plans,current:plans[0]}),/設備編號/);
});
test('roster site sync suggests the contracted service by equipment type, and leaves ambiguous or chosen types alone',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const services=[{id:'mon',code:'surveillance',name:'監控系統'},{id:'bc',code:'custom_6286',name:'廣播系統'},{id:'av',code:'audio_system',name:'音響/會議系統'},{id:'acs',code:'basketball_coin_machine',name:'門禁系統'}];
  const types=['網路攝影機','監視攝影機','廣播喇叭','擴音機','門禁讀卡機','電話','','對講設備'].map(type=>({type,count:1}));
  const result=c.siteSyncSuggestions(types,services,{});
  assert.equal(result['網路攝影機'],'mon');assert.equal(result['監視攝影機'],'mon');
  assert.equal(result['廣播喇叭'],'bc','shared keyword picks 廣播系統 over 音響/會議系統');
  assert.equal(result['擴音機'],undefined,'two audio services and no shared keyword: user decides');
  assert.equal(result['門禁讀卡機'],'acs');
  for(const type of ['電話','','對講設備'])assert.equal(Object.hasOwn(result,type),false,`no suggestion for ${type||'blank'}`);
  // 只在客戶有承攬的項目中挑選；使用者已選（含「不同步」null）的類型不再覆蓋。
  assert.equal(c.siteSyncSuggestions(types,services.filter(s=>s.id!=='mon'),{})['網路攝影機'],undefined);
  assert.equal(Object.hasOwn(c.siteSyncSuggestions(types,services,{'廣播喇叭':null,'網路攝影機':'bc'}),'廣播喇叭'),false);
  assert.equal(c.siteSyncSuggestions(types,services,{'網路攝影機':'bc'})['網路攝影機'],undefined);
});
test('roster delete removes a recorded device together with its records in this main item only, after an explicit warning',()=>{
  const ui=readFileSync(new URL('../construction-roster.js',import.meta.url),'utf8');
  const sql=readFileSync(new URL('../supabase/migrations/20261216120000_roster_delete_with_progress.sql',import.meta.url),'utf8');
  const handler=ui.slice(ui.indexOf("if(target.hasAttribute('data-roster-delete')){"),ui.indexOf("if(target.hasAttribute('data-roster-delete')){")+2200);
  assert.doesNotMatch(ui,/為保留施工歷程不能刪除/,'recorded devices are no longer blocked');
  assert.match(handler,/rel\.records\.length\?`[^`]*會一併刪除此設備在本主項目的施工紀錄[^`]*刪除後無法復原/,'the confirm names the record count and says it cannot be undone');
  assert.match(handler,/saveRoster\(current,current\.drawing_points\.filter\(p=>p\.code!==code\),\{delete_records:\[code\]\}\)/);
  assert.match(ui,/const saveRoster=\(current,points,extra=\{\}\)=>apiRequest\(\{operation:'save_construction_roster',payload:\{plan_id:current\.id,versions:versions\(\),points,\.\.\.extra\}\}\)/);
  // 伺服器：只刪除這次從本清冊移除的設備、只限本主項目；日誌保留，只移除該設備的進度格；稽核寫入刪除筆數。
  assert.match(sql,/只能連同施工紀錄刪除這次從清冊移除的設備/);
  assert.match(sql,/delete from public\.construction_equipment_progress r where r\.construction_plan_id=p_plan_id and r\.code=any\(removing\)/);
  assert.match(sql,/update public\.site_work_logs set equipment_progress=coalesce\(\(select jsonb_agg\(e order by ord\)[\s\S]*?where not \(e->>'code'=any\(removing\)\)\),'\[\]'::jsonb\)/);
  assert.match(sql,/where l\.construction_plan_id=p_plan_id/);
  assert.match(sql,/'deleted_progress',jsonb_build_object\('codes',to_jsonb\(removing\),'record_count',v_records/);
  // 紀錄仍不可修改或任意刪除；只有清冊刪除在同一交易內設定的主項目與設備可以刪除，用完即還原。
  assert.match(sql,/allowed->>'plan' and allowed->'codes' \? old\.code then return old/);
  assert.match(sql,/raise exception '設備進度紀錄不可刪除。'/);
  assert.match(sql,/set_config\('app\.equipment_progress_delete',coalesce\(previous_delete,''\),true\)/);
  assert.match(sql,/'沒有管理設備清冊的權限。'/,'still needs roster management permission');
});
test('roster code rename is blocked for duplicates (case-insensitive); recorded devices and case-only changes allowed',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const plans=[{id:'a',drawing_points:[{code:'CAM10'},{code:'SPK-C-01'}],equipment_state:[{code:'CAM10',item:'i'}]},{id:'b',drawing_points:[{code:'SPK-C-01'},{code:'SPK02'}]}];
  assert.match(c.rosterRenameProblem(plans,'SPK-C-01','spk02'),/已存在/);
  assert.equal(c.rosterRenameProblem(plans,'CAM10','CAM110'),'','recorded devices keep their history and can be renumbered');
  assert.equal(c.rosterRenameProblem(plans,'SPK-C-01','SPK-C-01A'),'');
  assert.equal(c.rosterRenameProblem(plans,'SPK-C-01','spk-c-01'),'');
});
test('shared equipment icons: wiring nodes (rack, fiber, box, AP) win over generic network; floors parsed and ranked',()=>{
  const c=load('../construction-v2.js');
  const key=t=>c.equipmentIconKey(t);
  assert.equal(key('網路機櫃'),'rack');assert.equal(key('MDF 主配線架'),'rack');assert.equal(key('主機房'),'rack');assert.equal(key('網路配線架'),'rack');
  assert.equal(key('光纖收容箱'),'fiber');assert.equal(key('光纖配線架'),'fiber');assert.equal(key('弱電箱'),'box');assert.equal(key('無線基地台'),'ap');
  assert.equal(key('PoE 交換器'),'network');assert.equal(key('網路攝影機'),'monitoring');assert.equal(key('錄影主機'),'monitoring');assert.equal(key('門禁控制器'),'access');
  assert.equal(c.equipmentIconUrl('rack'),'/assets/equipment-icons/rack.svg');assert.equal(c.equipmentIconUrl('monitoring'),'/assets/equipment-icons/monitoring.png');
  assert.equal(c.isWiringNodeType('PoE 交換器'),true);assert.equal(c.isWiringNodeType('網路攝影機'),false);
  assert.equal(c.equipmentFloor({floor:'2f'}),'2F');assert.equal(c.equipmentFloor({location:'2F 走廊'}),'2F');assert.equal(c.equipmentFloor({location:'B1 停車場'}),'B1F');assert.equal(c.equipmentFloor({location:'屋頂'}),'RF');assert.equal(c.equipmentFloor({location:'穿堂'}),'');
  assert.deepEqual(['1F','B1F','RF','3F','2F'].sort((a,b)=>c.floorRank(b)-c.floorRank(a)),['RF','3F','2F','1F','B1F']);
});
test('riser layout: floors top-down, CAM10～CAM20 grouped to their switch, backbone to core, unlinked devices flagged',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const pts=[{id:'core',code:'CORE-SW01',type:'網路交換器',floor:'1F',building:'行政大樓'},{id:'rack',code:'RACK-02',type:'網路機櫃',floor:'2F',building:'行政大樓'},{id:'sw',code:'SW-02',type:'PoE 交換器',floor:'2F',building:'行政大樓'},
    ...Array.from({length:11},(_,i)=>({id:'c'+(i+10),code:'CAM'+(i+10),type:'網路攝影機',location:'2F',building:'行政大樓'})),{id:'c30',code:'CAM30',type:'網路攝影機',location:'3F',building:'行政大樓'}];
  const devices=c.riserDevices([{content:'設備安裝',drawing_points:pts}]);
  const links=[...Array.from({length:11},(_,i)=>({id:'l'+i,from_equipment_id:'c'+(i+10),to_equipment_id:'sw',cable_type:'網路線',cable_spec:'CAT.6',status:'pending',quantity:1})),
    {id:'bb',from_equipment_id:'sw',to_equipment_id:'core',cable_type:'光纖',status:'completed',quantity:1}];
  const layout=c.riserLayout(devices,links);
  assert.deepEqual([...layout.bands.map(b=>b.floor)],['3F','2F','1F']);
  const group=[...layout.groups.values()];assert.equal(group.length,1);assert.equal(c.riserGroupLabel(group[0].devices.map(d=>d.code)),'CAM10～CAM20 × 11');
  assert.equal(layout.edges.filter(e=>e.kind==='trunk').length,1);assert.equal(c.riserLayout(devices,links,{colorMode:'cable'}).edges.find(e=>e.kind==='trunk').color,'#c76b12');
  // 正交走線：每段只有水平或垂直。
  for(const e of layout.edges)for(let i=1;i<e.points.length;i++)assert(e.points[i][0]===e.points[i-1][0]||e.points[i][1]===e.points[i-1][1],'orthogonal segment');
  assert.equal([...layout.unlinked.values()].flat().map(d=>d.code).join(),'CAM30');
  const rel=c.riserRelated(links,'c15');assert.deepEqual([...rel.up].sort(),['core','sw']);assert.equal(c.riserRelated(links,'sw').down.size,11);
  const checks=c.riserChecks(devices,links);
  assert.match(checks.find(x=>x.title.includes('配線目的地')).detail,/CAM30/);assert.equal(checks.find(x=>x.title.includes('規格待設定')).detail,'1 條線路');
  assert(checks.some(x=>x.level==='unknown'));
  const svg=c.riserSvg(layout,{title:'土庫國小'});assert.match(svg.replace(/<\/?tspan[^>]*>/g,''),/CAM10～CAM20 × 11/);assert.match(svg,/非正式施工圖或竣工圖/);
});
// 第五階段：拓樸、手動版面、規格檢核、圖面版本指紋、填報時原編號、批次建築物／樓層。
// vm 內建立的陣列與物件原型不同，比較前轉為純資料。
const plain=v=>JSON.parse(JSON.stringify(v));
// 昇位圖的尺寸（字級、行高、方框）集中在 RISER_GEOMETRY；測試依此計算預期位置。
const riserGeo=c=>vm.runInContext('RISER_GEOMETRY',c);
function riserFixture(c){
  const pts=[{id:'core',code:'CORE-SW01',type:'網路交換器',floor:'1F',building:'行政大樓'},{id:'rack',code:'RACK-02',type:'網路機櫃',floor:'2F',building:'行政大樓'},{id:'sw',code:'SW-02',type:'PoE 交換器',floor:'2F',building:'行政大樓'},
    ...Array.from({length:11},(_,i)=>({id:'c'+(i+10),code:'CAM'+(i+10),type:'網路攝影機',location:'2F',building:'行政大樓'})),{id:'c30',code:'CAM30',type:'網路攝影機',location:'3F',building:'行政大樓'}];
  const devices=c.riserDevices([{content:'設備安裝',drawing_points:pts}]);
  const links=[...Array.from({length:11},(_,i)=>({id:'l'+i,row_version:1,from_equipment_id:'c'+(i+10),to_equipment_id:'sw',to_port:'P'+(i+1),cable_type:'網路線',cable_spec:'CAT.6',status:'pending',quantity:1})),
    {id:'bb',row_version:1,from_equipment_id:'sw',from_port:'SFP1',to_equipment_id:'core',to_port:'G24',cable_type:'光纖',cable_spec:'SM',fiber_cores:12,status:'completed',quantity:1}];
  return {devices,links};
}
test('riser manual layout: moved boxes keep snapped offsets, lines are redrawn from the new position, zero moves are dropped',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c),G=riserGeo(c);
  const auto=c.riserLayout(devices,links),group=[...auto.groups.values()][0];
  const moved=c.riserLayout(devices,links,{overrides:{sw:{dx:c.riserSnap(37),dy:c.riserSnap(-3)},[group.key]:{dx:80,dy:160}}});
  assert.equal(c.riserSnap(37),40);assert.equal(moved.boxes.get('sw').x,auto.boxes.get('sw').x+40);assert.equal(moved.boxes.get(group.key).y,auto.boxes.get(group.key).y+160);
  const branch=moved.edges.find(e=>e.kind==='branch');assert.deepEqual(plain(branch.points[0]),[moved.boxes.get(group.key).x,moved.boxes.get(group.key).y+G.nodeH/2]);
  for(const e of moved.edges)for(let i=1;i<e.points.length;i++)assert(e.points[i][0]===e.points[i-1][0]||e.points[i][1]===e.points[i-1][1],'orthogonal segment');
  assert(moved.height>=moved.boxes.get(group.key).y+moved.boxes.get(group.key).h+G.foot,'canvas grows to include moved boxes');
  assert.deepEqual(JSON.parse(JSON.stringify(c.riserCleanOverrides({a:{dx:0,dy:0},b:{dx:8,dy:0},['x'.repeat(601)]:{dx:8,dy:8}}))),{b:{dx:8,dy:0}});
  // 拓樸的手動位移以 topo: 為前綴，不影響昇位圖。
  assert.equal(c.riserLayout(devices,links,{overrides:{'topo:sw':{dx:400,dy:0}}}).boxes.get('sw').x,auto.boxes.get('sw').x);
});
test('dragging a box on the diagram: it lands where it is shown (also when pushed by an expanded group), snaps, stays on the sheet and keeps its size',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c),G=riserGeo(c);
  const auto=c.riserLayout(devices,links),sw=auto.boxes.get('sw');
  // 放開後的位置＝畫面位置＋對齊格線的移動量；沒有移動（不足半格）不產生修改。
  const move=c.riserMoveOverride(sw,undefined,37,-3);assert.deepEqual(plain(move),{dx:40,dy:0});assert.equal(c.riserMoveOverride(sw,undefined,3,-3),null);
  assert.equal(c.riserLayout(devices,links,{overrides:{sw:move}}).boxes.get('sw').x,sw.x+40);
  // 已調整過位置與大小的方框：在原本的位移上累加，大小不變；拖回原位時位移為 0（儲存時移除）。
  const sized=c.riserLayout(devices,links,{overrides:{sw:{dx:40,dy:16,w:300}}}).boxes.get('sw');
  assert.deepEqual(plain(c.riserMoveOverride(sized,{dx:40,dy:16,w:300},8,8)),{dx:48,dy:24,w:300});
  assert.deepEqual(plain(c.riserCleanOverrides({sw:c.riserMoveOverride(c.riserLayout(devices,links,{overrides:{sw:move}}).boxes.get('sw'),move,-40,0)})),{});
  // 不超出圖面左緣與標題列：拖過頭後往回拖立即跟著移動。
  const edge=c.riserMoveOverride(sw,undefined,-9000,-9000),at=c.riserLayout(devices,links,{overrides:{sw:edge}}).boxes.get('sw');assert.deepEqual([at.x,at.y],[0,G.topLimit]);
  assert.equal(c.riserLayout(devices,links,{overrides:{sw:c.riserMoveOverride(at,edge,16,0)}}).boxes.get('sw').x,16);
  // 被展開的群組往下推的方框：從看到的位置開始移動，不是從儲存的位置（否則拖曳後看起來沒有移動）。
  const key=[...auto.groups.values()][0].key,g=auto.boxes.get(key),expanded=new Set([key]),under={dx:g.x-sw.x,dy:g.y+g.h+G.room-sw.y};
  const open=c.riserLayout(devices,links,{overrides:{sw:under},expanded}).boxes,pushed=open.get('sw');
  assert.equal(pushed.y,open.get(key).y+open.get(key).h+G.room,'pushed below the expanded group');
  const dropped=c.riserLayout(devices,links,{overrides:{sw:c.riserMoveOverride(pushed,under,0,40)},expanded}).boxes.get('sw');assert.equal(dropped.y,pushed.y+40);
  // 系統拓樸相同（鍵值以 topo: 為前綴）。
  const topo=c.riserTopology(devices,links).boxes.get('sw');assert.equal(c.riserTopology(devices,links,{overrides:{'topo:sw':c.riserMoveOverride(topo,undefined,24,0)}}).boxes.get('sw').x,topo.x+24);
});
test('diagram drag works without entering layout editing: managers only, touch needs a long press, saved automatically with version check and undo',()=>{
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8'),css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
  assert.match(ui,/const box=canManage&&!busy&&!pointers\.size&&event\.target\.closest\('\[data-riser-box\]'\);/);
  assert.match(ui,/if\(box&&event\.pointerType!=='touch'\)\{grab\(box,event\);return;\}/);assert.match(ui,/if\(box\)holdTimer=setTimeout\(/);
  assert.match(ui,/else if\(d\.direct\)moveBox\(d\.id,d\.key,d\.value\);/);
  assert.match(ui,/overrides:riserPackOverrides\(layoutState\.overrides,devices\),row_version:layoutState\.row_version\}\}\)\)\.result;layoutState\.row_version=saved\.row_version;/);
  assert.match(ui,/data-riser-undo>復原移動</);assert.match(ui,/if\(layoutSaving\)await layoutSaving;await task\(\);/);
  assert.match(css,/\.riser-canvas:is\(\.editing, \.can-move\) \[data-riser-box\] \{ cursor:move; \}/);
});
test('expanded device list pushes boxes below it down instead of covering them (manual layout too); collapsed layout unchanged',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),G=riserGeo(c);
  const cam=(n,id)=>({id,code:'CAM'+n,type:'網路攝影機',location:'2F',building:'行政大樓'});
  const pts=[{id:'sw',code:'SW-02',type:'PoE 交換器',floor:'2F',building:'行政大樓'},cam(10,'b1'),cam(11,'b2'),...[20,21,22,23,24].map(n=>cam(n,'a'+n)),cam(40,'c1'),cam(41,'c2')];
  const devices=c.riserDevices([{content:'設備安裝',drawing_points:pts}]);
  const link=(from,cable)=>({id:'l-'+from,from_equipment_id:from,to_equipment_id:'sw',cable_type:cable,cable_spec:'CAT6',status:'pending',quantity:1});
  const links=[link('b1','網路線'),link('b2','網路線'),...[20,21,22,23,24].map(n=>link('a'+n,'光纖')),link('c1','同軸線'),link('c2','同軸線')];
  const keyOf=(layout,code)=>[...layout.groups.values()].find(g=>g.devices.some(d=>d.code===code)).key;
  const auto=c.riserLayout(devices,links),A=keyOf(auto,'CAM20'),B=keyOf(auto,'CAM10'),C=keyOf(auto,'CAM40'),y0=auto.boxes.get(B).y,step=auto.boxes.get(A).y-y0;
  assert(step>=auto.boxes.get(B).h+G.room);assert.deepEqual([auto.boxes.get(B).y,auto.boxes.get(A).y,auto.boxes.get(C).y],[y0,y0+step,y0+step*2],'auto order B, A, C');
  // 手動版面：A 移到最上面、B 緊接在下方、C 再下一格（與正式站的情況相同：展開 A 後原本會蓋住 B）。
  const overrides={[A]:{dx:0,dy:-step},[B]:{dx:0,dy:step},[C]:{dx:0,dy:0}};
  const collapsed=c.riserLayout(devices,links,{overrides});
  assert.deepEqual([collapsed.boxes.get(A).y,collapsed.boxes.get(B).y,collapsed.boxes.get(C).y],[y0,y0+step,y0+step*2],'collapsed manual layout is not changed');
  const open=c.riserLayout(devices,links,{overrides,expanded:new Set([A])}),a=open.boxes.get(A),b=open.boxes.get(B),cc=open.boxes.get(C);
  // 設備清單接在說明文字下方，每列一行；最後一列的基線在方框內，並留有下緣空白。
  const last=a.lines.filter(l=>l.role==='sub').at(-1).y+G.text.rows+5*G.text.row;
  assert.equal(a.h,last+G.text.openEnd);assert.equal(a.y,y0,'expanded group stays where it was placed');
  const svgOpen=c.riserSvg(open,{title:'t'}),lastRowY=Math.max(...[...svgOpen.matchAll(/<text data-riser-device="a\d+" x="[\d.]+" y="([\d.]+)"/g)].map(m=>+m[1]));
  assert.equal(lastRowY,a.y+last);assert(lastRowY+8<=a.y+a.h);
  assert.equal(b.y,a.y+a.h+G.room,'box below is pushed clear of the expanded list');
  assert(cc.y>=b.y+b.h+G.room,'pushed box pushes the next one down too');
  assert.deepEqual(plain(open.edges.find(e=>e.from===B).points[0]),[b.x,b.y+G.nodeH/2],'line follows the pushed box');
  assert(open.height>=cc.y+cc.h+G.foot,'canvas grows');
  // 不相鄰（水平不重疊）的方框不受影響；完全重疊的方框也會分開。
  const boxes=new Map([['g',{id:'g',x:0,y:100,w:230,h:140,open:true}],['n',{id:'n',x:300,y:120,w:180,h:50}],['p',{id:'p',x:0,y:150,w:230,h:50}],['q',{id:'q',x:0,y:150,w:230,h:50}]]);
  c.riserMakeRoom(boxes);
  assert.equal(boxes.get('n').y,120);assert.equal(boxes.get('p').y,240+G.room);assert.equal(boxes.get('q').y,290+G.room*2);
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8');
  assert.match(ui,/riserApplyOverrides\(boxes,overrides,'',m\);[^\n]*\n\s*riserMakeRoom\(boxes,m\);/);assert.match(ui,/riserApplyOverrides\(boxes,overrides,'topo:',m\);riserMakeRoom\(boxes,m\);/);
});
test('riser boxes wrap long text instead of cutting it, fit their width to the text, keep their positions, and grow taller without overlapping',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),G=riserGeo(c),T=G.text,F=vm.runInContext('RISER_FONT',c);
  const name='8路POE集線器(原警衛室集線器移至一樓機房)';
  const pts=[{id:'sw',code:'SW04',name,type:'PoE 交換器',floor:'1F',building:'A'},{id:'sw5',code:'SW05',type:'PoE 交換器',floor:'1F',building:'A'},
    ...[9,10,11,12].map(n=>({id:'c'+n,code:'CAM'+n,name:n===9?'CAM09 2F 走廊東側樓梯口往川堂方向（含紅外線補光）':'',type:'監視攝影機',floor:n%2?'1F':'2F',building:'A'}))];
  const devices=c.riserDevices([{content:'設備安裝',drawing_points:pts}]);
  const links=[...[9,10,11,12].map(n=>({id:'l'+n,from_equipment_id:'c'+n,to_equipment_id:'sw',cable_type:'網路線',cable_spec:'CAT6',status:'pending',quantity:1})),
    {id:'up',from_equipment_id:'sw5',to_equipment_id:'sw',cable_type:'光纖',status:'pending',quantity:1}];
  const layout=c.riserLayout(devices,links),sw=layout.boxes.get('sw'),sw5=layout.boxes.get('sw5');
  // 名稱不再截斷：分成多行，每行都在方框內，合起來就是完整名稱；方框加高，寬度不超過 nodeW。
  const sub=sw.lines.filter(l=>l.role==='sub');
  assert(sub.length>=2,'long name wraps');assert.equal(sub.map(l=>l.text).join(''),name);
  for(const l of sub)assert(T.x+c.riserTextWidth(l.text,F)<=sw.w,`"${l.text}" fits the box`);
  assert(sw.w<=G.nodeW&&sw.h>G.nodeH&&sw.h>=Math.max(...sub.map(l=>l.y))+T.end,'box grows taller, not wider');
  const svg=c.riserSvg(layout,{title:'楠梓國小'});
  assert.match(svg,new RegExp(`<text x="${sw.x+T.x}" y="${sw.y+T.title+T.sub}" fill="#66715b">${sub[0].text.replace(/[()]/g,'\\$&')}<tspan x="${sw.x+T.x}" y="${sw.y+T.title+T.sub+T.subStep}">`));
  assert.match(svg,new RegExp(`<rect x="${sw.x+2}" y="${sw.y+3}" width="5" height="${sw.h-6}" rx="2"`),'color strip spans the taller box');
  // 加高的節點下方的節點不被蓋住；節點與群組各自對齊同一個左緣。
  assert(sw5.y>=sw.y+sw.h+G.room,'node below clears the taller node');
  assert.equal(sw.x,90);for(const g of layout.groups.values())assert.equal(layout.boxes.get(g.key).x,60+G.groupX);
  // 終端設備群組：寬度縮到剛好容納「監視攝影機｜展開」，不固定為 groupW。
  const one=[...layout.groups.values()].find(g=>g.devices[0].code==='CAM10'),box=layout.boxes.get(one.key);
  assert(box.w<G.groupW&&box.w>=T.x+c.riserTextWidth('監視攝影機｜展開',F)+T.right,`group width ${box.w} fits its text`);assert.equal(box.h,Math.max(G.nodeH,box.lines.at(-1).y+T.end));
  // 一般長度的文字維持一行，方框為最小高度。
  assert.equal(sw5.h,G.nodeH);assert.deepEqual(plain(sw5.lines.map(l=>[l.role,l.y])),[['title',T.title],['sub',T.title+T.sub]]);
  // 展開的群組：設備名稱換行，各行在方框內，下一台設備接在換行後；方框隨之加高。
  const g9=[...layout.groups.values()].find(g=>g.devices.some(d=>d.code==='CAM9')),open=c.riserLayout(devices,links,{expanded:new Set([g9.key])}).boxes.get(g9.key);
  const rows=open.lines.filter(l=>l.role==='row');assert(rows.length>=3&&rows.filter(l=>l.first).length===2,'CAM9 name wraps, CAM11 on its own row');
  for(const l of rows)assert(l.x+c.riserTextWidth(l.text,F)<=open.w,`row "${l.text}" fits`);
  assert.equal(rows[0].y,open.lines.filter(l=>l.role==='sub').at(-1).y+T.rows+T.row);const second=rows.find((l,i)=>i&&l.first);assert.equal(second.y,rows[rows.indexOf(second)-1].y+T.row);
  assert.equal(open.h,Math.max(...rows.map(l=>l.y))+T.openEnd);
  // 換行：中文逐字斷行；英數型號在空白或標點後斷行，不切開單字；超過 6 行以「…」結尾。
  assert.deepEqual(plain(c.riserWrapText('Cisco Catalyst 9200L-24P-4G',11,70)),['Cisco','Catalyst','9200L-24P-','4G']);
  assert.deepEqual(plain(c.riserWrapText('',11,100)),['']);
  const long=c.riserWrapText('監'.repeat(200),11,110);assert.equal(long.length,6);assert(long[5].endsWith('…'));for(const l of long)assert(c.riserTextWidth(l,11)<=110);
  // 系統拓樸：方框在格位內置中，寬度依文字；加高的節點所在層也加高。
  const t=c.riserTopology(devices,links),tsw=t.boxes.get('sw');assert(tsw.h>G.nodeH&&tsw.w<=G.nodeW);
  // 格位中心為 left＋格位×slot＋slot／2（上游節點可在兩個下游之間，格位以 0.5 為單位）；x 取整數，誤差不超過 0.5。
  for(const b of t.boxes.values())if(b.kind!=='unlinked'){const at=b.x+b.w/2-G.left-G.slot/2;assert(Math.abs(at-Math.round(at/(G.slot/2))*(G.slot/2))<=0.5,`${b.id} centered in its slot`);}
  // 手動版面：加高的節點會推開原本緊貼在下方的方框。
  const manual=c.riserLayout(devices,links,{overrides:{sw5:{dx:0,dy:sw.y+64-sw5.y}}});assert(manual.boxes.get('sw5').y>=manual.boxes.get('sw').y+manual.boxes.get('sw').h+G.room);
});
test('riser layout: users resize boxes (text rewraps, never overflows) and change how lines connect (box side and bend segments)',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),G=riserGeo(c),F=vm.runInContext('RISER_FONT',c);
  const name='8路POE集線器(原警衛室集線器)';
  const pts=[{id:'sw',code:'SW04',name,type:'PoE 交換器',floor:'1F',building:'A'},{id:'sw5',code:'SW05',type:'PoE 交換器',floor:'2F',building:'A'},
    {id:'core',code:'SW03',name:'24路POE集線器',type:'PoE 交換器',floor:'1F',building:'B'},
    ...[9,10].map(n=>({id:'c'+n,code:'CAM'+n,type:'監視攝影機',floor:(n-8)+'F',building:'A'}))];
  const devices=c.riserDevices([{content:'設備安裝',drawing_points:pts}]);
  const links=[...[9,10].map(n=>({id:'l'+n,from_equipment_id:'c'+n,to_equipment_id:'sw',cable_type:'網路線',cable_spec:'CAT6',status:'pending',quantity:1})),
    {id:'up',from_equipment_id:'sw',to_equipment_id:'core',cable_type:'網路線',cable_spec:'CAT6',status:'done',quantity:1},{id:'up5',from_equipment_id:'sw5',to_equipment_id:'sw',cable_type:'網路線',cable_spec:'CAT6',status:'done',quantity:1}];
  const auto=c.riserLayout(devices,links),sw=auto.boxes.get('sw');
  const orthogonal=e=>{for(let i=1;i<e.points.length;i++)assert(e.points[i][0]===e.points[i-1][0]||e.points[i][1]===e.points[i-1][1],`${e.id} orthogonal`);};
  // 1. 拉大小：寬度固定為使用者設定並依此換行，高度取設定與文字所需的較大者；位置不變，下方方框被推開。
  const wide=c.riserLayout(devices,links,{overrides:{sw:{dx:0,dy:0,w:480,h:160}}}).boxes.get('sw');
  assert.equal(wide.w,480);assert.equal(wide.h,160);assert.equal(wide.x,sw.x);assert.equal(wide.y,sw.y);
  assert.deepEqual(plain(wide.lines.filter(l=>l.role==='sub').map(l=>l.text)),[name],'wider box shows the name on one line');
  const narrow=c.riserLayout(devices,links,{overrides:{sw:{dx:0,dy:0,w:120,h:40}}}).boxes.get('sw'),sub=narrow.lines.filter(l=>l.role==='sub');
  assert.equal(narrow.w,G.minW,'not narrower than the text needs');assert(sub.length>2&&narrow.h>=Math.max(...sub.map(l=>l.y))+G.text.end,'narrow box grows to fit the wrapped text, ignoring a too-small height');
  for(const l of narrow.lines)assert(l.x+c.riserTextWidth(l.text,F,l.role==='title')<=narrow.w,`"${l.text}" fits the narrow box`);
  assert.equal(c.riserLayout(devices,links,{overrides:{sw:{dx:0,dy:0,w:5000}}}).boxes.get('sw').w,1200,'width capped');
  const moved=c.riserLayout(devices,links,{overrides:{sw:{dx:16,dy:0,w:320,h:200}}}).boxes;assert.equal(moved.get('sw').x,sw.x+16);
  for(const b of moved.values())if(b.id!=='sw'&&b.x<moved.get('sw').x+320&&b.x+b.w>moved.get('sw').x&&b.y>moved.get('sw').y)assert(b.y>=moved.get('sw').y+200+G.room,`${b.id} pushed below the enlarged box`);
  // 2. 自動走線不變；每條線路有轉折段數與可拖曳的轉折段（跨建築物的線路經上方通道，有 3 段）。
  const cross=auto.edges.find(e=>e.id==='l:up'),branch=auto.edges.find(e=>e.kind==='branch');
  assert.equal(cross.points.length,6);assert.equal(cross.segs,3);assert.deepEqual(plain(cross.handles.map(h=>h.axis)),['x','y','x']);
  for(const h of cross.handles)assert(cross.points.some((p,i)=>i&&p[0]===h.b[0]&&p[1]===h.b[1]),'handle sits on the drawn line');
  assert.equal(branch.segs,1);assert(!auto.edges.some(e=>e.manual));
  // 3. 拖曳轉折段：只移動該段（上方通道往上 40），兩端接點不變；段數不符的舊位移不套用。
  const shifted=c.riserLayout(devices,links,{overrides:{'edge:l:up':{dx:0,dy:0,s:[0,-40,0]}}}).edges.find(e=>e.id==='l:up');
  assert(shifted.manual);assert.deepEqual(plain(shifted.points[0]),plain(cross.points[0]));assert.deepEqual(plain(shifted.points.at(-1)),plain(cross.points.at(-1)));
  assert.equal(shifted.points[2][1],cross.points[2][1]-40);assert.equal(shifted.points[3][1],cross.points[3][1]-40);assert.equal(shifted.points[1][0],cross.points[1][0]);orthogonal(shifted);
  assert.deepEqual(plain(c.riserLayout(devices,links,{overrides:{'edge:l:up':{dx:0,dy:0,s:[8,8]}}}).edges.find(e=>e.id==='l:up').points),plain(cross.points),'stale shifts ignored');
  // 4. 指定接點邊：起點接在 SW04 上邊、終點接在 SW03 上邊，接點在該邊上，走線為正交折線。
  const sided=c.riserLayout(devices,links,{overrides:{'edge:l:up':{dx:0,dy:0,from:'top',to:'top'}}}),e=sided.edges.find(x=>x.id==='l:up'),a=sided.boxes.get('sw'),b=sided.boxes.get('core');
  assert.equal(e.points[0][1],a.y);assert(e.points[0][0]>a.x&&e.points[0][0]<a.x+a.w);assert.equal(e.points.at(-1)[1],b.y);assert(e.points.at(-1)[0]>b.x&&e.points.at(-1)[0]<b.x+b.w);
  assert(e.points[1][1]<a.y&&e.points.at(-2)[1]<b.y,'leaves and enters from above');orthogonal(e);assert.deepEqual(plain(e.sides),['top','top']);
  // 終端群組接到節點下邊：其他線路的接點不受影響。
  const down=c.riserLayout(devices,links,{overrides:{['edge:'+branch.id]:{dx:0,dy:0,to:'bottom'}}}),db=down.edges.find(x=>x.id===branch.id),target=down.boxes.get('sw');
  assert.equal(db.points.at(-1)[1],target.y+target.h);orthogonal(db);
  assert.deepEqual(plain(down.edges.find(x=>x.id==='l:up').points),plain(cross.points));
  // 5. riserRoute：各種接點邊組合都由指定的邊出發與進入、全為正交線段。
  const SIDES=vm.runInContext('RISER_SIDES',c),DIR=vm.runInContext('RISER_DIR',c);
  for(const s of SIDES)for(const t of SIDES){
    const S=[100,100],E=[400,300],p=c.riserRoute(S,s,E,t),[ax,ay]=DIR[s],[bx,by]=DIR[t];
    assert.deepEqual(plain(p[0]),S);assert.deepEqual(plain(p.at(-1)),E);orthogonal({id:s+'-'+t,points:p});
    assert((p[1][0]-S[0])*ax+(p[1][1]-S[1])*ay>0,`${s}→${t} leaves outward`);assert((p.at(-2)[0]-E[0])*bx+(p.at(-2)[1]-E[1])*by>0,`${s}→${t} enters from outside`);
  }
  // 6. 系統拓樸同樣可調整（topo: 前綴），連接埠標示跟著接點。
  const topo=c.riserTopology(devices,links),tup=topo.edges.find(x=>x.id==='l:up');
  const tside=c.riserTopology(devices,links,{overrides:{'topo:edge:l:up':{dx:0,dy:0,from:'right'}}}).edges.find(x=>x.id==='l:up'),tsw=topo.boxes.get('sw');
  assert.equal(tside.points[0][0],tsw.x+tsw.w);assert.notDeepEqual(plain(tside.points),plain(tup.points));orthogonal(tside);
  assert.equal(c.riserTopology(devices,links,{overrides:{'topo:sw':{dx:0,dy:0,w:300}}}).boxes.get('sw').w,300);
  // 7. 儲存前整理：保留大小、接點邊與轉折段位移；沒有調整的鍵移除；數值限制在資料庫允許的範圍。
  assert.deepEqual(plain(c.riserCleanOverrides({sw:{dx:8,dy:0,w:320.4,h:96},'edge:l:up':{dx:0,dy:0,from:'top',to:'bad',s:[0,-40,0]},none:{dx:0,dy:0,s:[0,0]},tiny:{dx:0,dy:0,w:10},far:{dx:99999,dy:0}})),
    {sw:{dx:8,dy:0,w:320,h:96},'edge:l:up':{dx:0,dy:0,from:'top',s:[0,-40,0]},far:{dx:50000,dy:0}});
  assert.deepEqual(plain(c.riserCleanOverrides({x:{dx:0,dy:0,s:Array(21).fill(8)}})),{},'too many segments dropped');
  // 8. 圖面：調整版面時才有大小控點與轉折段控點（含段序、段數）；匯出與一般檢視沒有；選取的線路加上醒目底色。
  const editing=c.riserSvg(auto,{title:'驗證',editing:true,selectedEdge:'l:up'}),plainSvg=c.riserSvg(auto,{title:'驗證'});
  assert.equal((editing.match(/data-riser-resize=/g)||[]).length,auto.boxes.size);
  assert.match(editing,/data-riser-route="l:up" data-axis="y" data-seg="1" data-segs="3"/);assert.match(editing,/stroke="#c76b12" stroke-opacity="0.35"/);
  assert.doesNotMatch(plainSvg,/data-riser-resize|data-riser-route|stroke-opacity="0.35"/);assert.doesNotMatch(editing,/ style="/);
  // 手動走線拉到方框外時圖面加大。
  const far=c.riserLayout(devices,links,{overrides:{'edge:l:up':{dx:0,dy:0,s:[0,0,3000]}}});assert(far.width>=Math.max(...far.edges.find(x=>x.id==='l:up').points.map(p=>p[0]))+60);
});
test('system topology: core on top, switch below, cameras grouped under the switch with port ranges, unlinked devices listed',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c);
  const t=c.riserTopology(devices,links),core=t.boxes.get('core'),sw=t.boxes.get('sw'),group=[...t.groups.values()][0],g=t.boxes.get(group.key);
  assert(core.y<sw.y&&sw.y<g.y,'layers top-down');assert.equal(t.bands[0].floor,'核心層');
  assert.equal(c.riserGroupLabel(group.devices.map(d=>d.code)),'CAM10～CAM20 × 11');
  const branch=t.edges.find(e=>e.kind==='branch'),trunk=t.edges.find(e=>e.kind==='trunk');
  assert.deepEqual(plain(branch.ports.map(p=>p.text)),['P1～P11']);assert.deepEqual(plain(trunk.ports.map(p=>p.text)),['G24','SFP1']);assert.equal(trunk.label,'→CORE-SW01 光纖 SM 12 芯');
  assert.equal(c.riserTopology(devices,links,{colorMode:'cable'}).edges.find(e=>e.kind==='trunk').label,'光纖 SM 12 芯');
  for(const e of t.edges)for(let i=1;i<e.points.length;i++)assert(e.points[i][0]===e.points[i-1][0]||e.points[i][1]===e.points[i-1][1],'orthogonal segment');
  // RACK-02 沒有線路、CAM30 沒有配線目的地：列在「尚未連線」。
  assert.deepEqual(plain([...t.unlinked.values()].flat().map(d=>d.code).sort()),['CAM30','RACK-02']);
  assert.equal(c.riserTopology(devices,links,{overrides:{'topo:sw':{dx:16,dy:0}}}).boxes.get('sw').x,sw.x+16);
  const svg=c.riserSvg(t,{title:'土庫國小',heading:'系統拓樸圖'});assert.match(svg,/系統拓樸圖/);assert.match(svg,/P1～P11/);assert.match(svg,/尚未連線 × 2/);
});
test('riser and topology sheets are wide enough for the title, summary and legend; topology boxes clear the layer labels',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c),F=vm.runInContext('RISER_FONT',c);
  const title='115年度偏遠地區學校及非山非市學校設施設備計畫-監視廣播系統設備改善採購案';
  // 只有一台交換器與一組攝影機的拓樸，版面只有 2 格寬；圖面仍須容納標題、說明與圖例（先前被切成一半）。
  const few=new Map([...devices].filter(([id])=>['sw','c10','c11'].includes(id))),t=c.riserTopology(few,links.filter(l=>few.has(l.from_equipment_id)&&few.has(l.to_equipment_id)));
  const svg=c.riserSvg(t,{title,heading:'系統拓樸圖'}),[,width,height]=svg.match(/viewBox="0 0 (\d+) (\d+)"/).map(Number);
  assert(t.width<width,'layout alone is narrower than the heading');
  assert(width>=24+c.riserTextWidth(`${title}｜系統拓樸圖`,F,true),'heading fits');
  // 圖例排不下時換列，圖面隨之加高；每一項（起點＋色塊 42＋文字）都在圖面內。
  const legend=[...svg.slice(svg.indexOf('data-riser-legend')).matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]+)</g)].map(m=>({x:+m[1],y:+m[2],text:m[3]}));
  assert(legend.some(l=>l.text==='尚未指定配線目的地'));for(const l of legend)assert(24+l.x+c.riserTextWidth(l.text,F)<=width,`legend "${l.text}" fits`);
  assert(height-t.height>=Math.max(...legend.map(l=>l.y)),'legend rows add height');
  assert.match(svg,new RegExp(`<rect width="${width}" height="${height}"`),'background covers the whole sheet');
  // 版面已比文字寬時，圖面寬度就是版面寬度。
  const riser=c.riserLayout(devices,links);assert.match(c.riserSvg({...riser,width:5000},{title:'土庫國小'}),/viewBox="0 0 5000 /);
  // 層級標籤（核心層、第 N 層、尚未連線）在 x=14；方塊從 left 起排。
  const full=c.riserTopology(devices,links);for(const box of full.boxes.values())assert(box.x>=14+c.riserTextWidth('尚未連線',F,true),`${box.id} clears the layer label`);
});
test('riser window views like the drawing viewer: fit and center, wheel/pinch zoom, drag pan, fullscreen keeps tools and layout editing',()=>{
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8'),css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
  // 檢視區沿用工程圖的檢視元件與函式；全螢幕範圍是整個檢視器（工具列、調整版面、圖面、設備資訊），不是只有圖面。
  assert.match(ui,/class="drawing-viewport riser-canvas"/);assert.match(ui,/class="drawing-stage riser-stage"/);assert.match(ui,/class="drawing-zoom-controls"/);
  assert.match(ui,/drawingFit\(viewer\)/);assert.match(ui,/drawingZoomAt\(viewer,/);assert.match(ui,/toggleDrawingFullscreen\(viewer\)/);
  assert(!/canvas\?\.requestFullscreen/.test(ui),'fullscreen is not limited to the canvas');
  // 重畫圖面（點選設備、拖曳設備）只換掉圖面內容，檢視器保留，全螢幕不中斷。
  assert.match(ui,/if\(!host\|\|host\.dataset\.view!==view\)/);assert.match(ui,/viewer\.stage\.innerHTML=/);
  assert.match(css,/\.riser-viewer:fullscreen, \.riser-viewer\.is-pseudo-fullscreen \{[^}]*position:fixed[^}]*flex-direction:column/);
  assert(!/\.riser-canvas \{[^}]*overflow:auto/.test(css),'no scroll-based canvas');
  // 放大上限：很大的圖面在手機上仍可放大到實際尺寸以上。
  const drawings=readFileSync(new URL('../construction-drawings.js',import.meta.url),'utf8');assert.match(drawings,/Math\.max\(z\.fit\*12,z\.maxScale\|\|0\)/);assert.match(ui,/maxScale:4/);
});
test('phones: the riser fills its view instead of shrinking to a strip; the drawing list sits below the drawing in fullscreen',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8'),css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
  // iPhone 直向檢視區 390×560、圖面 3060×1500（五棟建築物）：整張圖只有 0.127 倍（上下大片空白）；填滿檢視區為 0.373 倍，由左上角開始。
  const box={width:390,height:560},fit=Math.min(390/3060,560/1500);
  assert.deepEqual(plain(c.riserCoverView(box,3060,1500,fit)),{scale:560/1500,x:0,y:0});
  // 高而窄的圖面填滿寬度、由上方開始；比檢視區小的圖面維持整張圖置中，不放大超過實際尺寸。
  assert.deepEqual(plain(c.riserCoverView(box,660,1500,Math.min(390/660,560/1500))),{scale:390/660,x:0,y:0});
  const small=c.riserCoverView(box,300,200,Math.min(390/300,560/200));assert.equal(small.scale,1.3);assert.equal(small.x,0);assert(small.y>0);
  // 只有手機寬度使用填滿；「適應視窗」顯示整張圖，「重設視角」回到預設檢視。
  assert.match(ui,/viewer\.autoFit==='all'\|\|[^;]*matchMedia\?\.\('\(max-width: 650px\)'\)\.matches\)return;/);
  assert.match(ui,/function fitView\(\)\{viewer\.autoFit='all';drawingFit\(viewer\);\}/);
  assert.match(ui,/if\(kind==='reset'\)\{viewer\.autoFit=true;riserFit\(\);return;\}/);
  assert.match(ui,/new ResizeObserver\(\(\)=>\{if\(viewer\.autoFit\)riserFit\(\);\}\)/);
  const phone=css.slice(css.indexOf('.drawing-filter-bar.riser-toolbar { display:grid'));
  assert.match(phone,/\.riser-dialog \.roster-head p \{ display:none; \}/);assert.match(phone,/\.drawing-viewport\.riser-canvas \{ height:66dvh; \}/);
  // 工程圖全螢幕（手機、平板）：設備清單不再固定浮在圖面底部，改排在圖面下方（橫向時在右側），工作區不被壓縮。
  assert(!/drawing-side-panel \{ position:fixed/.test(css),'device list no longer floats over the drawing');
  assert.match(css,/#drawingAnnotationViewer\.is-pseudo-fullscreen \.drawing-workspace \{ flex:0 0 auto; \}/);assert(!/\.drawing-workspace \{ flex:1; min-height:0; \}/.test(css));
  assert.match(css,/#drawingAnnotationViewer\.is-pseudo-fullscreen \.drawing-side-panel \{ max-height:40dvh; \}/);
});
test('engineering checks with specs: PoE budget, ports, rack units and fiber cores; unknown when specs are missing',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c);
  const none=c.riserChecks(devices,links);
  assert.deepEqual(plain(none.filter(x=>x.level==='unknown').map(x=>x.title)),['PoE 供電預算','連接埠數量','機櫃容量']);
  assert(none.some(x=>x.level==='ok'&&x.title==='光纖芯數'));
  const specs=new Map([['sw',{equipment_id:'sw',poe_budget_watts:60,port_count:10,height_units:1,rack_equipment_id:'rack'}],['rack',{equipment_id:'rack',rack_units:2}],['core',{equipment_id:'core',height_units:2,rack_equipment_id:'rack'}],
    ...Array.from({length:11},(_,i)=>['c'+(i+10),{equipment_id:'c'+(i+10),power_watts:6.5}])]);
  const checks=c.riserChecks(devices,links,specs),find=t=>checks.find(x=>x.title.startsWith(t));
  assert.equal(find('PoE 供電超出預算').level,'warn');assert.match(find('PoE 供電超出預算').detail,/71\.5 W，超過 PoE 預算 60 W/);
  assert.equal(find('連接埠不足').level,'warn');assert.match(find('連接埠不足').detail,/12 條線路，超過連接埠數 10/);
  assert.equal(find('機櫃容量不足').level,'warn');assert.match(find('機櫃容量不足').detail,/3U，超過機櫃容量 2U/);
  assert.equal(checks[0].level,'warn','problems listed first');
  // 一台攝影機未填耗電：PoE 改為待確認；預算足夠、機櫃加大、光纖芯數奇數。
  specs.set('sw',{...specs.get('sw'),poe_budget_watts:120,port_count:24});specs.set('rack',{equipment_id:'rack',rack_units:12});specs.delete('c20');
  const again=c.riserChecks(devices,[...links.slice(0,11),{...links[11],fiber_cores:3}],specs),title=t=>again.find(x=>x.title.startsWith(t));
  assert.equal(title('PoE 供電待確認').level,'pending');assert.match(title('PoE 供電待確認').detail,/1 台下游設備未填耗電/);
  assert.equal(title('連接埠數量').level,'ok');assert.match(title('機櫃容量').detail,/RACK-02 3／12U/);assert.equal(title('光纖芯數為奇數').level,'pending');
  assert.equal(c.riserSpecProblem({port_count:'2.5'}),'連接埠數須為 1 至 1000 的整數。');assert.equal(c.riserSpecProblem({power_watts:'-1'}),'耗電（W）須為 0 至 10000。');assert.equal(c.riserSpecProblem({power_watts:'6.5',rack_units:''}),'');
});
test('riser versions: icons embedded once, data fingerprint changes with links, specs and layout',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c);
  const icons={'/assets/equipment-icons/types/camera.svg':'data:image/png;base64,AAAA','/assets/equipment-icons/types/switch.svg':'data:image/png;base64,BBBB','/assets/equipment-icons/types/poe-switch.svg':'data:image/png;base64,DDDD','/assets/equipment-icons/types/rack.svg':'data:image/svg+xml;base64,CCCC'};
  const svg=c.riserSvg(c.riserLayout(devices,links),{title:'土庫國小',icons});
  assert.equal(svg.match(/data:image\/png;base64,AAAA/g).length,2,'one defs image (href + xlink:href)');assert.match(svg,/<use href="#riser-icon-\d"/);assert(!svg.includes('/assets/equipment-icons/'),'no external icon references');
  const base=c.riserFingerprint(devices,links,new Map(),null);assert.equal(base,c.riserFingerprint(devices,[...links].reverse(),new Map(),null));
  assert.notEqual(base,c.riserFingerprint(devices,[{...links[0],row_version:2},...links.slice(1)],new Map(),null));
  assert.notEqual(base,c.riserFingerprint(devices,links,new Map([['sw',{equipment_id:'sw',row_version:1}]]),null));assert.notEqual(base,c.riserFingerprint(devices,links,new Map(),1));
  const picked=c.riserPickDevices([...devices.values()],{type:'網路攝影機',floor:'2F',from:'CAM12',to:'CAM14'});assert.deepEqual(plain(picked.map(d=>d.code)),['CAM12','CAM13','CAM14']);
});
test('riser batch wiring: all types keeps terminals only; a switch type sets switch uplinks, skipping linked ones and loops',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const sw=(id,floor)=>({id,code:id.toUpperCase(),type:'PoE 交換器',floor,building:'行政大樓'}),cam=n=>({id:'c'+n,code:'CAM'+n,type:'網路攝影機',location:'2F',building:'行政大樓'});
  const devices=c.riserDevices([{content:'設備安裝',drawing_points:[{id:'core',code:'CORE',type:'網路交換器',floor:'1F',building:'行政大樓'},sw('sw02','2F'),sw('sw03','3F'),sw('sw04','3F'),sw('sw05','4F'),
    {id:'rack',code:'RACK',type:'網路機櫃',floor:'1F',building:'行政大樓'},cam(10),cam(11),cam(12)]}]);
  const link=(id,from,to)=>({id,from_equipment_id:from,to_equipment_id:to,status:'pending',quantity:1});
  const links=[link('a','c10','sw02'),link('b','c11','sw02'),link('u','sw04','core'),link('d','sw05','sw03')];
  const pick=options=>{const r=c.riserBatchSources(devices,links,options);return {list:plain(r.list.map(d=>d.code)),loops:plain(r.loops.map(d=>d.code))};};
  assert.deepEqual(pick({target:'sw02'}),{list:['CAM12'],loops:[]},'all types: unlinked terminals only, as before');
  assert.deepEqual(pick({type:'網路攝影機',target:'sw02'}),{list:['CAM12'],loops:[]});
  assert.deepEqual(pick({type:'PoE 交換器',target:'core'}),{list:['SW02','SW03'],loops:[]},'switches without an uplink; SW04 (uplinked) and SW05 (has a link) skipped');
  assert.deepEqual(pick({type:'PoE 交換器',target:'core',skipLinked:false}),{list:['SW02','SW03','SW04','SW05'],loops:[]});
  assert.deepEqual(pick({type:'PoE 交換器',target:'sw05',skipLinked:false}),{list:['SW02','SW04'],loops:['SW03']},'SW05 is below SW03: connecting SW03 to SW05 would loop; the target itself is not a source');
  assert.deepEqual(pick({type:'PoE 交換器',target:'core',from:'SW03',to:'SW03'}),{list:['SW03'],loops:[]});
  assert.deepEqual(pick({type:'網路機櫃',target:'core'}),{list:['RACK'],loops:[]});
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8');
  assert.match(ui,/riserBatchSources\(devices,links,\{building:v\('building'\)[^}]*skipLinked:form\.elements\.skip_linked\.checked\}\)/,'batch form uses the shared source picker');
  assert.match(ui,/list=batchTargets\(form\)\.list/);assert.match(ui,/會形成迴圈）/);assert.match(readFileSync(new URL('../operation-guides.js',import.meta.url),'utf8'),/交換器之間也可以批次設定/);
});
test('work log shows the code at reporting time after a rename; roster batch sets building and floor for the chosen devices',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const history=[{equipment_id:'e1',old_code:'CAM10',new_code:'CAM110',changed_at:'2026-11-30T03:00:00Z'},{equipment_id:'e1',old_code:'CAM110',new_code:'CAM210',changed_at:'2026-11-30T05:00:00Z'},{equipment_id:'e2',old_code:'X',new_code:'Y',changed_at:'2026-11-30T05:00:00Z'}];
  assert.equal(c.equipmentRecordedCode({id:'e1',code:'CAM210'},history,'2026-11-30T01:00:00Z'),'CAM10');
  assert.equal(c.equipmentRecordedCode({id:'e1',code:'CAM210'},history,'2026-11-30T04:00:00Z'),'CAM110');
  assert.equal(c.equipmentRecordedCode({id:'e1',code:'CAM210'},history,'2026-11-30T06:00:00Z'),'');assert.equal(c.equipmentRecordedCode({code:'CAM210'},history,'2026-11-30T01:00:00Z'),'');
  const points=[{code:'CAM10',location:'',building:'舊棟'},{code:'CAM11',location:''},{code:'SPK01',location:'',floor:'1F'}];
  const r=c.rosterApplyPlacement(points,new Set(['cam10','CAM11']),{building:' 行政大樓 ',floor:'2f'});
  assert.equal(r.changed,2);assert.deepEqual(plain(r.points.map(p=>[p.code,p.building||'',p.floor||''])),[['CAM10','行政大樓','2F'],['CAM11','行政大樓','2F'],['SPK01','','1F']]);
  assert.equal(c.rosterApplyPlacement(points,['SPK01'],{floor:'1F'}).changed,0);assert.equal(c.rosterApplyPlacement(points,['CAM10'],{floor:'3F'}).points[0].building,'舊棟');
  assert.throws(()=>c.rosterApplyPlacement(points,['CAM10'],{}),/建築物或樓層/);
});
test('construction plan window has no drawings button; the planning list keeps it',()=>{
  const ui=readFileSync(new URL('../construction-plan-ui.js',import.meta.url),'utf8');
  const windowTemplate=ui.slice(ui.indexOf('<section class="span-2 construction-plan-section">'),ui.indexOf('construction-plan-list'));
  assert(windowTemplate.length>0);assert(!windowTemplate.includes('projectDrawingsButton'),'plan window must not show the drawings button');
  assert.match(ui,/constructionPlanButton\(project\)\}\$\{projectDrawingsButton\(project\.id,orderedPlans\)\}/,'planning list keeps the drawings button');
});
test('drawing window tabs keep their height when the dialog content overflows (upload tab must stay visible)',()=>{
  // 頁籤列可左右捲動時是捲動容器；在視窗表單格線中最小高度會被算成 0，須明確保留內容高度，否則「上傳工程圖」看不到。
  const css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
  const rule=css.match(/\.drawing-window-tabs, \.drawing-service-tabs \{([^}]*)\}/)?.[1]||'';
  assert.match(rule,/overflow-x:auto/);assert.match(rule,/min-height:max-content/);
});
test('auto wiring by building: one node in the building is filled in, several must be chosen, no guessing across buildings',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const plans=[{id:'p',content:'設備安裝',items:[{id:'i1',title:'安裝',equipment_codes:null}],drawing_points:[
    {id:'sw1',code:'SW01',type:'PoE 交換器',building:'行政大樓',floor:'1F'},
    {id:'sw4',code:'SW04',type:'PoE 交換器',building:'停車場',floor:'1F'},
    {id:'sw5',code:'SW05',type:'PoE 交換器',building:'停車場',floor:'1F'},
    {id:'sw2',code:'SW02',type:'PoE 交換器',building:'新大樓',floor:'1F'},{id:'sw3',code:'SW03',type:'PoE 交換器',building:'新大樓',floor:'2F'},
    {id:'nvr',code:'NVR1',type:'錄影主機',building:'圍牆',floor:'1F'},
    {id:'amp',code:'PA-02',type:'擴大機',building:'行政大樓'},{id:'host',code:'PA-01',type:'廣播控制主機',building:'行政大樓',floor:'3F'},
    {id:'c10',code:'CAM10',type:'監視攝影機',building:'行政大樓',floor:'2F'},
    {id:'c11',code:'CAM11',type:'監視攝影機',building:'行政大樓',floor:'1F'},
    {id:'c27',code:'CAM27',type:'監視攝影機',building:' 停車場 '},
    {id:'c40',code:'CAM40',type:'監視攝影機',building:'新大樓',floor:'2F'},
    {id:'c50',code:'CAM50',type:'監視攝影機'},
    {id:'c60',code:'CAM60',type:'監視攝影機',building:'圍牆'},
    {id:'s1',code:'SP01',type:'廣播喇叭',building:'行政大樓',floor:'3F'},
    {id:'s2',code:'SP02',type:'廣播喇叭',building:'新大樓'},
  ]}];
  const devices=c.riserDevices(plans),links=[{id:'l1',from_equipment_id:'c11',to_equipment_id:'sw1',system:'監視系統',status:'pending'}];
  // 擴大機是配線節點（喇叭的目的地）。
  assert.ok(c.riserNodeIds(devices,[]).has('amp'));
  const plan=c.riserAutoWiringPlan(devices,links),pick=list=>list.map(r=>[r.device.code,r.candidates.map(n=>n.code).join(','),r.system]);
  // 行政大樓只有 SW01（不同樓層也帶入），系統沿用本案現有的「監視系統」；新大樓同樓層優先（SW03）；
  // 喇叭先接同建築物的擴大機（即使廣播主機在同樓層）。
  assert.deepEqual(plain(pick(plan.auto)),[['CAM10','SW01','監視系統'],['CAM40','SW03','監視系統'],['SP01','PA-02','廣播系統']]);
  // 停車場有兩台交換器：列為需選擇，不由系統猜（建築物前後空白不影響比對）。
  assert.deepEqual(plain(pick(plan.choose)),[['CAM27','SW04,SW05','監視系統']]);
  assert.deepEqual(plain(plan.building.map(r=>r.device.code)),['CAM50']);
  // 圍牆只有錄影主機（不作為攝影機的自動目的地）、新大樓沒有擴大機。
  assert.deepEqual(plain(plan.node.map(r=>r.device.code)),['CAM60','SP02']);
  // 已有線路的 CAM11 不再列出。
  assert.ok(![...plan.auto,...plan.choose,...plan.building,...plan.node].some(r=>r.device.code==='CAM11'));
  // 新線路：線材等待設定，子項目依清冊（適用全部）。
  assert.deepEqual(plain(c.riserNewLink('c10','sw1',' 監視系統 ',plans,devices)),{from_equipment_id:'c10',to_equipment_id:'sw1',system:'監視系統',cable_type:'',cable_spec:'',quantity:'1',status:'pending',construction_item_ids:['i1']});
});
test('changing a line destination from the roster keeps cable details, drops a via node equal to the new destination',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const plans=[{id:'p',content:'設備安裝',items:[],drawing_points:[{id:'c1',code:'CAM1'},{id:'sw1',code:'SW1',type:'PoE 交換器'},{id:'sw2',code:'SW2',type:'PoE 交換器'}]}];
  const devices=c.riserDevices(plans);
  const link={id:'l1',row_version:3,from_equipment_id:'c1',to_equipment_id:'sw1',via_equipment_ids:['sw2'],cable_type:'網路線',cable_spec:'CAT.6',cable_no:'C-01',from_port:'',to_port:'P3',system:'監視系統',
    note:'沿走廊',estimated_length:42.5,actual_length:null,fiber_cores:null,quantity:2,status:'in_progress',stored_status:'in_progress',stored_item_ids:[]};
  const out=plain(c.riserLinkPayload(link,{to_equipment_id:'sw2',system:'監控'},plans,devices));
  assert.equal(out.to_equipment_id,'sw2');assert.equal(out.system,'監控');assert.deepEqual(out.via_equipment_ids,[]);
  assert.equal(out.cable_type,'網路線');assert.equal(out.cable_spec,'CAT.6');assert.equal(out.cable_no,'C-01');assert.equal(out.to_port,'P3');assert.equal(out.note,'沿走廊');
  assert.equal(out.estimated_length,42.5);assert.equal(out.actual_length,'');assert.equal(out.quantity,'2');assert.equal(out.row_version,3);
  // 沒有清冊指派與設備進度時，沿用線路原本儲存的狀態。
  assert.equal(out.status,'in_progress');
  // 設備選單依建築物分組並標示建築物（同樓層的交換器可分辨）。
  const many=c.riserDevices([{id:'p',drawing_points:[{id:'a',code:'SW05',building:'停車場',floor:'1F'},{id:'b',code:'SW07',building:'圍牆',floor:'1F'},{id:'d',code:'SW04'}]}]);
  const html=c.riserDeviceOptionsHtml([...many.values()],'b');
  assert.match(html,/<optgroup label="停車場"><option value="a" >SW05（停車場 1F）<\/option><\/optgroup><optgroup label="圍牆"><option value="b" selected>SW07（圍牆 1F）/);
  assert.ok(html.indexOf('未指定建築物')>html.indexOf('圍牆'));
  // 批次設定可依建築物挑選。
  assert.deepEqual(plain(c.riserPickDevices([...many.values()],{building:'停車場'}).map(d=>d.code)),['SW05']);
});
test('riser lines follow the roster: sub-items from the start device assignment, status from equipment progress',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const plans=[
    {id:'pipe',content:'配管作業',drawing_points:[{id:'c1',code:'CAM1'},{id:'c2',code:'CAM2'},{id:'sw',code:'SW-01',type:'PoE 交換器'}],
      items:[{id:'pk',title:'停車場配管',equipment_codes:['CAM1']},{id:'ad',title:'行政大樓配管',equipment_codes:['CAM2']}],
      equipment_state:[{code:'CAM1',item:'pk',status:'done'},{code:'CAM2',item:'ad',status:'working'}]},
    {id:'inst',content:'設備安裝',drawing_points:[{id:'c1',code:'CAM1'},{id:'c2',code:'CAM2'}],
      items:[{id:'cam',title:'監視器安裝',equipment_codes:['CAM1','CAM2']},{id:'test',title:'測試',equipment_codes:['CAM1']}],
      equipment_state:[{code:'CAM1',item:'cam',status:'done'},{code:'CAM1',item:'test',status:'na'}]},
  ];
  const devices=c.riserDevices(plans),work=link=>plain(c.riserLinkWork(link,plans,devices));
  // CAM1：配管、安裝已完成，測試不適用（不計）→ 已完成；線路上手動選的子項目與狀態不再使用。
  assert.deepEqual(work({from_equipment_id:'c1',to_equipment_id:'sw',construction_item_ids:['ad'],status:'pending'}),{items:['pk','cam','test'],itemsSource:'roster',status:'completed',statusSource:'progress'});
  // CAM2：配管施工中、安裝尚未填報 → 施工中。
  assert.deepEqual(work({from_equipment_id:'c2',to_equipment_id:'sw',status:'completed'}),{items:['ad','cam'],itemsSource:'roster',status:'in_progress',statusSource:'progress'});
  // 主幹線（交換器沒有指派子項目）與已移除的設備：沿用線路上手動選的子項目與狀態。
  assert.deepEqual(work({from_equipment_id:'sw',to_equipment_id:'core',construction_item_ids:['pk'],status:'in_progress'}),{items:['pk'],itemsSource:'manual',status:'in_progress',statusSource:'manual'});
  assert.deepEqual(work({from_equipment_id:'gone',construction_item_ids:[],status:'completed'}),{items:[],itemsSource:'manual',status:'completed',statusSource:'manual'});
  // 主項目沒有使用指派（子項目適用全部）：所有子項目都套用。
  const all=[{id:'p',content:'網路佈線',drawing_points:[{id:'c1',code:'CAM1'}],items:[{id:'a',title:'拉線'},{id:'b',title:'測試'}],equipment_state:[{code:'CAM1',item:'a',status:'done'}]}];
  assert.deepEqual(plain(c.riserLinkWork({from_equipment_id:'c1',status:'pending'},all,c.riserDevices(all))),{items:['a','b'],itemsSource:'roster',status:'in_progress',statusSource:'progress'});
  // 清冊已指派但都還沒有進度 → 未施工；畫面用的線路保留原本儲存的值。
  for(const plan of plans)plan.equipment_state=[];
  const [line]=c.riserEffectiveLinks([{id:'l',from_equipment_id:'c2',construction_item_ids:['pk'],status:'completed'}],plans,devices);
  assert.deepEqual(plain([line.construction_item_ids,line.status,line.items_source,line.status_source,line.stored_item_ids,line.stored_status]),[['ad','cam'],'pending','roster','progress',['pk'],'completed']);
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8');
  assert.match(ui,/links=riserEffectiveLinks\(riser\.links,plans,devices,codeHistory\)/);assert.match(ui,/依施工規劃清冊/);assert.match(ui,/依設備進度/);
});
test('riser cable numbers follow the roster device codes: renames follow, custom numbers stay, several lines from one device get -1/-2',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const plans=[{id:'p',content:'設備安裝',items:[],drawing_points:[{id:'c10',code:'CAM10'},{id:'c11',code:'CAM-11'},{id:'c12',code:'CAM12'},{id:'c13',code:'CAM13'},
    {id:'sw5',code:'SW05',type:'PoE 交換器'},{id:'sw1',code:'SW01',type:'核心交換器'},{id:'sw2',code:'SW02',type:'核心交換器'}]}];
  const devices=c.riserDevices(plans),history=[{equipment_id:'c11',old_code:'CAM11',new_code:'CAM-11'}];
  const raw=[
    {id:'a',from_equipment_id:'c10',to_equipment_id:'sw5',cable_no:null},        // 未編號 → CAM10
    {id:'b',from_equipment_id:'c11',to_equipment_id:'sw5',cable_no:'CAM11'},     // 清冊改編號前填的舊編號 → 跟著改為 CAM-11
    {id:'c',from_equipment_id:'c12',to_equipment_id:'sw5',cable_no:'cam12'},     // 與設備編號相同（不分大小寫）→ 依清冊
    {id:'d',from_equipment_id:'c13',to_equipment_id:'sw5',cable_no:'F-01'},      // 自訂編號照原值
    {id:'u2',from_equipment_id:'sw5',to_equipment_id:'sw2',cable_no:'SW05-1'},  // 交換器兩條上聯：依終點設備排序 -1、-2
    {id:'u1',from_equipment_id:'sw5',to_equipment_id:'sw1',cable_no:null},
    {id:'g',from_equipment_id:'gone',to_equipment_id:'sw5',cable_no:null},       // 已移除的設備：沒有編號
  ];
  const links=c.riserEffectiveLinks(raw,plans,devices,history),byId=id=>links.find(l=>l.id===id);
  assert.deepEqual(plain(links.map(l=>[l.id,l.cable_no,l.cable_no_source])),[['a','CAM10','roster'],['b','CAM-11','roster'],['c','CAM12','roster'],['d','F-01','custom'],['u2','SW05-2','roster'],['u1','SW05-1','roster'],['g',null,'']]);
  // 沒有異動紀錄時，舊編號 CAM11 視為自訂編號。
  assert.equal(c.riserEffectiveLinks(raw,plans,devices).find(l=>l.id==='b').cable_no_source,'custom');
  // 送出時依清冊的編號存空白、自訂編號存原值；修改目的地等欄位不改變編號來源。
  assert.equal(c.riserLinkPayload(byId('b'),{system:'監視系統'},plans,devices).cable_no,'');
  assert.equal(c.riserLinkPayload(byId('d'),{system:'監視系統'},plans,devices).cable_no,'F-01');
  assert.equal(c.riserLinkPayload(byId('d'),{cable_no:''},plans,devices).cable_no,'');
  // 表單或 Excel 填寫：空白、設備編號、舊編號或「編號-序號」依清冊；其他值為自訂。
  assert.deepEqual(['','  ','CAM10','cam10-2','CAM10-A','C-10'].map(v=>c.riserCustomCableNo(v,devices.get('c10'),history)),['','','','','CAM10-A','C-10']);
  assert.equal(c.riserCustomCableNo('CAM11',devices.get('c11'),history),'');assert.equal(c.riserCustomCableNo('CAM11',devices.get('c11'),[]),'CAM11');
  // 自訂編號與其他線路的編號相同時，工程檢核提示。
  const dup=c.riserEffectiveLinks([...raw,{id:'e',from_equipment_id:'c13',to_equipment_id:'sw1',cable_no:'CAM10'}],plans,devices,history);
  assert.equal(dup.find(l=>l.id==='e').cable_no_source,'custom');
  const check=c.riserChecks(devices,dup).find(x=>x.title==='線路編號重複');assert.ok(check);assert.match(check.detail,/^CAM10：/);
  assert.ok(!c.riserChecks(devices,links).some(x=>x.title==='線路編號重複'));
  // Excel 匯入：填設備編號可把自訂編號改回依清冊；檔案填的依清冊編號與實際不同時提示不套用。
  const rows=[['線路編號','起點設備','終點設備'],['CAM13','CAM13','SW05'],['CAM10-9','CAM10','SW05'],['SW05','SW05','SW02']];
  const result=c.riserImportLinks(rows,{links,devices,plans,history});
  assert.deepEqual(plain(result.map(r=>[r.action,r.payload.cable_no,r.cableNo,r.changes,r.notes])),[
    ['更新','','CAM13',['線路編號：F-01 → CAM13'],[]],
    ['不變','','CAM10',[],['線路編號依施工規劃清冊（CAM10），檔案的值不套用']],
    ['不變','','SW05-2',[],['線路編號依施工規劃清冊（SW05-2），檔案的值不套用']]]);
});
test('riser window sets switch connections on the diagram and shows roster cable numbers',()=>{
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8'),css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
  const roster=readFileSync(new URL('../construction-roster.js',import.meta.url),'utf8');
  // 選取配線節點時顯示交換器連接（上聯、下聯、連接埠），管理權限可新增、修改、刪除，寫入同一份線路。
  assert.match(ui,/\$\{riserNodeIds\(devices,links\)\.has\(d\.id\)\?nodeLinksPanel\(d\):''\}/);
  assert.match(ui,/<form class="roster-editor riser-node-link-form" data-node-link-form>/);
  assert.match(ui,/<option value="up" \$\{up\?'selected':''\}>本機上聯到（上游）<\/option><option value="down" \$\{up\?'':'selected'\}>下游設備接入本機<\/option>/);
  assert.match(ui,/const from=up\?node:peer,to=up\?peer:node;/);
  assert.match(ui,/apiRequest\(\{operation:'save_construction_cable_links',payload:\{project_id:projectId,links:\[link\]\}\}\);nodeLinkEdit=null;/);
  assert.match(ui,/data-node-link-open="\$\{esc\(e\.links\[0\]\.id\)\}">修改這條連接/);
  assert.match(ui,/canManage\?`<td data-label="操作"><div class="construction-plan-actions"><button type="button" class="outline" data-node-link-edit=/);
  // 線路編號依清冊：讀取設備編號異動紀錄；表單留空即依清冊。
  assert.match(ui,/scope:'construction_equipment_history',projectId\}\)\.catch\(\(\)=>\(\{history:\[\]\}\)\)/);
  assert.match(ui,/<label>線路編號（留空依施工規劃清冊）<input name="cable_no"/);
  assert.equal(ui.match(/cableNo=formCableNo\(v\('cable_no'\),from,l\?\.id\)/g).length,2,'single line form and switch connection form');
  assert.match(roster,/riserEffectiveLinks\(riser\.links\|\|\[\],plans,devices,codeHistory\)/);
  // 全螢幕時設定連接，資訊區加高。
  assert.match(css,/\.riser-viewer:fullscreen \.riser-info\.is-editing, \.riser-viewer\.is-pseudo-fullscreen \.riser-info\.is-editing \{[^}]*max-height/);
});
test('riser lines are colored by the switch they connect to, labelled with its code, with a legend; cable-type colors stay available',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c),G=riserGeo(c);
  const colors=c.riserNodeColors(devices,links),palette=vm.runInContext('RISER_NODE_COLORS',c);
  // 交換器依建築物、樓層（高樓層在前）、編號排序：SW-02（2F）第 1 色、CORE-SW01（1F）第 2 色。
  assert.deepEqual(plain([...colors]),[['sw',palette[0]],['core',palette[1]]]);
  const layout=c.riserLayout(devices,links),branch=layout.edges.find(e=>e.kind==='branch'),trunk=layout.edges.find(e=>e.kind==='trunk');
  assert.equal(branch.color,palette[0]);assert.equal(trunk.color,palette[1]);assert.notEqual(branch.color,trunk.color);
  assert.equal(branch.label,'→SW-02 網路線 CAT.6');assert.equal(layout.colorMode,'node');
  // 昇位圖的標籤放在方框旁的空隙：群組線路在群組上方、節點之間的線路在起點節點下方，不被方框遮住。
  const gbox=layout.boxes.get(branch.from),sbox=layout.boxes.get('sw');
  assert.deepEqual(plain(branch.labelAt),[gbox.x+2,gbox.y-7]);assert.deepEqual(plain(trunk.labelAt),[sbox.x+2,sbox.y+sbox.h+G.under]);
  assert.match(c.riserSvg(layout,{title:'土庫國小'}),new RegExp(`<text x="${gbox.x+2}" y="${gbox.y-7}" fill="#303b34">→SW-02 網路線 CAT\\.6</text>`));
  // 篩選系統時同一台交換器顏色不變（顏色以全部線路計算）。
  const filtered=c.riserLayout(devices,links.map(l=>l.id==='bb'?{...l,system:'網路系統'}:{...l,system:'監視系統'}),{system:'網路系統'});
  assert.equal(filtered.edges.find(e=>e.kind==='trunk').color,palette[1]);
  const svg=c.riserSvg(layout,{title:'土庫國小'});
  assert.match(svg,/圖例（線路顏色＝連接的交換器，交換器方框左側為同色色條）/);
  assert.match(svg,new RegExp(`<rect x="\\d+" y="\\d+" width="5" height="${sbox.h-6}" rx="2" fill="${palette[0]}"/>`),'switch box carries its color strip');
  assert.match(svg,new RegExp(`stroke="${palette[0]}" stroke-width="3" /><text x="\\d+" y="\\d+" fill="#303b34">SW-02</text>`),'legend lists the switch');
  // 依線材類型：沿用原本的線材顏色與圖例，不加色條。
  const byCable=c.riserSvg(c.riserLayout(devices,links,{colorMode:'cable'}),{title:'土庫國小'});
  assert.match(byCable,/<text x="0" y="0" font-weight="700" fill="#303b34">圖例<\/text>/);assert(!byCable.includes('width="5" height="'));assert.match(byCable,/fill="#2f6fd6">網路線 CAT\.6<\/text>/);
  // 交換器很多時圖例換行，圖面隨之加高，背景涵蓋整張圖。
  const many=c.riserDevices([{content:'設備安裝',drawing_points:Array.from({length:30},(_,i)=>[{id:'s'+i,code:'SWITCH-'+String(i).padStart(2,'0'),type:'PoE 交換器',floor:'1F'},{id:'c'+i,code:'CAM'+i,type:'網路攝影機',floor:'1F'}]).flat()}]);
  const wide=c.riserTopology(many,Array.from({length:30},(_,i)=>({id:'l'+i,from_equipment_id:'c'+i,to_equipment_id:'s'+i,cable_type:'網路線',status:'pending',quantity:1})));
  const sheet=c.riserSvg({...wide,width:700},{title:'土庫國小'}),[,w,h]=sheet.match(/viewBox="0 0 (\d+) (\d+)"/).map(Number);
  assert(h>wide.height,'legend rows add height');assert.match(sheet,new RegExp(`<rect width="${w}" height="${h}"`));
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8');
  assert.match(ui,/<label>線路顏色<select data-riser-color>\$\{options\(RISER_COLOR_MODES,riserColorMode\)\}<\/select><\/label>/);
  assert.match(ui,/colorMode:riserColorMode\}\):riserLayout\(devices,links,\{\.\.\.filters,expanded,overrides,colorMode:riserColorMode\}\)/);
});
test('riser lines do not overlap: each line has its own attach point and lane; a system filter hides nodes without that system',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  // 兩台交換器在同一樓層，各接 3 組不同類型的終端設備（每組一條線）、交換器之間另有上聯；另有一台擴大機接喇叭（廣播系統）。
  const pts=[{id:'core',code:'CORE',type:'網路交換器',floor:'1F',building:'A'},{id:'s1',code:'SW01',type:'PoE 交換器',floor:'1F',building:'A'},{id:'s2',code:'SW02',type:'24路POE集線器',floor:'1F',building:'A'},
    {id:'amp',code:'AMP01',type:'擴大機',floor:'1F',building:'A'},
    ...['網路攝影機','門口機','讀卡機'].flatMap((type,i)=>[{id:'a'+i,code:'CAM'+i,type,floor:'1F',building:'A'},{id:'b'+i,code:'CAM'+(i+10),type,floor:'2F',building:'A'}]),
    {id:'spk',code:'SPK01',type:'喇叭',floor:'1F',building:'A'},
    // B 棟：攝影機、喇叭接到 A 棟的交換器與擴大機，B 棟交換器上聯到 A 棟核心（跨建築物的線路經上方通道，不穿過 A 棟的線路）。
    {id:'s3',code:'SW03',type:'PoE 交換器',floor:'1F',building:'B'},{id:'x1',code:'CAM90',type:'網路攝影機',floor:'1F',building:'B'},{id:'x2',code:'CAM91',type:'門口機',floor:'1F',building:'B'},
    {id:'x3',code:'CAM92',type:'網路攝影機',floor:'2F',building:'B'},{id:'spk2',code:'SPK02',type:'喇叭',floor:'1F',building:'B'}];
  const devices=c.riserDevices([{content:'設備安裝',drawing_points:pts}]);
  const links=[...[0,1,2].flatMap(i=>[{id:'la'+i,from_equipment_id:'a'+i,to_equipment_id:'s1',cable_type:'網路線',system:'監視系統'},{id:'lb'+i,from_equipment_id:'b'+i,to_equipment_id:i%2?'s2':'s1',cable_type:'網路線',system:'監視系統'}]),
    {id:'u1',from_equipment_id:'s1',to_equipment_id:'core',cable_type:'光纖',system:'監視系統'},{id:'u2',from_equipment_id:'s2',to_equipment_id:'core',cable_type:'光纖',system:'監視系統'},
    {id:'u3',from_equipment_id:'s3',to_equipment_id:'core',cable_type:'光纖',system:'監視系統'},{id:'x1',from_equipment_id:'x1',to_equipment_id:'s1',cable_type:'網路線',system:'監視系統'},
    {id:'x2',from_equipment_id:'x2',to_equipment_id:'s2',cable_type:'網路線',system:'監視系統'},{id:'x3',from_equipment_id:'x3',to_equipment_id:'s3',cable_type:'網路線',system:'監視系統'},
    {id:'sp',from_equipment_id:'spk',to_equipment_id:'amp',cable_type:'喇叭線',system:'廣播系統'},{id:'sp2',from_equipment_id:'spk2',to_equipment_id:'amp',cable_type:'喇叭線',system:'廣播系統'}].map(l=>({row_version:1,status:'pending',quantity:1,...l}));
  // 任兩條線路不可有共線且重疊的線段（交叉可以，重疊不行）。
  const segments=layout=>layout.edges.flatMap(e=>e.points.slice(1).map((p,i)=>({id:e.id,a:e.points[i],b:p}))).filter(s=>s.a[0]!==s.b[0]||s.a[1]!==s.b[1]);
  const overlap=(s,t)=>{
    if(s.a[0]===s.b[0]&&t.a[0]===t.b[0]&&s.a[0]===t.a[0])return Math.min(Math.max(s.a[1],s.b[1]),Math.max(t.a[1],t.b[1]))-Math.max(Math.min(s.a[1],s.b[1]),Math.min(t.a[1],t.b[1]))>0;
    if(s.a[1]===s.b[1]&&t.a[1]===t.b[1]&&s.a[1]===t.a[1])return Math.min(Math.max(s.a[0],s.b[0]),Math.max(t.a[0],t.b[0]))-Math.max(Math.min(s.a[0],s.b[0]),Math.min(t.a[0],t.b[0]))>0;
    return false;
  };
  const assertNoOverlap=(layout,name)=>{
    const list=segments(layout);
    for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++)if(list[i].id!==list[j].id)assert(!overlap(list[i],list[j]),`${name}: ${list[i].id} overlaps ${list[j].id}`);
    for(const e of layout.edges)for(let i=1;i<e.points.length;i++)assert(e.points[i][0]===e.points[i-1][0]||e.points[i][1]===e.points[i-1][1],'orthogonal segment');
  };
  const riser=c.riserLayout(devices,links),topo=c.riserTopology(devices,links);
  assertNoOverlap(riser,'riser');assertNoOverlap(topo,'topology');
  assertNoOverlap(c.riserLayout(devices,links,{expanded:new Set([...riser.groups.keys()])}),'riser expanded');
  // 接到同一台交換器的線路，在交換器方框上各有不同的接點。
  const ends=layout=>layout.edges.filter(e=>e.to==='s1').map(e=>e.points.at(-1).join(','));
  assert.equal(new Set(ends(riser)).size,ends(riser).length);assert.equal(new Set(ends(topo)).size,ends(topo).length);
  // 跨建築物：經上方通道（每條線各一層，在標題與說明下方），不在 A 棟的樓層帶中橫穿。
  const crossEdges=riser.edges.filter(e=>['g:'+[...riser.groups.values()].find(g=>g.devices[0].code==='CAM90').key,'l:u3'].includes(e.id));
  assert.equal(crossEdges.length,2);for(const e of crossEdges)assert.equal(e.points.length,6);
  const channels=crossEdges.map(e=>e.points[2][1]);assert.equal(new Set(channels).size,2);for(const y of channels)assert(y<riser.TOP-riserGeo(c).title.up-8&&y>=80+(riser.headLines-1)*riserGeo(c).line,`channel ${y} sits above the floor bands, below the heading`);
  // 系統拓樸：連接埠標示各在自己的位置，不疊在一起。
  const portAt=topo.edges.flatMap(e=>e.ports||[]).map(p=>`${p.x},${p.y}`);assert.equal(new Set(portAt).size,portAt.length);
  // 選廣播系統：只畫擴大機與喇叭，不出現交換器（含名稱為「集線器」的交換器）及其他終端設備。
  for(const layout of [c.riserLayout(devices,links,{system:'廣播系統'}),c.riserTopology(devices,links,{system:'廣播系統'})]){
    assert.deepEqual(plain(layout.nodes.map(n=>n.code)),['AMP01']);
    assert.deepEqual(plain([...layout.groups.values()].flatMap(g=>g.devices.map(d=>d.code)).sort()),['SPK01','SPK02']);
    const svg=c.riserSvg(layout,{title:'測試'});assert(!/SW0\d|CORE/.test(svg),'no switch drawn for the broadcast system');
  }
  // 不篩選系統時仍畫出所有節點。
  assert.deepEqual(plain(riser.nodes.map(n=>n.code).sort()),['AMP01','CORE','SW01','SW02','SW03']);
  // 跨建築物線路很多時圖面往下移，上方通道不壓到標題與說明。
  const many=c.riserDevices([{content:'設備安裝',drawing_points:[{id:'core',code:'CORE',type:'網路交換器',floor:'1F',building:'A'},...Array.from({length:12},(_,i)=>({id:'n'+i,code:'SW'+(i+10),type:'PoE 交換器',floor:'1F',building:'B'+(i%3)}))]}]);
  const wide=c.riserLayout(many,Array.from({length:12},(_,i)=>({id:'w'+i,row_version:1,from_equipment_id:'n'+i,to_equipment_id:'core',cable_type:'光纖',status:'pending',quantity:1})));
  assert(wide.TOP>riserGeo(c).top(1,wide.headLines));for(const e of wide.edges)assert(Math.min(...e.points.map(p=>p[1]))>=80+(wide.headLines-1)*riserGeo(c).line,'channels stay below the heading');assertNoOverlap(wide,'many crossings');
});
test('riser line forms: fiber cores only for fiber, actual length kept, estimated length, via nodes, status and sub-items removed',()=>{
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8');
  // 預估長度、經過節點、施工狀態、施工子項目不再出現在線路表單（子項目與狀態依施工規劃清冊與設備施工進度）。
  for(const name of ['estimated_length','via','status','construction_item_ids'])assert(!new RegExp(`name="${name}"`).test(ui),`no ${name} field`);
  assert(!/預估長度（公尺）<input/.test(ui));assert(!/經過節點（選填）/.test(ui));
  assert.match(ui,/<label data-fiber-only \$\{cableType==='光纖'\?'':'hidden'\}>光纖芯數<input name="fiber_cores"/);
  // 單筆新增與在圖面上拉線共用同一組欄位（linkFields）。
  assert.equal(ui.match(/\$\{fiberCoresField\(/g).length,3,'batch, single/drawn and switch connection forms');
  assert.equal(ui.match(/actualLengthField\(l\)\}/g).length,2,'single/drawn and switch connection forms');
  assert.equal(ui.match(/fiber_cores:fiberCores\(form\)/g).length,4,'non-fiber lines save no cores (batch, single, drawn, switch connection)');
  assert.match(ui,/const cableType=event\.target\.closest\('\[name="cable_type"\]'\);if\(cableType\?\.form\)syncFiberFields\(cableType\.form\);/);
  assert.match(ui,/const workHint=l=>l\?`<p class="form-sync-hint span-all">\$\{esc\(`施工子項目：/,'only saved lines show their current sub-item and status');
  // 修改線路：子項目與狀態依清冊與進度（riserLinkPayload 保留儲存的值再重新計算），經過節點與預估長度沿用原值。
  assert.match(ui,/const link=riserLinkPayload\(l\|\|\{from_equipment_id:from,to_equipment_id:to,status:'pending'\},\{from_equipment_id:from,to_equipment_id:to,from_port:v\('from_port'\)/);
  assert.match(ui,/cable_no:cableNo,actual_length:v\('actual_length'\)\},plans,devices\);/);
  // 工程檢核的網路線長度只看實際長度。
  const c=load('../construction-v2.js','../construction-riser.js'),{devices,links}=riserFixture(c);
  const long=[{...links[0],estimated_length:120},...links.slice(1)];assert(!c.riserChecks(devices,long).some(x=>x.title.startsWith('網路線長度')));
  assert(c.riserChecks(devices,[{...links[0],actual_length:95},...links.slice(1)]).some(x=>x.title.startsWith('網路線長度')));
});
test('riser Excel export lets users pick columns; picked columns keep the list order',()=>{
  const c=load('../construction-v2.js','../construction-riser.js'),columns=vm.runInContext('RISER_LINK_COLUMNS',c);
  assert(!columns.some(([,label])=>/經過節點|預估長度/.test(label)));
  assert.deepEqual(plain(c.riserExportColumns(['note','from','to']).map(([key])=>key)),['from','to','note']);
  assert.equal(c.riserExportColumns(null).length,columns.length);assert.equal(c.riserExportColumns(['bogus']).length,columns.length);
  const plans=[{id:'p',content:'設備安裝',items:[],drawing_points:[{id:'c1',code:'CAM1'},{id:'sw',code:'SW1',type:'PoE 交換器'}]}],devices=c.riserDevices(plans);
  const links=c.riserEffectiveLinks([{id:'l',from_equipment_id:'c1',to_equipment_id:'sw',cable_type:'光纖',fiber_cores:6,quantity:1,actual_length:12.5,status:'pending',note:'走廊'}],plans,devices);
  assert.deepEqual(plain(c.riserLinkSheetRows(links,devices,plans,c.riserExportColumns(['note','fiber_cores','from','to']))),[['CAM1','SW1',6,'走廊']]);
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8');
  assert.match(ui,/<legend>選擇要匯出的欄位<\/legend>\$\{RISER_LINK_COLUMNS\.map\(\(\[key,label\]\)=>`<label class="construction-item-check"><input type="checkbox" data-export-column value="\$\{key\}"/);
  assert.match(ui,/data-riser-export="xlsx" \$\{chosen\.size\?'':'disabled'\}>匯出 Excel<\/button>/);
  assert.match(ui,/if\(riserExportKeys&&!riserExportKeys\.length\)throw Error\('請至少勾選一個要匯出的欄位。'\);/);
});
test('riser cable list sorts by cable number, from or to device code, naturally, blanks last, only on screen',()=>{
  const c=load('../construction-v2.js','../construction-riser.js');
  const plans=[{id:'p',content:'設備安裝',items:[],drawing_points:[{id:'c2',code:'CAM2'},{id:'c10',code:'CAM10'},{id:'c9',code:'CAM9'},
    {id:'sw5',code:'SW05',type:'PoE 交換器'},{id:'sw1',code:'SW01',type:'核心交換器'},{id:'sw2',code:'SW02',type:'核心交換器'}]}];
  const devices=c.riserDevices(plans);
  const raw=[
    {id:'u1',from_equipment_id:'sw5',to_equipment_id:'sw1',cable_no:null},   // SW05-1
    {id:'a',from_equipment_id:'c10',to_equipment_id:'sw5',cable_no:null,to_port:'P10'},
    {id:'f',from_equipment_id:'c9',to_equipment_id:'sw5',cable_no:'F-01',to_port:'P9'},
    {id:'g',from_equipment_id:'gone',to_equipment_id:'sw5',cable_no:null},   // 已移除的設備：沒有編號
    {id:'b',from_equipment_id:'c2',to_equipment_id:'sw5',cable_no:null,to_port:'P2'},
    {id:'u2',from_equipment_id:'sw5',to_equipment_id:'sw2',cable_no:null},   // SW05-2
  ];
  const links=c.riserEffectiveLinks(raw,plans,devices),ids=sort=>plain(c.riserSortLinks(links,devices,sort).map(l=>l.id));
  assert.deepEqual(ids(null),['u1','a','f','g','b','u2']);
  assert.deepEqual(ids({key:'bogus',direction:'asc'}),['u1','a','f','g','b','u2']);
  // CAM2 在 CAM10 之前；沒有編號的（已移除設備）不論方向都排最後。
  assert.deepEqual(ids({key:'cable_no',direction:'asc'}),['b','a','f','u1','u2','g']);
  assert.deepEqual(ids({key:'cable_no',direction:'desc'}),['u2','u1','f','a','b','g']);
  assert.deepEqual(ids({key:'from',direction:'asc'}),['b','f','a','u1','u2','g']);
  // 終點相同時依連接埠（P2、P9、P10），沒有連接埠的排在後面。
  assert.deepEqual(ids({key:'to',direction:'asc'}),['u1','u2','b','f','a','g']);
  assert.deepEqual(ids({key:'to',direction:'desc'}),['a','f','b','g','u2','u1']);
  assert.deepEqual(plain(links.map(l=>l.id)),['u1','a','f','g','b','u2']);
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8'),css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
  assert.match(ui,/<thead><tr>\$\{head\.cable_no\}<th>系統<\/th>\$\{head\.from\}\$\{head\.to\}<th>線材／規格<\/th>/);
  assert.match(ui,/<label>排序<select data-link-sort>/);
  // 預設依線路編號小→大；排序選單沒有「預設順序」空白選項。
  assert.match(ui,/let riserColorMode='node',riserExportKeys=null,riserLinkSort=\{key:'cable_no',direction:'asc'\};/);
  assert.match(ui,/\[`\$\{key\}:desc`,`\$\{name\}（大→小）`\]\]\),linkSortValue\(\)\)\}<\/select>/);
  assert.doesNotMatch(ui,/預設順序/);
  assert.match(ui,/riserLinkSort=\{key,direction:riserLinkSort\?\.key===key&&riserLinkSort\.direction==='asc'\?'desc':'asc'\};updateLinkTable\(key\);/);
  assert.match(css,/:is\(\.riser-dialog, \.project-roster\) \.roster-table th > \.table-sort-button \{/);
});
test('roster adds devices from other main items with the same identity and details, skipping devices already listed',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const plans=[
    {id:'pipe',content:'配管作業',drawing_points:[{id:'c1',code:'CAM1',name:''},{id:'s1',code:'SPK1',name:'行政大樓-SPK1',name_source:'auto',type:'廣播喇叭',building:'行政大樓'}]},
    {id:'inst',content:'設備安裝',drawing_points:[{id:'c1',code:'CAM1',name:'停車場攝影機',type:'網路攝影機',model:'IPC-1',building:'活動中心',floor:'1F',note:'高處'},{id:'c2',code:'cam2',name:'走廊',floor:'2F'}]},
    {id:'net',content:'網路佈線',drawing_points:[{id:'c2',code:'CAM2'}]},
  ];
  // 各欄取第一個有值的主項目；同編號（不分大小寫）已在目前主項目的設備不列出。
  assert.deepEqual(plain(c.rosterOtherPlanDevices(plans,plans[2])),[
    {point:{code:'CAM1',id:'c1',name:'停車場攝影機',type:'網路攝影機',model:'IPC-1',building:'活動中心',floor:'1F',note:'高處'},plans:['配管作業','設備安裝']},
    {point:{code:'SPK1',id:'s1',name:'行政大樓-SPK1',name_source:'auto',type:'廣播喇叭',building:'行政大樓'},plans:['配管作業']},
  ]);
  assert.deepEqual(plain(c.rosterOtherPlanDevices(plans,plans[0])),[{point:{code:'cam2',id:'c2',name:'走廊',floor:'2F'},plans:['設備安裝','網路佈線']}]);
  assert.deepEqual(plain(c.rosterOtherPlanDevices([plans[0]],plans[0])),[]);
  // 寫入沿用批次建立設備的伺服器流程（只加入目前主項目）；子項目都適用全部時不提供指派，避免其他子項目變成未指派。
  const ui=readFileSync(new URL('../construction-roster.js',import.meta.url),'utf8');
  assert.match(ui,/operation:'batch_construction_roster',payload:\{project_id:projectId,plans:\[current\.id\],versions:versions\(\),points,assign_item_id:item\?\.id\|\|null\}/);
  assert.match(ui,/const assign=planUsesAssignment\(current\)\?/);
  assert.match(ui,/batchForm\(current\)\+singleForm\(current\)\+fromPlansPanel\(current\)\+wiringPanel\(\)\+importPanel\(\)/);
});
test('roster site sync selection: writable devices selected by default, unchecked codes excluded case-insensitively',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const rows=[{code:'CAM20',action:'insert'},{code:'CAM21',action:'fill'},{code:'CAM22',action:'unchanged'},{code:'CAM23',action:'skipped'},{code:'SPK01',action:'insert'}];
  const all=c.siteSyncSelection(rows,new Set());
  assert.deepEqual([...all.codes],['CAM20','CAM21','SPK01']);assert.equal(all.insert,2);assert.equal(all.fill,1);assert.equal(all.writable,3);
  const some=c.siteSyncSelection(rows,new Set(['cam20','cam22']));
  assert.deepEqual([...some.codes],['CAM21','SPK01']);assert.equal(some.insert,1);assert.equal(some.writable,3);
});
test('roster site sync: network cable number and cabinet come from the riser and only fill blanks',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  // 新增的設備寫入有值的欄位；補空白的設備只寫入 fields 列出的欄位（案場已填的網路線號不覆寫）。
  const rows=[{code:'CAM10',action:'insert',network_cable_no:'CAM10',cabinet:'RK01'},{code:'CAM11',action:'insert',network_cable_no:'CAM11',cabinet:null},
    {code:'CAM12',action:'fill',network_cable_no:'CAM12',cabinet:'RK01',fields:['cabinet']},{code:'SW03',action:'fill',network_cable_no:'SW03-1、SW03-2',cabinet:null,fields:['network_cable_no']},
    {code:'CAM13',action:'unchanged',network_cable_no:'CAM13',cabinet:'RK01',fields:[]}];
  const all=c.siteSyncSelection(rows,new Set());
  assert.equal(all.cable,3);assert.equal(all.cabinet,2);
  const some=c.siteSyncSelection(rows,new Set(['cam10','sw03']));
  assert.equal(some.cable,1);assert.equal(some.cabinet,1);
  const labels=vm.runInContext('SITE_SYNC_FIELDS',c);assert.equal(labels.network_cable_no,'網路線號');assert.equal(labels.cabinet,'機櫃');
  // 資料庫：只取代同步函式（同參數、同權限），網路線號與機櫃只補空白，新增時一併寫入；不新增資料表或欄位。
  const sql=readFileSync(new URL('../supabase/migrations/20261213100000_roster_site_sync_cable_cabinet.sql',import.meta.url),'utf8');
  assert.match(sql,/CREATE OR REPLACE FUNCTION public\.sync_construction_roster_site_v1\(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb\)/);
  assert.match(sql,/SET search_path TO ''/);
  assert.match(sql,/if btrim\(coalesce\(v_existing\.network_cable_no,''\)\)='' and d\.cable_no is not null then/);
  assert.match(sql,/if btrim\(coalesce\(v_existing\.cabinet,''\)\)='' and d\.cabinet is not null then/);
  assert.match(sql,/insert into public\.site_devices\([^)]*network_cable_no,cabinet,status/);
  assert.match(sql,/grant execute on function public\.sync_construction_roster_site_v1\(uuid,uuid,jsonb\) to service_role;/);
  assert.doesNotMatch(sql,/create table|alter table|drop /i);
});

test('roster device list sorts by column (header buttons and sort menu), natural order with blanks last',()=>{
  const c=load('../construction-v2.js','../construction-equipment.js','../construction-roster.js');
  const pts=[{code:'CAM10',name:'10樓',type:''},{code:'CAM2',name:'2樓',type:'攝影機'},{code:'SW01',name:'',type:'PoE 交換器'},{code:'CAM1',name:'2樓',type:'攝影機'}];
  const value=(p,key)=>p[key];
  const codes=list=>[...list].map(p=>p.code).join(',');
  // 未選擇排序（或不支援的欄位）：維持清冊原本的順序。
  assert.equal(codes(c.rosterSortPoints(pts,null,value)),'CAM10,CAM2,SW01,CAM1');
  assert.equal(codes(c.rosterSortPoints(pts,{key:'bogus',direction:'asc'},value)),'CAM10,CAM2,SW01,CAM1');
  // 設備編號自然排序：CAM2 在 CAM10 之前；大→小反向。
  assert.equal(codes(c.rosterSortPoints(pts,{key:'code',direction:'asc'},value)),'CAM1,CAM2,CAM10,SW01');
  assert.equal(codes(c.rosterSortPoints(pts,{key:'code',direction:'desc'},value)),'SW01,CAM10,CAM2,CAM1');
  // 數字依大小（2樓在10樓之前）；沒有值的排最後（兩個方向都是）；相同值依設備編號。
  assert.equal(codes(c.rosterSortPoints(pts,{key:'name',direction:'asc'},value)),'CAM1,CAM2,CAM10,SW01');
  assert.equal(codes(c.rosterSortPoints(pts,{key:'type',direction:'desc'},value)),'SW01,CAM2,CAM1,CAM10');
  assert.equal(pts[0].code,'CAM10','排序不改動清冊資料');
  assert.deepEqual([...vm.runInContext('ROSTER_SORTS',c)].map(([key])=>key),['code','name','type','building','floor','wiring','item']);
  // 畫面：表頭排序按鈕與表格上方的排序選單；排序只重畫表格。
  const src=readFileSync(new URL('../construction-roster.js',import.meta.url),'utf8');
  for(const key of ['code','name','type','building','floor','item'])assert.match(src,new RegExp(`sortHead\\('${key}'\\)`));
  assert.match(src,/showWiring\?sortHead\('wiring'\):''/);
  assert.match(src,/<select data-roster-sort>/);
  assert.match(src,/data-roster-list><table class="roster-table">/);
  assert.match(src,/target\.hasAttribute\('data-roster-sort-key'\)[^\n]*updateListTable\(key\)/);
  assert.match(src,/event\.target\.matches\('\[data-roster-sort\]'\)[^\n]*updateListTable\(\)/);
  const css=readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8');
  assert.match(css,/:is\(\.riser-dialog, \.project-roster\) \.roster-table th > \.table-sort-button \{/);
  assert.match(css,/:is\(\.riser-link-sort-bar, \.roster-sort-bar\) \{ justify-content:space-between; \}/);
});