// 由 operation-guides.js 產生 docs/operation-guide.md（網站「操作說明」與文件同一份內容）。
// 用法：node scripts/build-operation-guide.mjs；加上 --json 會把內容以 JSON 輸出到標準輸出，供合併其他系統的手冊使用。
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import vm from 'node:vm';

const file=name=>new URL(`../${name}`,import.meta.url);
export const PAGES=[['worklogs','工作日誌'],['worklogfiles','日誌附件'],['projects','工作內容'],['materials','工作內容報表'],['staffreports','員工回報']];
export function loadGuides(){const context=vm.createContext({});vm.runInContext(readFileSync(file('operation-guides.js'),'utf8'),context);return JSON.parse(JSON.stringify(context.GucOperationGuides));}
export function markdown(guides=loadGuides()){
 const lines=['<!-- 由 scripts/build-operation-guide.mjs 依 operation-guides.js 產生，請勿直接修改。 -->','','# GUC ERP 工作管理操作手冊','','網站各分頁與視窗標題旁的「操作說明」，和這份文件使用同一份內容。',''];
 for(const [page,label] of PAGES){
  lines.push(`## ${label}`,'');
  for(const guide of guides.filter(row=>row.page===page)){
   lines.push(`### ${guide.title}`,'',`位置：${guide.where}`,'',guide.summary,'');
   if(guide.access)lines.push(`**使用權限：**${guide.access}`,'');
   for(const section of guide.sections)lines.push(`#### ${section.title}`,'',...(section.steps?section.steps.map((row,index)=>`${index+1}. ${row}`):section.points.map(row=>`- ${row}`)),'');
  }
 }
 return lines.join('\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.includes('--json'))process.stdout.write(JSON.stringify({system:'GUC ERP',title:'工作管理',groups:PAGES.map(([page,label])=>({label,guides:loadGuides().filter(row=>row.page===page)}))},null,1));
 else{writeFileSync(file('docs/operation-guide.md'),markdown());console.log('已產生',fileURLToPath(file('docs/operation-guide.md')));}
}
