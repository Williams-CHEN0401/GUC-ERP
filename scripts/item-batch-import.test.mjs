import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const app=read('app.js'),html=read('index.html'),gateway=read('supabase/functions/inventory-gateway/index.ts');
const migration=read('supabase/migrations/20261223170000_inventory_item_batch_limit.sql');
const pick=name=>{const start=app.indexOf(`\nfunction ${name}(`);assert.ok(start>=0,name);return app.slice(start,app.indexOf('\nfunction ',start+1));};

function load({categories,inventory}={}){
  const context=vm.createContext({console,TextEncoder,Uint8Array,DataView,document:{addEventListener(){},querySelectorAll:()=>[]},window:{addEventListener(){},removeEventListener(){}},
    state:{categories:categories||[{id:'cam',name:'監控設備',active:true},{id:'wire',name:'弱電線材',active:true},{id:'cable',name:'電線&電纜類',active:true},{id:'old',name:'停用類',active:false}],
      inventory:inventory||[{id:'i1',code:'A001',categoryId:'cam',name:'槍型攝影機',brand:'海康',model:'DS-2CD'}]}});
  vm.runInContext('const MAX_BATCH_ROWS=20;'+['byId','sortRows','normalizeItemKey','normalizeInventoryName','looseMeterCategory','inventoryUnitIsMeter','cableLengthEnabled','itemBatchRowError','itemBatchPayload','collectItemBatchRows'].map(pick).join('\n'),context);
  vm.runInContext(read('shared-excel-export.js'),context);
  vm.runInContext(read('item-batch-import.js'),context);
  return context;
}
const plain=value=>JSON.parse(JSON.stringify(value));
const HEAD=['貨品種類','品項名稱','品牌','型號','單位','期初庫存','期初散料(米)','預設長度（公尺）'];
const run=(context,rows,lines)=>{const {items,ignored}=context.parseItemImport(rows,lines);return {rows:plain(context.previewItemImport(items)),ignored:plain(ignored)};};

test('valid rows become the same payload as the manual form',()=>{
  const c=load(),{rows}=run(c,[HEAD,['監控設備',' 半球攝影機 ','海康','1/2','台','5'],['弱電線材','CAT.6 網路線','太平洋','','箱','2','12.5','305'],['電線＆電纜類','電源線','華新','','米','1,000']]);
  assert.deepEqual(rows.map(r=>[r.line,r.status,r.note]),[[2,'new',''],[3,'new',''],[4,'new','']]);
  assert.deepEqual(plain(c.itemBatchPayload(rows.map(r=>r.item))),[
    {category_id:'cam',item_name:'半球攝影機',brand:'海康',model:'1/2',unit:'台',meters_per_unit:null,opening_quantity:5,opening_meters:0},
    {category_id:'wire',item_name:'CAT.6 網路線',brand:'太平洋',model:'',unit:'箱',meters_per_unit:305,opening_quantity:2,opening_meters:12.5},
    {category_id:'cable',item_name:'電源線',brand:'華新',model:'',unit:'米',meters_per_unit:null,opening_quantity:1000,opening_meters:0}]);
});

test('title rows, reordered and unknown columns, blank rows and real Excel row numbers are handled',()=>{
  const {rows,ignored}=run(load(),[['115 年採購清單'],['品項編號','品項名稱 *','單位','品牌','貨品種類','目前庫存'],['','半球攝影機','台','海康','監控設備','9'],[],['','球型攝影機','台','海康','監控設備','3']],[1,3,4,5,8]);
  assert.deepEqual(rows.map(r=>[r.line,r.status,r.item.quantity]),[[4,'new',0],[8,'new',0]]);
  assert.deepEqual(ignored,['品項編號','目前庫存'],'目前庫存不可默默當成期初庫存');
});

