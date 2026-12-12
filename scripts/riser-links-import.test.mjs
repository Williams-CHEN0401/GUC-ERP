import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// 弱電工程昇位圖與線路 → 線路清冊與配線設定：Excel 匯入（匯出的線路清冊可直接修改後匯入）。
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const plain=value=>JSON.parse(JSON.stringify(value));
function load(){
  const c=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},esc,uid:()=>'id',state:{},canModule:()=>true});
  for(const file of ['../construction-v2.js','../construction-riser.js'])vm.runInContext(readFileSync(new URL(file,import.meta.url),'utf8'),c);
  return c;
}
// 主項目名稱含「、」：子項目以「主項目／子項目」比對，不以頓號切開主項目名稱。
function fixture(c){
  const plans=[{id:'pipe',content:'配管、配線作業',
    items:[{id:'trunk',title:'主幹配線',equipment_codes:[]},{id:'cam',title:'攝影機配線',equipment_codes:['CAM1','CAM2']}],
    drawing_points:[{id:'c1',code:'CAM1',type:'監視攝影機'},{id:'c2',code:'CAM2',type:'監視攝影機'},{id:'c3',code:'CAM3',type:'監視攝影機'},
      {id:'sw1',code:'SW-01',type:'PoE 交換器'},{id:'sw2',code:'SW-02',type:'PoE 交換器'},{id:'core',code:'CORE',type:'核心交換器'},{id:'rack',code:'RACK-1',type:'機櫃'}],
    equipment_state:[{code:'CAM1',item:'cam',status:'done'}]}];
  const devices=c.riserDevices(plans);
  const raw=[
    {id:'l1',row_version:2,cable_no:'C-01',system:'監視系統',from_equipment_id:'c1',to_equipment_id:'sw1',from_port:null,to_port:'P1',via_equipment_ids:['rack'],cable_type:'網路線',cable_spec:'CAT.6',
      quantity:1,estimated_length:42.5,actual_length:null,fiber_cores:null,status:'pending',construction_item_ids:[],note:null},
    {id:'l2',row_version:1,cable_no:null,system:'監視系統',from_equipment_id:'c2',to_equipment_id:'sw1',from_port:null,to_port:null,via_equipment_ids:[],cable_type:null,cable_spec:null,
      quantity:1,estimated_length:null,actual_length:null,fiber_cores:null,status:'pending',construction_item_ids:[],note:null},
    {id:'l3',row_version:4,cable_no:'BB-01',system:'網路系統',from_equipment_id:'sw1',to_equipment_id:'core',from_port:'G1',to_port:'G24',via_equipment_ids:[],cable_type:'光纖',cable_spec:'單模',
      quantity:2,estimated_length:120,actual_length:118.25,fiber_cores:12,status:'in_progress',construction_item_ids:['trunk'],note:'沿走廊'},
  ];
  const links=c.riserEffectiveLinks(raw,plans,devices);
  // Excel 讀回的儲存格一律是文字。
  const sheet=()=>[vm.runInContext('RISER_LINK_COLUMNS',c).map(([,label])=>label),...c.riserLinkSheetRows(links,devices,plans).map(row=>row.map(v=>String(v??'')))];
  return {plans,devices,raw,links,sheet};
}
const header=c=>vm.runInContext('RISER_LINK_COLUMNS',c).map(([,label])=>label);
const at=(c,label)=>header(c).indexOf(label);

