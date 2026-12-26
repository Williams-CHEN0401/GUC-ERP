import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// 影音設備（例如 ATEN VS1828KIT：1 台分配器＋8 台接收器）：類型與圖示、自動配線、傳輸距離檢核、昇位圖與拓樸的顏色與樓層標示。
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const plain=value=>JSON.parse(JSON.stringify(value));
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
function load(){
  const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,uid:()=>'id',state:{},canModule:()=>true});
  for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(read(file),c);
  return c;
}
const B='活動中心';
const point=(id,code,type,floor,extra={})=>({id,code,type,building:B,floor,...extra});
const MON=[1,2,3,4,5,6,7].map(i=>point('m'+i,'MON0'+i,'螢幕',i<5?'1F':'2F')),PJ=point('pj','PJ01','投影機','2F');
const RX=[1,2,3,4,5,6,7,8].map(i=>point('r'+i,'RX0'+i,'影像接收器',i<5?'1F':'2F',{model:'VE1821R'}));
const VS=point('vs','VS01','影像分配器','1F',{model:'VS1828KIT-AT-A'}),NB=point('nb','NB01','筆記型電腦','1F'),SW=point('sw','SW01','PoE 交換器','1F');
const line=(from,to,more={})=>({id:`${from}-${to}`,from_equipment_id:from,to_equipment_id:to,cable_type:'網路線',cable_spec:'CAT.6',quantity:1,status:'pending',system:'影音系統',cable_no:null,actual_length:null,...more});
const hdmi={cable_type:'訊號線',cable_spec:'HDMI'};
const shows=[...MON,PJ];
const wired=(length=20)=>[line('vs','nb',hdmi),...RX.map(r=>line(r.id,'vs',{actual_length:length})),...shows.map((d,i)=>line(d.id,RX[i].id,hdmi))];
const setup=(points,links=[])=>{const c=load(),plans=[{id:'p',content:'影音設備安裝',items:[],drawing_points:points}],devices=c.riserDevices(plans);return {c,plans,devices,links};};
const titles=list=>plain(list.map(x=>`${x.level}｜${x.title}`));