test('every invalid row reports its own reason',()=>{
  const line=(...cells)=>cells,{rows}=run(load(),[HEAD,
    line('監視設備','甲','乙','','台'),line('停用類','甲','乙','','台'),line('','甲','乙','','台'),line('監控設備','','乙','','台'),line('監控設備','甲','','','台'),line('監控設備','甲','乙','',''),
    line('監控設備','甲','乙','','台','1.5'),line('監控設備','甲','乙','','台','-1'),line('監控設備','甲','乙','','台','十'),line('監控設備','甲','乙','','台','1','3'),line('弱電線材','甲','乙','','米','1','','305'),
    line('弱電線材','甲','乙','','米','1','2'),line('弱電線材','甲','乙','','箱','1','1.234'),line('弱電線材','甲','乙','','箱','1','','0'),line('監控設備','甲'.repeat(201),'乙','','台')]);
  assert.ok(rows.every(r=>r.status==='error'));
  const expected=[/找不到貨品種類「監視設備」/,/「停用類」已停用/,/請選擇貨品種類/,/請輸入品項名稱/,/請輸入品牌/,/請輸入單位/,/0 以上整數/,/0 以上整數/,/0 以上整數/,/「監控設備」不使用/,/不需要設定預設長度/,/單位已是米/,/期初米數須為非負數/,/預設長度須為正數/,/品項名稱不可超過 200 個字/];
  expected.forEach((pattern,index)=>assert.match(rows[index].note,pattern));
});

test('existing items are skipped, in-file duplicates are errors, same-name items are flagged',()=>{
  const {rows}=run(load(),[HEAD,['監控設備','槍型攝影機','海康','ds-2cd','台','3'],['監控設備','槍型攝影機','大華','X1','台'],['監控設備','槍型攝影機','大華','x1','台']]);
  assert.deepEqual(rows.map(r=>r.status),['exists','new','error']);
  assert.match(rows[0].note,/A001 相同，不新增，也不變更庫存/);
  assert.match(rows[1].note,/已有同名品項 A001（海康 DS-2CD）/);
  assert.match(rows[2].note,/與第 3 列重複/);
});

test('missing or repeated headers, empty files and more than 200 rows are rejected before preview',()=>{
  const c=load(),row=i=>['監控設備','攝影機 '+i,'海康','','台'];
  assert.throws(()=>c.parseItemImport([['a','b']]),/請先下載匯入範本/);
  assert.throws(()=>c.parseItemImport([['貨品種類','品項名稱'],row(1)]),/缺少必填欄位：「品牌」、「單位」/);
  assert.throws(()=>c.parseItemImport([[...HEAD,'品牌'],row(1)]),/「品牌」欄重複/);
  assert.throws(()=>c.parseItemImport([HEAD,['','']]),/沒有資料/);
  assert.equal(c.parseItemImport([HEAD,...Array.from({length:200},(_,i)=>row(i))]).items.length,200);
  assert.throws(()=>c.parseItemImport([HEAD,...Array.from({length:201},(_,i)=>row(i))]),/最多匯入 200 筆，這個檔案有 201 筆/);
});

test('preview escapes file content and lists errors first',()=>{
  const c=load(),{rows}=run(c,[HEAD,['監控設備','<img src=x>','海康','','台'],['監控設備','','海康','','台']]);
  vm.runInContext('function esc(value){return String(value??"").replace(/[&<>\'"]/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;","\'":"&#39;",\'"\':"&quot;"})[char]);}',c);
  const out=c.itemImportPreviewHtml(rows);
  assert.ok(!out.includes('<img')&&out.includes('&lt;img src=x&gt;'));
  assert.ok(out.indexOf('data-import-status="error"')<out.indexOf('data-import-status="new"'));
  assert.match(out,/共 2 筆：新增 1、已存在 0，<b class="danger-text">1 筆有錯誤/);
});

