// 昇位圖：樓層帶與棟別標題跟著方框的實際位置、圖面大小依內容伸縮、在圖上從一個圖塊拉線到另一個圖塊。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const plain=v=>JSON.parse(JSON.stringify(v));
const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,uid:()=>'id',state:{},canModule:()=>true});
for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(read(file),c);
const sw=(id,building,floor,name='')=>({id,code:id.toUpperCase(),name,type:'PoE 交換器',building,floor}),cam=(n,building,floor)=>({id:'c'+n,code:'CAM'+String(n).padStart(2,'0'),type:'監視攝影機',building,floor});
const setup=points=>c.riserDevices([{content:'監視器裝設',drawing_points:points}]);
const link=(from,to,extra={})=>({id:from+'-'+to,row_version:1,from_equipment_id:from,to_equipment_id:to,cable_type:'網路線',status:'pending',quantity:1,...extra});
// 比照使用者的圖面：日善樓 2F、至真樓 1F、活動中心 2F 與 1F、明德樓 1F 四台。
const SITE=[sw('sw01','日善樓','2F'),sw('sw06','至真樓','1F'),sw('sw07','活動中心','2F'),sw('sw08','活動中心','1F'),...['sw02','sw03','sw04','sw05'].map(id=>sw(id,'明德樓','1F'))];
const SITE_LINKS=[link('sw08','sw01'),link('sw03','sw01'),link('sw05','sw01'),link('sw06','sw05'),link('sw07','sw08')];
const devices=setup(SITE),build=(overrides={},options={})=>c.riserLayout(devices,SITE_LINKS,{overrides,...options});
const band=(l,floor)=>l.bands.find(b=>b.floor===floor),title=(l,text)=>l.titles.find(t=>t.text===text);
const within=(l,id)=>{const b=l.boxes.get(id),f=band(l,b.band);return b.y>=f.y&&b.y+b.h<=f.y+f.h;};
const contiguous=l=>l.bands.every((b,i)=>b.h>=40&&(!i||b.y===l.bands[i-1].y+l.bands[i-1].h));

