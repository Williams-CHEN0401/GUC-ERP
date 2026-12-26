import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// iPad 版面：日期欄位不超出所在欄位、平板清單欄寬依內容調整（共用的 typography-rwd.css）。
const css=readFileSync(new URL('../typography-rwd.css',import.meta.url),'utf8');
const TEMPORAL='input:is([type="date"], [type="time"], [type="datetime-local"], [type="month"], [type="week"])';

test('date and time fields stay inside their form cell on iPad Safari (no native button drawing, left-aligned value)',()=>{
  const rule=css.slice(css.indexOf(TEMPORAL+' {'));
  assert.ok(css.includes(TEMPORAL+' {'),'temporal input rule present');
  assert.match(rule,/^[^}]*box-sizing: border-box; min-width: 0; max-width: 100%;\s*\}/);
  assert.match(css,/::-webkit-date-and-time-value \{\s*margin: 0; text-align: left;/);
});

test('tablet lists keep header text on one line and whole words in cells, so columns size to their content',()=>{
  const block=css.slice(css.indexOf('@media (pointer: coarse) and (min-width: 700px)'));
  assert.ok(block.length>0,'tablet media block present');
  assert.match(block,/:is\(\.table-card, \.table-wrap, \.roster-table-scroll, \.gr-table\) table:not\(\[data-pane="categories"\] table, \[data-customer-pane="categories"\] table\) thead :is\(th, th > button\) \{ white-space: nowrap; \}/);
  // 首頁：維修品與待辦工作上下排列；首頁小表格改依內容決定欄寬（原本固定比例欄寬）。
  assert.match(block,/\.dashboard-pair \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(block,/\.dashboard-focus \.table-card table \{ table-layout: auto; \}/);
  assert.match(block,/\.dashboard-focus \.table-card table :is\(th, td\) \{ width: auto; \}/);
  assert.match(block,/table:not\([^)]*\) td \{ word-break: keep-all; overflow-wrap: break-word; max-width: 16em; \}/);
  // 清單框可左右捲動（既有規則），表格放不下時不會撐開頁面。
  assert.match(css,/:is\(\.table-card, \.table-wrap\) \{ min-width: 0; max-width: 100%; overflow-x: auto;/);
});
test('iOS-only native drawing switch and content-sized tablet tables',()=>{
  // 只有 iOS／iPadOS（支援 -webkit-touch-callout）改掉系統按鈕樣式；電腦版日期欄位外觀不變。
  assert.match(css,/@supports \(-webkit-touch-callout: none\) \{\s*input:is\(\[type="date"\][^{]*\{ -webkit-appearance: none; appearance: none; \}\s*\}/);
  const block=css.slice(css.indexOf('@media (pointer: coarse) and (min-width: 700px)'));
  assert.match(block,/table:not\([^{]*\) \{ width: max-content; min-width: 100%; \}/);
  // 電腦版（滑鼠）不套用平板規則。
  assert.doesNotMatch(css,/@media \(any-pointer: coarse\)/);
});
test('desktop lists keep header text on one line without changing column widths',()=>{
  const start=css.indexOf('@media (pointer: fine) and (min-width: 700px) {');
  assert.ok(start>0,'desktop media block present');
  const block=css.slice(start,css.indexOf('\n}',start));
  assert.match(block,/:is\(\.table-card, \.table-wrap, \.roster-table-scroll, \.gr-table\) table:not\([^{]*\.dashboard-focus table, \.riser-spec-table\) thead :is\(th, th > button\) \{ white-space: nowrap; \}/);
  // 首頁小表格與設備規格填寫表維持原欄寬：只在標點處換行，不把詞拆開。
  assert.match(block,/:is\(\.dashboard-focus \.table-card, \.riser-spec-table\) thead :is\(th, th > button\) \{ word-break: keep-all; overflow-wrap: normal; \}/);
  // 電腦版不改內容欄寬，避免原本放得下的清單變成要左右捲動。
  assert.doesNotMatch(block,/max-content|max-width|table-layout/);
});
test('phone lists size columns to their content and keep card layouts and permission tables as they are',()=>{
  const start=css.indexOf('@media (max-width: 699px) {');
  assert.ok(start>0,'phone media block present');
  const block=css.slice(start,css.indexOf('\n}',start)),SCOPE=':is(.table-card, .table-wrap, .gr-table) table:not([data-pane="categories"] table, [data-customer-pane="categories"] table, #permissionSettings table)';
  assert.ok(block.includes(SCOPE+' { width: max-content; min-width: 100%; }'));
  assert.ok(block.includes(SCOPE+' thead :is(th, th > button) { white-space: nowrap; }'));
  assert.ok(block.includes(SCOPE+' td { word-break: keep-all; overflow-wrap: break-word; max-width: 11em; }'));
  // 手機上改為卡片排列的清冊不可套用欄寬規則。
  assert.doesNotMatch(block,/roster-table|progress-table/);
  assert.match(block,/\.dashboard-focus \.table-card table \{ table-layout: auto; \}/);
});
test('category table header stays on one line on tablets',()=>{
  const start=css.indexOf('@media (min-width: 641px) and (max-width: 1100px) {');
  assert.ok(start>0);
  assert.match(css.slice(start,css.indexOf('\n}',start)),/#inventory \[data-pane="categories"\] th > \.table-sort-button \{ padding: 12px 6px; gap: 3px; white-space: nowrap; \}/);
});
test('home to-do cards keep the status inside the half-width card on 1101-1439px desktops',()=>{
  const start=css.indexOf('@media (pointer: fine) and (min-width: 1101px) and (max-width: 1439px) {');
  assert.ok(start>0,'half-width card media block present');
  const block=css.slice(start,css.indexOf('\n}',start));
  // 欄寬合計不可再有固定的下限（原本 90＋150＋120＋90 放不進半寬卡片）；負責人移到客戶名稱下方，不隱藏。
  assert.match(block,/\.dashboard-pair \.project-row \{ grid-template-columns: 90px minmax\(0, 1fr\) 90px; row-gap: 4px; \}/);
  assert.match(block,/\.project-row > :nth-child\(3\) \{ grid-area: 2 \/ 2; \}/);
  assert.match(block,/\.project-row > \[data-empty\] \{ display: none; \}/);
  // 只有「沒有負責人」的「—」會標示 data-empty。
  const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
  assert.ok(app.includes('<span${p.assigned_to?"":" data-empty"}>${esc(p.assigned_to||"—")}</span>'));
});
test('item alias filters wrap instead of pushing the reload button off narrow screens with a sidebar',()=>{
  const alias=readFileSync(new URL('../item-aliases.css',import.meta.url),'utf8'),start=alias.indexOf('@media(min-width:781px) and (max-width:1023px){');
  assert.ok(start>alias.indexOf('.alias-filters{display:grid'),'the narrow rule comes after the base rule');
  assert.match(alias.slice(start,alias.indexOf('}}',start)+2),/\.alias-filters\{grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\) auto\}\.alias-filters>label:first-child\{grid-column:1\/-1\}\.alias-filters>button\{white-space:nowrap\}\}/);
});
test('home repair statuses wrap inside their column instead of being cut off on 1101-1535px desktops',()=>{
  const start=css.indexOf('@media (pointer: fine) and (min-width: 1101px) and (max-width: 1535px) {');
  assert.ok(start>0,'repair status media block present');
  const block=css.slice(start,css.indexOf('\n}',start));
  assert.match(block,/\.dashboard-pair \.table-card td \.status \{ max-width: 100%; white-space: normal; text-align: center; text-wrap: balance; border-radius: 17px; \}/);
  // 只處理狀態標籤，不動其他欄寬。
  assert.doesNotMatch(block,/(?<!max-)width: (?!1101px|1535px)|table-layout/);
});
