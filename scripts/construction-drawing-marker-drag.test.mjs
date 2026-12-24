// 工程圖「設備點位」：直接在圖上拖曳標記調整設備位置（滑鼠直接拖曳、觸控按住後拖曳）、自動儲存、復原與失敗退回。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const plain=value=>JSON.parse(JSON.stringify(value));
function classes(){const set=new Set();return {add:n=>set.add(n),remove:n=>set.delete(n),toggle:(n,on)=>on?set.add(n):set.delete(n),contains:n=>set.has(n)};}
// CAM01：圖示與編號幾乎重疊（正式資料的常見情況）；CAM02：只有圖示；CAM03：編號標在另一處。
const start={CAM01:{x:.5,y:.5,label:{x:.501,y:.5}},CAM02:{x:.1,y:.1},CAM03:{x:.8,y:.4,label:{x:.6,y:.4}}};
// 模擬檢視區：圖面 1000×500，縮放 0.5；事件直接交給 initDrawingViewport 註冊的處理函式。
function setup({editable=true,api}={}){
  const calls=[],toasts=[],status={textContent:''},timers=[],undo={disabled:true};
  const c=vm.createContext({document:{addEventListener(){},removeEventListener(){}},window:{addEventListener(){}},esc:v=>String(v??''),state:{},canModule:()=>true,CSS:{escape:v=>v},
    ResizeObserver:class{observe(){}disconnect(){}},setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout:id=>{if(id)timers[id-1]=null;},
    showToast:(message,title)=>toasts.push([title,message]),apiRequest:async request=>{calls.push(plain(request));return api(plain(request));}});
  for(const file of ['construction-v2.js','construction-drawings.js'])vm.runInContext(read(file),c);
  const handlers={},viewport={classList:classes(),addEventListener:(type,fn)=>{handlers[type]=fn;},getBoundingClientRect:()=>({left:0,top:0,width:500,height:250}),setPointerCapture(){viewport.captured=true;}};
  const elements={},marker=(code,anchor)=>elements[code+'/'+anchor]||=({dataset:{markerCode:code,anchor},classList:classes(),style:{},closest(){return this;}});
  const row={id:'d1',sha256:'s',construction_plan_id:'p1',drawing_markers:plain(start)};
  const host={querySelector:q=>q==='[data-marker-status]'?status:q==='[data-marker-undo]'?undo:q.startsWith('[data-marker-code=')?marker(...[...q.matchAll(/="([^"]+)"/g)].map(m=>m[1])):null};
  const view={host,row,viewport,stage:{style:{setProperty(){}},querySelector:()=>({addEventListener(){}})},codes:Object.keys(start),editable,pending:false,drag:null,markerQueue:[],markerMoves:[]};
  c.testView=view;vm.runInContext('activeDrawingAnnotation=testView;paintDrawingMarkers=()=>{};',c);
  c.initDrawingViewport(view);Object.assign(view.zoom,{scale:.5,fit:.5,width:1000,height:500});
  const event=(target,x,y,extra={})=>({target,clientX:x,clientY:y,pointerId:1,pointerType:'mouse',button:0,buttons:1,preventDefault(){this.prevented=true;},...extra});
  return {c,view,row,viewport,handlers,marker,event,calls,toasts,status,timers,blank:{closest:()=>null}};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,5));
const near=(actual,expected)=>{assert.deepEqual(Object.keys(actual).sort(),Object.keys(expected).sort());for(const key of Object.keys(expected))typeof expected[key]==='object'?near(actual[key],expected[key]):assert(Math.abs(actual[key]-expected[key])<1e-9,`${key}: ${actual[key]} / ${expected[key]}`);};
// 伺服器：期望值不符即拒絕（與 save_construction_drawing_marker_v1 相同）。
function server(){
  const db={markers:plain(start)},key=v=>JSON.stringify([v.x,v.y,v.label?.x,v.label?.y]);
  db.api=request=>{
    if(request.scope==='construction_drawings')return {drawings:[{id:'d1',sha256:'s',drawing_markers:plain(db.markers)}]};
    const {code,expected,position}=request.payload;
    if(key(db.markers[code])!==key(expected))throw Error('其他人已變更點位，請重新讀取工程圖。');
    db.markers[code]=position;return {result:plain(db.markers)};
  };return db;
}
const icon=(x,y)=>({x,y});

test('mouse drag moves the device (icon and overlapping number together) at any zoom and saves once on release',async()=>{
  const db=server(),s=setup({api:db.api});
  // 重疊時編號框在上層，實際按到的是編號框；圖示必須一起移動。
  const m=s.marker('CAM01','label'),both=[s.marker('CAM01','icon'),m];
  s.handlers.pointerdown(s.event(m,250,125));
  s.handlers.pointermove(s.event(m,253,125));assert.equal(m.style.left,undefined,'a small shake is still a click');
  s.handlers.pointermove(s.event(m,300,150));
  // 位移 50×25 畫面像素 ÷ (1000×0.5, 500×0.5) = 0.1, 0.1。
  assert(both.every(e=>e.classList.contains('is-grabbed')&&/^60/.test(e.style.left)&&e.style.top==='60%'),'both follow the pointer');
  assert.equal(s.calls.length,0,'nothing is saved before release');assert.equal(s.view.zoom.x,0,'the drawing does not pan');
  s.handlers.pointerup(s.event(m,300,150));await settle();
  assert(both.every(e=>!e.classList.contains('is-grabbed')));assert.equal(s.calls.length,1);
  const {operation,payload}=s.calls[0];assert.equal(operation,'save_construction_drawing_marker');assert.deepEqual([payload.asset_id,payload.sha256,payload.code],['d1','s','CAM01']);
  assert.deepEqual(payload.expected,start.CAM01);near(payload.position,{x:.6,y:.6,label:{x:.601,y:.6}});
  assert.deepEqual(plain(s.row.drawing_markers),db.markers);assert.equal(s.status.textContent,'已移動 CAM01，已自動儲存。');assert(s.view.suppressClick,'a drag is not a click');assert.equal(s.view.pending,false);
});
test('a number marked elsewhere on the drawing stays when the icon moves, and can be moved on its own',async()=>{
  const db=server(),s=setup({api:db.api}),drag=(m,dx,dy)=>{s.handlers.pointerdown(s.event(m,200,100));s.handlers.pointermove(s.event(m,200+dx,100+dy));s.handlers.pointerup(s.event(m,200+dx,100+dy));};
  drag(s.marker('CAM03','icon'),50,0);await settle();near(db.markers.CAM03,{x:.9,y:.4,label:{x:.6,y:.4}});assert.equal(s.status.textContent,'已移動 CAM03 的設備圖示，已自動儲存。');
  drag(s.marker('CAM03','label'),-50,25);await settle();near(db.markers.CAM03,{x:.9,y:.4,label:{x:.5,y:.5}});assert.equal(s.status.textContent,'已移動 CAM03 圖上的編號，已自動儲存。');
});
test('markers cannot leave the drawing and keep their relative position at the edge',async()=>{
  const db=server(),s=setup({api:db.api}),m=s.marker('CAM01','icon');
  s.handlers.pointerdown(s.event(m,100,50));s.handlers.pointermove(s.event(m,9000,-9000));s.handlers.pointerup(s.event(m,9000,-9000));await settle();
  near(db.markers.CAM01,{x:.999,y:0,label:{x:1,y:0}});assert(db.markers.CAM01.label.x<=1);
});
test('a plain click neither moves nor saves, and dragging blank space still pans',()=>{
  const s=setup({api:()=>assert.fail('no save expected')}),m=s.marker('CAM01','icon');
  s.handlers.pointerdown(s.event(m,250,125));s.handlers.pointerup(s.event(m,250,125));assert.equal(s.view.suppressClick,undefined,'click still opens the progress note');
  s.handlers.pointerdown(s.event(s.blank,10,10));s.handlers.pointermove(s.event(s.blank,40,30));s.handlers.pointerup(s.event(s.blank,40,30));assert.deepEqual([s.view.zoom.x,s.view.zoom.y],[30,20]);
});
test('without edit permission a marker drag only pans the drawing',()=>{
  const s=setup({editable:false,api:()=>assert.fail('no save expected')}),m=s.marker('CAM01','icon');
  s.handlers.pointerdown(s.event(m,250,125));s.handlers.pointermove(s.event(m,300,125));s.handlers.pointerup(s.event(m,300,125));
  assert.equal(s.view.zoom.x,50);assert.equal(s.viewport.classList.contains('can-move-marker'),false);assert.deepEqual(plain(s.row.drawing_markers),start);
});
test('touch: a swipe pans; press and hold first, then drag moves the marker',async()=>{
  const db=server(),s=setup({api:db.api}),m=s.marker('CAM02','icon'),touch={pointerType:'touch'};
  s.handlers.pointerdown(s.event(m,50,25,touch));s.handlers.pointermove(s.event(m,80,25,touch));s.timers.at(-1)?.();s.handlers.pointerup(s.event(m,80,25,touch));
  assert.equal(s.view.zoom.x,30);assert.equal(s.calls.length,0);assert.equal(s.view.drag,null);
  s.handlers.pointerdown(s.event(m,80,25,touch));s.timers.at(-1)();assert(s.view.drag?.touch);assert(s.viewport.captured);assert(m.classList.contains('is-grabbed'));
  const menu=s.event(m,80,25);s.handlers.contextmenu(menu);assert(menu.prevented,'no browser menu while holding');
  s.handlers.pointermove(s.event(m,130,50,touch));s.handlers.pointerup(s.event(m,130,50,touch));await settle();
  assert.equal(s.view.zoom.x,30,'the drawing stays while the marker moves');near(db.markers.CAM02,{x:.2,y:.2});
});
test('quick consecutive drags are saved in order; undo steps back one move at a time',async()=>{
  const db=server(),s=setup({api:db.api}),both=['icon','label'];
  s.c.moveDrawingMarker(s.view,'CAM01',both,{x:.6,y:.6,label:{x:.601,y:.6}});s.c.moveDrawingMarker(s.view,'CAM01',both,{x:.7,y:.7,label:{x:.701,y:.7}});s.c.moveDrawingMarker(s.view,'CAM02',['icon'],icon(.3,.3));
  assert.deepEqual(plain(s.row.drawing_markers.CAM01),{x:.7,y:.7,label:{x:.701,y:.7}},'shown at once');await settle();
  assert.equal(s.calls.length,3);assert.deepEqual(s.calls[1].payload.expected,{x:.6,y:.6,label:{x:.601,y:.6}});
  s.c.undoMarkerMove(s.view);await settle();assert.deepEqual(db.markers.CAM02,start.CAM02);assert.equal(s.status.textContent,'已將 CAM02 移回原位，已自動儲存。');
  s.c.undoMarkerMove(s.view);await settle();s.c.undoMarkerMove(s.view);await settle();assert.deepEqual(db.markers,start);
  assert.equal(s.c.lastMarkerMove(s.view),-1);s.c.undoMarkerMove(s.view);await settle();assert.equal(s.calls.length,6,'nothing left to undo');
});
test('a conflicting change is not overwritten: unsaved moves return and the latest positions are loaded',async()=>{
  const db=server(),s=setup({api:db.api}),both=['icon','label'],other={x:.9,y:.9,label:{x:.9,y:.9}};db.markers.CAM01=other;
  s.c.moveDrawingMarker(s.view,'CAM01',both,{x:.6,y:.6,label:{x:.6,y:.6}});s.c.moveDrawingMarker(s.view,'CAM02',['icon'],icon(.3,.3));await settle();
  assert.deepEqual(plain(s.row.drawing_markers),{...start,CAM01:other});assert.equal(s.status.textContent,'移動沒有儲存：其他人已變更點位，請重新讀取工程圖。（圖面已更新為最新位置）');assert.equal(s.toasts.length,1);
  assert.equal(s.c.lastMarkerMove(s.view),-1,'a failed move cannot be undone');assert.equal(s.view.pending,false);
  s.c.moveDrawingMarker(s.view,'CAM01',both,{x:.4,y:.4,label:{x:.4,y:.4}});await settle();assert.equal(db.markers.CAM01.x,.4,'can move again');
});
test('no dragging while another marker operation is saving; a mouse released outside ends the drag',async()=>{
  const db=server(),s=setup({api:db.api}),m=s.marker('CAM01','icon');
  s.view.pending=true;s.handlers.pointerdown(s.event(m,250,125));assert.equal(s.view.drag,null);s.handlers.pointerup(s.event(m,250,125));s.view.pending=false;
  s.handlers.pointerdown(s.event(m,250,125));s.handlers.pointermove(s.event(m,400,125,{buttons:0}));assert.equal(s.view.drag,null);await settle();assert.equal(s.calls.length,0);
  s.handlers.pointerdown(s.event(m,250,125));s.handlers.pointermove(s.event(m,300,125));s.handlers.pointercancel({...s.event(m,300,125),type:'pointercancel'});await settle();assert.equal(s.calls.length,0,'a cancelled drag is not saved');
});
test('the viewer offers undo only to editors and marks movable markers',()=>{
  const js=read('construction-drawings.js'),css=read('construction-monitor.css');
  assert.match(js,/\$\{editable&&codes\.length\?'<button type="button" class="outline" data-marker-undo disabled>復原移動<\/button>':''\}/);
  assert.match(js,/editable,drag:null,markerQueue:\[\],markerMoves:\[\]\}/);
  assert.match(css,/\.drawing-viewport\.can-move-marker \.drawing-marker \{ cursor:move; \}/);assert.match(css,/\.drawing-viewport \.drawing-marker\.is-grabbed \{/);
});
