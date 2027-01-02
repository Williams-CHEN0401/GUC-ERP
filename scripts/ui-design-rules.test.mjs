// 介面設計規範（說明見 docs/ui-design-rules.md）。ERP、報價／會計、案場三個系統共用同一套規則：
//  1. 新分頁、新視窗的按鈕、下拉選單、輸入框、搜尋框一律沿用共用樣式與共用元件，不得出現瀏覽器預設外觀。
//  2. shared-controls.css 三個系統內容必須完全相同；要改外觀請三個系統一起改，並更新下方的 SHARED_CONTROLS。
//  3. 新增分頁或樣式檔要登記在 BASELINE；登記前請先照文件的檢查清單確認電腦、平板、手機的畫面。
// BASELINE 是既有程式的現況上限，只能變少、不能變多；沒有登記的新檔案一律以 0 計算。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SYSTEM = 'erp', SHARED_CONTROLS = '1c33e45bc27d7557a89a517d3462af3102eded2f2c2a34d1e06cc1404047cb23';
const BASELINE = {
  pages: ["appointments", "crm", "dashboard", "inventory", "materials", "performance", "projects", "repairs", "settings", "staffreports", "transactions", "worklogfiles", "worklogs"],
  styles: ["assignment-calendar.css", "construction-monitor.css", "interface-theme.css", "inventory-storage.css", "item-aliases.css", "item-photos.css", "operation-guides.css", "performance.css", "search-panels.css", "shared-controls.css", "shared-excel-export.css", "site-returns.css", "staff-reports.css", "styles.css", "system-backup.css", "table-sorting.css", "tool-checkouts.css", "typography-rwd.css", "work-content-report.css"],
  plainButtons: {"index.html": 36, "app.js": 22, "assignment-management.js": 3, "construction-drawings.js": 1, "contract-service-catalog.js": 2, "customer-appointments.js": 2, "customer-departments.js": 3, "customer-services.js": 1, "inventory-storage.js": 4, "item-aliases.js": 6, "item-batch-import.js": 1, "private-access.js": 1, "receipt-documents.js": 2, "shared-report-ui.js": 3, "site-returns.js": 5, "staff-reports.js": 2, "tool-checkouts.js": 9, "work-content-report.js": 9},
  inlineLooks: {},
  rawFields: {},
  offPalette: {"assignment-calendar.css": 11, "construction-monitor.css": 104, "interface-theme.css": 90, "inventory-storage.css": 59, "item-aliases.css": 8, "performance.css": 11, "search-panels.css": 2, "shared-excel-export.css": 2, "site-returns.css": 5, "staff-reports.css": 17, "styles.css": 195, "system-backup.css": 7, "table-sorting.css": 1, "tool-checkouts.css": 10, "work-content-report.css": 19},
  offCheck: {},
  offSize: {"construction-monitor.css": 5, "interface-theme.css": 8, "inventory-storage.css": 7, "performance.css": 1, "search-panels.css": 1, "shared-excel-export.css": 1, "site-returns.css": 2, "staff-reports.css": 3, "styles.css": 16, "system-backup.css": 1, "tool-checkouts.css": 2, "work-content-report.css": 5},
};
const GUIDE = '請見 docs/ui-design-rules.md。';

const root = fileURLToPath(new URL('../', import.meta.url)), read = name => readFileSync(root + name, 'utf8').replace(/\r\n/g, '\n');
const walk = dir => readdirSync(root + dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]);
const erp = SYSTEM === 'erp';
const sources = erp ? ['index.html', ...readdirSync(root).filter(name => name.endsWith('.js'))] : [...walk('app'), ...walk('components')].filter(name => name.endsWith('.tsx'));
const styles = erp ? readdirSync(root).filter(name => name.endsWith('.css')) : [...walk('app'), ...walk('components'), ...walk(SYSTEM === 'site' ? 'public' : 'shared')].filter(name => name.endsWith('.css'));