test('exported line list imports back with no changes (round trip)',()=>{
  const c=load(),{plans,devices,links,sheet}=fixture(c);
  const columns=vm.runInContext('RISER_LINK_COLUMNS',c);
  // 經過節點與預估長度已不在畫面與 Excel。
  assert.deepEqual(plain(columns.map(([,label])=>label)),['線路編號','所屬系統','起點設備','起點連接埠','終點設備','終點連接埠','線材類型','線材規格','光纖芯數','數量','實際長度（公尺）','施工子項目','施工狀態','備註']);
  const rows=vm.runInContext('riserLinkSheetRows',c)(links,devices,plans);
  // 空白線材與規格匯出為「待設定」；未自訂的線路編號、子項目與狀態為依清冊與設備進度的結果。
  assert.deepEqual(plain(rows[1]),['CAM2','監視系統','CAM2','','SW-01','','待設定','待設定','',1,'','配管、配線作業／攝影機配線','未施工','']);
  assert.deepEqual(plain(rows[0].slice(6,13)),['網路線','CAT.6','',1,'','配管、配線作業／攝影機配線','已完成']);
  const result=vm.runInContext('riserImportLinks',c)(sheet(),{links,devices,plans});
  assert.deepEqual(plain(result.map(r=>[r.line,r.action,r.errors,r.notes])),[[2,'不變',[],[]],[3,'不變',[],[]],[4,'不變',[],[]]]);
  assert.equal(result.headerRow,1);assert.equal(result.columns.length,14);assert.deepEqual(plain(result.ignored),[]);
  // 只匯出部分欄位也能匯回，未匯出的欄位保留原值。
  const some=c.riserExportColumns(['from','to','cable_spec']),partial=[some.map(([,label])=>label),...c.riserLinkSheetRows(links,devices,plans,some).map(row=>row.map(v=>String(v??'')))];
  partial[1][2]='CAT.6A';
  const back=vm.runInContext('riserImportLinks',c)(partial,{links,devices,plans});
  assert.deepEqual(plain(back.map(r=>[r.action,r.changes])),[['更新',['線材規格：CAT.6 → CAT.6A']],['不變',[]],['不變',[]]]);
  assert.deepEqual(plain([back[0].payload.cable_no,back[0].payload.via_equipment_ids,back[0].payload.estimated_length,back[0].payload.to_port]),['C-01',['rack'],'42.5','P1']);
});

test('import updates matched lines, assigns a number to an unnumbered line, and adds new lines',()=>{
  const c=load(),{plans,devices,links,sheet}=fixture(c),rows=sheet(),importLinks=vm.runInContext('riserImportLinks',c);
  rows[1][at(c,'線材規格')]='CAT.6A';rows[1][at(c,'實際長度（公尺）')]='50.004';
  rows[2][at(c,'線路編號')]='C-02';
  rows[3][at(c,'光纖芯數')]='24';rows[3][at(c,'施工子項目')]='配管、配線作業／攝影機配線、主幹配線';rows[3][at(c,'施工狀態')]='已完成';
  rows.push(['','監視系統','CAM3','','SW-02','P3','網路線','','','','','','','']);
  const result=importLinks(rows,{links,devices,plans});
  assert.deepEqual(plain(result.map(r=>r.action)),['更新','更新','更新','新增']);
  // 更新：未填欄位沿用原值，經過節點與預估長度保留；子項目與狀態依清冊與設備進度。
  assert.deepEqual(plain(result[0].changes),['線材規格：CAT.6 → CAT.6A','實際長度：（空白） → 50']);
  assert.deepEqual(plain(result[0].payload),{id:'l1',row_version:2,from_equipment_id:'c1',to_equipment_id:'sw1',cable_no:'C-01',system:'監視系統',from_port:'',to_port:'P1',via_equipment_ids:['rack'],
    cable_type:'網路線',cable_spec:'CAT.6A',fiber_cores:'',quantity:'1',estimated_length:'42.5',actual_length:'50',note:'',construction_item_ids:['cam'],status:'completed'});
  // 依清冊編號的線路依起點與終點對應，改用自訂的線路編號。
  assert.deepEqual(plain([result[1].payload.id,result[1].payload.cable_no,result[1].changes]),['l2','C-02',['線路編號：CAM2 → C-02']]);
  // 主幹線（起點沒有清冊指派）：檔案的子項目與狀態也不套用，沿用線路原值並提示。
  assert.deepEqual(plain([result[2].payload.construction_item_ids,result[2].payload.status,result[2].payload.fiber_cores,result[2].payload.actual_length]),[['trunk'],'in_progress','24','118.25']);
  assert.deepEqual(plain([result[2].changes,result[2].notes]),[['光纖芯數：12 → 24'],['施工子項目依施工規劃清冊，檔案的值不套用','施工狀態依設備施工進度，檔案的值不套用']]);
  // 新增：未填的數量為 1、狀態未施工、規格待設定。
  assert.deepEqual(plain(result[3].payload),{from_equipment_id:'c3',to_equipment_id:'sw2',cable_no:'',system:'監視系統',from_port:'',to_port:'P3',via_equipment_ids:[],cable_type:'網路線',cable_spec:'',
    fiber_cores:'',quantity:'1',estimated_length:'',actual_length:'',note:'',construction_item_ids:[],status:'pending'});
});

