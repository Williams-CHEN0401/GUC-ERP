// 全系統挑選規則：
//  1. 需要挑選或篩選客戶的畫面，一律同時提供「客戶分類」與「科室」。
//  2. 需要挑選貨品的畫面，一律提供「貨品種類」（公司工具則為「工具分類」）。
// 新增畫面時，請沿用 customerSelectorFields／syncCustomerFilterGroup／inventoryItemOptions 等共用元件，
// 並把新的挑選欄位登記在下方清單；沒有登記的挑選欄位會讓測試失敗。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import {buildErpExport} from '../supabase/functions/inventory-gateway/export-lists.ts';

const root=new URL('../',import.meta.url),read=name=>readFileSync(new URL(name,root),'utf8');
const html=read('index.html'),app=read('app.js');
const scripts=readdirSync(root).filter(name=>name.endsWith('.js'));

// 貨品（與公司工具）挑選欄位：檔案、欄位標記、同一畫面的種類欄位標記。
const ITEM_PICKERS=[
 ['app.js','name="batchItem"','data-batch-category'],
 ['app.js','name="eventInventoryItemId"','name="eventInventoryCategoryId"'],
 ['app.js','selectField("itemId"','selectField("itemCategory"'],
 ['app.js','selectField("inventoryItemId"','selectField("pickupCategoryId"'],
 ['index.html','name="item" id="adjustItem"','id="adjustCategory"'],
 ['site-returns.js','data-return-item required','data-return-item-category'],
 ['item-aliases.js','name="inventory_item_id"','name="item_category"'],
 ['shared-report-ui.js','name="item" required','name="category"'],
 ['staff-reports.js','data-staff-report-item required','data-staff-report-item-category'],
 ['tool-checkouts.js','data-tool-line-tool','data-tool-line-category']
];
// 「搜尋品項」結果清單：同樣要有種類欄位。
const ITEM_SEARCHES=[
 ['app.js','id="${type}ItemSearch"','id="${type}ItemSearchCategory"'],
 ['index.html','id="returnItemSearch"','id="returnItemSearchCategory"'],
 ['inventory-storage.js','name="q" placeholder="編號、品名、品牌、型號或品名對照"','select name="category"'],
 ['inventory-storage.js','data-st-unassigned-q','data-st-unassigned-cat']
];
// 名稱含 item 但挑的是施工子項目、不是貨品。
const NOT_GOODS=[/data-equipment-item/,/data-progress-item/,/data-assign-item/,/data-transfer-item/,/data-progress-cell/,/batchQuantityUnit/,/batchRemnantLine/];

test('每個貨品挑選欄位與品項搜尋都有貨品種類',()=>{
 for(const [file,picker,category]of [...ITEM_PICKERS,...ITEM_SEARCHES]){
  const source=read(file);
  assert.ok(source.includes(picker),`${file} 找不到已登記的挑選欄位 ${picker}，請更新清單`);
  assert.ok(source.includes(category),`${file} 的 ${picker} 缺少種類欄位 ${category}`);
 }
});

