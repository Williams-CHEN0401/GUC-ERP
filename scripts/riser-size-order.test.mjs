// 昇位圖：輸入方框的寬、高，以及調整建築物由左到右的順序。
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
const link=(from,to)=>({id:from+'-'+to,row_version:1,from_equipment_id:from,to_equipment_id:to,cable_type:'網路線',status:'pending',quantity:1});
const setup=points=>c.riserDevices([{content:'監視器裝設',drawing_points:points}]);
const SITE=[sw('sw01','A棟','2F','機房 24路PoE交換器'),sw('sw02','B棟','1F'),sw('sw03','B棟','2F'),sw('sw04','C棟','1F'),sw('sw05','C棟','1F'),cam(1,'C棟','1F'),cam(2,'C棟','1F'),cam(3,'B棟','1F')];
const LINKS=[link('sw02','sw01'),link('sw03','sw02'),link('sw04','sw01'),link('sw05','sw04'),link('c1','sw05'),link('c2','sw05')];
const devices=setup(SITE),layout=(overrides={},extra={})=>c.riserLayout(devices,LINKS,{overrides,...extra}),topology=(overrides={})=>c.riserTopology(devices,LINKS,{overrides});
const names=l=>plain(c.riserBuildingSpans(l).map(s=>s.name)),reorder=(o,list)=>plain(c.riserReorderBuildings(devices,LINKS,o,list)),size=(o,ids,value,view='riser')=>plain(c.riserSizeBoxes(devices,LINKS,o,view,ids,value));
const places=l=>[...l.boxes].map(([id,b])=>[id,b.x,b.y,b.w,b.h]),box=(l,id)=>l.boxes.get(id);
const overlap=l=>{const list=[...l.boxes.values()];return list.flatMap((a,i)=>list.slice(i+1).filter(b=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h).map(b=>[a.id,b.id]));};
// 存檔（整理、加上尺寸標記）後再載入。
const reload=(o,d=devices,l=LINKS)=>plain(c.riserLoadOverrides(d,l,plain(c.riserPackOverrides(o,d))));

test('building order: columns, names and boxes follow the saved order; buildings added later go last',()=>{
  const auto=layout();assert.deepEqual(names(auto),['A棟','B棟','C棟']);
  const o=reorder({},['C棟','A棟','B棟']),l=layout(o);
  assert.deepEqual(o,{'building:C棟':{dx:1,dy:0},'building:A棟':{dx:2,dy:0},'building:B棟':{dx:3,dy:0}},'自動排列時只記錄順序');
  assert.deepEqual(names(l),['C棟','A棟','B棟']);assert.deepEqual(plain(l.titles.map(t=>t.x)),plain(auto.titles.map(t=>t.x)));assert.equal(c.riserPlaced(o),false);
  assert.equal(box(l,'sw04').x,box(auto,'sw01').x);assert.deepEqual(overlap(l),[]);assert.deepEqual(plain(l.bands),plain(auto.bands));
  const more=setup([...SITE,sw('sw09','B1棟','1F'),sw('sw10','','1F')]);assert.deepEqual(names(c.riserLayout(more,LINKS,{overrides:o})),['C棟','A棟','B棟','B1棟',vm.runInContext('UNKNOWN_BUILDING',c)]);
  // 換回依名稱的順序時不留記錄；存檔再載入相同；系統拓樸不受影響。
  assert.deepEqual(reorder(o,['A棟','B棟','C棟']),{});assert.deepEqual(reload(o),o);assert.deepEqual(places(topology(o)),places(topology()));
});

test('building order: a layout arranged by hand moves whole buildings and keeps everything else',()=>{
  const hand={sw01:{dx:16,dy:0},sw04:{dx:-40,dy:80},sw05:{dx:24,dy:160,w:300,h:140},'edge:l:sw04-sw01':{dx:0,dy:0,s:[0,48,0]},'topo:sw01':{dx:8,dy:0}},before=layout(hand),o=reorder(hand,['B棟','A棟','C棟']),after=layout(o);
  assert.deepEqual(names(after),['B棟','A棟','C棟']);assert.deepEqual(overlap(after),[]);assert.deepEqual(plain(after.bands),plain(before.bands));assert.deepEqual(o['topo:sw01'],hand['topo:sw01']);
  const moved=new Map();for(const [id,b] of before.boxes){const a=box(after,id);assert.deepEqual([a.y,a.w,a.h],[b.y,b.w,b.h],id);assert.equal(moved.get(b.building)??a.x-b.x,a.x-b.x,'整棟移動相同的距離');moved.set(b.building,a.x-b.x);}
  assert(moved.get('A棟')>0&&moved.get('B棟')<0);assert.equal(moved.get('C棟'),0,'沒有換位置的建築物留在原位');
  const line=l=>l.edges.find(e=>e.id==='l:sw04-sw01');assert.equal(line(after).segs,line(before).segs);assert.equal(line(after).segAt[1].at,line(before).segAt[1].at,'手動走線的高度不變');
  assert.deepEqual(places(layout(reload(o))),places(after));assert.deepEqual(places(layout(reorder(o,['A棟','B棟','C棟']))),places(before),'換回來與原本相同');
});

