// 昇位圖：圖面文字統一大小、樓層帶與棟別標題跟著方框的實際位置、圖面大小依內容伸縮、在圖上從一個圖塊拉線到另一個圖塊。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const plain=v=>JSON.parse(JSON.stringify(v));
const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,uid:()=>'id',state:{},canModule:()=>true});
for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(read(file),c);
// G：有終端設備的案場、N：全部都是交換器的案場（SITE）；F：圖面唯一的字級。
const G=vm.runInContext('RISER_GEOMETRY',c),N=vm.runInContext('RISER_GEOMETRY_NODES',c),OLD=vm.runInContext('RISER_GEOMETRY_OLD',c),MARK=vm.runInContext('RISER_LAYOUT_MARK',c),F=vm.runInContext('RISER_FONT',c);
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

test('automatic layout: floor bands, building titles and sheet size follow the columns and rows',()=>{
  const l=build();
  assert.deepEqual(plain(l.bands),[{floor:'2F',y:142,h:141},{floor:'1F',y:283,h:462}]);
  assert.deepEqual(plain(l.titles.map(t=>[t.text,t.x,t.y])),plain(l.buildings.map((b,i)=>[b,i*N.col+90,l.TOP-8])));
  assert.deepEqual([l.width,l.height],[4*N.col+60,283+462+N.foot]);for(const b of l.boxes.values())assert(within(l,b.id)&&!b.offBand,b.id);
  // 有終端設備的案場欄寬較大；展開的群組與換行加高的方框、只有終端設備的樓層也相同：第一條樓層帶由 TOP 開始，每條相接，最後一條涵蓋最低的方框。
  const many=setup([...SITE,...Array.from({length:7},(_,i)=>cam(i+1,'日善樓','3F')),cam(20,'至真樓','1F')]),wires=[...SITE_LINKS,...Array.from({length:7},(_,i)=>link('c'+(i+1),'sw01'))];
  const auto=c.riserLayout(many,wires),key=[...auto.groups.keys()][0],open=c.riserLayout(many,wires,{expanded:new Set([key])});
  for(const x of [auto,open]){assert.equal(x.bands[0].y,x.TOP);assert(contiguous(x));assert.equal(x.height,x.bands.at(-1).y+x.bands.at(-1).h+G.foot);assert.equal(x.width,4*G.col+60);for(const b of x.boxes.values())assert(within(x,b.id),b.id);}
  assert.deepEqual(plain(auto.bands.map(b=>b.floor)),['3F','2F','1F']);assert(open.bands[0].h>auto.bands[0].h,'expanded group needs a taller floor');
});
test('floor label, divider and background follow the boxes after they are moved',()=>{
  const auto=build(),floor1=['sw06','sw08','sw02','sw03','sw04','sw05'],down=Object.fromEntries(floor1.map(id=>[id,{dx:0,dy:160}])),l=build(down);
  assert.equal(band(l,'1F').y,band(auto,'1F').y+160,'1F starts where its boxes start');assert.equal(band(l,'2F').y,band(auto,'2F').y);assert(contiguous(l));
  for(const b of l.boxes.values())assert(within(l,b.id),b.id);
  // 使用者的情況：同一樓層只有一台往下拉到原本的底色範圍外，底色要延伸到那一台。
  const far=build({sw08:{dx:0,dy:560}});assert(within(far,'sw08'),'the band reaches the box moved below the sheet');assert.equal(band(far,'1F').y,band(auto,'1F').y);
  const svg=c.riserSvg(l,{title:'驗證'}),f=band(l,'1F');
  assert.match(svg,new RegExp(`<rect x="0" y="${f.y}" width="\\d+" height="${f.h}"`));assert.match(svg,new RegExp(`<text x="14" y="${f.y+30}" font-weight="700"[^>]*>1F</text>`));
  // 整個 2F 往上靠近 1F 時，分隔線在兩層方框之間，不穿過方框。
  const tight=build({sw01:{dx:0,dy:44},sw07:{dx:0,dy:44}}),edge=band(tight,'1F').y;
  assert(edge>=tight.boxes.get('sw01').y+N.nodeH&&edge<=tight.boxes.get('sw02').y,'divider stays between the two floors');
});
test('floors swapped by the user are labelled in their actual order; a box that cannot fit its own floor is tagged',()=>{
  const l=build(Object.fromEntries(['sw01','sw07'].map(id=>[id,{dx:0,dy:600}])));
  assert.deepEqual(plain(l.bands.map(b=>b.floor)),['1F','2F']);assert(contiguous(l));for(const b of l.boxes.values())assert(within(l,b.id),b.id);
  // 一台 1F 設備被放到 2F 的高度：其他設備的樓層不受影響，這一台旁邊標示實際樓層，避免誤認為 2F。
  const mixed=build({sw06:{dx:0,dy:band(build(),'2F').y-band(build(),'1F').y}}),odd=mixed.boxes.get('sw06');
  assert.deepEqual(plain(mixed.bands.map(b=>b.floor)),['2F','1F']);assert.equal(band(mixed,'1F').y,band(build(),'1F').y);assert.equal(odd.offBand,true);
  assert.deepEqual([...mixed.boxes.values()].filter(b=>b.offBand).map(b=>b.id),['sw06']);
  assert.match(c.riserSvg(mixed,{title:'t'}),/data-riser-floor-tag=""[^>]*>1F</);assert.doesNotMatch(c.riserSvg(build(),{title:'t'}),/data-riser-floor-tag/);
});
test('building titles follow their boxes and never cover each other or a box',()=>{
  const auto=build(),x=id=>auto.boxes.get(id).x,l=build({sw06:{dx:-80,dy:0}});
  assert.equal(title(l,'至真樓').x,l.boxes.get('sw06').x);assert.equal(title(l,'日善樓').x,title(auto,'日善樓').x);assert.equal(title(l,'活動中心').x,title(auto,'活動中心').x);
  // 一棟有多台時對齊最左邊的一台。
  const right=build({sw07:{dx:80,dy:0}});assert.equal(title(right,'活動中心').x,x('sw08'));
  // 兩棟排在同一欄：標題並排。
  const stacked=build({sw06:{dx:x('sw01')-x('sw06'),dy:0}}),a=title(stacked,'日善樓'),b=title(stacked,'至真樓'),[p,q]=a.x<=b.x?[a,b]:[b,a];
  assert(q.x>=p.x+c.riserTextWidth(p.text,F,true),'titles side by side');
  // 方框拉到最上方時標題讓到旁邊；第一層整個往下移時標題跟著往下。
  const top=build({sw01:{dx:0,dy:-200}}),box=top.boxes.get('sw01'),t=title(top,'日善樓');assert(t.x>=box.x+box.w||t.x+c.riserTextWidth(t.text,F,true)<=box.x);
  const lower=build(Object.fromEntries([...auto.boxes.keys()].map(id=>[id,{dx:0,dy:80}])));assert.equal(title(lower,'日善樓').y,title(auto,'日善樓').y+80);
});
test('sheet size fits the adjusted content: it shrinks when boxes are brought together and grows when they are moved out',()=>{
  const auto=build(),pull=Object.fromEntries(['sw07','sw08'].map(id=>[id,{dx:-160,dy:0}])),near=Object.fromEntries(['sw02','sw03','sw04','sw05'].map(id=>[id,{dx:-80,dy:0}]));
  const l=build({...pull,...near}),right=Math.max(...[...l.boxes.values()].map(b=>b.x+b.w+60),...l.edges.flatMap(e=>e.labelLines.map(t=>e.labelAt[0]+c.riserTextWidth(t,F)+16)));
  assert(l.width<auto.width&&l.width>=right,'boxes and line labels are inside the sheet');assert(l.width<=right+60,'no empty strip left on the right');
  const out=build({sw05:{dx:900,dy:400}}),b=out.boxes.get('sw05');assert(out.width>=b.x+b.w+60&&out.height>=b.y+b.h+N.foot);assert(out.height>auto.height);
});
test('topology layers follow the boxes the same way and stay unchanged without adjustments',()=>{
  const auto=c.riserTopology(devices,SITE_LINKS),l=c.riserTopology(devices,SITE_LINKS,{overrides:Object.fromEntries(['sw08','sw03','sw05'].map(id=>['topo:'+id,{dx:0,dy:64}]))});
  assert.equal(auto.bands[0].y,auto.TOP);assert(contiguous(auto));assert.equal(auto.height,auto.bands.at(-1).y+auto.bands.at(-1).h+G.foot);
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
    const own=make(d,[...one,link('sw06','sw01')]).edges.filter(e=>e.from==='sw06');assert.deepEqual(plain(own.map(e=>e.to)),['sw05','sw01']);assert(Math.abs(own[0].labelAt[1]-own[1].labelAt[1])>=G.line);
  }
  assert.deepEqual(plain(c.riserLayout(d,one).edges.find(e=>e.kind==='branch').points[0][1]),c.riserLayout(d,one).boxes.get([...c.riserLayout(d,one).groups.keys()][0]).y+G.nodeH/2,'single line keeps its position');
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
// 圖面上每段文字的範圍（以字寬估計；g 的位移只有圖例使用）。
const rectsOf=l=>{
  const box=(kind,text,x,y,bold=false,end=false)=>{const w=c.riserTextWidth(text,F,bold);return {kind,text,x:end?x-w:x,y:y-F*0.8,w,h:F};};
  return [...l.bands.map(b=>box('floor',b.floor,14,b.y+30,true)),...l.titles.map(t=>box('title',t.text,t.x,t.y,true)),
    ...l.edges.flatMap(e=>[...e.labelLines.map((t,i)=>box('label',t,e.labelAt[0],e.labelAt[1]+i*G.line)),...(e.ports||[]).map(p=>box('port',p.text,p.x,p.y,false,p.anchor==='end'))])];
};
const hit=(a,b)=>Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)>2&&Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)>2;
// 檢視區（寬 1890、高 688）內整張圖縮小顯示時，字級為 size 的文字實際幾 px。
const shown=(l,size)=>size*Math.min(1890/l.width,688/l.height);
const CAMS=[...SITE.map(p=>p.id==='sw02'?{...p,name:'明德樓東側機房 16路PoE交換器（原警衛室移至一樓）'}:p),...Array.from({length:12},(_,i)=>cam(i+1,i<4?'日善樓':i<8?'至真樓':'明德樓',i%2?'1F':'2F')),cam(30,'活動中心','1F')];
const CAM_LINKS=[...SITE_LINKS,link('sw02','sw03',{cable_type:'光纖',cable_spec:'單模',fiber_cores:12,from_port:'SFP1',to_port:'G24'}),link('sw06','sw01',{cable_spec:'CAT6'}),...Array.from({length:12},(_,i)=>link('c'+(i+1),i<4?'sw01':i<8?'sw06':'sw02',{cable_spec:'CAT6',to_port:'P'+(i+1)})),link('c1','sw07')];
test('every text on the diagram has the same size, larger than the floor labels used to be',()=>{
  const d=setup(CAMS),auto=c.riserLayout(d,CAM_LINKS),expanded=new Set(auto.groups.keys());
  const views=[auto,c.riserLayout(d,CAM_LINKS,{expanded}),c.riserLayout(d,CAM_LINKS,{building:'至真樓',colorMode:'cable'}),c.riserLayout(d,CAM_LINKS,{overrides:{sw06:{dx:0,dy:-400}}}),c.riserTopology(d,CAM_LINKS,{expanded}),build()];
  for(const l of views)for(const editing of [false,true]){
    const svg=c.riserSvg(l,{title:'驗證',editing});assert.deepEqual([...svg.matchAll(/font-size="([^"]+)"/g)].map(m=>m[1]),[String(F)],'one font size, set on the sheet only');assert.doesNotMatch(svg,/ style="/);
    // 匯出與存成圖面版本的 SVG 須為合格的 XML：每個屬性都有值、標籤成對。
    const open=[];for(const [,close,name,attrs,self] of svg.matchAll(/<(\/?)([a-zA-Z]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g)){if(close)assert.equal(open.pop(),name);else if(!self)open.push(name);}
    assert.deepEqual(open,[]);assert.equal(svg.replace(/<(\/?)([a-zA-Z]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/g,'').includes('<'),false,'no malformed tag');
  }
  assert(F>22);for(const g of [G,N])for(const role of ['title','sub','row'])assert.equal(g.font[role][0],F);
  assert.doesNotMatch(read('../construction-monitor.css'),/\.riser-svg[^{]*\{[^}]*font-size/);
});
test('larger texts stay readable: inside their box, clear of other texts and boxes, and bigger on screen than before',()=>{
  const d=setup(CAMS),first=c.riserLayout(d,CAM_LINKS),topo=c.riserTopology(d,CAM_LINKS),expanded=new Set([...first.groups.keys()]);
  const views={riser:first,expanded:c.riserLayout(d,CAM_LINKS,{expanded}),switches:build(),topology:topo,topologyExpanded:c.riserTopology(d,CAM_LINKS,{expanded:new Set(topo.groups.keys())}),one:c.riserLayout(d,CAM_LINKS,{building:'日善樓'})};
  for(const [name,l] of Object.entries(views)){
    for(const b of l.boxes.values())for(const t of b.lines){assert(t.x+c.riserTextWidth(t.text,F,t.role==='title')<=b.w,`${name}: ${t.text} fits its box`);assert(t.y+6<=b.h&&t.y>=F*0.8);}
    const texts=rectsOf(l),boxes=[...l.boxes.values()];
    for(const t of texts){assert(t.x>=0&&t.x+t.w<=l.width&&t.y+t.h<=l.height,`${name}: ${t.text} inside the sheet`);for(const b of boxes)assert(!hit(t,b),`${name}: ${t.kind} ${t.text} covered by ${b.id}`);}
    texts.forEach((a,i)=>texts.slice(i+1).forEach(b=>assert(!hit(a,b),`${name}: ${a.kind} ${a.text} overlaps ${b.kind} ${b.text}`)));
    // 樓層帶之間的方框互相對齊，方框之間不重疊。
    boxes.forEach((a,i)=>boxes.slice(i+1).forEach(b=>assert(!hit(a,b),`${name}: boxes ${a.id} ${b.id}`)));
  }
  assert.match(read('../construction-monitor.css'),/@media \(min-width:1101px\) \{ html\.construction-view-tab \.riser-canvas \{ height:min\(80vh,calc\(100dvh - 160px\)\); \} \}/);
  // 同樣的案場放進同樣大小的檢視區：文字比修改前最大的樓層文字（22）還大。
  assert(shown(build(),F)>shown(build({}, {geometry:OLD}),22));assert(shown(c.riserTopology(devices,SITE_LINKS),F)>shown(c.riserTopology(devices,SITE_LINKS,{geometry:OLD}),22));
});
test('text wrapping: words stay whole, no leading blanks, line labels break between the switch and the cable',()=>{
  assert.deepEqual(plain(c.riserWrapText('活動中心1F 8路POE交換器',F,190)),['活動中心1F 8路','POE交換器']);
  assert.deepEqual(plain(c.riserLabelLines('→SW01 網路線 CAT6',300)),['→SW01 網路線 CAT6']);
  assert.deepEqual(plain(c.riserLabelLines('→CORE-SW01 光纖 單模 12 芯',264)),['→CORE-SW01','光纖 單模 12 芯']);
  assert.deepEqual(plain(c.riserLabelLines('光纖 單模 12 芯',110)),['光纖','單模','12 芯']);
  for(const text of ['CORE-SW01','24路PoE交換器','CAM1301～','MW-WAN_01 @ 2F'])assert(c.riserTextWidth(text,F,true)>=c.riserTextWidth(text,F));
});
// 修改前儲存的手動版面：位移是相對當時的自動排列（小字、每欄 600）。
const SAVED={sw01:{dx:40,dy:0},sw07:{dx:-840,dy:16},sw08:{dx:-840,dy:16},sw03:{dx:-300,dy:0},sw04:{dx:-300,dy:24},sw05:{dx:-300,dy:48,w:240},sw02:{dx:-60,dy:0},'edge:l:sw08-sw01':{dx:0,dy:0,s:[-16,220,8]},'edge:l:sw05-sw01':{dx:0,dy:0,from:'right',to:'bottom'},
  'topo:sw03':{dx:32,dy:0},'topo:edge:l:sw03-sw01':{dx:0,dy:0,s:[24]}};
test('layouts saved before the change open with the same arrangement and routes, only roomier for the larger texts',()=>{
  const before=build(SAVED,{geometry:OLD}),loaded=c.riserLoadOverrides(devices,SITE_LINKS,SAVED),after=build(loaded),ids=[...before.boxes.keys()];
  for(const id of ids){
    const a=before.boxes.get(id),b=after.boxes.get(id);assert(b.h>=N.nodeH&&b.w>=N.min.node);
    for(const other of ids){const p=before.boxes.get(other),q=after.boxes.get(other);if(other===id)continue;
      if(a.x===p.x)assert(Math.abs(b.x-q.x)<=1,`${id} ${other} stay left-aligned`);if(a.y===p.y)assert(Math.abs(b.y-q.y)<=1,`${id} ${other} stay in one row`);
      if(a.x<p.x)assert(b.x<=q.x+1);if(a.y<p.y)assert(b.y<=q.y+1);if(!hit(a,p))assert(!hit(b,q),`${id} ${other} do not collide`);}
  }
  assert(after.boxes.get('sw05').w>=330,'a box resized by the user grows with the text');
  const route=(l,id)=>l.edges.find(e=>e.id===id),line=route(after,'l:sw08-sw01');assert.equal(line.segs,3);assert.equal(line.manual,true);
  // 走線方式不變：水平段仍在 sw01 下方、sw08 上方或下方的同一側。
  const level=l=>{const e=route(l,'l:sw08-sw01');return Math.sign(e.segAt[1].at-(l.boxes.get('sw08').y+l.boxes.get('sw08').h/2));};assert.equal(level(after),level(before));
  assert.deepEqual(plain(route(after,'l:sw05-sw01').sides),['right','bottom']);
  // 每條線路的走法（直接相連或經上方通道）與修改前相同；換算後的內容符合資料庫允許的格式。
  for(const e of before.edges)assert.equal(route(after,e.id).segs,e.segs,e.id);
  for(const [key,v] of Object.entries(loaded)){assert(key.length<=600&&Number.isFinite(v.dx)&&Number.isFinite(v.dy)&&Math.abs(v.dx)<=50000&&Math.abs(v.dy)<=50000);assert(Object.keys(v).every(k=>['dx','dy','w','h','from','to','s'].includes(k)));}
  // 系統拓樸的手動版面同時換算。
  const t0=c.riserTopology(devices,SITE_LINKS,{overrides:SAVED,geometry:OLD}),t1=c.riserTopology(devices,SITE_LINKS,{overrides:loaded});
  for(const a of t0.boxes.values())for(const b of t0.boxes.values())if(a.x+a.w<b.x)assert(t1.boxes.get(a.id).x+t1.boxes.get(a.id).w<=t1.boxes.get(b.id).x);assert.equal(t1.edges.find(e=>e.id==='l:sw03-sw01').manual,true);assert.equal(t1.edges.find(e=>e.id==='l:sw06-sw05').manual,undefined,'untouched lines stay automatic');
  // 沒有手動版面時不換算、不寫入任何內容。
  assert.deepEqual(plain(c.riserLoadOverrides(devices,SITE_LINKS,undefined)),{});assert.deepEqual(plain(c.riserPackOverrides({sw01:{dx:0,dy:0}},devices)),{});
});
test('saved layouts carry a size mark, reopen exactly as they were, and follow when the site gets its first terminal device',()=>{
  const loaded=c.riserLoadOverrides(devices,SITE_LINKS,SAVED),packed=plain(c.riserPackOverrides(loaded,devices)),{[MARK]:mark,...rest}=packed;
  assert.deepEqual(mark,{dx:G.version,dy:0,w:N.col});assert.deepEqual(rest,plain(loaded));
  const again=c.riserLoadOverrides(devices,SITE_LINKS,packed);assert.deepEqual(plain(again),plain(loaded),'opening and saving again never moves anything');
  // 原本只有交換器（窄欄）的案場加上攝影機後欄寬改變，交換器仍在原來的相對位置。
  const more=setup([...SITE,cam(1,'至真樓','1F')]),wires=[...SITE_LINKS,link('c1','sw06')],moved=c.riserLayout(more,wires,{overrides:c.riserLoadOverrides(more,wires,packed)}),same=build(loaded);
  const from=(l,id)=>[l.boxes.get(id).x-l.boxes.get('sw01').x,l.boxes.get(id).y-l.boxes.get('sw01').y];for(const {id} of SITE)assert.deepEqual(from(moved,id),from(same,id),id);
  const ui=read('../construction-riser.js');
  assert.match(ui,/layoutState=\{overrides:riserLoadOverrides\(devices,links,riser\.layout\?\.overrides\)/);assert.match(ui,/if\(action==='save'\)\{const overrides=riserPackOverrides\(pending,devices\);/);
});
test('boxes placed by hand stay where they are when lines are added later; the first move does not make other boxes jump',()=>{
  // SW03 多一條上聯：標籤佔兩行，還沒手動調整時自動排列會多留一行，下方的方框往下移。
  const more=[...SITE_LINKS,link('sw03','sw02',{cable_type:'光纖',cable_spec:'單模',fiber_cores:12})],at=(o,ls)=>Object.fromEntries([...c.riserLayout(devices,ls,{overrides:o}).boxes].map(([id,b])=>[id,[b.x,b.y]]));
  assert(at({},more).sw04[1]>at({},SITE_LINKS).sw04[1]);
  // 移動一個方框：放在看到的位置，其他方框都留在原位；復原後回到自動排列，不留下任何調整。
  const auto=c.riserLayout(devices,more),shown=at({},more),moved=c.riserSetBox(devices,more,{},'sw08',c.riserMoveOverride(auto.boxes.get('sw08'),undefined,80,40)),after=at(moved,more);
  assert.deepEqual(after.sw08,[shown.sw08[0]+80,shown.sw08[1]+40]);for(const id of Object.keys(shown))if(id!=='sw08')assert.deepEqual(after[id],shown[id],id);
  assert.deepEqual(plain(c.riserSetBox(devices,more,moved,'sw08',undefined)),{});
  const low=c.riserSetBox(devices,more,{},'sw05',c.riserMoveOverride(auto.boxes.get('sw05'),undefined,0,80)),held=c.riserHoldBoxes(devices,more,{}).sw05;assert(held.dy>0);assert.deepEqual(plain(c.riserSetBox(devices,more,low,'sw05',held)),{},'undo returns to the automatic layout');
  // 手動排好之後再加線路、改線材（標籤變成多行）：方框位置都不變。
  const placed=c.riserSetBox(devices,SITE_LINKS,{},'sw08',{dx:80,dy:40}),long=more.map(l=>l.id==='sw06-sw05'?{...l,cable_type:'光纖',cable_spec:'單模 OS2 戶外鎧裝光纜',fiber_cores:24}:l);
  assert.deepEqual(at(placed,long),at(placed,SITE_LINKS));
  // 系統拓樸與線路走線的調整各自獨立，不影響昇位圖是否為自動排列。
  assert.equal(c.riserPlaced({'topo:sw01':{dx:8,dy:0},'edge:l:sw03-sw01':{dx:0,dy:0,s:[8]},[MARK]:{dx:2,dy:0}}),false);
  assert.deepEqual(plain(c.riserSetBox(devices,more,{sw01:{dx:8,dy:0}},'topo:sw01',{dx:8,dy:0})),{sw01:{dx:8,dy:0},'topo:sw01':{dx:8,dy:0}});
});