test('未登記的貨品挑選欄位會被擋下，提醒補上貨品種類',()=>{
 for(const file of [...scripts,'index.html']){
  const tags=read(file).match(/<select\b[^>]*(?:[iI]tem|line-tool)[^>]*>/g)||[];
  for(const tag of tags){
   if(/[cC]ategory|SearchScope/.test(tag)||NOT_GOODS.some(rule=>rule.test(tag)))continue;
   assert.ok(ITEM_PICKERS.some(([owner,picker])=>owner===file&&tag.includes(picker)),`${file} 有未登記的貨品挑選欄位：${tag}。請提供貨品種類並登記到 picker-rules.test.mjs`);
  }
 }
 assert.doesNotMatch(app,/function inventoryOptions\(/,'不分種類列出全部品項的舊函式不可再使用');
});

test('每個客戶挑選或篩選畫面都有客戶分類與科室',()=>{
 // 清單篩選與報表篩選：以客戶欄位所在的容器為單位檢查。
 const blocks=[...html.matchAll(/<(?:div class="filterbar|article class="gr-filter-fields|dialog )[\s\S]*?<\/(?:div|article|dialog)>/g)].map(m=>m[0]);
 const withCustomer=blocks.filter(block=>/<select (?:id="\w*Customer(?:Filter)?"|name="customer(?:Id)?")/.test(block));
 assert.equal(withCustomer.length,12,'客戶挑選畫面數量有變動，請確認新畫面也有客戶分類與科室');
 for(const block of withCustomer){
  const id=block.match(/<select (?:id|name)="(\w*[cC]ustomer\w*)"/)[1];
  assert.match(block,/<select (?:id="\w*Category(?:Filter)?"|name="category")/,`${id} 缺少客戶分類`);
  if(!block.includes('id="departmentCustomer"'))assert.match(block,/<select (?:id="\w*Department(?:Filter)?"|name="department")/,`${id} 缺少科室`);
 }
 // 表單一律使用共用的客戶選擇元件，不另外自行組客戶選單。
 const helper=read('customer-departments.js');
 for(const marker of ['customerCategoryOptions(category)','customerOptions(customerId,category)','name="departmentId"'])assert.ok(helper.includes(marker));
 for(const file of scripts.filter(name=>name!=='customer-departments.js'))assert.doesNotMatch(read(file).replace(/function customerOptions\([^\n]*/,''),/\bcustomerOptions\(|selectField\("customerId"/,`${file} 請改用 customerSelectorFields`);
});

function filterContext(extra={}){
 const elements=new Map(),element=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',disabled:false});return elements.get(id);};
 const state={projects:[{id:'p1',code:'P1',name:'甲校監視',customerId:'a',departmentId:'a1'},{id:'p2',code:'P2',name:'甲校網路',customerId:'a',departmentId:'a2'},{id:'p3',code:'P3',name:'乙局機房',customerId:'b',departmentId:''}],
  customers:[{id:'a',code:'C1',name:'甲校',category:'school'},{id:'b',code:'C2',name:'乙局',category:'government'}],customerCategories:[{code:'school',name:'學校機關'},{code:'government',name:'政府機關'}],
  customerDepartments:[{id:'a1',customerId:'a',name:'總務處'},{id:'a2',customerId:'a',name:'資訊組'}],suppliers:[],receipts:[],pickups:[],inventory:[]};
 const c=vm.createContext({state,tableState:{pickup:{page:1,perPage:10},receipt:{page:1,perPage:10}},document:{querySelector:element,addEventListener(){}},editableRowAttributes:()=>'',emptyRow:()=>'',renderPagination(){},canModule:()=>true,...extra});
 for(const name of ['esc','byId','valueText','matches','sortRows','tablePage','customerCategoryChoices'])vm.runInContext(app.split('\n').find(line=>line.startsWith('function '+name+'(')),c);
 const appointments=read('customer-appointments.js');
 vm.runInContext(appointments.slice(appointments.indexOf('function refreshFilterOptions('),appointments.indexOf('function syncProjectFilters(')),c);
 return {c,element,state};
}

test('取貨清單依客戶分類、客戶與科室篩選，工作內容選單跟著縮小',()=>{
 const {c,element,state}=filterContext();vm.runInContext(read('receipt-documents.js'),c);
 state.pickups=state.projects.map((p,i)=>({id:'k'+i,documentId:'d'+i,documentNo:'2026122'+i,date:'2026-12-20',projectId:p.id,customerId:p.customerId,departmentId:p.departmentId,itemId:'i',quantity:1,account:'測試',note:''}));
 const names=()=>{c.refreshTransactionFilters();c.renderPickupDocuments();return ['甲校監視','甲校網路','乙局機房'].filter(name=>element('#pickupTable').innerHTML.includes(name));};
 const choices=()=>['甲校監視','甲校網路','乙局機房'].filter(name=>element('#pickupScopeFilter').innerHTML.includes(name));
 assert.deepEqual(names(),['甲校監視','甲校網路','乙局機房']);assert.equal(element('#pickupFilterDepartment').disabled,true);
 element('#pickupFilterCategory').value='school';assert.deepEqual(names(),['甲校監視','甲校網路']);assert.deepEqual(choices(),['甲校監視','甲校網路']);
 assert.doesNotMatch(element('#pickupFilterCustomer').innerHTML,/乙局/);
 element('#pickupFilterCustomer').value='a';names();assert.equal(element('#pickupFilterDepartment').disabled,false);
 element('#pickupFilterDepartment').value='a2';assert.deepEqual(names(),['甲校網路']);assert.deepEqual(choices(),['甲校網路']);
 // 換成別的分類時，原本的客戶與科室不再適用，會自動清除。
 element('#pickupFilterCategory').value='government';assert.deepEqual(names(),['乙局機房']);assert.equal(element('#pickupFilterCustomer').value,'');assert.equal(element('#pickupFilterDepartment').value,'');
});

test('工作指派管理可用 Gateway 補上的客戶與科室篩選；舊回應改由工作內容對照',()=>{
 const {c,element}=filterContext({groupPendingAssignments:rows=>rows});
 const source=read('assignment-management.js');vm.runInContext(source.slice(source.indexOf('function assignmentManagementGroups('),source.indexOf('function assignmentManagementRow(')),c);
 const rows=[{id:'1',status:'pending',project_id:'p1',customer_id:'a',department_id:'a1'},{id:'2',status:'pending',project_id:'p3'}];
 const ids=()=>Array.from(c.assignmentManagementGroups(rows,'','',c.assignmentCustomerMatches),r=>r.id);
 c.syncCustomerFilterGroup('assignmentFilter');assert.deepEqual(ids(),['1','2']);
 element('#assignmentFilterCategory').value='government';assert.deepEqual(ids(),['2']);
 element('#assignmentFilterCategory').value='';element('#assignmentFilterCustomer').value='a';element('#assignmentFilterDepartment').value='a2';assert.deepEqual(ids(),[]);
 element('#assignmentFilterDepartment').value='a1';assert.deepEqual(ids(),['1']);
});

test('只選貨品種類也會列出品項，並可再用關鍵字縮小',()=>{
 const c=vm.createContext({itemAliasTerms:()=>[],state:{inventory:[{id:'x',categoryId:'one',name:'光纖'},{id:'y',categoryId:'two',name:'網路線'},{id:'z',categoryId:'one',name:'光纖盒'}],categories:[{id:'one',active:true},{id:'two',active:true}]}});
 for(const name of ['valueText','matches','sortRows','pickupSearchItems'])vm.runInContext(app.split('\n').find(line=>line.startsWith('function '+name+'(')),c);
 assert.deepEqual(Array.from(c.pickupSearchItems('','one'),i=>i.id).sort(),['x','z']);
 assert.deepEqual(Array.from(c.pickupSearchItems('盒','one'),i=>i.id),['z']);
 assert.deepEqual(Array.from(c.pickupSearchItems('網路','one'),i=>i.id),[]);
 assert.deepEqual(Array.from(c.pickupSearchItems(''),i=>i.id),[]);
});

test('匯出篩選與畫面一致：案場餘料可依科室，取貨、維修品與工程施工分類帶入客戶條件',()=>{
 const site={customers:[{id:'a',name:'甲校',category:'school'}],projects:[{id:'p1',name:'監視',department_id:'a1'},{id:'p2',name:'網路',department_id:'a2'}],items:[],documents:[{id:'1',document_no:'R1',customer_id:'a',project_id:'p1',status:'active',lines:[]},{id:'2',document_no:'R2',customer_id:'a',project_id:'p2',status:'active',lines:[]}]};
 const rows=filters=>buildErpExport({resource:'site_returns',scope:'filtered',columns:['document_no'],filters},{siteReturnData:site,customer_categories:[]},false).rows;
 assert.deepEqual(rows({department_id:'a2'}),[['R2']]);assert.equal(rows({}).length,2);
 const ui=read('excel-export-ui.js');
 for(const prefix of ['pickupFilter','repairFilter','constructionFilter'])assert.ok(ui.includes(`...customerFilters('${prefix}')`));
 assert.ok(read('site-returns.js').includes("department_id:val('returnDepartment')"));
});

test('Gateway 只在已授權的資料列補欄位，不增加資料列',async()=>{
 const source=stripTypeScriptTypes(read('supabase/functions/inventory-gateway/index.ts').replace(/^import .*node:async_hooks.*;\r?\n/m,''),{mode:'strip'});
 const c=vm.createContext({datasets:{categories:{path:'product_categories'}},getAll:async path=>path.startsWith('projects')?[{id:'p1',customer_id:'a',department_id:null},{id:'hidden',customer_id:'b',department_id:'b1'}]:path.startsWith('inventory_items')?[{id:'i1',category_id:'cat'},{id:'hidden',category_id:'cat'}]:[{id:'cat',name:'線材'}]});
 const start=source.indexOf('async function withAssignmentCustomer(');assert.ok(start>0);
 vm.runInContext(source.slice(start,source.indexOf('async function withStorageSnapshot(')),c);
 const assignments=await c.withAssignmentCustomer({records:[{id:'1',project_id:'p1'}]});
 assert.equal(JSON.stringify(assignments.records),JSON.stringify([{id:'1',project_id:'p1',customer_id:'a',department_id:null}]));
 const estimates=await c.withItemCategories({records:[],items:[{id:'i1',name:'光纖'},{id:'i2',name:'未分類品'}],can_write:true});
 assert.equal(JSON.stringify(estimates.items),JSON.stringify([{id:'i1',name:'光纖',category_id:'cat',category:'線材'},{id:'i2',name:'未分類品',category_id:null,category:'未分類'}]));
 assert.equal(estimates.can_write,true);
});