test('building order is kept when the drawing is resized for a site that gains its first cameras',()=>{
  const only=setup(SITE.filter(p=>p.type==='PoE 交換器')),trunks=LINKS.slice(0,4),o=plain(c.riserReorderBuildings(only,trunks,{},['C棟','B棟','A棟']));
  assert.deepEqual(reload(o,only,trunks),o);const saved=plain(c.riserPackOverrides(o,only)),loaded=plain(c.riserLoadOverrides(devices,LINKS,saved));
  assert.deepEqual(loaded,o,'只有順序時不寫入方框位置');assert.deepEqual(names(layout(loaded)),['C棟','B棟','A棟']);
  const hand=plain(c.riserPackOverrides({...o,sw02:{dx:16,dy:40}},only)),again=plain(c.riserLoadOverrides(devices,LINKS,hand));assert.deepEqual(names(layout(again)),['C棟','B棟','A棟']);assert.deepEqual(overlap(layout(again)),[]);
});

test('typed size: the box gets that size, text still fits, neighbours make room without overlapping',()=>{
  const auto=layout(),one=size({},['sw02'],{w:360,h:180}),l=layout(one);assert.deepEqual([box(l,'sw02').w,box(l,'sw02').h],[360,180]);assert.deepEqual(overlap(l),[]);
  for(const [id,b] of auto.boxes)if(id!=='sw02'){assert.deepEqual([box(l,id).w,box(l,id).h],[b.w,b.h]);assert(box(l,id).x>=b.x&&box(l,id).y>=b.y);}
  // 只填寬或只填高時，另一個方向維持原樣（自動或之前設定的大小）。
  assert.deepEqual(one.sw02,{...one.sw02,w:360,h:180});assert.equal('h' in size({},['sw02'],{w:360}).sw02,false);assert.equal(size(one,['sw02'],{w:400}).sw02.h,180);
  // 文字放不下時加高。
  const tight=layout(size({},['sw01'],{w:150,h:69}));assert.equal(box(tight,'sw01').w,150);assert(box(tight,'sw01').h>69);for(const t of box(tight,'sw01').lines)assert(t.y<=box(tight,'sw01').h&&t.x+c.riserTextWidth(t.text,26,t.role==='title')<=151);
  // 大到碰到右邊與下面的方框時整排讓開，左緣仍對齊。
  const wide=layout(size({},['sw05'],{w:700,h:300}));assert.deepEqual(overlap(wide),[]);const group=[...auto.groups.keys()][0];assert(box(wide,group).x>=box(wide,'sw05').x+700);assert.equal(box(wide,'sw04').x,box(wide,'sw05').x);
  assert.deepEqual(places(layout(reload(one))),places(l));
});

test('typed size: many boxes at once, back to automatic, and separate sizes for the topology',()=>{
  const auto=layout(),ids=[...auto.boxes.keys()],all=size({},ids,{w:320,h:130}),l=layout(all);
  for(const id of ids)assert.deepEqual([box(l,id).w,box(l,id).h],[320,130]);assert.deepEqual(overlap(l),[]);for(const a of auto.boxes.values())for(const b of auto.boxes.values())if(a.x<b.x)assert(box(l,a.id).x<=box(l,b.id).x,'左右順序不變');
  const back=layout(size(all,ids,null));for(const [id,b] of auto.boxes)assert.deepEqual([box(back,id).w,box(back,id).h],[b.w,b.h]);
  const topo=size(all,[...topology().boxes.keys()],{w:280,h:150},'topology'),t=topology(topo);for(const b of t.boxes.values())assert.deepEqual([b.w,b.h],[280,150]);assert.deepEqual(overlap(t),[]);assert.deepEqual(places(layout(topo)),places(l),'昇位圖的大小不變');
  // 手動走線在方框變大後仍保留。
  const hand={'edge:l:sw04-sw01':{dx:0,dy:0,s:[0,48,0]}},before=layout(hand),after=layout(size(hand,['sw04'],{w:400})),line=x=>x.edges.find(e=>e.id==='l:sw04-sw01');assert(line(after).manual);assert.equal(line(after).segAt[1].at,line(before).segAt[1].at);
});

test('filtered view of a widened layout starts at the left; only managers can drag names, exports stay clean',()=>{
  const all=size({},[...layout().boxes.keys()],{w:900}),one=layout(all,{building:'C棟'});assert.equal(Math.min(...[...one.boxes.values()].map(b=>b.x)),90);assert.deepEqual(overlap(one),[]);
  const svg=options=>c.riserSvg(layout(),{title:'案場',...options});assert.equal(svg({moveTitles:true}).match(/data-riser-title="/g).length,3);assert.doesNotMatch(svg({}),/data-riser-title/);
  const source=read('../construction-riser.js');assert.match(source,/moveTitles:canManage&&!linkMode/);assert.match(source,/if\(!canManage\|\|!editLayout\)return '';/);
});