test('automatic layout is unchanged: same floor bands, building titles and sheet size as before',()=>{
  const l=build();
  assert.deepEqual(plain(l.bands),[{floor:'2F',y:104,h:112},{floor:'1F',y:216,h:304}]);
  assert.deepEqual(plain(l.titles.map(t=>[t.text,t.x,t.y])),plain(l.buildings.map((b,i)=>[b,i*600+90,l.TOP-8])));
  assert.deepEqual([l.width,l.height],[4*600+60,216+304+120]);for(const b of l.boxes.values())assert(within(l,b.id)&&!b.offBand,b.id);
  // 展開的群組與換行加高的方框、只有終端設備的樓層也相同：第一條樓層帶由 TOP 開始，每條相接，最後一條涵蓋最低的方框。
  const many=setup([...SITE,...Array.from({length:7},(_,i)=>cam(i+1,'日善樓','3F')),cam(20,'至真樓','1F')]),wires=[...SITE_LINKS,...Array.from({length:7},(_,i)=>link('c'+(i+1),'sw01'))];
  const auto=c.riserLayout(many,wires),key=[...auto.groups.keys()][0],open=c.riserLayout(many,wires,{expanded:new Set([key])});
  for(const x of [auto,open]){assert.equal(x.bands[0].y,x.TOP);assert(contiguous(x));assert.equal(x.height,x.bands.at(-1).y+x.bands.at(-1).h+120);assert.equal(x.width,2460);for(const b of x.boxes.values())assert(within(x,b.id),b.id);}
  assert.deepEqual(plain(auto.bands.map(b=>b.h)),[112,112,304]);
});
test('floor label, divider and background follow the boxes after they are moved',()=>{
  const auto=build(),floor1=['sw06','sw08','sw02','sw03','sw04','sw05'],down=Object.fromEntries(floor1.map(id=>[id,{dx:0,dy:160}])),l=build(down);
  assert.equal(band(l,'1F').y,band(auto,'1F').y+160,'1F starts where its boxes start');assert.equal(band(l,'2F').y,band(auto,'2F').y);assert(contiguous(l));
  for(const b of l.boxes.values())assert(within(l,b.id),b.id);
  // 使用者的情況：同一樓層只有一台往下拉到原本的底色範圍外，底色要延伸到那一台。
  const far=build({sw08:{dx:0,dy:560}});assert(within(far,'sw08'),'the band reaches the box moved below the sheet');assert.equal(band(far,'1F').y,band(auto,'1F').y);
  const svg=c.riserSvg(l,{title:'驗證'}),f=band(l,'1F');
  assert.match(svg,new RegExp(`<rect x="0" y="${f.y}" width="\\d+" height="${f.h}"`));assert.match(svg,new RegExp(`<text x="14" y="${f.y+30}" font-size="22"[^>]*>1F</text>`));
  // 整個 2F 往上靠近 1F 時，分隔線在兩層方框之間，不穿過方框。
  const tight=build({sw01:{dx:0,dy:44},sw07:{dx:0,dy:44}}),edge=band(tight,'1F').y;
  assert(edge>=tight.boxes.get('sw01').y+50&&edge<=tight.boxes.get('sw02').y,'divider stays between the two floors');
});
test('floors swapped by the user are labelled in their actual order; a box that cannot fit its own floor is tagged',()=>{
  const l=build(Object.fromEntries(['sw01','sw07'].map(id=>[id,{dx:0,dy:600}])));
  assert.deepEqual(plain(l.bands.map(b=>b.floor)),['1F','2F']);assert(contiguous(l));for(const b of l.boxes.values())assert(within(l,b.id),b.id);
  // 一台 1F 設備被放到 2F 的高度：其他設備的樓層不受影響，這一台旁邊標示實際樓層，避免誤認為 2F。
  const mixed=build({sw06:{dx:0,dy:-112}}),odd=mixed.boxes.get('sw06');
  assert.deepEqual(plain(mixed.bands.map(b=>b.floor)),['2F','1F']);assert.equal(band(mixed,'1F').y,band(build(),'1F').y);assert.equal(odd.offBand,true);
  assert.deepEqual([...mixed.boxes.values()].filter(b=>b.offBand).map(b=>b.id),['sw06']);
  assert.match(c.riserSvg(mixed,{title:'t'}),/data-riser-floor-tag=""[^>]*>1F</);assert.doesNotMatch(c.riserSvg(build(),{title:'t'}),/data-riser-floor-tag/);
});
test('building titles follow their boxes and never cover each other or a box',()=>{
  const auto=build(),x=id=>auto.boxes.get(id).x,l=build({sw06:{dx:-296,dy:0}});
  assert.equal(title(l,'至真樓').x,l.boxes.get('sw06').x);assert.equal(title(l,'日善樓').x,title(auto,'日善樓').x);assert.equal(title(l,'活動中心').x,title(auto,'活動中心').x);
  // 一棟有多台時對齊最左邊的一台。
  const right=build({sw07:{dx:80,dy:0}});assert.equal(title(right,'活動中心').x,x('sw08'));
  // 兩棟排在同一欄：標題並排。
  const stacked=build({sw06:{dx:x('sw01')-x('sw06'),dy:0}}),a=title(stacked,'日善樓'),b=title(stacked,'至真樓'),[p,q]=a.x<=b.x?[a,b]:[b,a];
  assert(q.x>=p.x+c.riserTextWidth(p.text,13,true),'titles side by side');
  // 方框拉到最上方時標題讓到旁邊；第一層整個往下移時標題跟著往下。
  const top=build({sw01:{dx:0,dy:-200}}),box=top.boxes.get('sw01'),t=title(top,'日善樓');assert(t.x>=box.x+box.w||t.x+c.riserTextWidth(t.text,13,true)<=box.x);
  const lower=build(Object.fromEntries([...auto.boxes.keys()].map(id=>[id,{dx:0,dy:80}])));assert.equal(title(lower,'日善樓').y,title(auto,'日善樓').y+80);
});
test('sheet size fits the adjusted content: it shrinks when boxes are brought together and grows when they are moved out',()=>{
  const auto=build(),pull=Object.fromEntries(['sw07','sw08'].map(id=>[id,{dx:-840,dy:0}])),near=Object.fromEntries(['sw02','sw03','sw04','sw05'].map(id=>[id,{dx:-300,dy:0}]));
  const l=build({...pull,...near}),right=Math.max(...[...l.boxes.values()].map(b=>b.x+b.w));
  assert(l.width<auto.width&&l.width>=right+60,'no empty strip left on the right');assert(l.width<=right+120);
  const out=build({sw05:{dx:900,dy:400}}),b=out.boxes.get('sw05');assert(out.width>=b.x+b.w+60&&out.height>=b.y+b.h+120);assert(out.height>auto.height);
});
test('topology layers follow the boxes the same way and stay unchanged without adjustments',()=>{
  const auto=c.riserTopology(devices,SITE_LINKS),l=c.riserTopology(devices,SITE_LINKS,{overrides:Object.fromEntries(['sw08','sw03','sw05'].map(id=>['topo:'+id,{dx:0,dy:64}]))});
  assert.equal(auto.bands[0].y,auto.TOP);assert(contiguous(auto));assert.equal(auto.height,auto.bands.at(-1).y+auto.bands.at(-1).h+120);
  const second=x=>x.bands.find(b=>b.floor==='第 2 層');assert.equal(second(l).y,second(auto).y+64);assert(contiguous(l));assert.equal(l.titles.length,0);
});
test('releasing a dragged box refits the drawing unless the user has zoomed or panned',()=>{
  const ui=read('../construction-riser.js');
  assert.doesNotMatch(ui,/if\(d\.direct\)viewer\.autoFit=false/,'dragging a box no longer turns automatic fitting off');
  assert.match(ui,/if\(viewer\.autoFit\)\{riserFit\(\);return;\}/);assert.match(ui,/if\(!start\.moved\)\{start\.moved=true;viewer\.autoFit=false;/,'panning keeps the chosen view');
});
test('a drawn line always runs from the downstream end to the upstream end, whichever way it was dragged',()=>{
  const d=setup([...SITE,cam(1,'至真樓','1F'),cam(2,'至真樓','1F'),{id:'vs',code:'VS01',type:'影像分配器',building:'A',floor:'1F'},{id:'rx',code:'RX01',type:'影像接收器',building:'A',floor:'1F'},{id:'tv',code:'TV01',type:'螢幕',building:'A',floor:'1F'},{id:'nb',code:'NB01',type:'筆電',building:'A',floor:'1F'}]);
  const dir=(a,b)=>plain(c.riserLinkDirection(a,b,d,SITE_LINKS));
  assert.deepEqual(dir('c1','sw06'),['c1','sw06']);assert.deepEqual(dir('sw06','c1'),['c1','sw06'],'terminal devices are always the start');
  assert.deepEqual(dir('sw07','sw01'),['sw07','sw01']);assert.deepEqual(dir('sw01','sw07'),['sw01','sw07'],'between switches the drag direction decides');
  assert.deepEqual(dir('c1','c2'),['c1','c2']);
  assert.deepEqual(dir('vs','rx'),['rx','vs']);assert.deepEqual(dir('rx','tv'),['tv','rx']);assert.deepEqual(dir('nb','vs'),['vs','nb']);
});
test('a device wired to two switches shows both lines, so a newly drawn line never disappears',()=>{
  const d=setup([...SITE,cam(1,'至真樓','1F'),cam(2,'至真樓','1F')]),one=[...SITE_LINKS,link('c1','sw06'),link('c2','sw06')],two=[...one,link('c1','sw05',{cable_type:'光纖',status:'completed'})];
  for(const make of [c.riserLayout,c.riserTopology]){
    const before=make(d,one),after=make(d,two),group=[...after.groups.values()][0],own=after.edges.filter(e=>e.from===group.key);
    assert.equal(before.edges.filter(e=>e.kind==='branch').length,1);assert.deepEqual(plain(own.map(e=>e.to)),['sw06','sw05']);
    assert.equal(own[0].id,before.edges.find(e=>e.kind==='branch').id,'saved routes of the first line still apply');assert.equal(new Set(own.map(e=>e.id)).size,2);
    assert.deepEqual(plain(own.map(e=>e.links.map(l=>l.id))),[['c1-sw06','c2-sw06'],['c1-sw05']]);assert.deepEqual(plain(own.map(e=>e.status)),['pending','completed']);
    assert.notDeepEqual(plain(own[0].points[0]),plain(own[1].points[0]),'each line has its own connection point');assert.notDeepEqual(plain(own[0].labelAt),plain(own[1].labelAt));
    for(const e of own)for(let i=1;i<e.points.length;i++)assert(e.points[i][0]===e.points[i-1][0]||e.points[i][1]===e.points[i-1][1],'orthogonal');
  }
  // 交換器有兩條上聯時，兩條線路的標籤也各在自己的位置（昇位圖往下排、系統拓樸往上排）。
  for(const make of [c.riserLayout,c.riserTopology]){
    const own=make(d,[...one,link('sw06','sw01')]).edges.filter(e=>e.from==='sw06');assert.deepEqual(plain(own.map(e=>e.to)),['sw05','sw01']);assert(Math.abs(own[0].labelAt[1]-own[1].labelAt[1])>=12);
  }
  assert.deepEqual(plain(c.riserLayout(d,one).edges.find(e=>e.kind==='branch').points[0][1]),c.riserLayout(d,one).boxes.get([...c.riserLayout(d,one).groups.keys()][0]).y+25,'single line keeps its position');
});
test('drawing lines on the diagram: managers only, one shared data source and the same rules as the single-line form',()=>{
  const ui=read('../construction-riser.js'),css=read('../construction-monitor.css');
  assert.match(ui,/data-riser-link-mode/);assert.match(ui,/canManage&&!editLayout\?/);assert.match(ui,/data-draw-link-form/);
  // 只有一個寫入線路的操作；拉線表單與單筆新增共用欄位、編號檢查與送出格式。
  assert.deepEqual([...new Set([...ui.matchAll(/operation:'(\w*cable\w*)'/g)].map(m=>m[1]))],['save_construction_cable_links']);
  assert.equal((ui.match(/\$\{linkFields\(/g)||[]).length,2,'single-line and drawn-line forms share one set of fields');
  const submit=ui.slice(ui.indexOf("form.hasAttribute('data-draw-link-form')"),ui.indexOf("form.dataset.specForm==='batch'"));
  assert.match(submit,/formCableNo\(/);assert.match(submit,/riserLinkPayload\(/);assert.match(submit,/形成迴圈/);assert.match(submit,/已有線路/);
  // 三種既有的新增方式都在。
  for(const text of ['批次設定配線目的地','新增單條線路','Excel 匯入線路清冊','data-link-form="batch"','data-link-form="single"','data-link-import-file'])assert(ui.includes(text),text);
  assert.match(css,/\.riser-canvas\.linking \[data-riser-box\] \{ cursor:crosshair; \}/);
});