test('AV device types get their own icon and signal role; network switches and cameras keep theirs',()=>{
  const c=load();
  const expected={'筆記型電腦':['laptop','source'],'簡報筆電':['laptop','source'],'影像分配器':['av-splitter','splitter'],'HDMI 分配器':['av-splitter','splitter'],'HDMI switch':['av-splitter','splitter'],
    '影像接收器':['av-receiver','receiver'],'HDMI 延長器':['av-receiver','receiver'],'螢幕':['display','display'],'電視':['display','display'],'監控螢幕':['display','display'],'投影機':['projector','display']};
  for(const [type,[icon,role]] of Object.entries(expected)){assert.equal(c.equipmentTypeIconKey(type),icon,type);assert.equal(c.equipmentAvRole(type),role,type);}
  for(const [type,icon] of Object.entries({'網路交換器':'switch','影像監控 PoE Switch':'poe-switch','監視攝影機':'camera','閉路電視':'camera','廣播分配器':'speaker','錄影主機':'nvr'})){assert.equal(c.equipmentTypeIconKey(type),icon,type);assert.equal(c.equipmentAvRole(type),'',type);}
  for(const type of ['筆記型電腦','影像分配器','影像接收器','螢幕','投影機'])assert.ok(vm.runInContext('EQUIPMENT_TYPE_SUGGESTIONS',c).includes(type),type+' is suggested');
  // 分配器與接收器是線路匯集點；螢幕、投影機、筆電不是。
  assert.deepEqual(['影像分配器','影像接收器','螢幕','投影機','筆記型電腦'].map(t=>c.isWiringNodeType(t)),[true,true,false,false,false]);
  // 承攬項目分類（案場同步用）不變：影音設備沒有對應的承攬項目。
  assert.deepEqual(['影像分配器','影像接收器','螢幕','投影機','筆記型電腦'].map(t=>c.equipmentIconKey(t)),['','','','','']);
  // 舊版 iOS Safari 不支援 lookbehind，會讓整支程式無法載入。
  for(const file of ['../construction-v2.js','../construction-riser.js'])assert.doesNotMatch(read(file),/\(\?<[!=]/);
});
test('auto wiring never sends AV devices to a network switch: receivers go to the splitter, screens pick a receiver',()=>{
  const {c,devices}=setup([NB,VS,...MON,PJ,...RX,SW,point('cam','CAM01','監視攝影機','1F')]);
  const plan=c.riserAutoWiringPlan(devices,[]),pick=list=>list.map(r=>[r.device.code,r.candidates.map(n=>n.code).join(','),r.system]);
  assert.deepEqual(plain(pick(plan.auto)),[['CAM01','SW01','監視系統'],...RX.map(r=>[r.code,'VS01','影音系統'])]);
  // 顯示設備列出同樓層的接收器，由使用者選擇。
  assert.deepEqual(plain(pick(plan.choose)),[...MON.map(m=>[m.code,m.floor==='1F'?'RX01,RX02,RX03,RX04':'RX05,RX06,RX07,RX08','影音系統']),['PJ01','RX05,RX06,RX07,RX08','影音系統']]);
  assert.deepEqual(plain(plan.source.map(r=>r.device.code)),['NB01']);assert.deepEqual(plain(plan.node),[]);
  for(const r of [...plan.auto,...plan.choose])if(r.device.code!=='CAM01')assert.ok(!r.candidates.some(n=>n.code==='SW01'),r.device.code);
  // 影像切換器（HDMI switch）不是攝影機的目的地。
  const hub=setup([point('h','HS01','HDMI switch','1F'),point('cam','CAM01','監視攝影機','1F')]);
  assert.deepEqual(plain(hub.c.riserAutoWiringPlan(hub.devices,[]).node.map(r=>r.device.code)),['CAM01']);
});
test('receivers already showing on a screen are not offered again, and are still wired to the splitter themselves',()=>{
  const {c,devices}=setup([VS,...RX.slice(0,2),...MON.slice(0,3)]);
  const plan=c.riserAutoWiringPlan(devices,[line('m1','r1',hdmi)]);
  assert.deepEqual(plain(plan.auto.map(r=>r.device.code)),['RX01','RX02']);
  // 只剩一台接收器時也不自動勾選（避免兩台螢幕都接到同一台）。
  assert.deepEqual(plain(plan.choose.map(r=>[r.device.code,r.candidates.map(n=>n.code).join(','),r.auto])),[['MON02','RX02',false],['MON03','RX02',false]]);
  const full=c.riserAutoWiringPlan(devices,[line('m1','r1',hdmi),line('m2','r2',hdmi),line('r1','vs'),line('vs','r2')]);
  assert.deepEqual(plain([full.auto.length,full.choose.length,full.node.map(r=>r.device.code)]),[0,0,['MON03']]);
  // 沒有登錄接收器時（簡化畫法），顯示設備直接接分配器。
  const simple=setup([VS,...MON.slice(0,2)]);
  assert.deepEqual(plain(simple.c.riserAutoWiringPlan(simple.devices,[]).auto.map(r=>[r.device.code,r.candidates[0].code])),[['MON01','VS01'],['MON02','VS01']]);
  assert.equal(c.riserReceiverTwice(['r1','r2','r1'],devices),'RX01');assert.equal(c.riserReceiverTwice(['r1','r2','vs','vs'],devices),'');
  const ui=read('../construction-roster.js');
  assert.match(ui,/riserReceiverTwice\(chosen\.map\(\(\[,d\]\)=>d\.target\),wiring\.devices\)/);assert.match(ui,/target:r\.auto\?r\.candidates\[0\]\.id:''/);
});
test('AV cable distance follows the device model instead of the 90 m network rule',()=>{
  const {c,devices}=setup([NB,VS,...MON,PJ,...RX]),check=links=>c.riserChecks(devices,links).filter(x=>/影音|影像|HDMI|90 公尺/.test(x.title));
  assert.deepEqual(titles(check(wired(40))),['ok｜影音傳輸距離']);
  assert.deepEqual(titles(check(wired(45))),['pending｜影音線路超過 4K 距離（待確認）']);
  const far=check(wired(95));
  assert.deepEqual(titles(far),['warn｜影音線路超過最遠距離'],'the 90 m rule is not reported on top');
  assert.match(far[0].detail,/RX01→VS01 95 公尺.*ATEN VS1828KIT 用 CAT\.6 最遠 4K 40、1080p 50 公尺/);
  const blank=check(wired(null));assert.deepEqual(titles(blank),['pending｜影音線路未填實際長度']);assert.match(blank[0].detail,/^8 條/);
  // CAT.5e 較短；線材規格待設定時以 CAT.5e 計算並說明。
  assert.deepEqual(titles(check([line('r1','vs',{cable_spec:'CAT.5e',actual_length:36})])),['warn｜影音線路超過最遠距離']);
  assert.match(check([line('r1','vs',{cable_spec:'',actual_length:32})])[0].detail,/以 CAT\.5e 計算/);
  // HDMI 線最長 3 公尺。
  assert.deepEqual(titles(check([line('vs','nb',{...hdmi,actual_length:5})])),['warn｜HDMI 線超過最遠距離']);
  assert.deepEqual(titles(check([line('vs','nb',{...hdmi,actual_length:3})])),[]);
});
test('unknown AV models are reported as unknown, never judged with another model’s limits',()=>{
  const {c,devices}=setup([point('vs','VS09','影像分配器','1F',{model:'OTHER-8'}),point('r1','RX09','影像接收器','1F')]);
  const list=c.riserChecks(devices,[line('r1','vs',{actual_length:95})]).filter(x=>/影音|90 公尺/.test(x.title));
  assert.deepEqual(titles(list),['warn｜網路線長度超過 90 公尺（待確認）','unknown｜影音傳輸距離']);assert.match(list[1].detail,/RX09、VS09/);
});
test('AV mistakes are flagged: RJ-45 into a network switch, reversed ends, one receiver feeding two screens',()=>{
  const {c,devices}=setup([NB,VS,...MON,...RX,SW]),find=(links,text)=>c.riserAvChecks(devices,links).items.find(x=>x.title.includes(text));
  assert.equal(find([line('vs','sw')],'網路交換器').level,'warn');assert.match(find([line('r1','sw')],'網路交換器').detail,/不是網路埠/);
  // 智慧電視、筆電接網路是正常用途。
  assert.equal(find([line('m1','sw'),line('nb','sw')],'網路交換器'),undefined);
  assert.match(find([line('nb','vs',hdmi)],'相反').detail,/NB01→VS01/);assert.equal(find(wired(),'相反'),undefined);
  assert.match(find([line('m1','r1',hdmi),line('m2','r1',hdmi)],'多台顯示設備').detail,/RX01 2 台/);
  const other=setup([point('vs','VS09','影像分配器','1F'),SW]);assert.equal(other.c.riserAvChecks(other.devices,[line('vs','sw')]).items[0].level,'pending','AV over IP models may use a switch');
});
test('projects without AV devices get exactly the same checks as before',()=>{
  const {c,devices}=setup([SW,point('cam','CAM01','監視攝影機','1F')]),links=[line('cam','sw',{actual_length:95})],av=c.riserAvChecks(devices,links);
  assert.equal(av.items.length,0);assert.equal(av.measured.size,0);
  assert.ok(titles(c.riserChecks(devices,links)).includes('warn｜網路線長度超過 90 公尺（待確認）'));
});
test('the whole VS1828KIT set shares one color, so eight receivers no longer repeat the palette',()=>{
  const {c,devices}=setup([NB,VS,...MON,PJ,...RX]),links=wired(),colors=c.riserNodeColors(devices,links);
  for(const r of RX)assert.equal(colors.get(r.id),colors.get('vs'),r.code);
  assert.notEqual(colors.get('nb'),colors.get('vs'));
  for(const view of ['riserTopology','riserLayout']){
    const layout=c[view](devices,links),svg=c.riserSvg(layout,{title:'測試'}),legend=svg.slice(svg.indexOf('data-riser-legend'));
    assert.match(legend,/>NB01<\/text>/);assert.match(legend,/>VS01<\/text>/);assert.doesNotMatch(legend,/>RX0\d<\/text>/,view);
    assert.match(svg,/→RX08 訊號線 HDMI/,'labels still name the receiver');
  }
  // 筆電在最上層，其下為分配器、接收器、顯示設備。
  assert.equal(c.riserTopology(devices,links).bands.length,4);
});
test('floor labels are drawn above the lines with a backing, and do not block clicks',()=>{
  const {c,devices}=setup([NB,VS,...MON,PJ,...RX]),svg=c.riserSvg(c.riserLayout(devices,wired()),{title:'測試'});
  const label=svg.indexOf('>1F</text>'),lastLine=svg.lastIndexOf('<polyline'),firstBox=svg.indexOf('data-riser-box');
  assert.ok(label>lastLine&&label<firstBox,'label is after the lines and before the boxes');assert.equal(svg.split('>1F</text>').length,2,'drawn once');
  assert.match(svg,/<g pointer-events="none"><rect x="10" y="\d+" width="\d+" height="30" fill="#(?:f7f6ef|fbfaf5)"\/><text x="14"/);
});
