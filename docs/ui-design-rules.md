# 介面設計規範（ERP 系統）

ERP、報價／會計、案場承攬三個系統使用同一套設計風格。**新增分頁、視窗、表單或清單時一律遵守**；`scripts/ui-design-rules.test.mjs` 會自動檢查，不符合時測試不會通過。

## 標準外觀

| 項目 | 規格 |
|---|---|
| 下拉選單、輸入框、搜尋框 | 高 44px 以上、框線 1px `var(--line)`、圓角 6px、底色 `var(--surface)`、內距 10px 12px |
| 次要按鈕 | 白底綠字、框線 `#bfc8b5`、圓角 6px、高 44px 以上、內距 10px 17px |
| 主要按鈕 | 底色 `#4b6047`、文字 `#fffefa`，每個區塊只放一個 |
| 刪除、作廢 | 紅色 `#b13b42`，並先跳出確認 |
| 勾選框、單選框 | 20px |
| 顏色 | 只用 `--line`、`--surface`、`--ink`、`--canvas` 等變數或測試檔 `PALETTE` 內的色票 |

`shared-controls.css` 已把上面的外觀設為預設值，沒有另外指定樣式的控制項也會自動套用。三個系統的這個檔案內容必須相同，要修改請三個系統一起改。

## 新增分頁的檢查清單

1. 沿用既有版面：頁首、分頁籤、搜尋／篩選、清單、分頁按鈕的順序和其他分頁一致。
2. 搜尋和篩選放在共用的「搜尋／篩選」面板，並顯示目前條件和「重設條件」。
3. 挑選客戶要有客戶分類、客戶名稱、科室；挑選貨品要有貨品種類。
4. 清單可以依欄位排序，標題不可折行或被擠成直式文字；表格放在 `.table-card` 或 `.table-wrap` 內會自動套用。
5. 視窗要有標題和關閉按鈕，主要動作放右下角。
6. 用電腦（1440px）、平板（1024px）、手機（390px）各看一次：沒有超出畫面、沒有重疊，按鈕可以點得到。
7. 確認後把新分頁登記到 `scripts/ui-design-rules.test.mjs` 的 `BASELINE.pages`。

`BASELINE` 的其他數字是既有程式的現況上限，只能變少，不能為了通過測試調高。

## ERP 使用的共用樣式

- 按鈕：`class="primary"`、`class="secondary"`、`class="outline"`；清單列上的文字按鈕放在 `.actions` 內。
- 搜尋／篩選：沿用 `search-panels.css` 的面板；清單排序沿用 `table-sorting.css`。
- 客戶與貨品欄位：沿用 `customerSelectorFields`、`syncCustomerFilterGroup`、`inventoryItemOptions`，並登記到 `scripts/picker-rules.test.mjs`。
- 匯出 Excel：沿用 `shared-excel-export.js`。
