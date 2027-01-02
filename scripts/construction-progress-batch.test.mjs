import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function load(){
  const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,state:{},Intl,Date});
  for(const file of ['../construction-v2.js','../construction-progress-batch.js'])vm.runInContext(readFileSync(new URL(file,import.meta.url),'utf8'),c);
  return c;
}
const plain=value=>JSON.parse(JSON.stringify(value));
// 土庫國小：CAM15 同一天完成三個主項目的子項目。
const fixture=()=>[
  {id:'p-net',content:'網路佈線',can_create_log:true,can_complete_items:true,drawing_points:[{code:'CAM14'},{code:'CAM15'}],
    items:[{id:'net-pull',title:'拉線'},{id:'net-test',title:'測試'}],equipment_state:[{code:'CAM15',item:'net-pull',status:'working'}]},
  {id:'p-power',content:'電力',can_create_log:true,can_complete_items:true,drawing_points:[{code:'CAM15'},{code:'CAM16'}],
    items:[{id:'pw-run',title:'配管',equipment_codes:['CAM15']},{id:'pw-box',title:'電源箱',equipment_codes:null}],equipment_state:[]},
  {id:'p-cam',content:'攝影機安裝',can_create_log:true,can_complete_items:true,drawing_points:[{code:'CAM15'}],
    items:[{id:'cam-mount',title:'安裝'}],equipment_state:[{code:'CAM15',item:'cam-mount',status:'done'}]},
  {id:'p-view',content:'僅可檢視',can_create_log:true,can_complete_items:false,drawing_points:[{code:'CAM15'}],items:[{id:'v1',title:'x'}],equipment_state:[]},
];

test('equipment progress batch lists each device once with sub-items from every reportable main item',()=>{
  const c=load(),plans=fixture();
  assert.deepEqual(plain(c.progressBatchPlans(plans).map(p=>p.id)),['p-net','p-power','p-cam']);
  const rows=c.equipmentProgressRows(plans);
  assert.deepEqual(plain(rows.map(r=>r.code)),['CAM14','CAM15']);
  const cam15=rows.find(r=>r.code==='CAM15');
  // 電力主項目已指派設備：未指派的「電源箱」不套用；沒有填報權限的主項目不列出。
  assert.deepEqual(plain(cam15.cells.map(cell=>[cell.plan,cell.item,cell.before])),
    [['p-net','net-pull','working'],['p-net','net-test',null],['p-power','pw-run',null],['p-cam','cam-mount','done']]);
  assert.deepEqual(plain(c.equipmentProgressRows(plans,new Set(['CAM15'])).map(r=>r.code)),['CAM15']);
});

test('devices without any applicable sub-item are not listed',()=>{
  const c=load(),rows=c.equipmentProgressRows(fixture());
  // CAM16 只在電力主項目，且未被指派任何子項目。
  assert.equal(rows.some(r=>r.code==='CAM16'),false);
});

test('batch apply sets selected devices only, filtered by main item or sub-item',()=>{
  const c=load(),rows=c.equipmentProgressRows(fixture()),draft=new Map();
  assert.equal(c.applyProgressBatch(rows,draft,new Set(['CAM15']),{target:'all',status:'done'}),4);
  assert.equal(draft.has('p-net|net-pull|CAM14'),false);
  draft.clear();
  assert.equal(c.applyProgressBatch(rows,draft,new Set(['CAM14','CAM15']),{target:'plan:p-net',status:'working'}),4);
  draft.clear();
  assert.equal(c.applyProgressBatch(rows,draft,new Set(['CAM14','CAM15']),{target:'item:net-test',status:'done'}),2);
  draft.clear();
  // 主項目篩選時只作用於顯示中的主項目。
  assert.equal(c.applyProgressBatch(rows,draft,new Set(['CAM15']),{target:'all',status:'done',planFilter:'p-power'}),1);
  assert.deepEqual(plain([...draft.keys()]),['p-power|pw-run|CAM15']);
});