test('blank cells keep stored values, 待設定 clears, roster-derived sub-items and status ignore the file with a note',()=>{
  const c=load(),{plans,devices,links}=fixture(c),importLinks=vm.runInContext('riserImportLinks',c);
  // 標題列前有說明列；欄名可用別名與半形括號，未使用的欄位列出。
  // 舊檔案的經過節點、預估長度欄列為未使用的欄位，線路原值保留。
  const result=importLinks([['土庫國小線路清冊'],[],['起點','終點','線材類型','實際長度(公尺)','經過節點','預估長度（公尺）','施工子項目','施工狀態','其他欄'],
    ['CAM1','SW-01','','','CAM2','99','配管、配線作業／主幹配線','未施工','x'],
    ['SW-01','CORE','待設定','','','','','',''],
    ['sw-01','core','','','','','','','']],{links,devices,plans});
  assert.equal(result.headerRow,3);assert.deepEqual(plain(result.ignored),['經過節點','預估長度（公尺）','其他欄']);
  assert.deepEqual(plain(result.columns.find(col=>col.label==='實際長度（公尺）')),{label:'實際長度（公尺）',header:'實際長度(公尺)'});
  assert.equal(result[0].action,'不變');assert.deepEqual(plain([result[0].payload.via_equipment_ids,result[0].payload.estimated_length]),[['rack'],'42.5']);
  assert.deepEqual(plain(result[0].notes),['施工子項目依施工規劃清冊，檔案的值不套用','施工狀態依設備施工進度，檔案的值不套用']);
  assert.deepEqual(plain([result[1].action,result[1].changes,result[1].payload.cable_spec,result[1].payload.note]),['更新',['線材類型：光纖 → （空白）'],'單模','沿走廊']);
  // 設備編號不分大小寫；同一條線路出現兩次會擋下。
  assert.deepEqual(plain(result[2].errors),['與第 5 列對應同一條線路']);
});

test('import rejects rows that cannot be saved and explains why',()=>{
  const c=load(),{plans,devices,links}=fixture(c),importLinks=vm.runInContext('riserImportLinks',c);
  const row=(values)=>{const out=Array(header(c).length).fill('');for(const [label,value] of Object.entries(values))out[at(c,label)]=value;return out;};
  const result=importLinks([header(c),
    row({起點設備:'CAM9',終點設備:'SW-01'}),
    row({起點設備:'CAM1',終點設備:'cam1'}),
    row({起點設備:'CAM3',終點設備:'SW-02',線材類型:'雙絞線',數量:'0',光纖芯數:'1.5','實際長度（公尺）':'-3'}),
    row({線路編號:'N-01',起點設備:'CAM3',終點設備:'SW-01'}),
    row({線路編號:'n-01',起點設備:'CAM3',終點設備:'CORE'}),
    row({起點設備:'CAM3',終點設備:'CORE',施工子項目:'配管、配線作業／測試',施工狀態:'完工'}),
    row({起點設備:'（已移除的設備）',終點設備:'SW-01'}),
    row({起點設備:'',終點設備:'SW-01'}),
  ],{links,devices,plans});
  // 第 5 列先出現 N-01（新增），第 6 列的 n-01 與它重複（線路編號不分大小寫）。
  // 施工子項目與狀態不套用檔案的值，填錯也不擋下，只提示。
  assert.deepEqual(plain(result.map(r=>r.action)),['錯誤','錯誤','錯誤','新增','錯誤','新增','錯誤','錯誤']);
  assert.deepEqual(plain(result.map(r=>r.errors)),[
    ['找不到起點設備「CAM9」（須為施工規劃清冊的設備編號）'],
    ['起點與終點不可為同一台設備'],
    ['線材類型「雙絞線」須為：網路線、光纖、控制線、訊號線、電源線、同軸線、其他','光纖芯數須為 1 至 1000 的整數','數量須為 1 至 1000 的整數','實際長度須為 0 至 100000 公尺'],
    [],
    ['線路編號與第 5 列重複'],
    [],
    ['起點設備已從施工規劃清冊移除，請刪除此列或改填設備編號'],
    ['請填寫起點設備'],
  ]);
  assert.deepEqual(plain([result[5].payload.construction_item_ids,result[5].payload.status,result[5].notes]),[[],'pending',['施工子項目依施工規劃清冊，檔案的值不套用','施工狀態依設備施工進度，檔案的值不套用']]);
  // 長度與資料庫相同四捨五入到小數 2 位（十進位字串計算，不受浮點誤差影響）。
  assert.deepEqual(['12.345','0.005','1.5','42.50','100000.004','7.','-3','1e3',' 1'].map(v=>c.riserLength(v)),['12.35','0.01','1.5','42.5','100000','7',null,null,null]);
  assert.throws(()=>importLinks([['線路編號','備註'],['C-01','x']],{links,devices,plans}),/找不到「起點設備」「終點設備」欄（前 10 列內）/);
  assert.throws(()=>importLinks([header(c)],{links,devices,plans}),/檔案沒有線路資料/);
  assert.throws(()=>importLinks([header(c),...Array.from({length:1001},(_,i)=>row({起點設備:'CAM3',終點設備:'SW-01',線路編號:'T'+i}))],{links,devices,plans}),/每次最多匯入 1000 條線路/);
});