// 網站色票：新樣式只能使用變數或這些顏色。
const PALETTE = new Set(['#fff', '#ffffff', '#fffefa', '#f5f3ed', '#dcded2', '#303b34', '#4b6047', '#394d36', '#bfc8b5', '#edf0e5', '#ebece3', '#808577', '#71756b', '#b13b42', '#97313a', '#fbeff0', '#a1373d']);
const withoutComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');
const tags = (text, name) => text.match(new RegExp(`<${name}\\b(?:=>|[^>])*>`, 'g')) || [];
const counts = {
  // 沒有 class 的按鈕：請使用共用 Button（ERP 為 primary／secondary／outline）。
  plainButtons: text => tags(text, 'button').filter(tag => !/\bclass(?:Name)?=/.test(tag)).length,
  // 寫死在標籤上的外觀。
  inlineLooks: text => (text.match(/style=(?:"[^"]*"|\{\{[^}]*\}\})/g) || []).filter(style => /color|background|border|font|padding/i.test(style)).length,
  // 直接使用原生輸入框（案場須用 FormInput／FormTextarea／SearchInput，才能正常輸入注音）。
  rawFields: text => SYSTEM === 'site' ? tags(text, 'input').length + tags(text, 'textarea').length : 0,
  offPalette: css => new Set((withoutComments(css).match(/#[0-9a-f]{3,8}\b/gi) || []).map(color => color.toLowerCase()).filter(color => !PALETTE.has(color))).size,
  // 控制項高度小於 44px，或圓角不是 6px。
  offSize: css => [...withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector, body]) => /button|input|select|textarea|\.primary|\.outline|\.secondary/.test(selector) && !/checkbox|radio/.test(selector)
    && ([...body.matchAll(/min-height:\s*(\d+)px/g)].some(match => +match[1] < 44) || [...body.matchAll(/border-radius:\s*(\d+)px\s*(?:;|$)/g)].some(match => ![0, 6].includes(+match[1])))).length,
};
// 勾選框、單選框不是 20px：直接指定 checkbox／radio 的規則全部檢查；只寫 input 的規則，寬或高小於 32px 時就是勾選框。
counts.offCheck = css => [...withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector, body]) => { const target = selector.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, ''), direct = /type="?(?:checkbox|radio)/.test(target);
  if (!direct && !/(?:^|[\s>+~,(])input\s*(?:[,)]|$)/.test(selector)) return false;
  return [...body.matchAll(/(?:^|[;\s])(?:width|height)\s*:\s*([^;!}]+)/g)].map(match => match[1].trim()).some(size => direct ? size !== '20px' : /^\d+(?:\.\d+)?px$/.test(size) && parseFloat(size) < 32 && size !== '20px'); }).length;
const tally = (files, count) => Object.fromEntries(files.map(name => [name, count(read(name))]).filter(([, n]) => n));
const pages = () => erp ? [...read('index.html').matchAll(/<section class="page[^"]*" id="([^"]+)"/g)].map(match => match[1]) : walk('app').filter(name => name.endsWith('/page.tsx'));
export const snapshot = () => ({ pages: pages().sort(), styles: [...styles].sort(), plainButtons: tally(sources, counts.plainButtons), inlineLooks: tally(sources, counts.inlineLooks), rawFields: tally(sources, counts.rawFields), offPalette: tally(styles, counts.offPalette), offCheck: tally(styles, counts.offCheck), offSize: tally(styles, counts.offSize) });
const within = (key, files, rule) => { for (const name of files) { const n = counts[key](read(name)), limit = BASELINE[key][name] || 0; assert.ok(n <= limit, `${name}：${rule}有 ${n} 處，上限 ${limit}。${GUIDE}`); } };

if (!process.env.GUC_UI_SNAPSHOT) {
  test('共用控制項樣式最先載入，而且三個系統內容相同', () => {
    const file = erp ? 'shared-controls.css' : 'app/shared-controls.css', css = read(file);
    assert.equal(createHash('sha256').update(css).digest('hex'), SHARED_CONTROLS, `${file} 已變更：請把同一份內容更新到三個系統，再更新 SHARED_CONTROLS。`);
    const first = erp ? read('index.html').match(/<link rel="stylesheet" href="([^"]+)"/)[1] : read('app/layout.tsx').match(/import "([^"]+\.css)"/)[1];
    assert.equal(first, erp ? '/shared-controls.css' : './shared-controls.css', '共用控制項樣式必須最先載入，專用樣式才能覆寫。');
    for (const [, selector] of withoutComments(css).matchAll(/([^{}]+)\{/g)) assert.match(selector.trim(), /^(?::root|:where\()/, '共用控制項樣式只能使用 :where()，避免蓋掉專用樣式。');
  });
  test('新分頁與新樣式檔都已登記並確認設計風格', () => {
    for (const page of pages()) assert.ok(BASELINE.pages.includes(page), `新分頁 ${page} 尚未登記：請先照檢查清單確認畫面，再加入 BASELINE.pages。${GUIDE}`);
    for (const name of styles) assert.ok(BASELINE.styles.includes(name), `新樣式檔 ${name} 尚未登記：請優先使用共用樣式，必要時再加入 BASELINE.styles。${GUIDE}`);
  });
  test('按鈕與輸入欄位使用共用樣式或共用元件', () => {
    within('plainButtons', sources, '沒有套用共用樣式的按鈕');
    within('rawFields', sources, '原生輸入框（請改用 FormInput／FormTextarea／SearchInput）');
    within('inlineLooks', sources, '寫死在標籤上的顏色、框線、字型或間距');
  });
  test('樣式使用網站色票，控制項高度至少 44px、圓角 6px', () => {
    within('offPalette', styles, '色票以外的顏色');
    within('offSize', styles, '高度小於 44px 或圓角不是 6px 的控制項');
  });
  test('勾選框與單選框一律 20px', () => {
    within('offCheck', styles, '不是 20px 的勾選框或單選框規則');
    for (const bad of ['input[type=checkbox]{width:16px;height:16px}', '.a input[type="radio"]{width:auto}', '.a input{width:18px!important}', '.a input,.b input{height:22px}']) assert.equal(counts.offCheck(bad), 1, bad);
    for (const fine of ['input[type=checkbox]{width:20px;height:20px}', '.a input{width:100%;min-height:44px}', '.a input:not([type=checkbox]){width:18px}', '.a input[type=radio]{margin:0}']) assert.equal(counts.offCheck(fine), 0, fine);
  });
}