test('filtering by main item or sub-item lists only the devices that belong to it',()=>{
  const c=load(),plans=[
    {id:'p-pipe',content:'配管作業',can_create_log:true,can_complete_items:true,drawing_points:[{code:'CAM1'},{code:'CAM2'},{code:'CAM3'}],
      items:[{id:'parking',title:'停車場配管施工',equipment_codes:['CAM1']},{id:'admin',title:'行政大樓配管施工',equipment_codes:['CAM2','CAM3']}],equipment_state:[]},
    {id:'p-install',content:'設備安裝',can_create_log:true,can_complete_items:true,drawing_points:[{code:'CAM1'},{code:'CAM2'},{code:'SPK1'}],
      items:[{id:'cam',title:'監視器安裝',equipment_codes:['CAM1','CAM2']},{id:'spk',title:'廣播設備安裝',equipment_codes:['SPK1']}],equipment_state:[]},
  ];
  const rows=c.equipmentProgressRows(plans),listed=(plan,item)=>rows.filter(r=>c.progressVisibleCells(r,plan,item).length).map(r=>r.code);
  assert.deepEqual(plain(listed('','')),['CAM1','CAM2','CAM3','SPK1']);
  assert.deepEqual(plain(listed('p-install','')),['CAM1','CAM2','SPK1']);
  assert.deepEqual(plain(listed('p-pipe','parking')),['CAM1']);
  assert.deepEqual(plain(listed('','spk')),['SPK1']);
  // 子項目篩選時只顯示該子項目的格子。
  assert.deepEqual(plain(c.progressVisibleCells(rows[0],'','cam').map(cell=>cell.item)),['cam']);
  const counts=c.progressFilterCounts(rows);
  assert.deepEqual(plain([...counts.plans]),[['p-pipe',3],['p-install',3]]);
  assert.deepEqual(plain(Object.fromEntries(counts.items)),{parking:1,admin:2,cam:2,spk:1});
  // 批次套用只作用於篩選中的子項目。
  const draft=new Map();
  assert.equal(c.applyProgressBatch(rows,draft,new Set(['CAM1','CAM2','CAM3','SPK1']),{target:'all',status:'done',itemFilter:'admin'}),2);
  assert.deepEqual(plain([...draft.keys()]),['p-pipe|admin|CAM2','p-pipe|admin|CAM3']);
});

test('套用到 lists only the sub-items the devices belong to, grouped by main item with device counts',()=>{
  const c=load(),plans=[
    {id:'p-pipe',content:'配管作業',can_create_log:true,can_complete_items:true,drawing_points:[{code:'CAM1'},{code:'CAM2'},{code:'SPK1'}],
      items:[{id:'parking',title:'停車場配管施工',equipment_codes:['CAM1']},{id:'admin',title:'行政大樓配管施工',equipment_codes:['CAM2']},{id:'outer',title:'圍牆配管施工',equipment_codes:['SPK1']}],equipment_state:[]},
    {id:'p-install',content:'設備安裝',can_create_log:true,can_complete_items:true,drawing_points:[{code:'CAM1'},{code:'CAM2'},{code:'SPK1'}],
      items:[{id:'cam',title:'監視器安裝',equipment_codes:['CAM1','CAM2']},{id:'spk',title:'廣播設備安裝',equipment_codes:['SPK1']}],equipment_state:[]},
  ];
  const rows=c.equipmentProgressRows(plans),groups=(list,plan='')=>plain(c.progressTargetGroups(plans,list,plan).map(g=>[g.plan.id,g.items.map(i=>i.item.id+':'+i.count)]));
  // 只有廣播設備（例如喇叭的工程圖）：不列出攝影機的子項目。
  assert.deepEqual(groups(rows.filter(r=>r.code==='SPK1')),[['p-pipe',['outer:1']],['p-install',['spk:1']]]);
  // 兩台攝影機：各自的配管子項目與共同的安裝子項目（2 台）。
  assert.deepEqual(groups(rows.filter(r=>r.code!=='SPK1')),[['p-pipe',['parking:1','admin:1']],['p-install',['cam:2']]]);
  // 主項目篩選時只列該主項目。
  assert.deepEqual(groups(rows,'p-install'),[['p-install',['cam:2','spk:1']]]);
  assert.match(readFileSync(new URL('../construction-progress-batch.js',import.meta.url),'utf8'),/const basis=selected\.size\?rows\.filter\(row=>selected\.has\(row\.code\)\):listed\(\);/);
});