test('lines with the same start and end need a cable number to be told apart',()=>{
  const c=load(),{plans,devices,raw,links}=fixture(c),importLinks=vm.runInContext('riserImportLinks',c);
  const twin=c.riserEffectiveLinks([...raw,{...raw[1],id:'l4',row_version:1}],plans,devices);
  // 同一台設備兩條依清冊編號的線路：CAM2-1、CAM2-2，可用編號分別對應。
  assert.deepEqual(plain(twin.map(l=>l.cable_no)),['C-01','CAM2-1','BB-01','CAM2-2']);
  const result=importLinks([['線路編號','起點設備','終點設備','數量'],['','CAM2','SW-01',''],['X-9','CAM2','SW-01',''],['CAM2-2','CAM2','SW-01','2']],{links:twin,devices,plans});
  assert.deepEqual(plain(result.map(r=>r.errors)),[['有多條相同起點與終點的線路，請填寫線路編號以區分'],['有多條相同起點與終點、依施工規劃清冊編號的線路（CAM2-1、CAM2-2），無法判斷要套用新編號到哪一條，請在系統的線路清冊個別修改'],[]]);
  assert.deepEqual(plain([result[2].action,result[2].payload.id,result[2].payload.cable_no,result[2].changes]),['更新','l4','',['數量：1 → 2']]);
  // 有編號的線路以編號對應；同起點終點但檔案填了新編號、既有線路都已編號時新增一條。
  const numbered=importLinks([['線路編號','起點設備','終點設備','數量'],['C-01','CAM1','SW-01','3'],['C-09','CAM1','SW-01','']],{links,devices,plans});
  assert.deepEqual(plain(numbered.map(r=>[r.action,r.payload.id||null,r.payload.quantity])),[['更新','l1','3'],['新增',null,'1']]);
});

test('line list tab offers Excel import to managers and saves the previewed rows in one request',()=>{
  const ui=readFileSync(new URL('../construction-riser.js',import.meta.url),'utf8');
  // 匯出與匯入共用欄位定義。
  assert.match(ui,/const chosen=riserExportColumns\(riserExportKeys\),columns=chosen\.map\(\(\[,label\]\)=>\(\{label\}\)\);\n      const rows=riserLinkSheetRows\(links,devices,plans,chosen\);/);
  // 只有管理權限顯示匯入；檢視權限維持原本的說明。
  assert.match(ui,/\$\{linkImportPanel\(\)\}`:'<p class="form-sync-hint">目前為檢視權限，可查看線路與匯出。<\/p>'\}/);
  assert.match(ui,/<summary>Excel 匯入線路清冊<\/summary>/);assert.match(ui,/<input type="file" data-link-import-file accept="\.xlsx">/);
  assert.match(ui,/GucWorkbookReader\.readSheet\(file,\{maxRows:RISER_LINK_IMPORT_LIMIT\+11/);
  // 有錯誤或沒有變更時不能確認；確認後同一次呼叫 save_construction_cable_links（伺服器同一交易，任一失敗全部不寫入）。
  assert.match(ui,/data-link-import-confirm \$\{errors\|\|!writes\?'disabled':''\}/);
  assert.match(ui,/apiRequest\(\{operation:'save_construction_cable_links',payload:\{project_id:projectId,links:write\.map\(r=>r\.payload\)\}\}\);linkImport=null;/);
  // 重新讀取資料後依最新線路重新比對預覽。
  assert.match(ui,/canManage=Boolean\(riser\.can_manage\);refreshLinkImport\(\);render\(\);/);
});
