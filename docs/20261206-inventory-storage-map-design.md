# 庫存管理：倉儲貨架圖形化（評估與設計）

| 項目 | 內容 |
|---|---|
| 文件日期 | 2026-12-06 |
| 程式基準 | GitHub `Williams-CHEN0401/GUC-ERP` main `a348ba9`（交辦時為 `8879b38`；main 之後只多一筆 #158 施工規劃清冊圖示，未動到庫存） |
| 工作樹 | `F:\GUC-Docker\workspaces\inventory-location-design\erp`（分支 `docs/inventory-location-design`，從 origin/main 建立） |
| 狀態 | **只做評估與設計**：未改程式、未建 migration、未發布 |
| 畫面示意 | [20261206-inventory-storage-map-mockup.html](20261206-inventory-storage-map-mockup.html)（可直接用瀏覽器開啟，含桌機與手機版） |
| 實作狀態（2026-12-06 補註） | 第一階段（只記位置）已依本文件實作於分支 `feature/inventory-storage-map`（基準 main `0150cc4`），測試站驗收見 [驗收報告](../驗收報告/20261206_倉儲配置第一階段.md)，已於 main `b0fccff`（#160）合併。第一階段補完（確認送達公司位置提示、品項明細全部位置）見下方差異第 6 項。 |

### 第一階段實作與本文件的差異（2026-12-06 補註）

本文件其餘內容保留評估當時的原文；第一階段實作與文中不同之處如下：

1. **§4 `layout jsonb` 欄位未建立**：只給第三階段拖曳配置使用，第一階段不建，避免留下沒有用途的欄位；第三階段再以新 migration 加入。
2. **§8 `create_storage_layout` 沒有 `request_id`**：改以「倉庫已存在時只補建缺少的排、組、層」達成重送不會重複（停用的排不補建）。
3. **§8 讀取**：`inventory` 與 `transactions` scope 不另做輕量的 `storage_assignments`，而是同樣附加 `inventory_storage`（與 `scope=inventory_storage` 同一支 `inventory_storage_read_v1`）；取貨或進貨專用帳號的交易資料也附加（只讀選單的 `options_only` 不附加）。`permissions` 多一個 `manage`（＝inventory VIEW，用來顯示管理畫面）。
4. **§17 的決定**：層由下往上編號；需要主要位置；種類不符先警告、確認後可放；一層可規劃多個種類；取貨與進貨人員可唯讀查看；沿用 inventory 權限；結構以「快速建立」產生，測試站重置時以 `scripts/test-env-inventory-storage-demo.sql` 產生 1F／2F 示範結構；既有品項逐一指定；平面圖自動排列。
5. **畫面**：網站 CSP 為 `style-src 'self'`，所以種類顏色改用 CSS 類別（`.storage-tone-N`），組數以 CSSOM 設定，不使用 HTML `style` 屬性。
6. **第一階段補完（2026-12-06，分支 `feature/inventory-storage-phase1b`，基準 main `b0fccff`）**：「確認送達公司」視窗內的位置提示、品項明細視窗列出全部位置，已實作並在測試站驗收，見 [驗收報告](../驗收報告/20261206_倉儲配置第一階段補完.md)；尚未發布正式站。實作細節：
   - 確認送達視窗的位置代碼沿用進貨單據提示的連結（開啟唯讀配置圖並定位到該層），送達視窗保持開啟；未指定位置且帳號有 inventory 新增權限時顯示「指定位置」，在視窗上方以下拉選單指定。
   - 品項明細（修改品項視窗）只顯示、不新增表單欄位，儲存內容不變；點位置代碼切到「倉儲配置」並開啟該層，有未儲存的修改時先確認。
   - 不改 migration 與 Gateway：資料沿用 `inventory`／`transactions` 快照附帶的倉儲資料。
7. **餘料箱逐箱指定位置（2026-12-06，分支 `fix/inventory-storage-cable-meters`，原列第三階段，提前實作）**：案場餘料入庫的散料（每列一箱，`site_return_lines.is_remnant_box`）可以逐箱指定到層，見 [驗收報告](../驗收報告/20261206_倉儲配置餘料箱逐箱指定位置.md)；尚未發布正式站。與 §4.3、§11.6 原構想不同之處：
   - 不在 `inventory_storage_assignments` 加 `remnant_line_id`，改用獨立的 `inventory_storage_remnant_placements`（一箱一個位置，`unique(remnant_line_id)`），既有上架表、主要位置規則與「同一品項同層只能一筆」都不受影響；剩餘米數仍由既有 `inventory_remnant_balance_v1` 計算，本表不記數量。
   - 新 migration `20261206200000_inventory_storage_remnant_placements.sql`：新表＋`inventory_storage_read_v2`（呼叫 v1 後加上 `remnants`）＋`save_storage_remnant_placement_v1`／`delete_storage_remnant_placement_v1`；不修改任何既有表或函式。Gateway 三處讀取改呼叫 v2，新增 `create／update／delete_storage_remnant_placement`（沿用 inventory CREATE／UPDATE／DELETE）。
   - 列出範圍：入庫單有效且仍有剩餘米數的箱，以及已指定位置的箱（已用完或入庫單取消後仍列出，提示「可移除位置」，不自動刪除）。歷史未分箱散料與原單位（整箱）列不列入。
   - 畫面：配置圖「未上架」多一段「未上架餘料箱」（可用箱號、入庫單號搜尋）；層面板多一段「餘料箱（N）」（剩餘米數、移架、備註、移除）；搜尋入庫單號會標示箱所在的層；品項明細與案場餘料入庫單每列散料顯示放置位置，未指定可直接「指定位置」。
   - 讀取資料不帶案名（避免只能看配置圖的帳號看到案場資訊），以箱號與入庫單號辨識。

---

## 0. 一頁摘要

- **現況**：ERP 庫存只有「品項（`inventory_items`）＋貨品種類（`product_categories`）＋異動帳（進貨／取貨／盤點校正）」，**沒有任何倉庫、貨架或儲位欄位**。目前庫存數量不是存在欄位裡，而是由「期初＋進貨−取貨＋盤點差異」即時計算。
- **建議架構**：新增一組「倉儲位置」資料表，記錄 **倉庫 → 排 → 組 → 層** 四層結構；每一層可設定「規劃放哪些種類」，並把既有品項「指定」到一或多個層。**不另建第二套品項、種類或權限**：品項與種類沿用既有主資料，權限沿用 `inventory` 模組的查看／新增／修改／刪除，日誌沿用既有 `audit_logs` 自動稽核觸發器。
- **數量建議分兩階段**：
  - **第一階段只記「放在哪裡」**：總庫存仍由既有帳計算，完全不改動進貨／取貨／盤點的資料庫函式，風險最低，可以最快上線。
  - **第二階段（選配）才記「每層各放多少」**：新增「位置子帳」。總庫存仍以既有帳為準，「未上架數量＝總庫存−各層合計」；如果兩者不一致，系統會標示「待對帳」，不會擋住取貨。
