/* ERP audit presentation; retain the existing presentation contract. */
(function(){const exports={};
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MODULE_LABELS = exports.AUDIT_MODULES = void 0;
exports.auditEntityLabel = auditEntityLabel;
exports.auditActionLabel = auditActionLabel;
exports.redactAudit = redactAudit;
exports.auditChanges = auditChanges;
exports.auditSummary = auditSummary;
exports.auditModuleLabel = auditModuleLabel;
exports.AUDIT_MODULES = {"customers":["customer_departments","customer_categories","customers","customer_contacts","customer_contract_services","contract_service_types"],"projects":["project_material_estimates","project","projects","project_workers","construction_plans","construction_plan_items","construction_plan_assignees","construction_equipment_types","construction_details","maintenance_details","project_costs"],"assignments":["work_assignment","work_assignments","staff_reports","staff_report_items","staff_report_messages"],"worklogs":["site_work_logs","hidden_work_logs","site_work_log_workers","site_assets","attachments","work_log_access_requests"],"repairs":["repair_items","repair_item","maintenance_events","maintenance_event_equipment","maintenance_event_workers","maintenance_event_result"],"phone":["phone_systems","phone_extensions","phone_terminal_points","phone_terminal_import_logs","phone_system_credentials","phone_terminal_versions"],"monitoring":["sites","site_devices","site_device_credentials","monitoring_device_imports","access_device_imports","site_spreadsheet_imports","site_spreadsheet_templates"],"inventory":["supplier_item_aliases","inventory_item","inventory_items","product_categories","stock_adjustment","stock_adjustments","suppliers","bulk_update_batches","bulk_update_batch_items","inventory_storage_locations","inventory_storage_location_categories","inventory_storage_assignments","inventory_storage_remnant_placements","inventory_storage_shelf_types","inventory_storage_floor_plans","inventory_storage_floor_blocks","inventory_item_photos"],"transactions":["stock_receipt","stock_receipts","stock_receipt_customers","stock_transaction_documents","pickup_record","pickup_records","supplier_return_documents","supplier_return_lines","supplier_return_customers","site_return_documents","site_return_lines","company_tools","company_vehicles","tool_checkout_documents","tool_checkout_borrowers","tool_checkout_lines"],"accounts":["app_user","app_users","session","app_roles","role_permissions","project_access","erp_private_access"],"accounting":["accounting_material_prices","accounting_worker_wages","supplier_payment_terms","accounting_payroll","accounting_payables"],"performance":["performance_access","performance_reviews","performance_periods","performance_templates","performance_shared_tasks"],"system":["system_operation","system_backup"]};
exports.MODULE_LABELS = {"customers":"客戶與承攬","projects":"工作內容與施工規劃","assignments":"工作指派與預約","worklogs":"工作日誌與附件","repairs":"維修品與履歷","phone":"電話設備","monitoring":"案場設備與匯入","inventory":"商品、庫存與供應商","transactions":"進貨、取貨與退貨","accounts":"帳號與權限","accounting":"會計作業","performance":"績效作業","system":"系統操作"};
const ENTITY_LABELS = { project_material_estimates:"工作內容預計用料", supplier_item_aliases:"品項名稱對照", customer_departments: "客戶科室", customer_categories: "客戶分類", customers: "客戶", customer_contacts: "客戶聯絡人", customer_contract_services: "客戶承攬項目", contract_service_types: "承攬分類", project: "工作內容", projects: "工作內容", project_workers: "工作內容人員", site_work_logs: "工作日誌", site_work_log_workers: "施工人員", site_assets: "附件", repair_items: "維修品", repair_item: "維修品", maintenance_events: "設備維修履歷", maintenance_event_equipment: "維修設備", maintenance_event_workers: "維修人員", maintenance_event_result: "維修結果", phone_systems: "電話總機", phone_extensions: "電話分機", phone_terminal_points: "電話端子", phone_terminal_import_logs: "電話 Excel 匯入", phone_system_credentials: "電話登入資料", sites: "案場", site_devices: "監控設備", site_device_credentials: "設備登入資料", monitoring_device_imports: "監控 Excel 匯入", inventory_item: "商品", inventory_items: "商品", product_categories: "商品分類", pickup_record: "取貨紀錄", stock_receipt: "進貨紀錄", stock_adjustment: "庫存盤點", suppliers: "供應商", app_user: "使用者", app_users: "使用者", session: "工作階段", bulk_update_batches: "批次修改", bulk_update_batch_items: "批次修改項目" };
const FIELD_LABELS = { supplier_item_name:"供應商專業品名",supplier_sku:"供應商料號",supplier_unit:"供應商單位",conversion_factor:"單位換算參考值",specification:"規格",conflict_note:"衝突確認原因", department_id: "科室名稱", customer_departments: "客戶科室", name: "名稱", title: "標題", summary: "工作摘要", description: "說明", notes: "備註", note: "備註", status: "狀態", worker_user_ids: "施工人員", user_id: "人員", workers: "施工人員", worker_labels: "施工人員", display_name: "顯示名稱", username: "帳號", role: "角色", is_active: "啟用狀態", customer_id: "客戶名稱", service_type_id: "承攬內容", service_id: "承攬內容", contract_service_codes: "承攬內容", project_id: "工作內容名稱", log_date: "工作日期", received_on: "收件日期", work_type: "工作類型", time_period: "時段", issue_description: "故障內容", cause: "故障原因", result: "處理結果", device_name: "設備名稱", device_brand: "品牌", device_model: "型號", ip_address: "IP 位址", quantity: "數量", inventory_item_id: "品項名稱", extension_number: "分機號碼", frame_name: "來源端子群組", frame_block: "端子板", frame_position: "端子槽位", file_name: "檔案名稱", total_rows: "總筆數", success_rows: "成功筆數", row_version: "資料版本", created_at: "建立時間", updated_at: "更新時間", updated_by: "更新者", before_quantity: "原數量", after_quantity: "校正後數量", source: "來源", id: "資料 ID" };
Object.assign(ENTITY_LABELS,{"construction_plans":"施工規劃","construction_plan_items":"施工子項目","construction_plan_assignees":"施工規劃人員","construction_equipment_types":"設備類型縮寫","construction_details":"工程資料","maintenance_details":"維修工作資料","project_costs":"工作成本","work_assignment":"工作指派／客戶預約","work_assignments":"工作指派／客戶預約","work_log_access_requests":"日誌存取申請","hidden_work_logs":"日誌隱藏設定","attachments":"附件","stock_transaction_documents":"進貨／取貨單","stock_receipt_customers":"進貨訂貨客戶","site_return_documents":"案場餘料入庫單","site_return_lines":"餘料入庫品項","supplier_return_documents":"供應商退貨單","supplier_return_lines":"退貨品項","supplier_return_customers":"退貨客戶","app_roles":"角色","role_permissions":"角色權限","project_access":"工作內容授權","erp_private_access":"私有資料授權","accounting_worker_wages":"施工人員工資","accounting_material_prices":"材料計價","accounting_payroll":"薪資單","supplier_payment_terms":"供應商付款條件","performance_reviews":"績效評核","performance_access":"績效存取","performance_periods":"績效期間","performance_shared_tasks":"共同工作","performance_templates":"績效範本","system_operation":"系統操作","system_backup":"系統備份"});
Object.assign(FIELD_LABELS,{"document_no":"單號","receipt_document_no":"進貨單號","pickup_document_no":"取貨單號","project_code":"工作編號","customer_code":"客戶編號","inventory_code":"貨品編號","item_name":"品項名稱","unit":"單位","model":"型號","receipt_date":"進貨日期","pickup_date":"取貨日期","return_date":"退貨／入庫日期","supplier_id":"供應商","document_id":"單據","assignee_user_id":"被指派人","created_by_user_id":"建立者","construction_plan_id":"施工規劃","construction_item_id":"施工子項目","planned_days":"預計天數","start_day":"開始日","is_completed":"完成狀態","deleted_at":"刪除時間","delete_reason":"刪除原因","completed_at":"完成時間","content":"內容","instructions":"指派內容","role_code":"角色","module":"功能模組","can_view":"查看權限","can_create":"新增權限","can_update":"修改權限","can_delete":"刪除權限","operation":"表單操作","http_status":"回應狀態"});
// Common fields in current audit snapshots, so summaries read as Chinese instead of column names.
Object.assign(FIELD_LABELS,{"equipment_type":"設備類型","construction_equipment_id":"ERP 清冊設備","pending_content":"待辦內容","completed_content":"完成內容","pending_completions":"待辦完成紀錄","pending_sources":"待辦來源","log_no":"日誌編號","reporter_user_id":"填報人","reporter_on_site":"填報人在場","subcontractor_count":"外包人數","access_creator_user_id":"日誌建立者","deleted_by":"刪除者","work_log_id":"工作日誌","site_id":"案場","contract_service_type_id":"承攬內容","floor":"樓層","building_name":"所屬建築物","installation_location":"設置區域","device_name_source":"名稱來源","roster_synced_values":"清冊帶入值","code_prefix":"編號縮寫","is_standard":"常見縮寫","basis":"縮寫依據","source_reference":"來源參考","completed_on":"完成日期","estimated_cost":"預估成本","actual_cost":"實際成本","project_date":"工作日期","project_type":"工作類型","construction_category":"工程類別","started_on":"開始日期","assigned_to":"負責人","pickup_document_id":"取貨單","quantity_unit":"數量單位","uploaded_at":"上傳時間","mime_type":"檔案類型","upload_status":"上傳狀態","uploaded_by":"上傳者","file_size":"檔案大小","original_name":"檔案名稱","asset_type":"附件類型","nas_path":"NAS 路徑","sha256":"檔案校驗碼","contract_start_date":"契約開始日","contract_end_date":"契約結束日","drawing_points":"設備清冊","supplier":"供應商","serial_number":"序號","device_type":"設備類型","device_no":"設備編號","installed_on":"安裝日期","warranty_end_on":"保固到期日","address":"地址","phone":"電話","email":"電子郵件","unit_price":"單價","cost_price":"成本價","sale_price":"售價","brand":"品牌","category_id":"分類","opening_quantity":"期初數量","opening_meters":"期初米數","assignment_type":"指派類型","appointment_date":"預約日期","appointment_type":"預約類型","contact_name":"聯絡人","contact_phone":"聯絡電話","pickup_quantity":"取貨數量","receipt_tax_mode":"稅別","receipt_discount_amount":"折扣金額","void_reason":"作廢原因","voided_at":"作廢時間","voided_by":"作廢者","handling_process":"處理過程","event_type":"履歷類型","occurred_at":"發生時間","equipment_codes":"指派設備","equipment_progress":"設備進度","drawing_markers":"點位位置","drawing_category":"工程圖分類","drawing_codes":"顯示設備","construction_item_ids":"施工子項目","customer_category":"客戶分類","is_private":"私有資料","can_work_on_site":"可派工","payroll_excluded":"不列入薪資","meters_per_unit":"每單位米數","reminder_days":"提醒天數","warning_work_days":"預警工作天數","warning_min_progress":"預警最低進度","kind":"單據類型","receipt_delivery_state":"送貨狀態","receipt_delivery_date":"送貨日期","tracking_status":"報價追蹤","work_content_name":"工作內容名稱","work_content_no":"工作內容編號","work_content_type":"工作內容類型","work_date":"工作日期","item_type":"貨品類型","inventory_category_id":"貨品分類","reason":"原因","delivery_date":"送貨日期","items":"品項","assignee_user_ids":"被指派人","user_ids":"人員","equipment_ids":"設備","construction_item_title":"施工子項目","construction_plan_title":"施工規劃","worker_names_text":"施工人員","is_assignee":"被指派人","can_create_work_log":"可新增日誌","can_update_work_log":"可修改日誌","can_delete_work_log":"可刪除日誌","granted_at":"授權時間","granted_by":"授權者","extension_name":"分機名稱","line_type":"線路類型","terminal_code":"端子編號","source_extension_number":"來源分機號碼","source_phone_type":"來源話機類型","resolved_phone_type":"話機類型","slot_identifier":"槽位","endpoint_side":"端點","field_match_status":"欄位比對結果","field_match_message":"欄位比對說明","http_port":"HTTP 連接埠","resolution_width":"解析度寬","resolution_height":"解析度高","fps":"影格率","cabinet":"機櫃","network_cable_no":"網路線編號","manual_url":"說明書連結","supports_audio":"支援音訊","details":"詳細內容","access_station_no":"門禁站號","construction_date":"施工日期","taken_at":"拍攝時間","tax_rate":"稅率","amount":"金額","total_amount":"總金額","receipt_project_id":"進貨工作內容","receipt_delivery_project_id":"送貨工作內容","default_supplier_id":"預設供應商","inventory_status":"貨品狀態","item_count":"品項數","rows":"資料列","created_by":"建立者","credential_configured":"已設定登入資料","inserted":"新增筆數","inline_item_request":"新品項申請","adjusted_at":"盤點時間","difference_quantity":"差異數量","legacy_unit":"舊單位","count":"筆數","patch":"修改內容","code":"代碼","completion_acknowledged_at":"確認完成時間","assigned_date":"指派日期","after_quantity":"盤點後數量","source_terminal_board":"來源端子板","source_terminal_group":"來源端子群組","password":"密碼"});
Object.assign(ENTITY_LABELS,{"site_spreadsheet_imports":"案場 Excel 匯入","site_spreadsheet_templates":"案場匯入範本","access_device_imports":"門禁 Excel 匯入","phone_terminal_versions":"電話端子版本","stock_receipts":"進貨紀錄","pickup_records":"取貨紀錄","stock_adjustments":"庫存盤點","supplier_payment_terms":"供應商付款條件","accounting_payables":"應付帳款","project_material_estimates":"工作內容預計用料"});
// 倉儲配置（倉庫／排／組／層與品項上架位置）。
Object.assign(ENTITY_LABELS,{"inventory_storage_locations":"倉儲位置","inventory_storage_location_categories":"層規劃種類","inventory_storage_assignments":"品項上架位置","inventory_storage_remnant_placements":"餘料箱位置","inventory_storage_shelf_types":"貨架種類","inventory_storage_floor_plans":"倉庫平面圖","inventory_storage_floor_blocks":"平面圖圖塊","inventory_item_photos":"品項照片"});
Object.assign(FIELD_LABELS,{"location_id":"倉儲位置","is_primary":"主要位置","path_code":"位置代碼","shelf_type_id":"貨架種類","width_cm":"寬（公分）","depth_cm":"深（公分）","grid_cm":"格線（公分）","x_cm":"X（公分）","y_cm":"Y（公分）","rotation":"旋轉角度","caption":"說明","width_px":"寬（像素）","height_px":"高（像素）","storage_path":"儲存路徑"});
// 工具領用單（公司工具、公司貨車、領用單）。
Object.assign(ENTITY_LABELS,{"company_tools":"公司工具","company_vehicles":"公司貨車","tool_checkout_documents":"工具領用單","tool_checkout_borrowers":"工具領用人","tool_checkout_lines":"工具領用明細"});
Object.assign(FIELD_LABELS,{"tool_code":"工具編號","tool_id":"工具","plate_no":"車牌","vehicle_id":"貨車","checkout_date":"領用日期","returned_on":"歸還日期","returned_by_user_id":"歸還登記人","serial_no":"序號"});
// 員工回報（回報、不足材料、留言與狀態紀錄）。
Object.assign(ENTITY_LABELS,{"staff_reports":"員工回報","staff_report_items":"員工回報材料","staff_report_messages":"員工回報留言"});
Object.assign(FIELD_LABELS,{"report_no":"回報單號","report_id":"員工回報","priority":"緊急程度","work_assignment_id":"回覆的工作指派","linked_assignment_request_id":"轉成的工作指派","manager_unread":"管理者未讀","reporter_unread":"回報人未讀","handled_by_user_id":"處理人","handled_at":"處理時間","closed_at":"結案時間","item_label":"品項","quantity_needed":"需要數量","author_user_id":"留言人","status_to":"變更為","body":"內容"});
// Snapshot values stored as codes; shown in Chinese wherever the code is known.
const VALUE_LABELS={status:{in_progress:"進行中",completed:"已完成",pending:"待處理",planned:"已規劃",cancelled:"已取消",active:"啟用",confirmed:"已確認",received:"已收件",rejected:"已拒絕",draft:"草稿",assigned:"已指派"},project_type:{construction:"工程施工",repair:"維修",maintenance:"維護保養",delivery:"送貨",clerical:"文書作業",site_survey:"場勘"},assignment_type:{appointment:"客戶預約",general:"一般指派"},appointment_type:{construction:"施工",quotation:"報價",repair:"維修"},asset_type:{photo:"照片",document:"文件",drawing:"工程圖"},upload_status:{uploaded:"已上傳",archived:"已封存"},kind:{receipt:"進貨",pickup:"取貨",site_return:"餘料入庫",devices:"設備"},quantity_unit:{package:"包裝單位",meter:"米"},receipt_tax_mode:{exclusive:"未稅",inclusive:"含稅"},receipt_delivery_state:{company:"送公司",site:"送案場",pending:"待確認"},construction_category:{tender:"標案",small_purchase:"小額採購"},role:{admin:"管理員",operator:"操作員",worker:"施工人員"},customer_category:{government:"政府機關",school:"學校",social_welfare:"社福機構",cleaning_team:"清潔隊"},event_type:{repair:"維修",replacement:"更換",line_repair:"線路維修",line_replacement:"線路更換",equipment_test:"設備測試",software_config:"軟體設定"},tracking_status:{linked:"已連結報價",unquoted:"未報價"}};
Object.assign(VALUE_LABELS.kind,{warehouse:"倉庫",row:"排",bay:"組",tier:"層",box:"外箱",label:"型號標籤",product:"實物",other:"其他"});
// 員工回報的代碼；只補上尚未定義的值，不改變既有顯示。
for(const [field,values] of Object.entries({status:{submitted:"已送出",read:"已讀",resolved:"已完成"},status_to:{read:"已讀",in_progress:"處理中",resolved:"已完成",rejected:"退回"},priority:{normal:"一般",urgent:"緊急"},kind:{comment:"留言",status:"狀態變更"},category:{material_shortage:"材料不足",assignment_reply:"工作回覆",site_issue:"現場問題",equipment_issue:"設備問題",other:"其他"}}))VALUE_LABELS[field]={...values,...(VALUE_LABELS[field]||{})};
// Operation codes recorded on form submissions.
const OPERATION_LABELS={"create_storage_layout":"快速建立倉庫","create_storage_location":"新增倉儲位置","update_storage_location":"修改倉儲位置","delete_storage_location":"刪除倉儲位置","update_storage_location_categories":"修改層規劃種類","create_storage_assignment":"指定品項位置","update_storage_assignment":"修改品項位置","delete_storage_assignment":"移除品項位置","create_storage_remnant_placement":"指定餘料箱位置","update_storage_remnant_placement":"修改餘料箱位置","delete_storage_remnant_placement":"移除餘料箱位置","save_storage_floor_plan":"儲存倉庫平面圖","save_storage_shelf_type":"儲存貨架種類","delete_storage_shelf_type":"刪除貨架種類","upsert_customer_project_work_log":"儲存工作日誌","delete_standalone_work_log":"封存工作日誌","save_construction_roster":"儲存施工規劃清冊","batch_construction_roster":"批次修改施工規劃清冊","import_construction_matrix":"匯入施工矩陣","save_construction_equipment_progress":"批次更新設備施工進度","save_construction_plan":"儲存施工規劃","delete_construction_plan":"刪除施工規劃","set_construction_item_completed":"設定施工子項目完成","assign_construction_item_equipment":"指派施工子項目設備","transfer_construction_equipment":"轉移施工設備","save_construction_drawing_marker":"儲存工程圖點位","assign_construction_drawing_equipment":"指定工程圖顯示設備","create_construction_drawing_batch":"上傳工程圖","manage_construction_drawing":"管理工程圖","import_phone_terminal_rows":"匯入電話端子","batch_update_site_devices":"批次修改承攬設備","batch_delete_site_devices":"批次刪除承攬設備","batch_update_phone_extensions":"批次修改電話分機","batch_delete_phone_extensions":"批次刪除電話分機","upsert_phone_extension":"儲存電話分機","create_pickup_batch":"建立取貨單","update_pickup_document":"修改取貨單","delete_pickup_document":"刪除取貨單","create_contract_site_attachment_batch":"上傳附件","delete_work_log_attachment":"刪除工作日誌附件","set_work_log_hidden":"隱藏／取消隱藏工作日誌","create_stock_receipt_document":"建立進貨單","update_stock_receipt_document":"修改進貨單","delete_stock_receipt_document":"刪除進貨單","confirm_receipt_delivery":"確認進貨送達","create_site_return":"建立餘料入庫單","update_site_return":"修改餘料入庫單","import_site_spreadsheet":"匯入案場設備","save_site_spreadsheet_template":"儲存案場匯入範本","update_erp_project":"修改工作內容","create_erp_project":"新增工作內容","delete_erp_project":"刪除工作內容","close_work_content":"結案工作內容","save_project_material_estimate":"儲存預計用料","upsert_customer_appointment":"儲存客戶預約","create_work_assignment":"建立工作指派","acknowledge_work_assignment":"確認收到工作指派","complete_work_assignment":"完成工作指派","cancel_work_assignment":"取消工作指派","update_work_assignment_group":"整批修改工作指派","save_app_role":"儲存角色權限","delete_app_role":"刪除角色","create_account":"新增使用者","update_account":"修改使用者","create_inventory_item_batch":"新增商品","update_inventory_item":"修改商品","update_product_category":"修改商品分類","create_product_category":"新增商品分類","save_item_alias":"儲存品項名稱對照","create_stock_adjustment":"庫存盤點","create_customer":"新增客戶","update_customer":"修改客戶","create_customer_department":"新增客戶科室","create_customer_category":"新增客戶分類","create_supplier":"新增供應商","update_supplier":"修改供應商","upsert_repair_item":"儲存維修品","request_work_log_access":"申請日誌存取","review_work_log_access":"審核日誌存取","export_data":"匯出資料","login":"登入","logout":"登出"};
Object.assign(OPERATION_LABELS,{"create_item_photo":"新增品項照片","update_item_photo":"修改品項照片","delete_item_photo":"刪除品項照片"});
Object.assign(OPERATION_LABELS,{"create_staff_report":"送出員工回報","read_staff_report":"開啟員工回報","comment_staff_report":"員工回報留言","set_staff_report_status":"變更員工回報狀態","link_staff_report_assignment":"員工回報轉成工作指派"});
const UUID_TEXT=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TECHNICAL_FIELD=/fingerprint|snapshot|numbering_|sequence_no|request_row|request_id$|idempotency|_version$|^references$|^(id|created_at|updated_at|updated_by|row_version|source|http_status|operation|sha256|nas_path|sort_order|merged_into|spreadsheet_fields|created_by_username|event_kind|at)$/;
// Technical: bookkeeping columns, or ID columns whose value could not be resolved to a name.
function auditTechnicalField(key, before, after) {
    if (TECHNICAL_FIELD.test(key)) return true;
    if (/_ids?$/.test(key)) { const values = [before, after].flat().filter(v => v != null && v !== ""); return values.every(v => typeof v === "string" && UUID_TEXT.test(v)); }
    return false;
}
function auditOperationLabel(record) { const code = String(record.operation || record.after_data?.operation || "").toLowerCase(); return OPERATION_LABELS[code] || ""; }
function auditEntityLabel(value) { return ENTITY_LABELS[value] || value || "資料"; }
function auditActionLabel(value) {
    const code = String(value || "").toUpperCase();
    const direct = { LOGIN: "登入", LOGOUT: "登出", USER_UPDATE: "修改使用者", PROJECT_UPDATE: "修改工作內容", MAINTENANCE_CREATE: "新增維修紀錄", BATCH_UPDATE: "批次修改", BATCH_DELETE: "批次刪除", UPDATE_CREDENTIAL: "修改登入資料", REVEAL_CREDENTIAL: "查看登入資料", VOID: "作廢" };
    if (direct[code])
        return direct[code];
    if (/IMPORT/.test(code))
        return "匯入";
    if (/EXPORT/.test(code))
        return "匯出";
    if (/DELETE|REMOVE/.test(code))
        return "刪除";
    if (/UPDATE|EDIT|SET/.test(code))
        return "修改";
    if (/CREATE|INSERT|ADD/.test(code))
        return "新增";
    return "其他操作";
}
function redactAudit(value, depth = 0) {
    if (depth > 12)
        return "[已省略]";
    if (Array.isArray(value))
        return value.map(item => redactAudit(item, depth + 1));
    if (value && typeof value === "object")
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /password|passwd|pwd|token|authorization|cookie|secret|credential|cipher|encryption|private.?key|service.?role|api.?key|密碼|金鑰/i.test(key) ? "[已遮蔽]" : redactAudit(item, depth + 1)]));
    if (typeof value === "string")
        return value.replace(/Bearer\s+\S+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|(?:password|token|secret|密碼)\s*[:=]\s*[^\s,;]+/gi, "[已遮蔽]");
    return value;
}
function auditChanges(record) {
    const before = redactAudit(record.display_before ?? record.before_data), after = redactAudit(record.display_after ?? record.after_data);
    const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
    const comparable = value => value == null || value === "" ? null : value;
    const printable = (value, key) => comparable(value) == null ? "未填" : value === true ? "是" : value === false ? "否" : Array.isArray(value) ? value.map(item => printable(item, key)).join("、") : typeof value === "object" ? Object.entries(value).filter(([, v]) => comparable(v) != null).map(([k, v]) => FIELD_LABELS[k] ? `${FIELD_LABELS[k]}：${printable(v, k)}` : printable(v, k)).join("、") : (VALUE_LABELS[key]?.[String(value).toLowerCase()] || String(value));
    // Compare the stored values (a masked secret still counts as changed); display only the masked values.
    const rawBefore = record.display_before ?? record.before_data, rawAfter = record.display_after ?? record.after_data;
    return keys.filter(key => !['id', 'updated_at', 'updated_by', 'row_version', 'source', 'references'].includes(key) && JSON.stringify(comparable(rawBefore?.[key])) !== JSON.stringify(comparable(rawAfter?.[key]))).map(key => ({ key, field: FIELD_LABELS[key] || key, before: printable(before?.[key], key), after: printable(after?.[key], key), technical: auditTechnicalField(key, before?.[key], after?.[key]) }));
}
const DELETED = record => String(record.action || "").toLowerCase() === "update" && !(record.before_data?.deleted_at) && !!record.after_data?.deleted_at;
// One readable phrase for the row: 「修改進貨紀錄」、「送出「儲存工作日誌」」、「登入系統」。
function auditHeadline(record) {
    const code = String(record.action || "").toUpperCase(), entity = auditEntityLabel(record.entity_type);
    if (code === "LOGIN") return "登入系統";
    if (code === "LOGOUT") return "登出系統";
    if (record.event_kind === "request") { const op = auditOperationLabel(record); return op ? `送出「${op}」` : `送出${entity}表單`; }
    if (DELETED(record)) return `刪除${entity}`;
    const verb = auditActionLabel(record.action);
    return ["新增", "修改", "刪除", "匯入", "匯出", "批次修改", "批次刪除", "作廢"].includes(verb) ? verb + entity : verb === "其他操作" ? `處理${entity}` : verb;
}
// Preferred facts for new records (later entries rank first).
const FACT_ORDER = ["notes", "status", "unit", "role", "work_type", "project_type", "log_date", "receipt_date", "pickup_date", "appointment_date", "before_quantity", "after_quantity", "quantity", "pickup_quantity", "customer_id", "service_type_id", "project_id", "inventory_item_id", "user_id"];
const IDENTITY_FIELDS = ["document_no", "receipt_document_no", "pickup_document_no", "log_no", "item_name", "name", "title", "display_name", "username", "original_name", "extension_number", "device_name", "project_code", "inventory_code"];
const NAME_FIELDS = ["item_name", "name", "title", "display_name", "original_name", "device_name"];
// Names read as 「X」; codes keep their label (單號「R1」、日誌編號「L2」).
function auditIdentity(row) {
    for (const key of IDENTITY_FIELDS) { const value = row?.[key]; if (typeof value === "string" && value.trim() && !UUID_TEXT.test(value)) return { key, text: `${NAME_FIELDS.includes(key) ? "" : FIELD_LABELS[key] || key}「${clip(value.trim(), 30)}」` }; }
    return null;
}
function clip(text, size) { const value = String(text).replace(/\s+/g, " "); return value.length > size ? value.slice(0, size) + "…" : value; }
// Chinese sentence describing what changed; full field-by-field detail stays in 查看詳細.
function auditChangeSummary(record) {
    const code = String(record.action || "").toUpperCase(), before = redactAudit(record.display_before ?? record.before_data), after = redactAudit(record.display_after ?? record.after_data);
    if (code === "LOGIN") return "登入 ERP 系統";
    if (code === "LOGOUT") return "登出 ERP 系統";
    if (record.event_kind === "request") return record.outcome === "failed" ? `送出失敗${after?.http_status ? `（回應 ${after.http_status}）` : ""}，請查看同次操作確認是否有部分異動` : "送出完成，實際異動請查看同次操作";
    if (!before && !after) return "此筆紀錄未保留欄位內容";
    const found = auditIdentity(after || before), label = record.record_label ? `「${clip(record.record_label, 30)}」` : "";
    const identity = found && !(label && found.text.includes(label)) ? found.text : "", target = found?.text || label;
    if (DELETED(record) || /DELETE|REMOVE/.test(code) && !/BATCH|BULK/.test(code)) { const reason = after?.delete_reason || after?.void_reason; return `刪除${target || "此筆資料"}${reason ? `，原因：${clip(reason, 40)}` : ""}`; }
    const changes = auditChanges(record), meaningful = changes.filter(change => !change.technical);
    if (/BATCH|BULK/.test(code)) { const fields = Object.keys(after?.patch && typeof after.patch === "object" ? after.patch : {}).map(key => FIELD_LABELS[key] || key); return `${/DELETE|REMOVE/.test(code) ? "批次刪除" : "批次修改"}${after?.count != null ? ` ${after.count} 筆` : ""}${fields.length ? "：" + fields.slice(0, 4).join("、") : ""}`; }
    if (/CREATE|INSERT|ADD|IMPORT/.test(code) || !before) {
        // Key facts of the new record: resolved names and short values, never internal IDs or timestamps.
        const facts = meaningful.filter(change => !IDENTITY_FIELDS.includes(change.key) && !/_at$|^created_|_by$/.test(change.key) && change.after !== "未填" && change.after !== "否" && !(change.after === "0" && /amount|discount|cost|price/.test(change.key)) && !/^custom_[0-9a-f]+$/i.test(change.after) && change.after.length <= 24 && !UUID_TEXT.test(change.after)).sort((a, b) => FACT_ORDER.indexOf(b.key) - FACT_ORDER.indexOf(a.key)).slice(0, 3).map(change => `${change.field} ${change.after}`);
        return `建立${target || "一筆資料"}${facts.length ? "，" + facts.join("，") : ""}`;
    }
    if (!meaningful.length) return changes.length ? "只更新內部關聯或系統欄位，資料內容未變" : "重新儲存，內容未變更";
    // No name prefix when the name itself is what changed (it appears in the change).
    const prefix = identity && !meaningful.some(change => change.key === found.key) ? identity + "：" : "";
    const short = value => value.length <= 20 && !/\n/.test(value);
    if (meaningful.length <= 2 && meaningful.every(change => short(change.before) && short(change.after)))
        return prefix + meaningful.map(change => change.before === "未填" ? `填入${change.field}「${change.after}」` : change.after === "未填" ? `清除${change.field}（原為「${change.before}」）` : `${change.field}由「${change.before}」改為「${change.after}」`).join("；");
    const labels = [...new Set(meaningful.map(change => change.field))];
    return `${prefix}修改了 ${labels.slice(0, 4).join("、")}${labels.length > 4 ? ` 等 ${labels.length} 個欄位` : ""}`;
}
function auditSummary(record) { return `${record.actor || "未記錄操作者"} ${auditHeadline(record)}${record.record_label ? " · " + record.record_label : ""}`; }
exports.auditHeadline = auditHeadline;
exports.auditChangeSummary = auditChangeSummary;
exports.auditOperationLabel = auditOperationLabel;
exports.auditEvidence = record => record.actor_user_id?"帳號已記錄":record.actor?"僅原始操作者文字":"操作者未記錄";
exports.auditOutcome = record => ({completed:"送出完成",failed:"送出失敗",recorded:record.event_kind==="legacy"||!record.event_kind?"歷史紀錄":"資料異動"}[record.outcome||"recorded"]||"已記錄");
function auditModuleLabel(record) { const key = Object.keys(exports.AUDIT_MODULES).find(key => exports.AUDIT_MODULES[key].includes(record.entity_type)); return key ? exports.MODULE_LABELS[key] : "其他模組"; }

globalThis.GUCAudit=exports;})();