test('saving no longer creates work logs: the dialog and toast point to the drawing progress history tab',()=>{
  const source=readFileSync(new URL('../construction-progress-batch.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/新增一篇|進度日誌/);
  assert.doesNotMatch(source,/loadedScopes\.delete\('worklogs'\)/);
  assert.match(readFileSync(new URL('../operation-guides.js',import.meta.url),'utf8'),/不會新增工作日誌，也不計入施工人數/);
  assert.match(source,/可在工程圖「設備進度紀錄」分頁查看/);
});

// 工程圖「設備進度紀錄」分頁：一次儲存（或一篇施工日誌）一筆。
const historyEntries=()=>[
  {kind:'record',id:'r1',source:'drawing',date:'2026-12-07',created_at:'2026-12-07T09:31:27Z',actor:'Williams',cell_count:3,source_log:null,
    changes:[{plan_id:'p-cam',plan:'設備安裝',item_id:'cam-mount',item:'監視器安裝',code:'CAM10',status:'done',before:null},
      {plan_id:'p-cam',plan:'設備安裝',item_id:'cam-mount',item:'監視器安裝',code:'CAM11',status:'working',before:'pending'},
      {plan_id:'p-pipe',plan:'配管作業',item_id:'parking',item:'停車場配管施工',code:'CAM10',status:'done',before:'working'}]},
  {kind:'record',id:'r2',source:'work_log',date:'2026-12-06',created_at:'2026-12-06T08:00:00Z',actor:'王小明',cell_count:1,
    source_log:{id:'log-9',date:'2026-12-06',title:'停車場施工',can_open:true},
    changes:[{plan_id:'p-pipe',plan:'配管作業',item_id:'parking',item:'停車場配管施工',code:'CAM27',status:'done',before:null}]},
  {kind:'log',id:'log-1',source:'log',date:'2026-12-05',created_at:'2026-12-05T08:00:00Z',actor:null,cell_count:1,log:{id:'log-1',can_open:false},
    changes:[{plan_id:'p-cam',plan:'設備安裝',item_id:'cam-mount',item:'監視器安裝',code:'CAM12',status:'na'}]},
];

test('progress history filters by source, main item and keyword, keeping only matching cells',()=>{
  const c=load(),entries=historyEntries(),ids=rows=>plain(rows.map(r=>[r.id,r.changes.map(x=>x.code+'@'+x.plan_id)]));
  assert.equal(c.progressHistoryRows(entries).length,3);
  assert.deepEqual(ids(c.progressHistoryRows(entries,{source:'log'})),[['log-1',['CAM12@p-cam']]]);
  assert.deepEqual(ids(c.progressHistoryRows(entries,{plan:'p-pipe'})),[['r1',['CAM10@p-pipe']],['r2',['CAM27@p-pipe']]]);
  assert.deepEqual(ids(c.progressHistoryRows(entries,{keyword:' cam10 '})),[['r1',['CAM10@p-cam','CAM10@p-pipe']]]);
  assert.deepEqual(ids(c.progressHistoryRows(entries,{keyword:'停車場'})),[['r1',['CAM10@p-pipe']],['r2',['CAM27@p-pipe']]]);
  assert.deepEqual(plain(c.progressHistoryRows(entries,{keyword:'CAM99'})),[]);
  // 篩選不會改動原始資料。
  assert.equal(entries[0].changes.length,3);
});

test('progress history entries show before → after for records, the source log and an open button only when visible',()=>{
  const c=load(),[drawing,afterLog,log]=historyEntries();
  const html=c.progressHistoryEntryHtml(drawing);
  assert.match(html,/<strong>2026-12-07<\/strong>/);
  assert.match(html,/data-source="drawing">工程圖</);
  assert.match(html,/未填報 → <\/span><b class="progress-history-state" data-state="done">已完成/);
  assert.match(html,/未開始 → <\/span><b class="progress-history-state" data-state="working">施工中/);
  assert.match(html,/3 格/);
  assert.doesNotMatch(html,/data-construction-open-log/);
  const filtered=c.progressHistoryEntryHtml(c.progressHistoryRows([drawing],{keyword:'CAM11'})[0]);
  assert.match(filtered,/符合 1／3 格/);
  const linked=c.progressHistoryEntryHtml(afterLog);
  assert.match(linked,/工作日誌後填報/);
  assert.match(linked,/來源：2026-12-06 工作日誌「停車場施工」/);
  assert.match(linked,/data-construction-open-log="log-9"/);
  const fromLog=c.progressHistoryEntryHtml(log);
  assert.match(fromLog,/data-source="log">施工日誌</);
  assert.doesNotMatch(fromLog,/→/);
  assert.doesNotMatch(fromLog,/data-construction-open-log/);
  assert.match(fromLog,/data-state="na">不適用/);
  assert.match(c.progressHistoryEntryHtml({...log,changes:[{...log.changes[0],item:null,code:'<b>x</b>'}]}),/（子項目已刪除）.*&lt;b&gt;x&lt;\/b&gt;|&lt;b&gt;x&lt;\/b&gt;.*（子項目已刪除）/s);
});

test('changes group by main item, skip unchanged cells and carry the previous status for conflict checks',()=>{
  const c=load(),rows=c.equipmentProgressRows(fixture()),draft=new Map();
  c.applyProgressBatch(rows,draft,new Set(['CAM15']),{target:'all',status:'done'});
  assert.deepEqual(plain(c.equipmentProgressChanges(rows,draft)),[
    {plan_id:'p-net',changes:[{code:'CAM15',item:'net-pull',status:'done',before:'working'},{code:'CAM15',item:'net-test',status:'done'}]},
    {plan_id:'p-power',changes:[{code:'CAM15',item:'pw-run',status:'done'}]},
  ]);
  assert.deepEqual(plain(c.equipmentProgressChanges(rows,new Map())),[]);
});

test('Excel imports are listed as their own source in the progress history',()=>{
  const c=load(),entries=[...historyEntries(),{kind:'record',id:'r3',source:'excel',date:'2026-12-04',created_at:'2026-12-04T08:00:00Z',actor:'Williams',cell_count:1,source_log:null,
    changes:[{plan_id:'p-cam',plan:'設備安裝',item_id:'cam-mount',item:'監視器安裝',code:'CAM13',status:'done',before:'working'}]}];
  assert.equal(vm.runInContext('PROGRESS_HISTORY_SOURCES.excel',c),'Excel 匯入');
  assert.deepEqual(plain(c.progressHistoryRows(entries,{source:'excel'}).map(r=>r.id)),['r3']);
  const html=c.progressHistoryEntryHtml(entries[3]);
  assert.match(html,/data-source="excel">Excel 匯入</);
  assert.match(html,/施工中 → <\/span><b class="progress-history-state" data-state="done">已完成/);
  assert.doesNotMatch(html,/data-construction-open-log/);
  assert.match(readFileSync(new URL('../operation-guides.js',import.meta.url),'utf8'),/所有更新都記錄在工程圖的「設備進度紀錄」/);
  assert.match(readFileSync(new URL('../construction-monitor.css',import.meta.url),'utf8'),/\.progress-history-source\[data-source="excel"\]/);
});

test('Excel progress import stores equipment progress records instead of a work log',()=>{
  const source=readFileSync(new URL('../construction-workbook.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/新增一篇施工日誌|施工日誌日期|每篇日誌/);
  assert.match(source,/確認後存為設備進度紀錄（填報人為目前登入人員，可在工程圖「設備進度紀錄」分頁查看），不會新增工作日誌，也不計入施工人數。/);
  assert.match(source,/<label data-log-date hidden>施工日期<input type="date"><\/label>/);
  assert.match(source,/date\.value=date\.max=new Intl\.DateTimeFormat/);
  assert.match(source,/存為設備進度紀錄，可在工程圖「設備進度紀錄」分頁查看/);
  assert.match(source,/operation:'import_construction_matrix'/);
});
