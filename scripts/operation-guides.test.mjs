// 工作管理的操作說明：每個分頁與視窗都有「操作說明」、固定說明不再常駐畫面、必要的警告仍保留，文件與網站內容一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import vm from 'node:vm';
import {loadGuides,markdown} from './build-operation-guide.mjs';

const root=new URL('../',import.meta.url),read=name=>readFileSync(new URL(name,root),'utf8').replace(/\r\n/g,'\n');
const guides=loadGuides(),ids=new Set(guides.map(guide=>guide.id)),html=read('index.html');
const sources=['index.html',...readdirSync(root).filter(name=>name.endsWith('.js')&&!name.startsWith('operation-guide'))],ui=sources.map(read).join('\n').replace(/^\s*\/\/.*$/gm,''); // 整行的程式註解不會顯示在畫面上
const EXAMPLES=new Set(['網路攝影機']); // 說明裡舉例用的設備類型，不是畫面上的按鈕或欄位
const section=id=>html.split(/(?=<section class="page)/).find(part=>part.slice(0,80).includes(`id="${id}"`))||"";
function runtime(globals={}){const c=vm.createContext({document:{addEventListener(){},querySelector:()=>null},...globals});vm.runInContext(read('operation-guides.js')+'\n'+read('operation-guide-ui.js'),c);return c;}

test('每則說明都有用途與內容，識別碼不重複，且屬於工作管理的分頁',()=>{
 const pages=[...html.match(/<nav id="workManagementTabs"[\s\S]*?<\/nav>/)[0].matchAll(/data-page="([^"]+)"/g)].map(match=>match[1]);
 assert.equal(ids.size,guides.length);assert.deepEqual([...new Set(guides.map(guide=>guide.page))].sort(),[...pages].sort());
 for(const guide of guides){
  for(const key of ['title','where','summary'])assert.ok(guide[key]?.trim(),`${guide.id}.${key}`);
  assert.ok(guide.sections.length,guide.id);
  for(const part of guide.sections){assert.ok(part.title,guide.id);assert.equal(Boolean(part.steps)!==Boolean(part.points),true,`${guide.id}／${part.title}`);assert.ok((part.steps||part.points).length,`${guide.id}／${part.title}`);}
 }
});
test('工作管理每個分頁與子分頁的標題旁都有「操作說明」按鈕',()=>{
 for(const [page,guide] of [['worklogs','worklogs'],['worklogfiles','worklogfiles'],['projects','projects'],['projects','construction'],['projects','planning'],['materials','report'],['staffreports','staffreports']])
  assert.match(section(page),new RegExp(`<div class="operation-guide-title"><h2>[^<]+</h2><button type="button" class="outline operation-guide-button" data-operation-guide="${guide}">操作說明</button></div>`),`${page}／${guide}`);
 assert.match(html,/<button type="button" class="outline operation-guide-button" data-operation-guide hidden>操作說明<\/button><button data-close>/,'共用表單視窗');
 assert.match(html,/operation-guides\.css/);assert.match(html,/operation-guides\.js" defer><\/script>\s*<script src="\/operation-guide-ui\.js" defer/);
});
test('獨立視窗與面板都有「操作說明」，按鈕指向存在的內容，而且每則說明都開得到',()=>{
 const used=new Map();for(const name of sources)for(const [,id] of read(name).matchAll(/data-operation-guide="([^"$]+)"/g)){assert.ok(ids.has(id),`${name}：${id} 沒有對應的操作說明`);(used.get(id)||used.set(id,new Set()).get(id)).add(name);}
 for(const [id,name] of [['roster','construction-roster.js'],['roster-import','construction-roster.js'],['roster-types','construction-roster.js'],['roster-wiring','construction-roster.js'],['roster-sync','construction-roster.js'],['riser','construction-riser.js'],['site-views','construction-site-views.js'],['drawing-points','construction-drawings.js'],['equipment-progress','construction-progress-batch.js'],['equipment-progress','construction-workbook.js'],['report-materials','shared-report-ui.js']])assert.ok(used.get(id)?.has(name),`${name} 缺少 ${id}`);
 const linked=read('operation-guide-ui.js');for(const id of ids)assert.ok(used.has(id)||linked.includes(`'${id}'`),`${id} 沒有任何入口`);
});
test('共用表單視窗依內容對應說明；不屬於工作管理的表單不顯示',()=>{
 const {modalGuide}=runtime().GucOperationGuideUI,of=(type,extra={})=>modalGuide({dataset:{type,...extra}});
 assert.deepEqual(['workLogModal','projectModal','constructionPlanListModal','constructionPlanEditModal','constructionDrawingModal'].map(type=>of(type)),['worklog-form','project-form','planning','plan-edit','drawings']);
 assert.equal(of('attachmentModal',{workLogId:'x'}),'attachments');for(const type of ['attachmentModal','pickupModal','supplierModal',undefined])assert.equal(of(type),'');
 for(const type of ['workLogModal','projectModal','attachmentModal','constructionPlanListModal','constructionPlanEditModal','constructionDrawingModal'])assert.match(read('app.js').match(/const GUIDED_MODALS=\[[^\]]+\]/)[0],new RegExp(`"${type}"`));
});
test('說明內容會跳脫特殊字元，步驟用編號、規則用項目符號',()=>{
 const html=runtime().GucOperationGuideUI.render({summary:'<b>',access:'管理員',sections:[{title:'步驟',steps:['一','二']},{title:'規則',points:['&']}]});
 assert.match(html,/&lt;b&gt;/);assert.match(html,/<b>使用權限<\/b>管理員/);assert.match(html,/<ol><li>一<\/li><li>二<\/li><\/ol>/);assert.match(html,/<ul><li>&amp;<\/li><\/ul>/);
});
test('說明提到的按鈕、欄位與分頁名稱都和畫面相同',()=>{
 for(const guide of guides)for(const [,name] of JSON.stringify(guide).matchAll(/「([^「」]+)」/g))assert.ok(EXAMPLES.has(name)||ui.includes(name),`${guide.id}：畫面上沒有「${name}」，請更新 operation-guides.js`);
});
test('已收進操作說明的固定說明不再常駐畫面',()=>{
 for(const text of ['工作內容編號依 YYMMNNN','依小額採購或標案整理工程施工','列出有上傳附件的工作日誌，','回報材料不足、工作狀況、現場','送出後管理者會在 ERP 看到','整合施工規劃、工作日誌、人員及用料','日期區間同時套用於取貨、退料','跨客戶與工作內容管理工程','點選 ＋ 展開施工規劃','可在「搜尋／篩選」的「排序依據」更改','累積達指定的實際施工天數','每項可分別填寫日誌、勾選完成','依施工主項目管理設備，並指派','設備名稱空白時使用暫時名稱','編號依設備類型的縮寫自動產生','縮寫是設備編號的開頭','本案全部主項目中尚未配線的設備','將本案全部施工主項目的設備','案場只能檢視與下載','一次設定選取設備的建築物或樓層','由施工規劃清冊（設備與配線節點）、線路與設備規格自動產生','例如：類型「網路攝影機」','設備規格以清冊設備識別碼關聯','選擇要在案場承攬系統顯示的工程圖、昇位圖','選擇設備後，先點圖上的編號，再點','例如 1F 平面圖指定','填寫當天實際到場人數','只設定本工作內容的預計量'])assert.ok(!ui.includes(text),`仍常駐顯示：${text}`);
 // 其他模組的清單仍保留這一行；工作管理的分頁已寫在操作說明。
 for(const page of ['worklogs','worklogfiles','projects','materials','staffreports']){assert.ok(section(page),page);assert.doesNotMatch(section(page),/雙擊資料列開啟內容；/,page);}
});
test('錯誤、警告、確認、空白狀態與即時狀態仍留在畫面上',()=>{
 for(const [name,texts] of Object.entries({
  'app.js':['改為「已結案」後，客戶已確認的報價單會在會計系統自動轉為「請款中」。','只將這筆日誌改歸到所選工作內容；取貨保留原工作並解除連結','隱藏後只有管理員看得到','已選 ${selectedCount} 位'],
  'construction-plan-ui.js':['此工作內容還沒設定工程施工分類','你沒有此工作內容的施工規劃建立權限','你的帳號不在施工人員名單','所有施工規劃與報表會一併更新','目前依「${option'],
  'construction-roster.js':['這些列沒有設備編號，會建立為新設備；同一個檔案再匯入一次會重複建立','data-batch-preview','data-line-result','缺少建築物 ${groups.building.length} 台','檔案沒有「施工主項目」欄','此施工規劃尚未建立子項目'],
  'construction-riser.js':['尚無可繪製的設備','系統檢核不取代專業審查','新增線路：在圖塊上按住並拖曳','目前為檢視權限，可查看線路與匯出'],
  'construction-drawings.js':['設備點位只放在第 1 頁','請先在「客戶與供應商」為此客戶啟用承攬內容','已定位 ${count}／${codes.length}','目前為檢視權限，可查看與下載工程圖'],
  'construction-site-views.js':['已在案場刪除，重新選擇版本並同步後才會再顯示','只有可管理此案設備清冊的帳號可以同步'],
  'construction-workbook.js':['空白和「未填報」會保留原值'],
  'work-log-construction-reminder.js':['此工作內容仍有未完成的施工項目'],
  'staff-reports.js':['此回報已結案；如有新狀況，請另外送出回報'],
  'work-content-report.js':['點選日期的長條，查看當天的施工人員名稱','尚未設定預計用料'],
 }))for(const text of texts)assert.ok(read(name).includes(text),`${name} 缺少：${text}`);
});
test('共用報表只在 ERP 收起固定說明；會計系統沿用原本文字，缺少價格的提醒兩邊都顯示',()=>{
 const c=vm.createContext({});vm.runInContext(read('work-content-report.js'),c);
 const report={project:{id:'p',name:'範例工程'},materialStats:[{id:'m',name:'網路線',unit:'箱',quantity:2,categoryId:'c',categoryName:'線材'}],materialCategoryStats:[{id:'c',name:'線材',quantity:2,recordCount:1}],workerStats:[],dailyRows:[],materialRows:[],constructionPlans:[],materialEstimates:{records:[],can_write:true},kpis:{}};
 const render=options=>c.GUCWorkContentReport.render({report,tab:'materials',...options}),plain=render({}),guided=render({guided:true});
 assert.match(plain,/淨用料＝領用－有效退料/);assert.match(plain,/預計量為整個工作內容的用量/);
 assert.doesNotMatch(guided,/淨用料＝領用－有效退料|預計量為整個工作內容的用量|依貨品種類分組/);assert.match(guided,/尚未設定預計用料/);
 assert.match(read('app.js'),/GUCWorkContentReport\.render\(\{[^}]*guided:true\}\)/);
 assert.match(read('work-content-report.js'),/guided\?priced&&missing\?`<p class="gr-chart-note">\$\{num\(missing\)\} 個品項未設定價格，未計入金額。<\/p>`/);
});
test('docs/operation-guide.md 與網站內容一致，範例不含實際客戶或建築物名稱',()=>{
 assert.equal(read('docs/operation-guide.md'),markdown(),'請執行 node scripts/build-operation-guide.mjs');
 assert.doesNotMatch(markdown(),/國小|國中|高中|高工|大學|醫院|公所/);
});
