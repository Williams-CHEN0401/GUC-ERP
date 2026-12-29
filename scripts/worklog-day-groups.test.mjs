import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function load(pickups=[],hidden=[]){
  const context=vm.createContext({esc,state:{pickups},canModule:()=>true,statusLabel:s=>s==='completed'?'<span class="status complete">已完成</span>':'<span class="status active">進行中</span>',workLogActionMenu:log=>`<menu data-log="${log.id}"></menu>`,workLogHiddenBadge:id=>hidden.includes(id)?' <span class="worklog-hidden-badge">已隱藏</span>':''});
  for(const name of ['workLogOpenGroups','workLogDayGroups','workLogRow','workLogGroupRow','toggleWorkLogGroup'])vm.runInContext(app.match(new RegExp('function '+name+'\\([^\\n]+'))[0],context);
  return context;
}
const log=(id,date,projectId,extra={})=>({id,log_date:date,projectId,customerId:'c',customer:'屏東縣土庫國小',customerCategoryLabel:'學校機關',project:'監視廣播系統設備改善採購案',workTypeLabel:'工程施工',status:'in_progress',workerLabels:'Williams',pickupSummary:'尚未取貨',...extra});

test('土庫國小：同一天同一工作內容的 8 筆日誌合併為一列，其他日期與工作內容各自一列',()=>{
  const c=load();
  const rows=[...Array.from({length:8},(_,i)=>log('d6-'+i,'2026-12-06','p')),log('d5','2026-12-05','p'),log('other','2026-12-06','q',{project:'其他工作'})];
  const groups=c.workLogDayGroups(rows);
  assert.equal(groups.length,3);
  assert.equal(groups.map(g=>g.logs.length).join(),'8,1,1');
  assert.equal(groups[0].logs[0].id,'d6-0','keeps the sorted order inside a group');
  // 沒有工作內容的日誌（例如已刪除的工作內容）以客戶與標題分組
  assert.equal(c.workLogDayGroups([log('a','2026-12-06',null,{project:'會議'}),log('b','2026-12-06',null,{project:'會議'}),log('x','2026-12-06',null,{project:'勘查'})]).length,2);
});

test('合併列預設收合：顯示筆數與展開按鈕，各筆日誌保留雙擊開啟的列但先隱藏',()=>{
  const c=load([{workLogId:'a',quantity:3},{workLogId:'b',quantity:2},{workLogId:'z',quantity:9}]);
  const [group]=c.workLogDayGroups([log('a','2026-12-06','p',{workerLabels:'Williams、小明'}),log('b','2026-12-06','p',{workerLabels:'未指定',status:'completed'})]);
  const html=c.workLogGroupRow(group);
  assert.match(html,/class="worklog-day-group" data-work-log-group="2026-12-06\|p"/);
  assert.match(html,/當日共 2 筆工作日誌<\/small>/);
  assert.match(html,/data-work-log-group-toggle data-count="2" aria-expanded="false">展開 2 筆</);
  assert.match(html,/<td>Williams、小明<\/td>/,'merges workers and drops 未指定 when someone is named');
  assert.match(html,/<td>2 筆／5 件<\/td>/,'pickups only count this group');
  assert.match(html,/已完成[\s\S]*進行中|進行中[\s\S]*已完成/);
  assert.equal((html.match(/data-work-log-row="/g)||[]).length,2);
  assert.equal((html.match(/data-work-log-group-child="2026-12-06\|p" hidden/g)||[]).length,2);
  assert.match(c.workLogRow(log('solo','2026-12-05','p')),/^<tr data-work-log-row="solo" tabindex="0"/,'a single log stays a plain row');
});

test('展開／收合只切換該組的日誌，並記住展開狀態供重新繪製',()=>{
  const c=load();
  const children=['p','p','q'].map(key=>({dataset:{workLogGroupChild:'2026-12-06|'+key},hidden:true}));
  const attributes={};
  const button={dataset:{count:'2'},textContent:'展開 2 筆',setAttribute:(k,v)=>{attributes[k]=v;}};
  const row={dataset:{workLogGroup:'2026-12-06|p'},parentElement:{querySelectorAll:()=>children},querySelector:()=>button};
  c.toggleWorkLogGroup(row);
  assert.equal(children.map(child=>child.hidden).join(),'false,false,true');
  assert.equal(button.textContent,'收合 2 筆');assert.equal(attributes['aria-expanded'],'true');
  const [group]=c.workLogDayGroups([log('a','2026-12-06','p'),log('b','2026-12-06','p')]);
  assert.doesNotMatch(c.workLogGroupRow(group),/ hidden/,'expanded groups stay open after re-render');
  c.toggleWorkLogGroup(row);
  assert.equal(children.map(child=>child.hidden).join(),'true,true,true');
  assert.equal(button.textContent,'展開 2 筆');
});

test('分頁以合併後的列計算，並說明原始筆數',()=>{
  assert.match(app,/page=tablePage\("worklog",workLogDayGroups\(sorted\)\)/);
  assert.match(app,/renderPagination\("worklog","worklogPagination",page\.total,sorted\.length>page\.total\?`共 \$\{sorted\.length\} 筆（同日同工作內容合併後 \$\{page\.total\} 列）`:""\)/);
  assert.match(app,/function renderPagination\(name,containerId,total,label=""\)/);
  assert.match(app,/addEventListener\("click",\(event\)=>\{const group=event\.target\.closest\("\[data-work-log-group\]"\)/);
});