function zipParts(bytes){const out=new Map(),decode=b=>new TextDecoder().decode(Uint8Array.from(b));for(let pos=0;new DataView(bytes.buffer,bytes.byteOffset+pos).getUint32(0,true)===0x04034b50;){const view=new DataView(bytes.buffer,bytes.byteOffset+pos),size=view.getUint32(18,true),length=view.getUint16(26,true),start=pos+30+length+view.getUint16(28,true);out.set(decode(bytes.slice(pos+30,pos+30+length)),decode(bytes.slice(start,start+size)));pos=start+size;}return out;}
test('template has a category drop-down, text columns and a guide sheet; ordinary exports are unchanged',()=>{
  const c=load(),files=zipParts(c.itemImportTemplate()),sheet=files.get('xl/worksheets/sheet1.xml'),guide=files.get('xl/worksheets/sheet2.xml');
  assert.deepEqual([...sheet.matchAll(/<t xml:space="preserve">([^<]+)<\/t>/g)].map(m=>m[1]),HEAD);
  assert.match(sheet,/<dataValidations count="1"><dataValidation type="list"[^>]* sqref="A2:A201"><formula1>'填寫說明'!\$A\$2:\$A\$4<\/formula1>/);
  assert.equal((sheet.match(/ style="6"/g)||[]).length,5,'種類、名稱、品牌、型號、單位為文字格式');
  assert.ok(guide.includes('電線&amp;電纜類')&&!guide.includes('停用類'));
  assert.match(files.get('xl/workbook.xml'),/sheetId="1" r:id="rId1"\/><sheet name="填寫說明" sheetId="2" r:id="rId3"/);
  const ordinary=zipParts(c.GucExcelExport.buildWorkbook([{key:'a',label:'甲',text:true}],[['1']]));
  assert.equal(ordinary.size,6);
  assert.doesNotMatch(ordinary.get('xl/worksheets/sheet1.xml'),/dataValidations|style="6"/);
  assert.match(ordinary.get('xl/styles.xml'),/<cellXfs count="6">/);
});

test('manual form keeps its limit, checks and messages',()=>{
  const c=load(),make=values=>({querySelector:selector=>{const name=/name="(\w+)"/.exec(selector)[1];return {disabled:false,value:'',...(typeof values[name]==='object'?values[name]:{value:values[name]??''})};}});
  const collect=rows=>{c.document.querySelectorAll=()=>rows.map(make);return plain(c.collectItemBatchRows());};
  const good={category:'wire',name:' 線 ',brand:'牌',unit:'箱',quantity:'2',metersPerUnit:'305',openingMeters:'1.5'};
  assert.deepEqual(collect([good]),[{categoryId:'wire',name:'線',brand:'牌',model:'',unit:'箱',quantity:2,metersPerUnit:305,openingMeters:1.5}]);
  assert.throws(()=>collect([good,{...good,name:'x',brand:''}]),/^Error: 第 2 列：請輸入品牌。$/);
  assert.throws(()=>collect([good,good]),/同一批次中有重複品項/);
  assert.throws(()=>collect([{category:'cam',name:'槍型攝影機',brand:'海康',model:'DS-2CD',unit:'台',quantity:'0',metersPerUnit:{disabled:true},openingMeters:{disabled:true}}]),/與既有品項 A001 重複/);
  assert.throws(()=>collect(Array.from({length:21},()=>good)),/1～20 筆/);
});

test('entry, module and the 200-row limit are wired through page, gateway and database',()=>{
  assert.match(html,/data-item-import>匯入 Excel<\/button>/);
  assert.ok(html.indexOf('src="/item-alias-xlsx.js"')<html.indexOf('src="/item-batch-import.js"'));
  assert.equal(vm.runInContext('ITEM_IMPORT_LIMIT',load()),200);
  assert.match(gateway,/operation === "create_inventory_item_batch"\) \{ requireOperation\(user,operation,payload,\["admin"\]\); if\(!Array\.isArray\(payload\.rows\)\|\|payload\.rows\.length<1\|\|payload\.rows\.length>200\)/);
  assert.match(migration,/jsonb_array_length\(p_rows\) < 1 or jsonb_array_length\(p_rows\) > 200 then/);
  assert.match(migration,/SECURITY DEFINER\s+SET search_path TO ''/);
});
