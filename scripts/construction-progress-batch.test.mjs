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

test('changes group by main item, skip unchanged cells and carry the previous status for conflict checks',()=>{
  const c=load(),rows=c.equipmentProgressRows(fixture()),draft=new Map();
  c.applyProgressBatch(rows,draft,new Set(['CAM15']),{target:'all',status:'done'});
  assert.deepEqual(plain(c.equipmentProgressChanges(rows,draft)),[
    {plan_id:'p-net',changes:[{code:'CAM15',item:'net-pull',status:'done',before:'working'},{code:'CAM15',item:'net-test',status:'done'}]},
    {plan_id:'p-power',changes:[{code:'CAM15',item:'pw-run',status:'done'}]},
  ]);
  assert.deepEqual(plain(c.equipmentProgressChanges(rows,new Map())),[]);
});