- **圖形化介面**：庫存管理頁新增「倉儲配置」分頁。桌機顯示平面配置圖（排 × 組 × 層），點某一層後，右側面板列出這一層的種類與品項，也可以直接在面板上新增指定、查詢、修改、刪除。手機版改成「倉庫切換 → 排 → 組卡片 → 點層」的逐層展開，品項清單由底部滑出。
- **刪除規則**：還有品項的層不能刪除，要先移出；整組、整排或整個倉庫，只有底下所有層都清空才能刪除；有歷程的位置改為停用，不做實體刪除。既有品項全部先列在「未上架」，不需要回填資料。
- **需要先請您決定的事項**見[第 17 節](#17-待使用者決定事項)，最關鍵的是第 1 項：**位置要不要記數量**。

---

## 1. 需求理解

使用者原文：

> 接下來我希望庫存管理可以圖形化，並且具備新增指定、查詢、修改、刪除貨品，例如我有1F、2F兩個倉庫，每層樓都有三排貨架，每排有三組三層的架子每個架子我要可以區分放的種類跟貨品並且點下去不同分層時可以看到相對應的貨品種類跟品項。

拆解如下：

| # | 需求 | 對應設計 |
|---|---|---|
| R1 | 圖形化庫存：看得到倉庫和貨架配置 | §10 平面配置圖 |
| R2 | 結構：2 個倉庫（1F、2F）× 3 排 × 3 組 × 3 層，共 54 層 | §4.1 位置階層；§10.5 快速建立 |
| R3 | 每個架子可以區分要放的「種類」 | §4.2 層的規劃種類 |
| R4 | 每個架子可以區分要放的「貨品」 | §4.3 品項上架（指定） |
| R5 | 點某一層，就看得到該層的種類與品項 | §10.2 層詳細面板 |
| R6 | 新增指定、查詢、修改、刪除貨品（以位置為主） | §8 API、§10.3 操作 |
| R7（隱含） | 結構以後可以調整（增減排、組、層） | §4.1、§12 |

「架子」與「分層」的對應：**組**＝一座三層的架子；**層**＝這座架子上的某一層。品項與種類掛在「層」上。

---

## 2. 現況盤點（查核結果）

### 2.1 前端（`app.js`、`index.html`）

| 位置 | 說明 |
|---|---|
| [index.html:123-133](../index.html) | 庫存頁有 4 個分頁：**即時庫存**、**新增品項**、**貨品種類**、**盤點校正**。即時庫存表格欄位為「品項編號／貨品種類／品項名稱／品牌型號／單位／目前庫存／狀態／操作」。 |
| [app.js:256](../app.js) | 由 `source.items` 組出 `state.inventory`：`{id, code, categoryId, category, name, brand, model, unit, legacyUnit, canUseMeter, openingQuantity, openingMeters, quantity, stockStatus, rowVersion…}`。`quantity` 優先採用伺服器回傳的 `stock_totals`，沒有時再用「期初＋進貨−取貨＋校正」自行計算（只計原單位，不計散料米數）。 |
| [app.js:295](../app.js) | `renderInventory()`：種類篩選、搜尋（含品名對照）、庫存狀態（≤2 需補貨、≤5 偏低）、分頁、「單位設定／刪除」按鈕依 `canModule('inventory', …)` 顯示。 |
| [app.js:549-550](../app.js) | `itemCategoryOptions()`、`inventoryItemOptions()`：先選種類、再選品項的下拉選單模式（新功能可以沿用）。 |
| [app.js:595-596](../app.js) | 線材（`弱電線材`、`電線&電纜類`）可使用「散料(米)」第二計量維度。 |
| `item-aliases.js` | 近期新增功能的範例：獨立 JS 檔、由 gateway 的專用 scope 讀取、在庫存或交易畫面上顯示補充資訊。**新功能建議照這個模式做**。 |

**結論**：前端沒有任何位置、倉庫或貨架概念；`app.js` 已有 288 KB，新功能應拆成獨立檔案。

### 2.2 Gateway（`supabase/functions/inventory-gateway/index.ts`）

| 位置 | 說明 |
|---|---|
| [index.ts:324](../supabase/functions/inventory-gateway/index.ts) | `PERMISSION_MODULES` 已有 `inventory`。 |
| [index.ts:332-345](../supabase/functions/inventory-gateway/index.ts) | `hasPermission()`／`requirePermission()`：admin 全開；其他角色依 `role_permissions`（`can_view/create/update/delete`）判斷。 |
| [index.ts:353](../supabase/functions/inventory-gateway/index.ts) | `OPERATION_MODULES.inventory`：`create/update/delete_product_category`、`create_inventory_item(_batch)`、`update/delete_inventory_item`、`bulk_update_inventory_items`、`create_stock_adjustment`、`save_item_alias`… |
| [index.ts:366-378](../supabase/functions/inventory-gateway/index.ts) | `operationPermission()`：依操作名稱前綴推斷動作——`create_`→CREATE、`update_`→UPDATE、`delete_`→DELETE、`save_`→依有無 id 判斷。**新操作只要照這個命名，就會自動套用 inventory 權限**。 |
| [index.ts:379-389](../supabase/functions/inventory-gateway/index.ts) | `requireOperation()`：舊式角色（沒有 permissions 的 admin、operator、viewer）只允許清單內的角色；庫存類操作都傳入 `["admin"]`。 |
| [index.ts:516](../supabase/functions/inventory-gateway/index.ts)、[:537](../supabase/functions/inventory-gateway/index.ts) | `items`、`categories` 兩個資料集的欄位清單。 |
| [index.ts:563](../supabase/functions/inventory-gateway/index.ts) | `scopes.inventory = ["items","pickups","receipts","adjustments","suppliers","categories"]`，另外再附上 `item_aliases`（[:643](../supabase/functions/inventory-gateway/index.ts)）。 |
| [index.ts:1550-1581](../supabase/functions/inventory-gateway/index.ts) | 品項與種類的新增、修改、刪除，呼叫 SQL 函式 `create_inventory_items_batch_v1`、`update_product_category_v1`、`delete_inventory_item`…，全部帶 `row_version`。 |
| [index.ts:1683](../supabase/functions/inventory-gateway/index.ts) | `create_stock_adjustment` → `apply_stock_adjustment_verified_v1`（原單位）、`apply_stock_adjustment_meter_v1`（米）、`count_inventory_remnant_v1`（餘料箱）。 |
| [index.ts:1592-1598](../supabase/functions/inventory-gateway/index.ts) | `confirm_receipt_delivery`：進貨送達時選「公司」或「案場」。 |

**結論**：gateway 也沒有倉庫或位置概念（檔案內的 `location` 都屬於案場的 `site_locations`、`installation_location`、`from/to_location`，與倉儲無關）。

### 2.3 資料庫

> 注意：`inventory_items`、`product_categories`、`stock_receipts`、`pickup_records`、`stock_adjustments` 的**建表語法不在 repo 的 migrations 內**（屬於更早的基準結構）。以下欄位、外鍵與觸發器，已用**唯讀**方式查詢測試站資料庫（`guc-test-supabase-db`）核對；正式站實作前也應再以唯讀方式核對一次。

**主資料**

| 表 | 重要欄位／規則 |
|---|---|
| `inventory_items` | `id, inventory_code(unique), category_id→product_categories(restrict), item_type, item_name, brand, model, unit, legacy_unit, opening_quantity, opening_meters, meters_per_unit, cost_price, sale_price, inventory_status('active'/'inactive'/'blocked'), default_supplier_id, note, row_version, source, updated_by`；已啟用 RLS；觸發器：`increment_row_version`、`set_updated_at`、`audit_internal.capture_form`、`enqueue_sync_change`、線材與米數檢查。測試站目前 232 筆品項，全部為 active。 |
| `product_categories` | `id, name, code_prefix(1–3 英文字母), is_active, row_version, source, updated_by`；已啟用 RLS；有相同的 row_version、updated_at、稽核觸發器。測試站目前 22 筆。 |

**庫存帳（數量只由帳計算，不存在欄位裡）**

- `current_inventory_quantity(item)`（[20261104002201:23-38](../supabase/migrations/20261104002201_inventory_meter_receipts_and_opening.sql)）＝`opening_quantity`＋`stock_receipts`（原單位，排除送達狀態為 pending 的進貨單）−`pickup_records`（原單位）＋`stock_adjustments.difference_quantity`（原單位）。
- `current_inventory_meters_v1(item)`：線材散料米數維度。
- `erp_stock_totals_v1(actor)`：一次回傳所有品項的 `{id, quantity, loose_meters, can_use_meter}`；`inventory/purchases/pickups/worklogs/repairs/reports` 任一模組有 VIEW 權限即可讀取。
- 餘料箱（[20261105001137](../supabase/migrations/20261105001137_inventory_remnant_boxes.sql)）：`site_return_lines.is_remnant_box` 是「實體箱」的身分，有各自的剩餘米數，是目前唯一接近「位置」的概念。
- 盤點：`apply_stock_adjustment_verified_v1`（[20260904232000](../supabase/migrations/20260904232000_verified_stock_adjustment.sql)）在同一筆交易中**先鎖住品項列**，校正後重新計算並核對。這裡的慣例是「**品項列一律是第一個也是唯一明確上鎖的列**」，新功能也要遵守同樣的鎖定順序。
- 進貨送達（[20261021100750](../supabase/migrations/20261021100750_receipt_delivery_workflow.sql)）：`receipt_delivery_state ∈ {pending, company, site}`；pending 不計入庫存；`site` 會自動產生案場取貨。

**刪除行為**

- `delete_inventory_item(id,row_version,actor)`：品項**只要有進貨、取貨、盤點或批次修改歷程，就不能刪除**；沒有歷程才會實際刪除。
- `delete_product_category_v1`（[20261125135502:148](../supabase/migrations/20261125135502_allow_archive_with_related_history.sql)）：先嘗試刪除，遇到外鍵違反時**改為停用**（`is_active=false`）。**新的位置刪除可以沿用這個「能刪就刪，否則停用」的模式**。

**權限**

- `role_permissions(role_code, module, can_view, can_create, can_update, can_delete)`，`module` 有 CHECK 白名單（[20260908060047:14-23](../supabase/migrations/20260908060047_role_permissions_project_scope.sql)，後續 migration 有擴充）。
- `has_app_permission_v1(user, module, 'VIEW'|'CREATE'|'UPDATE'|'DELETE')`：SQL 端的權限判斷，admin 一律放行。
- 所有業務表的模式都是：**啟用 RLS、撤銷 anon/authenticated 權限、只授權給 service_role**，由 gateway 代為呼叫。範例：`supplier_item_aliases`（[20261110152834:6-34](../supabase/migrations/20261110152834_item_name_alias_management.sql)）。

**日誌**

- `audit_internal.capture_form('<鍵>')`（[20261029084350:39-60](../supabase/migrations/20261029084350_system_audit_coverage.sql)）：在新表加上 `after insert or update or delete` 觸發器，就會自動把 before/after 寫入 `audit_logs`；操作者取自 `app.actor` 或 gateway 帶入的 `x-guc-audit-context`。

### 2.4 是否已有「存放位置／倉庫」欄位？

**沒有。**`inventory_items`、`product_categories`、各種異動帳與 gateway 都沒有倉庫、貨架或儲位欄位；`note` 是自由文字，目前沒有用來記位置。唯一和實體位置有關的是「餘料箱」，但它表示「哪一箱」，不表示「放在哪裡」。

---

## 3. 設計原則

1. **不建第二套主資料**：品項一律使用 `inventory_items.id`，種類一律使用 `product_categories.id`；位置表只記「關聯」，不複製品名、品牌或單位。
2. **總庫存的唯一依據仍是既有帳**：`current_inventory_quantity`／`erp_stock_totals_v1` 不改。位置資料（即使第二階段記數量）只是「這些庫存分散在哪裡」的子帳。
3. **不建第二套權限**：沿用 `inventory` 模組的 VIEW/CREATE/UPDATE/DELETE；唯讀查看可以另外開放給有取貨或進貨權限的人（待決定，見 §17）。
4. **沿用既有防護**：RLS＋service_role、SQL 函式內再檢查一次 `has_app_permission_v1`、`row_version` 樂觀鎖、`audit_internal.capture_form` 稽核、`app.actor`、先鎖品項列、request id 冪等。
5. **只做新增、不改寫舊函式**：第一階段不 `create or replace` 任何既有函式，所以不需要 md5 基準防護；既有進貨、取貨、盤點流程維持原樣。
6. **命名避免和案場混淆**：資料表一律以 `inventory_storage_` 為字首（案場已有 `site_locations`）。
7. **前端拆檔**：新增 `inventory-storage.js`／`inventory-storage.css`，不把大量程式加進 `app.js`。Dockerfile 已經用 `*.js *.css` 複製，不必修改。

---

## 4. 資料模型

### 4.1 位置階層 `inventory_storage_locations`

用**一張自我參照的表**表示「倉庫 → 排 → 組 → 層」，以 `kind` 區分層級。優點是新增、修改、停用、刪除只要一套函式；以後要多加一排或一層，只是多一筆資料。

```sql
-- 草案（第一階段 migration）
create table public.inventory_storage_locations (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references public.inventory_storage_locations(id) on delete restrict,
  kind text not null check (kind in ('warehouse','row','bay','tier')),
  code text not null check (code ~ '^[A-Za-z0-9]{1,10}$'),      -- 1F / A / 2 / 3
  name text not null default '' check (char_length(name) <= 80), -- 顯示名稱，可留空（以代碼組成）
  sort_order integer not null default 0,
  is_active boolean not null default true,
  note text not null default '' check (char_length(note) <= 500),
  layout jsonb not null default '{}',   -- 保留：第三階段平面圖拖曳位置 {x,y,w,h,rotate}
  created_by_user_id uuid references public.app_users(id) on delete restrict,
  updated_by_user_id uuid references public.app_users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  source text not null default 'web',
  constraint inventory_storage_root_shape check ((kind = 'warehouse') = (parent_id is null))
);
-- 同一個上層底下代碼不可重複（不分大小寫）
create unique index inventory_storage_locations_code_uidx
  on public.inventory_storage_locations (coalesce(parent_id,'00000000-0000-0000-0000-000000000000'::uuid), upper(code));
create index inventory_storage_locations_parent_idx on public.inventory_storage_locations(parent_id);
```

**資料庫觸發器 `guard_storage_location_shape_v1`**（before insert/update）：

- `row` 的上層必須是 `warehouse`、`bay` 的上層必須是 `row`、`tier` 的上層必須是 `bay`；建立後不能改 `kind`。
- 改 `parent_id`（例如把一組搬到另一排）時，新的上層必須是同一層級的類型。
- 停用某個節點時，子節點在畫面與 API 上一律視為停用（以「祖先任一停用就是停用」計算，不連帶改寫子節點，避免重新啟用時資料遺失）。

**範例資料**（1F 依需求建立，2F 相同）：

```
1F (warehouse)
├─ A (row)  ── 1 (bay) ── 1、2、3 (tier)
│           ── 2 (bay) ── 1、2、3
│           ── 3 (bay) ── 1、2、3
├─ B (row)  …
└─ C (row)  …
```

**位置代碼**：`倉庫-排-組-層`，例如 `1F-A-2-3`；顯示為「1F › A 排 › 第 2 組 › 第 3 層」。完整代碼在讀取時以遞迴查詢組出（最多 4 層、總共約 80 個節點，負擔可以忽略），**不另存一個會跟著改名而失效的欄位**。

### 4.2 層的規劃種類 `inventory_storage_location_categories`

```sql
create table public.inventory_storage_location_categories (
  location_id uuid not null references public.inventory_storage_locations(id) on delete cascade,
  category_id uuid not null references public.product_categories(id) on delete cascade,
  created_by_user_id uuid references public.app_users(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (location_id, category_id)
);
create index inventory_storage_location_categories_category_idx on public.inventory_storage_location_categories(category_id);
```

- 只能掛在 `tier`（由觸發器檢查）。畫面提供「套用到本組三層／整排」的批次設定，實際仍逐層寫入，規則單純、不需要處理繼承。
- 一層可以規劃**多個種類**；沒有規劃種類的層，視為「不限種類」。
- 對 `product_categories` 使用 `on delete cascade`：沒有品項的種類仍能照原本方式刪除（刪除的規劃紀錄由稽核觸發器記錄）；有品項的種類照舊改為停用，規劃保留並在畫面上以灰色顯示。

### 4.3 品項上架（指定）`inventory_storage_assignments`

```sql
create table public.inventory_storage_assignments (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references public.inventory_storage_locations(id) on delete restrict,
  inventory_item_id uuid not null references public.inventory_items(id) on delete cascade,
  is_primary boolean not null default false,          -- 主要位置（進貨上架建議、清單顯示）
  note text not null default '' check (char_length(note) <= 200),
  created_by_user_id uuid not null references public.app_users(id) on delete restrict,
  updated_by_user_id uuid not null references public.app_users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  source text not null default 'web',
  unique (location_id, inventory_item_id)
);
create unique index inventory_storage_assignments_primary_uidx
  on public.inventory_storage_assignments(inventory_item_id) where is_primary;
create index inventory_storage_assignments_item_idx on public.inventory_storage_assignments(inventory_item_id);
```

- **一個品項可以放在多個層**；同一層同一品項只會有一筆。
- **主要位置**最多一個：第一次指定時自動設為主要位置；移除主要位置時，自動把最早的另一個位置設為主要位置（在同一個函式內處理）。
- 只能指定到**啟用中的 `tier`**；品項必須是 `active`（停用或 blocked 的品項不能新增指定，但已經指定的會保留並以灰色顯示）。
- 對 `inventory_items` 使用 `on delete cascade`：既有 `delete_inventory_item` 只會刪除「沒有任何歷程」的品項，連帶移除它的上架紀錄是安全的，而且會被稽核記錄。若改用 restrict，刪除沒有歷程但已上架的品項會出錯，等於修改了既有行為。
- 種類不符的處理：品項種類不在該層的規劃種類內時，**預設跳出警告、確認後仍可放**（待決定，見 §17-4）；判斷寫在 SQL 函式中，回傳 `category_mismatch: true` 讓前端顯示。

### 4.4 （第二階段，選配）位置數量子帳 `inventory_storage_movements`

只有在您決定「每層要記數量」時才建立。

```sql
create table public.inventory_storage_movements (
  id uuid primary key default gen_random_uuid(),
  inventory_item_id uuid not null references public.inventory_items(id) on delete restrict,
  location_id uuid not null references public.inventory_storage_locations(id) on delete restrict,
  quantity_unit text not null default 'package' check (quantity_unit in ('package','meter')),
  delta numeric not null check (delta <> 0 and delta = round(delta, 2) and abs(delta) < 1e12),
  kind text not null check (kind in ('putaway','move','take','count','reversal')),
  transfer_id uuid,                 -- 移架：一進一出共用同一個 id
  source_kind text check (source_kind in ('receipt','pickup','site_return','supplier_return','adjustment')),
  source_line_id uuid,              -- 軟參照（不設外鍵，避免綁住既有單據的修改或刪除）
  source_document_no text,
  reason text not null default '' check (char_length(reason) <= 500),
  request_id uuid not null unique,  -- 冪等
  actor_user_id uuid not null references public.app_users(id) on delete restrict,
  created_at timestamptz not null default now()
);
```

- **不可修改、不可刪除**（與 `stock_adjustments` 相同），更正一律寫反向的 `reversal`。
- 每層餘額＝`sum(delta)`，依 `(品項, 層, 計量單位)` 分組；**任何一層的餘額都不能是負數**。
- 線材會分成 `package`／`meter` 兩個維度，和既有帳一致；餘料箱放在第三階段處理（§11.6）。

### 4.5 關聯圖

```mermaid
erDiagram
  product_categories ||--o{ inventory_items : "category_id（既有）"
  inventory_storage_locations ||--o{ inventory_storage_locations : "parent_id 倉庫>排>組>層"
  inventory_storage_locations ||--o{ inventory_storage_location_categories : "層的規劃種類"
  product_categories ||--o{ inventory_storage_location_categories : ""
  inventory_storage_locations ||--o{ inventory_storage_assignments : "層上的品項"
  inventory_items ||--o{ inventory_storage_assignments : "一品項可多位置"
  inventory_storage_locations ||--o{ inventory_storage_movements : "第二階段：位置子帳"
  inventory_items ||--o{ inventory_storage_movements : ""
```

---

## 5. 位置要不要記數量：方案比較

| 方案 | 內容 | 優點 | 缺點／風險 | 建議 |
|---|---|---|---|---|
| **A. 只記位置** | 層 ↔ 品項的關聯，加上主要位置。數量看總庫存。 | 不動任何既有庫存函式；上線快；不會和總帳不一致 | 不知道同一品項在各層各放多少 | **第一階段採用** |
| B. 位置記「參考數量」（手填） | 在上架紀錄上加一個手動數量欄位 | 實作很簡單 | 取貨後不會自動減少，很快就和實際不符，容易誤導 | 不建議 |
| **C. 位置子帳** | §4.4 的異動子帳：上架、移架、取出、位置盤點都會寫帳；未上架數量＝總庫存−各層合計 | 能回答「哪一層剩多少」；有完整歷程 | 需要人員在上架或取貨時多選一個位置；必須處理和總帳的對帳 | **第二階段選配** |
| C+. 強制連動 | 改寫進貨、取貨、退貨等 SQL 函式，每一列都必須帶位置，並且在同一筆交易內寫入 | 位置數量最精準 | 要改寫 `save_pickup_document_v1`、`create_pickup_records_batch_v2`、`save_stock_receipt_document_v5`、`save_site_return_v1`、線材拆包觸發器等十多個核心函式，回歸風險最高 | 只有在確定需要精準儲位時才做 |

---

## 6. 對帳規則（與既有庫存數量的關係）

**第一階段（方案 A）**

- 每個品項的狀態：`已上架`（至少一個位置）／`未上架`（沒有位置）。
- 輔助提示：總庫存為 0 但仍有位置的品項，顯示「架上應已無貨，可移除位置」（只提示，不自動刪除）。
- 數量一律顯示既有 `erp_stock_totals_v1` 的總庫存，同時列出「也放在：2F-B-1-2」。

**第二階段（方案 C）**，對每個品項與計量單位：

```
T = 既有帳的總庫存（current_inventory_quantity／current_inventory_meters_v1）
L = Σ 各層位置餘額
U = T − L   （未上架數量）
```

| 狀況 | 顯示 | 處理 |
|---|---|---|
| U = 0 | 已全部上架 | — |
| U > 0 | 「未上架 U」 | 進貨送達公司後尚未上架，或期初資料尚未分配；可在圖上執行「上架」 |
| U < 0 | 紅色「待對帳」 | 通常是取貨時沒有選取出的層。到該品項所在的層執行「取出確認」或「位置盤點」即可修正；**不會擋住任何取貨** |

- 寫入位置子帳時，在同一筆交易內**先鎖品項列**（與既有盤點相同的鎖定順序），再檢查「該層餘額 ≥ 0」與「L ≤ T」（上架與移架時檢查，取出與盤點則允許把 U 修回 0）。
- 總庫存永遠由既有帳決定；位置子帳**永遠不會反過來修改總庫存**，只有「以位置合計校正總庫存」這個按鈕（§11.3）會呼叫既有的 `apply_stock_adjustment_verified_v1`，而且需要 inventory UPDATE 權限。

---

## 7. 權限、RLS 與日誌

| 動作 | 需要的權限 | 說明 |
|---|---|---|
| 查看配置圖、層的內容、品項位置 | `inventory` VIEW（建議另外開放 `pickups` VIEW、`purchases` VIEW 唯讀，見 §17-6） | 仿照 `item_alias_read_allowed_v1`：`website_access_v1(actor,'erp','LOGIN')`，且至少擁有其中一個模組的 VIEW |
| 建立倉庫、排、組、層，快速建立，設定規劃種類，指定品項 | `inventory` CREATE | |
| 修改名稱、代碼、排序、停用，移架，設定主要位置，修改規劃種類 | `inventory` UPDATE | |
| 刪除位置、移除品項 | `inventory` DELETE | |
| （第二階段）上架、取出、位置盤點 | `inventory` UPDATE | 「以位置合計校正總庫存」同樣是 UPDATE，沿用既有校正函式 |

- **不新增權限模組**：不必修改 `role_permissions.module` 的 CHECK、`PERMISSION_MODULES` 和權限設定畫面。如果以後要讓「倉管」可以上架、卻不能修改品項主資料，再新增 `inventory_storage` 模組（見 §17-7）。
- **舊式角色**：gateway 呼叫 `requireOperation(user, op, payload, ["admin"])`，與其他庫存操作一致（舊式 operator 不能修改庫存）。
- **RLS**：三或四張新表全部 `enable row level security`、`revoke all … from public, anon, authenticated`，只授予 `service_role` 需要的權限（movements 不授予 update/delete）。
- **SQL 函式內再檢查一次**：每個寫入函式都接收 `p_actor_user_id`，在函式內呼叫 `has_app_permission_v1`；採用 `security invoker`、`set search_path=''`，`revoke all … grant execute … to service_role`。
- **日誌**：每張新表都加上 `create trigger … after insert or update or delete … execute function audit_internal.capture_form('id')`（分類規劃表使用 `'location_id,category_id'`）；寫入函式設定 `set_config('app.actor', 使用者名稱, true)`。稽核畫面（`audit-ui.js`）要補上新的 entity_type 中文名稱：「倉儲位置」「層規劃種類」「品項上架」「位置異動」。
- **row_version／updated_at**：沿用資料庫既有的 `public.increment_row_version()`、`public.set_updated_at()` 觸發器函式。
- 不加 `enqueue_sync_change`（那是既有品項同步用的；位置資料暫時不需要同步到外部）。

---

## 8. Gateway API 設計

操作名稱照 `operationPermission()` 的前綴規則命名，加入 `OPERATION_MODULES.inventory` 後就會自動套用 inventory 權限。

| 操作 | 推斷權限 | SQL 函式 | 主要參數 |
|---|---|---|---|
| `create_storage_layout` | CREATE | `generate_storage_layout_v1` | `request_id, warehouse_code, warehouse_name, row_codes[], bays_per_row, tiers_per_bay`（一次建立整個倉庫；相同 request_id 重送會得到相同結果） |
| `create_storage_location` | CREATE | `save_storage_location_v1` | `parent_id, kind, code, name, sort_order, note` |
| `update_storage_location` | UPDATE | `save_storage_location_v1` | `id, row_version, code, name, sort_order, note, is_active, parent_id?` |
| `delete_storage_location` | DELETE | `delete_storage_location_v1` | `id, row_version`（連同子樹；規則見 §12） |
| `update_storage_location_categories` | UPDATE | `set_storage_location_categories_v1` | `location_ids[]（層）, category_ids[], mode: replace/add/remove` |
| `create_storage_assignment` | CREATE | `save_storage_assignment_v1` | `location_id, inventory_item_ids[]（1–20）, is_primary, note, confirm_category_mismatch` |
| `update_storage_assignment` | UPDATE | `save_storage_assignment_v1` | `id, row_version, location_id（移架）, is_primary, note` |
| `delete_storage_assignment` | DELETE | `delete_storage_assignment_v1` | `id, row_version` |
| （第二階段）`create_storage_movement` | CREATE | `record_storage_movement_v1` | `request_id, kind, inventory_item_id, quantity_unit, from_location_id?, to_location_id?, quantity, source_*?, reason` |

**讀取**：新增 `scope=inventory_storage` → `inventory_storage_read_v1(p_actor, p_filters)`，回傳：

```jsonc
{
  "locations":   [{ "id", "parent_id", "kind", "code", "name", "path_code": "1F-A-2-3", "active", "sort_order", "row_version" }],
  "categories":  [{ "location_id", "category_id" }],
  "assignments": [{ "id", "location_id", "inventory_item_id", "is_primary", "note", "row_version", "updated_at" }],
  "balances":    [ /* 第二階段才有：{ item, location, unit, quantity } */ ],
  "permissions": { "create": true, "update": true, "delete": false }
}
```

品名、品牌、庫存數量**不在這支 API 重複回傳**，前端使用既有的 `state.inventory`、`state.categories`。此外，在 `inventory` 與 `transactions` scope 中附加輕量的 `storage_assignments`（只有品項 id、位置代碼、是否主要位置），讓即時庫存表格、取貨單、進貨單可以顯示位置提示（做法和 `item_aliases` 附加方式相同，[index.ts:643](../supabase/functions/inventory-gateway/index.ts)）。

資料量估計：2 個倉庫約 80 個節點；以 232 個品項、每個 1–3 個位置計，約 200–700 筆指定紀錄，一次讀取沒有效能問題。

---

## 9. SQL 函式設計要點

- 全部 `language plpgsql security invoker set search_path=''`，只開放 `service_role` 執行。
- 參數一律帶 `p_actor_user_id`；函式開頭先檢查 `has_app_permission_v1`，取得 `app_users.username` 後設定 `app.actor`。
- 樂觀鎖：修改或刪除都要比對 `row_version`，不一致時拋出「此位置已被其他使用者更新，請重新載入」。
- 鎖定順序（防止死結，與既有盤點、取貨一致）：**品項列（依 id 排序）→ 位置列（依 id 排序）→ 指定或子帳列**。
- 冪等：批次建立與子帳寫入都帶 `request_id`，重送時回傳第一次的結果（仿照 `site_return_requests` 的做法）。
- 中文錯誤訊息，前端直接顯示，例如：「此層仍有 3 個品項，請先移出或移到其他層。」「品項『CAT6 網路線』已在 1F-A-2-3。」「1F-A-2-3 規劃放『監控設備』，此品項種類為『五金耗材』，確定仍要放入？」
- `generate_storage_layout_v1`：一筆交易內建立倉庫＋排×組×層；如果倉庫代碼已經存在，就只補建缺少的節點、不覆蓋（可以重複執行）。

---

## 10. 圖形化 UI 設計

> 畫面示意：[20261206-inventory-storage-map-mockup.html](20261206-inventory-storage-map-mockup.html)。點示意圖中的任一層，右側會換成該層的內容；搜尋框可以標示出符合的層；切到「手機版」可以看到逐層展開與底部面板。

### 10.1 入口與版面

- 庫存頁分頁列改為：**即時庫存｜倉儲配置（新）｜新增品項｜貨品種類｜盤點校正**。
- 工具列：倉庫切換（`1F`｜`2F`，分段按鈕）、搜尋框（品項編號、品名、品牌、型號、品名對照、位置代碼）、種類色塊圖例（點一下只顯示該種類，其餘變淡）、「未上架 N」按鈕、「編輯配置」開關（只有具備 CREATE/UPDATE/DELETE 權限時才會出現）。
- 主畫面（桌機 ≥1100px）：左側是**平面配置圖**，右側是 360px 的**層詳細面板**。781–1100px 時面板改放在配置圖下方。
- 平面配置圖：每一排是一條橫向貨架帶（排與排之間畫出「走道」），每排由左到右 3 組，每組畫成「一座三層的架子」，由上到下依序是第 3、2、1 層（與實體由下往上數相同，方向待確認，見 §17-2）。
- 每一層格子顯示：
  - 左側色條＝規劃種類的顏色（多個種類時分段顯示）；
  - 層號；
  - 品項數徽章；
  - 狀態圖示：⚠ 有種類不符的品項、⛔ 位置已停用、（第二階段）🔴 待對帳；
  - 搜尋命中時加上外框高亮。
- 種類顏色：由 `category_id` 穩定對應到一組 10 色調色盤（未規劃的層為白色或淺灰），**不在資料庫存顏色**，避免多出一個設定欄位；如果之後要自訂顏色，再加到 `product_categories`。
- 實作採用 **CSS Grid＋`<button>`**（可以用鍵盤 Tab 操作，也提供 `aria-label="1F-A-2-3，監控設備，5 個品項"`），不引入圖形函式庫；倉庫外框與走道只用簡單的 CSS 或 SVG 裝飾。

### 10.2 層詳細面板（點某一層之後）

```
1F › A 排 › 第 2 組 › 第 3 層            [編輯層]
規劃種類：[監控設備] [網路設備]   （+ 修改種類）
───────────────────────────────────────────
品項（5）                         [＋ 指定品項]
 CM012 攝影機 4MP 槍型｜品牌A X-200    庫存 18 台   ★主要
       也放在：2F-B-1-2                 [移架] [移除]
 NW004 PoE 交換器 8 埠｜品牌B S8P     庫存 6 台
 …
───────────────────────────────────────────
最後異動：王小明 2026-12-05 14:20（查看歷程）
```

- 品項依種類分組，每一列顯示編號、品名、品牌型號、**總庫存與單位**（既有計算）、主要位置星號、其他位置。
- 種類不符的品項顯示黃色「種類不符」標籤。
- 停用或 blocked 的品項以灰色顯示，並附上「移除」捷徑。
- 第二階段時，每列多一欄「本層數量」，以及「上架／取出／移架」按鈕。

### 10.3 操作（新增指定、查詢、修改、刪除）

| 操作 | 進入方式 | 互動 |
|---|---|---|
| **查詢** | 搜尋框／種類圖例／「未上架」 | 命中的層加框閃爍，下方列出結果（「CAT6 網路線 → 1F-A-1-1（主要）、2F-C-3-2」），點結果就跳到該層 |
| **新增指定** | 面板「＋ 指定品項」 | 對話框：先選種類（預設為本層的規劃種類）→ 搜尋並勾選品項（最多 20 筆，沿用 `inventoryItemOptions` 的搜尋與品名對照）→ 是否設為主要位置 → 儲存。種類不符時跳出確認 |
| **新增指定（反向）** | 「未上架」清單或即時庫存某一列的「指定位置」 | 進入「選位置模式」：配置圖上可以放的層會亮起，點選後確認；手機版則用 倉庫／排／組／層 四個連動下拉選單 |
| **修改** | 面板中品項列的「移架」「設為主要」「備註」；「編輯層」 | 移架＝選新的層，一次完成；編輯層可以改代碼、名稱、備註、規劃種類，或停用 |
| **刪除** | 品項列的「移除」；編輯配置模式中的層、組、排「刪除」 | 確認對話框寫清楚影響範圍；規則見 §12 |
| **結構編輯** | 「編輯配置」開關 | 出現「＋ 新增排」「＋ 新增組」「＋ 新增層」按鈕，以及每個節點的 ↑↓ 排序、重新命名、停用、刪除；第一階段用按鈕調整排序，第三階段再提供拖曳 |
| **歷程** | 面板底部「查看歷程」 | 讀取 `audit_logs` 中 entity_type 為新表的紀錄（沿用 item_aliases 的 history 讀法） |

### 10.4 手機版（≤780px，沿用 `styles.css` 既有的 780／460 斷點）

- 不顯示寬版平面圖，改成**逐層展開**：
  1. 頂端：倉庫分段按鈕（1F｜2F）＋搜尋框＋可以橫向滑動的種類篩選標籤。
  2. 排清單（手風琴）：「A 排・9 層・23 個品項」，點開後顯示 3 張「組卡片」。
  3. 組卡片：畫成一座小貨架，3 個層按鈕由上到下排列（第 3、2、1 層），每個按鈕顯示種類色條、主要種類名稱與品項數；按鈕高度至少 44px。
  4. 點層之後，從底部滑出全高面板：麵包屑、種類標籤、品項卡片清單（編號、品名、品牌型號、庫存、其他位置），下方固定「＋ 指定品項」「編輯層」按鈕。
- 搜尋結果直接列成清單，點一下就展開對應的排、組並開啟該層。
- 指定位置時使用 倉庫／排／組／層 連動下拉選單（手機上比點小格子可靠）。
- （第三階段選配）每一層貼 QR Code，用手機掃描後直接開啟該層的面板。

### 10.5 快速建立倉庫（滿足「1F、2F 各 3 排 × 3 組 × 3 層」）

「編輯配置」模式中的「＋ 新增倉庫」對話框：

```
倉庫代碼 [1F]  名稱 [1F 倉庫]
排代碼   [A,B,C]        （逗號分隔，也可以輸入排數自動產生 A..）
每排組數 [3]   每組層數 [3]
預覽：將建立 1 個倉庫、3 排、9 組、27 層       [建立]
```

執行兩次（1F、2F）就會得到需求中的 54 層；之後還能隨時個別增減。

### 10.6 既有畫面的小幅延伸

- **即時庫存表格**：新增「存放位置」欄，顯示主要位置代碼（例如 `1F-A-2-3`，有其他位置時加上「+2」）；點一下就切到倉儲配置並開啟該層；沒有位置時顯示「未上架」。
- **品項詳細資料**（雙擊列）：顯示所有位置。

---

## 11. 與進貨、領用（取貨）、盤點的整合

### 11.1 進貨

| 階段 | 做法 |
|---|---|
| 第一階段 | 進貨單明細與「確認送達公司」對話框中，每一列顯示「建議上架：1F-A-2-3（主要位置）」；沒有位置的品項顯示「尚未指定位置」，並提供捷徑去指定。**不改動進貨相關的 SQL 函式**。 |
| 第二階段 | 確認送達 `company` 成功後，對話框直接提供「上架」：每一列可選層與數量（預設為主要位置與全數），送出 `create_storage_movement(kind=putaway, source_kind=receipt, source_line_id=…)`。這一步失敗也不影響進貨單本身，該品項會顯示「未上架 N」。 |
| 不適用 | 送達 `site`（直接送到案場）的進貨不需要上架；`pending` 的進貨還不算庫存，也不能上架。 |

### 11.2 領用／取貨

| 階段 | 做法 |
|---|---|
| 第一階段 | 取貨單（含批次取貨與工作日誌取貨）選好品項後，在品項下方顯示「位置：1F-A-2-3、2F-B-1-2」，方便到倉庫取貨（做法和 `refreshTransactionAliasLabels()` 的名稱對照提示相同）。**不改動取貨相關的 SQL 函式**。 |
| 第二階段 | 取貨列多一個選填欄位「從哪一層取」（只有一個位置時自動帶入）；取貨單儲存成功後寫入 `take` 子帳。沒有選層時不會擋住取貨，只會讓該品項變成「待對帳」。取貨單修改或刪除時，前端提示「需要時請調整位置數量」（不自動反轉，以免和既有取貨流程綁在一起）。 |
| 第二階段 C+（選配） | 如果要求「取貨就必須指定層、並且在同一筆交易內扣除」，就要改寫 `create_pickup_records_batch_v2`、`save_pickup_document_v1`、`update_pickup_record_v2` 以及線材拆包觸發器，並加上 md5 基準防護。風險最高，建議等第二階段實際使用一段時間後再評估。 |

### 11.3 盤點

| 階段 | 做法 |
|---|---|
| 第一階段 | 「盤點校正」選好品項後，顯示它的所有位置（提醒盤點人員每個位置都要清點）。倉儲配置新增「依位置巡檢」：選一層，逐項勾選「在架／不在架」；不在架的可以一鍵移除指定。數量校正仍然使用既有的 `apply_stock_adjustment_verified_v1`，**不改動**。 |
| 第二階段 | 「位置盤點」：選一層、輸入每個品項的實盤數量，系統寫入 `count` 子帳（差額）。當某個品項的所有位置都已盤點，而且「位置合計 ≠ 總庫存」時，提供「以位置合計校正總庫存」按鈕：呼叫既有校正函式（需要 inventory UPDATE 權限，原因會自動填入「位置盤點：1F-A-2-3…」）。 |

### 11.4 案場餘料入庫、退回供應商

- 第一階段只顯示位置提示。
- 第二階段：案場餘料入庫成功後可以選擇「上架到」；退回供應商時可以選擇「從哪一層取」（做法同 11.1、11.2）。

### 11.5 工作指派、預計用料

- 第三階段：預計用料或備料清單依「倉庫 → 排 → 組 → 層」排序，並附上位置代碼，方便依路線揀貨。

### 11.6 線材與餘料箱

- 第一階段：線材品項照常指定位置，不區分整捲或散料。配置圖（層內清單、未上架清單、指定品項視窗）的庫存文字在原單位後面加上散料米數（含餘料箱，例如「0 箱＋散料 1090 米」）；「架上應已無貨，可移除位置」要原單位與散料米數都沒有庫存才提示（2026-12-06 補正，見[驗收報告](../驗收報告/20261206_倉儲配置線材散料米數顯示.md)）。
- 第三階段：上架紀錄可以加上選填的 `remnant_line_id`，把某一個餘料箱（`site_return_lines.is_remnant_box`）指定到某一層，取用餘料時就知道是哪一箱、放在哪裡。
  （2026-12-06 已提前實作，改用獨立的 `inventory_storage_remnant_placements`，見文首差異第 7 項；取貨選擇餘料箱時顯示位置仍待後續。）

---

## 12. 刪除與停用規則

| 對象 | 規則 |
|---|---|
| **層** | 還有任何品項指定 → **拒絕刪除**：「此層仍有 N 個品項，請先移出或移到其他層」。第二階段時，還有位置餘額也會拒絕。沒有品項但有歷程（例如第二階段的子帳）→ **改為停用**（與 `delete_product_category_v1` 相同模式）。都沒有 → 實際刪除，規劃種類一併刪除，並留下稽核紀錄。 |
| **組／排／倉庫** | 子樹中任何一層還有品項 → 拒絕，並列出有品項的層代碼。否則在一筆交易內刪除整個子樹；確認對話框寫明「將刪除 1 組、3 層」。子樹中只要有一個節點有歷程，整個子樹改為停用。 |
| **停用（任一節點）** | 子節點一併視為停用：不能再新增指定；已經指定的品項仍然可以看見，並標示「位置已停用，請移架」。重新啟用後恢復原狀。 |
| **從層上移除品項** | 第一階段直接移除（留下稽核紀錄）；如果移除的是主要位置，系統自動把另一個位置設為主要。第二階段時，本層還有餘額就要求先「移架」或「取出」。 |
| **刪除品項**（既有功能） | 規則不變：有歷程就不能刪除；沒有歷程的品項刪除時，上架紀錄會連帶刪除並留下稽核紀錄。 |
| **品項停用或 blocked** | 仍然顯示在原本的層上（灰色），並提供「移除停用品項」的批次操作。 |
| **刪除或停用種類**（既有功能） | 沒有品項的種類可以照常刪除，規劃種類連帶刪除；有品項的種類照常改為停用，規劃保留但以灰色顯示，新增規劃時不能再選。 |

---

## 13. Migration 與相容性

### 13.1 第一階段 migration（草案檔名 `2026MMDDhhmmss_inventory_storage_locations.sql`）

```
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
-- 只有新增：3 張表、索引、RLS/授權、觸發器（shape guard、row_version、updated_at、audit）、
--          讀寫函式 7–8 支、授權給 service_role。
-- 不修改 inventory_items／product_categories／帳表，也不 create or replace 任何既有函式。
commit;
```

- 因為不改寫既有函式，所以**不需要 md5 基準防護**；只要在開頭確認依賴存在（`has_app_permission_v1(uuid,text,text)`、`website_access_v1`、`audit_internal.capture_form()`、`increment_row_version()`、`set_updated_at()`），不存在就停止。
- **不在 migration 內放業務資料**（不預建 1F/2F）：上線後由管理員用「快速建立」產生，正式站與測試站的資料各自管理。測試站的 `reset.mjs` 可以另外產生一組示範倉庫，方便驗收（待決定，見 §17-8）。
- 不使用 `docker compose down -v`；不碰 `postgres`、`_supabase`、`template0/1` 這幾個資料庫的系統物件。

### 13.2 既有品項沒有位置

- 不回填資料；所有既有品項（測試站 232 筆，正式站數量待以唯讀方式確認）一開始都是「未上架」。
- 「未上架」清單可以依種類篩選，並提供「指定位置」捷徑；也可以先替層設定規劃種類，再到某一層「＋ 指定品項」時，預設只列出符合規劃種類且尚未上架的品項，加快初次建檔。
- （第三階段選配）Excel 匯入位置：欄位為「品項編號、位置代碼、是否主要位置」，先預覽、再確認寫入（沿用 `item-alias-xlsx.js` 的匯入模式）。

### 13.3 前後端版本相容

- 前端讀取 `scope=inventory_storage` 失敗時（例如 gateway 還是舊版），「倉儲配置」分頁顯示「倉儲配置尚未啟用」，其他分頁不受影響。
- 舊版前端不會呼叫新的 scope 或操作，對新版 gateway 沒有影響。
- 發布順序：migration → gateway（Edge Function）→ ERP 容器（前端）。每一步都可以單獨回退；第一階段的新表彼此獨立，要回退時只需隱藏分頁，資料表保留即可。

### 13.4 與其他進行中分支的衝突

目前有多個工作樹同時開發（施工規劃、工作指派等），共用的熱點是 `index.html`、gateway 的 `OPERATION_MODULES` 和 `scopes`。實作前應從最新的 origin/main 開分支，並把改動集中在新檔案，以及上述位置的少數幾行新增。

---

## 14. 分階段實作計畫

| 階段 | 內容 | 產出 | 規模 |
|---|---|---|---|
| **0. 決策** | 您決定 §17 的事項；提供 1F/2F 的實際排列方式（照片或手繪即可）；以唯讀方式確認正式站的品項與種類數量 | 決策紀錄 | 小 |
| **1. 位置主檔＋指定＋圖形化查詢** | migration A（§4.1–4.3、§9）；gateway 8 個操作與 1 個 scope；`inventory-storage.js/.css`；即時庫存「存放位置」欄；進貨、取貨、盤點畫面的位置提示（唯讀）；稽核畫面的中文名稱 | 可以在圖上新增、查詢、修改、刪除位置與品項指定 | 中（SQL 約 400 行、gateway 約 80 行、前端約 900–1200 行） |
| **2.（選配）位置數量子帳** | migration B（§4.4）；上架、取出、移架、位置盤點；未上架／待對帳標示；進貨送達、取貨、餘料入庫完成後的選填上架或取出；「以位置合計校正總庫存」 | 能回答「哪一層剩多少」 | 中到大 |
| **3. 強化** | 拖曳調整平面配置（`layout`）；Excel 匯入或匯出位置；餘料箱上架；層 QR Code 標籤列印；預計用料依位置排序 | 依需求挑選 | 各自為小到中 |
| 2b.（不建議先做）強制連動 | 改寫取貨、進貨等核心 SQL，強制指定位置 | 精準儲位 | 大，回歸風險高 |

每個階段的流程（依照既有規範）：

1. 從 origin/main 開功能分支 → 實作 → `npm run check`／`node --test scripts/*.test.mjs` → SQL 驗證腳本。
2. 用 `F:\GUC-Docker\test-env` 的 `build-images.mjs`、`reset.mjs` 建置並重置測試站（9080）→ 桌機、手機（375px）、Safari 實測 → 寫驗收報告到 `驗收報告/`。
3. 等您明確說「**確認後發布**」，才套用正式 migration、更新 gateway 與 ERP 容器（只替換受影響的容器），並同步 GitHub 與 Docker Hub。commit 標題要包含 `[guc-github-sync-only-20261021]`。

---

## 15. 測試與驗收計畫（第一階段）

**SQL（`scripts/verify-inventory-storage.sql`，仿照既有 `scripts/verify-*.sql`）**

- 階層形狀：row 掛在 bay 底下等錯誤組合會被拒絕；同一個上層底下代碼重複會被拒絕；不能改 kind。
- 指定：只能指定到啟用中的 tier；同一層同一品項只會有一筆；主要位置唯一；移除主要位置後會自動遞補。
- 刪除：有品項的層、組、排、倉庫都拒絕刪除；空的子樹可以刪除；刪除沒有歷程的品項時，上架紀錄連帶刪除；刪除沒有品項的種類時，規劃種類連帶刪除。
- 權限：沒有 inventory CREATE/UPDATE/DELETE 的帳號，呼叫各個寫入函式都會被拒絕；只有 pickups VIEW 的帳號可以讀取（如果 §17-6 決定開放）。
- 稽核：每次寫入都會產生 `audit_logs` 紀錄，且 actor 正確。
- 樂觀鎖：row_version 過期時會被拒絕。
- 冪等：`generate_storage_layout_v1` 重複執行不會產生重複節點。

**Node 測試（`scripts/inventory-storage.test.mjs`）**

- `operationPermission()` 對新操作推斷出正確的模組與動作；payload 驗證（代碼格式、數量上限、uuid）。
- 前端純函式：位置代碼組合、篩選與搜尋、種類顏色對應穩定。

**瀏覽器驗收（測試站 9080）**

- 桌機：快速建立 1F/2F → 設定規劃種類 → 指定品項 → 點層查看 → 搜尋 → 移架 → 設為主要位置 → 移除 → 刪除空的層與組 → 有品項時刪除被拒絕。
- 手機（375px）：逐層展開、底部面板、連動下拉選單指定位置、按鈕尺寸至少 44px。
- 權限：admin、有 inventory 權限的角色、只有 pickups 權限的角色、viewer 各操作一輪，確認沒有權限時看不到寫入按鈕，而且 API 會拒絕。
- 回歸：即時庫存數量、新增品項、種類、盤點校正、進貨、取貨、案場餘料入庫的行為都和改版前相同。

---

## 16. 風險與對策

| # | 風險 | 對策 |
|---|---|---|
| 1 | 第二階段位置子帳和總帳不一致 | 總帳永遠是唯一依據；不一致時只標示「待對帳」，不會擋住取貨；提供取出確認、位置盤點與以位置合計校正等修正方式 |
| 2 | 基礎庫存表的建表語法不在 repo 內，實際結構可能和推論不同 | 已用唯讀方式核對測試站；正式站實作前再以唯讀方式核對一次；migration 開頭檢查依賴物件 |
| 3 | `app.js`、`index.html`、gateway 是多個分支共用的熱點 | 新功能放在新檔案；共用檔只新增少數幾行；實作前重新 rebase 到最新的 main |
| 4 | 和案場的 `site_locations` 名稱混淆 | 一律使用 `inventory_storage_` 字首，畫面用語固定為「倉儲位置」 |
| 5 | 死結或同時修改 | 固定鎖定順序（品項 → 位置 → 指定或子帳）；row_version；request_id 冪等 |
| 6 | 實際倉庫配置和「3×3×3」不同（走道、靠牆、轉角） | 結構可以任意增減；第一階段自動排列，第三階段提供拖曳的 `layout` |
| 7 | 權限誤開（取貨人員看得到寫入按鈕） | 前端依 `permissions` 決定是否顯示按鈕，SQL 函式內再檢查一次權限 |
| 8 | 種類規劃太嚴格，造成建檔困難 | 預設只警告、不阻擋；沒有規劃的層不限種類 |
| 9 | 初次建檔工作量大（數百個品項） | 「未上架」清單＋依規劃種類預先篩選；第三階段提供 Excel 匯入 |
| 10 | 線材的雙計量單位與餘料箱 | 第一階段不涉及數量；第二階段依 `quantity_unit` 分開計算；餘料箱放到第三階段 |

---

## 17. 待使用者決定事項

> 每一項都附上建議；**第 1 項會影響整體工程量，請優先決定**。

| # | 問題 | 選項 | 建議 |
|---|---|---|---|
| **1** | **位置要不要記數量？** | A. 只記放在哪裡（數量看總庫存）／C. 每層記數量（位置子帳）／C+. 取貨時強制選層並同步扣除 | **先做 A，使用一段時間後再決定是否加做 C**；C+ 暫時不建議 |
| 2 | 1F、2F 是兩個獨立倉庫，還是同一倉庫的兩層樓？排、組、層的編號方式？ | 排用 A/B/C 或 1/2/3；層由下往上或由上往下編號 | 兩者在資料上都以「倉庫」節點表示；排用 **A/B/C**、組用 **1/2/3**、層**由下往上 1→3**；位置代碼 `1F-A-2-3` |
| 3 | 一個品項放在多個位置時，是否需要「主要位置」？ | 要／不要 | **要**（進貨上架建議與清單顯示都會用到） |
| 4 | 品項種類和層的規劃種類不符時？ | 警告後允許／直接禁止 | **警告後允許** |
| 5 | 一層可以規劃多個種類嗎？ | 可以／一層只放一種 | **可以** |
| 6 | 誰能看配置圖？ | 只有庫存查看權限／也開放給取貨、進貨人員唯讀 | **開放唯讀**（取貨人員需要知道貨放在哪裡） |
| 7 | 誰能維護位置與上架？ | 沿用庫存的新增／修改／刪除權限／另外新增「倉儲配置」權限 | **沿用庫存權限**；以後需要分工時再新增 |
| 8 | 初始的 1F/2F 3×3×3 結構怎麼建立？ | 上線後由管理員用「快速建立」產生／migration 直接預建 | **上線後由管理員用快速建立產生**（測試站重置時自動產生示範資料） |
| 9 | 既有品項如何上架？ | 在圖上逐筆指定／另外提供 Excel 匯入 | 先在圖上指定；如果數量多，第三階段加上 Excel 匯入 |
| 10 | 平面圖是否要照實際擺放（靠牆、走道、方向）？ | 自動整齊排列／依實景調整 | 第一階段自動排列；如需實景，請提供平面草圖，第三階段實作拖曳 |
| 11 | （只有選 C 時）取貨沒有選層時怎麼處理？ | 標示待對帳／自動從主要位置扣除／強制選層 | **標示待對帳**（不影響現有取貨流程） |
| 12 | 是否需要列印每一層的 QR Code 標籤，用手機掃描後直接開啟該層？ | 需要／不需要 | 第三階段選配 |

---

## 附錄 A：本次查核的檔案與指令

- 前端：`index.html:123-133`、`app.js:256`、`app.js:295`、`app.js:546-550`、`app.js:595-596`、`item-aliases.js`
- Gateway：`supabase/functions/inventory-gateway/index.ts` 第 324、332-389、509-570、638-672、1550-1600、1683 行
- Migrations：`20260904090000`、`20260904232000`、`20260908060047`、`20261021100750`、`20261029084350`、`20261104002201`、`20261104102317`、`20261105001137`、`20261110152834`、`20261125135502`
- 測試站資料庫（`guc-test-supabase-db`）：只以 `default_transaction_read_only=on` 查詢 `information_schema.columns`、`pg_constraint`、`pg_trigger`、`pg_get_functiondef('delete_inventory_item')`，以及品項、種類的筆數；沒有任何寫入。
