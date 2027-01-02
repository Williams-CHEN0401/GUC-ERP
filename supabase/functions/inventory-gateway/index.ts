import { AsyncLocalStorage } from "node:async_hooks";

type Row = Record<string, unknown>;
type Role = string;
type AppUser = { id: string; auth_user_id: string; username: string; display_name: string; role: Role; is_active: boolean; row_version: number; role_name?:string; project_scoped?:boolean; permissions?:Permission[]; website_access?:Record<string,{visible:boolean;login:boolean}> };
const url = Deno.env.get("SUPABASE_URL") ?? "";
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(receiptPriceResponse(privateResponse(body))), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const uuid = (value: unknown) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text(value)) ? text(value) : null;
const date = (value: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(text(value)) ? text(value) : null;
const optionalDate = (value: unknown) => text(value) ? date(value) : "";
const limited = (value: unknown, max: number) => { const result = text(value); return result && result.length <= max ? result : null; };
const nullable = (value: unknown, max: number) => { const result = text(value); return result.length <= max ? result : null; };
const positive = (value: unknown) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : null; };
const nonNegative = (value: unknown) => { const n = Number(value); return Number.isFinite(n) && n >= 0 ? n : null; };
const username = (value: unknown) => { const result = text(value).toLowerCase(); return /^[a-z0-9][a-z0-9_-]{2,31}$/.test(result) ? result : null; };
const password = (value: unknown) => { const result = typeof value === "string" ? value : ""; return result.length >= 12 && result.length <= 128 ? result : null; };
const ipAddress = (value: unknown) => {
  const result = nullable(value, 64);
  if (result === null) return null;
  if (!result) return "";
  const ipv4 = result.split(".");
  if (ipv4.length === 4 && ipv4.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return result;
  if (result.includes(":") && /^[0-9a-f:]+$/i.test(result)) return result;
  return null;
};
const httpUrl = (value: unknown, max = 1000) => {
  const result = nullable(value, max);
  if (result === null) return null;
  if (!result) return "";
  try {
    const parsed = new URL(result);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.toString() : null;
  } catch { return null; }
};
const DEVICE_TYPES = ["monitoring_host", "camera", "hub"] as const;
type MonitoringDeviceType = typeof DEVICE_TYPES[number];
const monitoringDeviceType = (value: unknown): MonitoringDeviceType | null => DEVICE_TYPES.includes(text(value) as MonitoringDeviceType) ? text(value) as MonitoringDeviceType : null;
const MAINTENANCE_EVENT_TYPES = ["SOFTWARE_CONFIG","LINE_REPAIR","LINE_REPLACEMENT","REPAIR","REPLACEMENT","EQUIPMENT_TEST"] as const;
// Existing records may retain a deprecated type; the RPC verifies it is unchanged.
const LEGACY_MAINTENANCE_EVENT_TYPES = ["INSTALLATION","MAINTENANCE","PROGRAM_CONFIG","INSPECTION","OTHER"] as const;
const bytesToBase64 = (value: Uint8Array) => {
  let binary = "";
  for (let index = 0; index < value.length; index += 1) binary += String.fromCharCode(value[index]);
  return btoa(binary);
};
const base64ToBytes = (value: string) => {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
};
const maskedDeviceUsername = (value: string) => {
  const chars = Array.from(value);
  if (chars.length <= 2) return `${chars[0] || "*"}***`;
  const prefix = chars.slice(0, Math.min(2, chars.length - 1)).join("");
  const suffix = chars.slice(Math.max(2, chars.length - 2)).join("");
  return `${prefix}***${suffix}`;
};
let monitoringDeviceKeyPromise: Promise<string> | null = null;
async function monitoringDeviceCredentialKey() {
  const configuredKey = Deno.env.get("GUC_DEVICE_CREDENTIAL_KEY_V1") ?? "";
  if (configuredKey) return configuredKey;
  if (!monitoringDeviceKeyPromise) {
    monitoringDeviceKeyPromise = rpc("get_monitoring_device_key_v1", {}).then(result => {
      const candidate = typeof result === "string"
        ? result
        : Array.isArray(result)
          ? result[0]?.get_monitoring_device_key_v1
          : (result as Row)?.get_monitoring_device_key_v1;
      if (typeof candidate !== "string" || !candidate) throw new Error("設備憑證加密金鑰尚未正確設定。");
      return candidate;
    }).catch(error => {
      monitoringDeviceKeyPromise = null;
      throw error;
    });
  }
  return monitoringDeviceKeyPromise;
}
async function encryptDeviceCredentialValue(value: string) {
  const encodedKey = await monitoringDeviceCredentialKey();
  let keyBytes: Uint8Array;
  try { keyBytes = base64ToBytes(encodedKey); }
  catch { throw new Error("設備憑證加密金鑰尚未正確設定。"); }
  if (keyBytes.length !== 32) throw new Error("設備憑證加密金鑰尚未正確設定。");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(value);
  try {
    const cryptoKey = await crypto.subtle.importKey("raw", keyBytes as unknown as BufferSource, { name: "AES-GCM" }, false, ["encrypt"]);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as unknown as BufferSource, tagLength: 128 }, cryptoKey, plaintext as unknown as BufferSource));
    const tagOffset = sealed.length - 16;
    return {
      ciphertext: bytesToBase64(sealed.slice(0, tagOffset)),
      iv: bytesToBase64(iv),
      authentication_tag: bytesToBase64(sealed.slice(tagOffset)),
    };
  } finally {
    keyBytes.fill(0);
    plaintext.fill(0);
  }
}
// Sensitive reads reauthenticate the already identified ERP user with Supabase.
// No independent account, persisted password, client unlock flag or bearer capability.
async function verifyDeviceCredentialAccess(user: AppUser, payload: Row) {
  requirePermission(user,"site");
  requirePermission(user,"phone");
  requireOperation(user,"reveal_phone_system_credential",payload,["admin"]);
  const pass = typeof payload.password_confirmation === "string" ? payload.password_confirmation : "";
  if (!pass || pass.length > 128) throw new Error("DEVICE_VERIFICATION_REQUIRED");
  const response = await timedFetch(`${url}/auth/v1/token?grant_type=password`, {
    method:"POST", headers:{apikey:key,"Content-Type":"application/json"},
    body:JSON.stringify({email:internalEmail(user.username),password:pass}),
  }, "設備管理身分驗證");
  const session = await response.json().catch(()=>({})) as {access_token?:string;user?:{id?:string}};
  if (!response.ok || !session.access_token) throw new Error("DEVICE_VERIFICATION_REQUIRED");
  // Close only the temporary verification session; preserve the user's website login.
  const revoke = await timedFetch(`${url}/auth/v1/logout?scope=local`, {
    method:"POST",headers:{apikey:key,Authorization:`Bearer ${session.access_token}`},
  }, "結束設備驗證工作階段");
  if (!revoke.ok || session.user?.id !== user.auth_user_id) throw new Error("DEVICE_VERIFICATION_REQUIRED");
}
async function deviceCredentialEnvelope(loginUsername: unknown, loginPassword: unknown): Promise<Row | null> {
  const usernameValue = typeof loginUsername === "string" ? loginUsername.trim() : "";
  const passwordValue = typeof loginPassword === "string" ? loginPassword : "";
  if (!usernameValue && !passwordValue) return null;
  if (!usernameValue || !passwordValue || usernameValue.length > 256 || passwordValue.length > 512) {
    throw new Error("設備登入帳號與新密碼必須同時提供，且不得超過長度限制。");
  }
  const [usernameSealed, passwordSealed] = await Promise.all([
    encryptDeviceCredentialValue(usernameValue),
    encryptDeviceCredentialValue(passwordValue),
  ]);
  return {
    username_ciphertext: usernameSealed.ciphertext,
    username_iv: usernameSealed.iv,
    username_authentication_tag: usernameSealed.authentication_tag,
    password_ciphertext: passwordSealed.ciphertext,
    password_iv: passwordSealed.iv,
    password_authentication_tag: passwordSealed.authentication_tag,
    masked_username: maskedDeviceUsername(usernameValue),
    key_version: "v1",
  };
}
// Excel permits either credential value to be blank. Manual/phone validation is unchanged.
async function spreadsheetCredentialEnvelope(row: Row, user: AppUser): Promise<Row | null> {
  const {spreadsheetText}=await import('./site-spreadsheet.ts');
  const username=spreadsheetText(row.login_username,256),password=spreadsheetText(row.login_password,512,true);
  if(!username&&!password)return null;
  requirePermission(user,"credentials","UPDATE");
  const [name,secret]=await Promise.all([encryptDeviceCredentialValue(username),encryptDeviceCredentialValue(password)]);
  return {username_ciphertext:name.ciphertext,username_iv:name.iv,username_authentication_tag:name.authentication_tag,
    password_ciphertext:secret.ciphertext,password_iv:secret.iv,password_authentication_tag:secret.authentication_tag,
    masked_username:maskedDeviceUsername(username),key_version:"v1"};
}
const role = (value: unknown): Role | null => /^[a-z][a-z0-9_]{0,39}$/.test(text(value)) ? text(value) as Role : null;
// Category membership is enforced by the shared database foreign key, not a UI-specific list.
const customerCategory = (value: unknown) => /^[a-z][a-z0-9_]{1,63}$/.test(text(value)) ? text(value) : null;
const repairStatus = (value: unknown) => ["received", "sent_to_supplier", "supplier_returned", "returned_to_customer", "cancelled"].includes(text(value)) ? text(value) : null;
const safePathPart = (value: unknown) => text(value).normalize("NFKC").replace(/[\\/:*?"<>|\x00-\x1F]/g,"_").replace(/\s+/g," ").trim().slice(0,100) || "未命名";
const optionalEmail = (value: unknown) => {
  const result = nullable(value, 160);
  if (result === null) return null;
  return !result || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result) ? result : null;
};
const internalEmail = (name: string) => `${name}@inventory.local`;
const UPSTREAM_TIMEOUT_MS = 12_000;
async function timedFetch(resource: string, init: RequestInit = {}, label = "資料服務") {
  const controller = new AbortController();
  const started = performance.now();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(resource, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw new Error(`${label}回應逾時，請稍後重試。`);
    throw error;
  } finally {
    clearTimeout(timer);
    const metrics=requestMetrics.getStore();if(metrics){metrics.requests++;metrics.transportMs+=performance.now()-started;}
  }
}
async function db(path: string, init: RequestInit = {}) { ({path,init}=privateReadRequest(path,init)); const headers = new Headers(init.headers); headers.set("apikey", key); headers.set("Authorization", `Bearer ${key}`); headers.set("Content-Type", "application/json"); const context=auditContext.getStore(); if(context)headers.set("x-guc-audit-context",JSON.stringify(context).replace(/[\u007f-\uffff]/g,char=>"\\u"+char.charCodeAt(0).toString(16).padStart(4,"0"))); return timedFetch(`${url}/rest/v1/${path}`, { ...init, headers }, "資料庫"); }
async function authApi(path: string, init: RequestInit = {}) { const headers = new Headers(init.headers); headers.set("apikey", key); headers.set("Authorization", `Bearer ${key}`); headers.set("Content-Type", "application/json"); return timedFetch(`${url}${path}`, { ...init, headers }, "身分驗證服務"); }
async function get(path: string) { const response = await db(path); if (!response.ok) throw new Error("讀取資料失敗。"); return response.json(); }
async function getAll(path: string, pageSize = 1000) {
  const result: Row[] = [];
  let offset = 0;
  while (true) {
    const separator = path.includes("?") ? "&" : "?";
    const page = await get(`${path}${separator}limit=${pageSize}&offset=${offset}`) as Row[];
    if (!page.length) return result;
    result.push(...page);
    offset += page.length;
  }
}
async function getPage(path: string) {
  const response = await db(path, { headers: { Prefer: "count=exact" } });
  if (!response.ok) throw new Error("讀取資料失敗。");
  const records = await response.json() as Row[];
  const range = response.headers.get("content-range") || "";
  const totalText = range.includes("/") ? range.slice(range.lastIndexOf("/") + 1) : "";
  const total = /^\d+$/.test(totalText) ? Number(totalText) : records.length;
  return { records, total };
}
async function insert(table: string, row: Row) { const response = await db(table, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) }); if (!response.ok) { const failure = await response.json().catch(() => ({})) as { code?: string; message?: string }; if (failure.code === "23505") throw new Error("資料已存在，請確認後重試。"); if (failure.code === "42501") throw new Error("帳號資料服務尚未取得必要權限。"); if (failure.code === "PGRST204") throw new Error("帳號資料服務正在更新，請稍後重試。"); if (failure.code === "23503") throw new Error("登入帳號建立未完成，請稍後重試。"); throw new Error(`儲存失敗（代碼：${failure.code || "unknown"}）。`); } return response.json(); }
async function rpc(name: string, args: Row) {
  const response = await db(`rpc/${name}`, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(args) });
  const raw = await response.text();
  let body: unknown = null;
  if (raw) {
    try { body = JSON.parse(raw); }
    catch {
      if (response.ok) throw new Error("資料服務回應格式不正確，請稍後重試。");
    }
  }
  if (!response.ok) {
    const failure = body && typeof body === "object" && !Array.isArray(body) ? body as { code?: string; message?: string } : {};
    if (failure.code === "23503" && name === "delete_phone_system_v1") throw new Error("此總機仍有關聯的分機或端子資料，請先解除關聯後再刪除。");
    if (failure.code === "23503" && name === "delete_phone_extension_v1") throw new Error("此電話仍有關聯的端子資料，請先解除關聯後再刪除。");
    if (failure.code === "23503") throw new Error("此資料仍被其他紀錄使用，請先解除關聯後再重試。");
    if (failure.code === "23505") throw new Error("資料已存在，請確認後重試。");
    if (failure.code === "P0001" && failure.message && /[\u3400-\u9fff]/.test(failure.message)) throw new Error(failure.message.slice(0, 300));
    throw new Error("資料處理失敗，請確認輸入內容後重試。");
  }
  return body;
}
async function updateVersioned(table: "customers" | "suppliers" | "projects" | "sites", id: string, rowVersion: number, values: Row, conflictMessage: string) {
  const response = await db(`${table}?id=eq.${id}&row_version=eq.${rowVersion}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(values) });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({})) as { code?: string };
    if (failure.code === "23505") throw new Error("編號或名稱已被使用，請確認後重試。");
    throw new Error("資料更新失敗，請確認輸入內容後重試。");
  }
  const rows = await response.json() as Row[];
  if (rows.length !== 1) throw new Error(conflictMessage);
  return rows[0];
}
async function deleteVersioned(table: string, id: string, rowVersion: number) {
  const response = await db(`${table}?id=eq.${id}&row_version=eq.${rowVersion}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
  const rows = response.ok ? await response.json() as Row[] : [];
  if (rows.length !== 1) throw new Error("資料已被其他使用者更新，請重新載入後再刪除。");
}
async function ensureProjectSite(projectId: string, actor: string) {
  await rpc("ensure_project_site_v1", { p_project_id: projectId, p_actor: actor });
  const rows = await get(`sites?project_id=eq.${projectId}&select=id,project_id,customer_id&limit=2`) as { id: string; project_id: string; customer_id: string }[];
  if (rows.length !== 1) throw new Error("案場與專案的關聯不完整，請重新整理後再試。");
  return rows[0];
}
async function ensureContractSite(customerId: string, serviceTypeId: string, actor: string) {
  await rpc("ensure_customer_contract_site_v1", { p_customer_id: customerId, p_service_type_id: serviceTypeId, p_actor: actor });
  const rows = await get(`sites?customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceTypeId}&select=id,customer_id,contract_service_type_id&limit=2`) as { id: string; customer_id: string; contract_service_type_id: string }[];
  if (rows.length !== 1) throw new Error("案場與承攬內容的關聯不完整，請重新整理後再試。");
  return rows[0];
}
async function ensurePhoneContract(customerId: string, serviceTypeId: string) {
  const [links, services] = await Promise.all([
    get(`customer_contract_services?is_active=eq.true&customer_id=eq.${customerId}&service_type_id=eq.${serviceTypeId}&select=customer_id`) as Promise<{customer_id:string}[]>,
    get(`contract_service_types?id=eq.${serviceTypeId}&code=eq.phone_system&is_active=eq.true&select=id`) as Promise<{id:string}[]>,
  ]);
  if (links.length !== 1 || services.length !== 1) throw new Error("此客戶未承攬啟用中的電話系統服務。");
}
async function updatePhoneSystem(id: string, rowVersion: number, customerId: string, serviceTypeId: string, values: Row) {
  const response = await db(`phone_systems?id=eq.${id}&customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceTypeId}&row_version=eq.${rowVersion}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(values),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({})) as { code?: string };
    if (failure.code === "23505") throw new Error("同一客戶的總機名稱已存在，請使用其他名稱。");
    throw new Error("總機資料更新失敗，請確認輸入內容後重試。");
  }
  const rows = await response.json() as Row[];
  if (rows.length !== 1) throw new Error("總機資料已被其他使用者更新，請重新載入後再修改。");
  return rows[0];
}
async function updateSiteDetail(table: string, id: string, rowVersion: number, siteId: string, values: Row) {
  const response = await db(`${table}?id=eq.${id}&site_id=eq.${siteId}&row_version=eq.${rowVersion}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(values) });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({})) as { code?: string };
    // 設備編號與 IP 重複由資料庫觸發器回覆明確原因（例如「此 IP 位址已被其他有效設備使用。」），直接顯示。
    if (failure.code === "23505") throw new Error(/^此(設備編號|IP)/.test(String((failure as {message?:string}).message||"")) ? String((failure as {message?:string}).message) : "案場編號或名稱已被使用，請確認後重試。");
    throw new Error("案場資料更新失敗，請確認輸入內容後重試。");
  }
  const rows = await response.json() as Row[];
  if (rows.length !== 1) throw new Error("案場資料已被其他使用者更新，請重新載入後再修改。");
  return rows[0];
}
async function deleteSiteDetail(table: string, id: string, rowVersion: number, siteId: string) {
  const response = await db(`${table}?id=eq.${id}&site_id=eq.${siteId}&row_version=eq.${rowVersion}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
  const rows = response.ok ? await response.json() as Row[] : [];
  if (rows.length !== 1) throw new Error("案場資料已被其他使用者更新，請重新載入後再刪除。");
}
// 工作指派日期（YYYY-MM-DD）與時間（HH:MM，選填，須搭配日期）；只回傳有送出的欄位，未送出時資料庫維持原值。
function assignmentSchedule(payload:Row):Row {
 const out:Row={};
 if(Object.prototype.hasOwnProperty.call(payload,"assigned_date")){
  const raw=text(payload.assigned_date),value=raw?date(raw):null;
  if(raw&&(!value||new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value))throw new Error("請填寫有效的指派日期。");
  out.assigned_date=value;
 }
 if(Object.prototype.hasOwnProperty.call(payload,"assigned_time")){
  const raw=text(payload.assigned_time);
  if(raw&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw))throw new Error("指派時間格式不正確（例如 09:30）。");
  if(raw&&!out.assigned_date)throw new Error("指定時間時請一併選擇指派日期。");
  out.assigned_time=raw||null;
 }
 return out;
}
function departmentIdInput(value:unknown):string|null {
 if(value==null||value==="")return null;
 const id=uuid(value);if(!id)throw new Error("科室編號不正確。");return id;
}
function receiptDepartmentsInput(value:unknown,customerIds:ReturnType<typeof receiptCustomerIds>){
 if(!Array.isArray(value)||value.length!==customerIds.length)throw new Error("訂貨客戶與科室必須逐一對應。");
 const rows=value.map(row=>{if(!row||typeof row!=="object"||Array.isArray(row)||!Object.hasOwn(row,"department_id"))throw new Error("訂貨客戶與科室對應格式不正確。");const customer_id=uuid(row.customer_id);if(!customer_id||!customerIds.includes(customer_id))throw new Error("科室所屬客戶不在訂貨客戶中。");return {customer_id,department_id:departmentIdInput(row.department_id)};});
 if(new Set(rows.map(row=>row.customer_id)).size!==rows.length)throw new Error("訂貨客戶不可重複。");return rows;
}
async function customerDepartmentRows(customers:unknown):Promise<Row[]> {
 const ids=[...new Set((Array.isArray(customers)?customers:[]).map(row=>uuid(row.id)).filter((id):id is string=>!!id))];
 const result:Row[]=[];
 for(let offset=0;offset<ids.length;offset+=100)result.push(...await getAll(datasets.customer_departments.path+`&customer_id=in.(${ids.slice(offset,offset+100).join(",")})`) as Row[]);
 return result;
}
function receiptCustomerIds(value:unknown){if(!Array.isArray(value)||value.length>2000)throw new Error("訂貨客戶格式不正確。");const ids=value.map(uuid);if(ids.some(id=>!id)||new Set(ids).size!==ids.length)throw new Error("訂貨客戶不可重複或空白。");return ids;}
const PERMISSION_MODULES = ["construction_plans","construction_items","construction_logs","construction_logs_all","website_erp","website_accounting","website_site","quotation_dashboard","quotations","quotation_billing","quotation_warranty","accounting_tax","accounting_payables","accounting_payroll","performance","data_export","quotation_invoices","system_backups","purchase_prices","accounting_reports","accounting_prices","appointments","dashboard","worklogs","staff_reports","purchases","pickups","inventory","customers","projects","suppliers","repairs","reports","backup","settings","site","phone","monitoring","equipment","history","credentials","monitoring_import","users","audit"];
type Permission = { module:string; can_view:boolean; can_create:boolean; can_update:boolean; can_delete:boolean };
type PermissionAction = "VIEW"|"CREATE"|"UPDATE"|"DELETE";
async function hydratePermissions(user:AppUser):Promise<AppUser> {
 const roles=await get(`app_roles?code=eq.${encodeURIComponent(user.role)}&select=name,project_scoped,role_permissions(module,can_view,can_create,can_update,can_delete)`) as Row[];
 if(roles.length!==1)throw new Error("您的帳號沒有執行此操作的權限。");
 return {...user,website_access:await rpc('website_access_summary_v1',{p_user_id:user.id}) as AppUser['website_access'],role_name:text(roles[0].name),project_scoped:roles[0].project_scoped===true,permissions:Array.isArray(roles[0].role_permissions)?roles[0].role_permissions as Permission[]:[]};
}
function hasPermission(user:AppUser,module:string,action:PermissionAction="VIEW"):boolean {
 if(user.role==="admin")return true;
 if(!user.permissions&&["accounting_tax","accounting_payables","accounting_payroll","performance","purchase_prices","accounting_reports","accounting_prices","data_export","quotation_invoices","system_backups"].includes(module))return false;
 if(!user.permissions)return ["operator","viewer"].includes(user.role) && (action==="VIEW"||user.role==="operator"&&!["settings","backup","customers","suppliers","inventory","credentials"].includes(module)&&action!=="DELETE");
 return user.permissions.some(p=>p.module===module&&p[`can_${action.toLowerCase()}` as keyof Permission]===true);
}
function hasConstructionPermission(user:AppUser,module:string,action:PermissionAction='VIEW'):boolean {
 if(user.role==='admin'||user.permissions?.some(p=>p.module===module))return hasPermission(user,module,action);
 if(module==='construction_plans')return action==='VIEW'?hasPermission(user,'projects')||hasPermission(user,'worklogs'):hasPermission(user,'projects')&&hasPermission(user,'projects','UPDATE');
 return module==='construction_logs'&&hasPermission(user,'worklogs',action);
}
function requirePermission(user:AppUser,module:string,action:PermissionAction="VIEW") {
 if(!hasPermission(user,module,action))throw new Error("您的帳號沒有執行此操作的權限。");
}
const OPERATION_MODULES:Record<string,string[]>={
 users:["create_account","update_account","delete_account"],
 settings:["delete_app_role","save_app_role","save_user_project_access"],
 customers:["create_contract_service_type","update_contract_service_type","delete_contract_service_type","create_customer_department","update_customer_department","deactivate_customer_department","create_customer_category","update_customer_category","delete_customer_category","create_customer","update_customer","delete_customer","create_customer_contact","manage_customer_service"],
 suppliers:["create_supplier","update_supplier","delete_supplier"],
 appointments:["upsert_customer_appointment"],
 projects:["save_project_material_estimate","create_project","create_erp_project","update_erp_project","delete_erp_project","create_work_assignment","update_work_assignment","update_work_assignment_group","cancel_work_assignment","complete_work_assignment","acknowledge_work_assignment","close_work_content"],
 inventory:["save_item_alias","import_item_aliases","bulk_update_inventory_items","create_product_category","update_product_category","delete_product_category","create_inventory_item","create_inventory_item_batch","update_inventory_item","delete_inventory_item","create_stock_adjustment","create_storage_layout","create_storage_location","update_storage_location","delete_storage_location","update_storage_location_categories","create_storage_assignment","update_storage_assignment","delete_storage_assignment","create_storage_remnant_placement","update_storage_remnant_placement","delete_storage_remnant_placement","save_storage_floor_plan","save_storage_shelf_type","delete_storage_shelf_type","create_item_photo","update_item_photo","delete_item_photo"],
 pickups:["create_pickup","create_pickup_batch","update_pickup","delete_pickups","update_pickup_document","delete_pickup_document","create_company_tool","update_company_tool","delete_company_tool","create_company_vehicle","update_company_vehicle","delete_company_vehicle","create_tool_checkout","update_tool_checkout","return_tool_checkout","delete_tool_checkout"],
 purchases:["create_supplier_return","update_supplier_return","delete_supplier_return","create_site_return","update_site_return","delete_site_return","cancel_site_return","delete_stock_receipt_document","create_stock_receipt_document","update_stock_receipt_document","create_stock_receipt_batch","update_stock_receipt","delete_stock_receipts"],
 repairs:["upsert_repair_item","delete_repair_item"],
 phone:["upsert_phone_system","delete_phone_system","upsert_phone_extension","delete_phone_extension","batch_update_phone_extensions","batch_delete_phone_extensions","import_phone_terminal_rows","create_phone_terminal_version"],
 credentials:["reveal_phone_system_credential","set_phone_system_credential"],
 monitoring:["upsert_monitoring_device","batch_update_monitoring_devices","delete_monitoring_device","check_monitoring_ip_conflicts"],
 monitoring_import:["import_monitoring_devices"],
 history:["save_equipment_history","void_maintenance_event"],
 worklogs:["upsert_customer_project_work_log","delete_standalone_work_log","create_site_work_log","set_work_log_hidden"],
 staff_reports:["create_staff_report","read_staff_report","comment_staff_report","set_staff_report_status","link_staff_report_assignment"],
 equipment:["import_access_devices","create_site","update_site","delete_site","upsert_contract_site_entry","delete_contract_site_entry","batch_update_site_devices","batch_delete_site_devices","upsert_project_site_entry","delete_project_site_entry","delete_site_entry","create_site_floor","create_site_route","create_site_device","create_site_note","create_site_asset","create_site_attachment_batch","create_contract_site_attachment_batch","delete_work_log_attachment"],
 backup:["restore_database_backup"]
};
function operationPermission(operation:string,payload:Row):{module:string;action:PermissionAction}|null {
 let module=Object.entries(OPERATION_MODULES).find(([,operations])=>operations.includes(operation))?.[0];
 if(!module)return null;
 if((["upsert_project_site_entry","delete_project_site_entry"].includes(operation)&&payload.module==="logs")||(operation==="delete_site_entry"&&payload.entity==="work_log"))module="worklogs";
 let action:PermissionAction=operation==="check_monitoring_ip_conflicts"||operation==="reveal_phone_system_credential"?"VIEW":/^(delete|batch_delete|void)_/.test(operation)?"DELETE":/^(update|bulk_update|batch_update|set|restore)_/.test(operation)?"UPDATE":/^(upsert|save|manage)_/.test(operation)?payload.id||payload.row_version?"UPDATE":"CREATE":"CREATE";
  if(operation==="deactivate_customer_department"||operation==="cancel_site_return"||operation==="cancel_work_assignment")action="DELETE";
  if(["complete_work_assignment","acknowledge_work_assignment","close_work_content"].includes(operation))action="UPDATE";
 if(operation==="save_equipment_history")action=(payload.event as Row)?.id?"UPDATE":"CREATE";
 if(operation==="manage_customer_service")action=({create:"CREATE",update:"UPDATE",delete:"DELETE"} as Record<string,PermissionAction>)[text(payload.action)]||"UPDATE";
  if(operation==="save_project_material_estimate")action="UPDATE";
  if(operation==="save_item_alias"&&payload.action==="deactivate")action="DELETE";
  if(operation==="return_tool_checkout")action="UPDATE";
  // 員工回報：開啟與留言只需查看權限（回報人另需新增權限、處理人員需修改權限，由 SQL 依回報人判斷）。
  if(operation==="read_staff_report"||operation==="comment_staff_report")action="VIEW";
  if(operation==="link_staff_report_assignment")action="UPDATE";
  // 刪除工作日誌附件：沿用上傳附件的權限（設備新增），由 SQL 限定只能刪除自己上傳的檔案（管理員不限）。
  if(operation==="delete_work_log_attachment")action="CREATE";
 return {module,action};
}
// 員工回報：權限沿用 role_permissions 的 staff_reports 模組；SQL 端再次檢查權限、回報人、版本與內容。
const STAFF_REPORT_OPERATIONS=new Set(OPERATION_MODULES.staff_reports);
function staffReportRequest(operation:string,payload:Row,actor:string):[string,Row] {
 const id=uuid(payload.id);
 if(!id)throw Error("回報識別碼不正確，請重新整理後再試。");
 if(operation==="create_staff_report"){
  const items=Array.isArray(payload.items)?payload.items:[];
  if(items.length>30)throw Error("請列出 1 至 30 項不足的材料。");
  const assignment=text(payload.work_assignment_id);
  if(assignment&&!uuid(assignment))throw Error("請選擇指派給您的工作。");
  return ["create_staff_report_v1",{p_actor:actor,p_payload:{id,category:text(payload.category),priority:text(payload.priority)||"normal",
   content:typeof payload.content==="string"?payload.content:"",work_assignment_id:assignment||null,
   items:items.map(value=>{const row=value&&typeof value==="object"&&!Array.isArray(value)?value as Row:{};
    return {inventory_item_id:text(row.inventory_item_id),quantity:typeof row.quantity==="number"&&Number.isFinite(row.quantity)?row.quantity:null,note:typeof row.note==="string"?row.note:""};})}}];
 }
 if(operation==="read_staff_report")return ["read_staff_report_v1",{p_actor:actor,p_id:id}];
 if(operation==="comment_staff_report")return ["comment_staff_report_v1",{p_actor:actor,p_id:id,p_body:typeof payload.body==="string"?payload.body:""}];
 if(operation==="set_staff_report_status"){
  const version=Number(payload.row_version);
  if(!Number.isInteger(version)||version<1)throw Error("回報版本不正確，請重新整理後再試。");
  return ["set_staff_report_status_v1",{p_actor:actor,p_id:id,p_row_version:version,p_status:text(payload.status),p_note:typeof payload.note==="string"?payload.note:""}];
 }
 const request=uuid(payload.assignment_request_id);
 if(!request)throw Error("工作指派資料不正確。");
 return ["link_staff_report_assignment_v1",{p_actor:actor,p_id:id,p_request_id:request}];
}
// 私人資料：關聯的工作指派屬於目前帳號看不到的私人客戶時，只保留回報本身，不顯示工作與客戶資訊。
function staffReportPrivateIds(){const scope=privateContext.getStore();return scope?.configured&&!scope.direct?new Set((scope.blocked_ids||[]).map(id=>String(id).toLowerCase())):null;}
function staffAssignmentBlocked(row:unknown,blocked:Set<string>){
 if(!row||typeof row!=="object")return false;const value=row as Row;
 return ["id","project_id","customer_id"].some(key=>typeof value[key]==="string"&&blocked.has(String(value[key]).toLowerCase()));
}
function redactStaffReport(report:unknown,blocked:Set<string>|null):unknown {
 if(!blocked||!report||typeof report!=="object"||Array.isArray(report))return report;
 const row=report as Row;
 if(!staffAssignmentBlocked(row.assignment,blocked)&&!(typeof row.work_assignment_id==="string"&&blocked.has(row.work_assignment_id.toLowerCase())))return row;
 return {...row,work_assignment_id:null,assignment:{private:true}};
}
function redactStaffReportResult(result:unknown):unknown {
 const blocked=staffReportPrivateIds();if(!blocked||!result||typeof result!=="object")return result;
 const row=result as Row;
 if(Array.isArray(row.reports))return {...row,reports:row.reports.map(report=>redactStaffReport(report,blocked)),
  my_assignments:Array.isArray(row.my_assignments)?row.my_assignments.filter(item=>!staffAssignmentBlocked(item,blocked)):row.my_assignments};
 if(row.report)return {...row,report:redactStaffReport(row.report,blocked)};
 return redactStaffReport(row,blocked);
}
// 工具領用單（公司工具、公司貨車、領用單）：沿用 pickups（取貨）權限；SQL 端再次檢查權限、版本與領用數量。
const TOOL_OPERATIONS=new Set(["create_company_tool","update_company_tool","delete_company_tool","create_company_vehicle","update_company_vehicle","delete_company_vehicle","create_tool_checkout","update_tool_checkout","return_tool_checkout","delete_tool_checkout"]);
function toolText(payload:Row,key:string,max:number,label:string):string {
 const value=payload[key];
 if(value!==undefined&&value!==null&&typeof value!=="string")throw Error(`${label}格式不正確。`);
 const result=nullable(value,max);if(result===null)throw Error(`${label}最多 ${max} 字。`);
 return result;
}
const toolCount=(value:unknown,label:string)=>{if(typeof value!=="number"||!Number.isInteger(value)||value<1||value>9999)throw Error(`${label}須為 1–9999 的整數。`);return value;};
const toolActive=(value:unknown)=>{if(value!==undefined&&typeof value!=="boolean")throw Error("啟用狀態格式不正確。");return value!==false;};
function toolRequest(operation:string,payload:Row,actor:string):[string,Row] {
 const [action]=operation.split("_");
 if(action==="delete"||action==="return"){
  const id=uuid(payload.id);if(!id)throw Error("資料識別碼不正確，請重新載入。");
  const version=storageVersion(payload.row_version);
  if(action==="return"){const returned=date(payload.returned_on);if(!returned)throw Error("請填寫歸還日期。");return ["return_tool_checkout_v1",{p_actor:actor,p_id:id,p_row_version:version,p_returned_on:returned}];}
  const fn=operation==="delete_company_tool"?"delete_company_tool_v1":operation==="delete_company_vehicle"?"delete_company_vehicle_v1":"delete_tool_checkout_v1";
  return [fn,{p_actor:actor,p_id:id,p_row_version:version}];
 }
 const out:Row={};
 if(action==="update"||operation.endsWith("tool_checkout")){const id=uuid(payload.id);if(!id)throw Error("資料識別碼不正確，請重新載入。");out.id=id;}
 if(action==="update")out.row_version=storageVersion(payload.row_version);
 if(operation.endsWith("company_tool")){
  const code=toolText(payload,"tool_code",20,"工具編號").toUpperCase();
  if(code&&!/^[A-Z0-9-]{1,20}$/.test(code))throw Error("工具編號限 1–20 個英文字母、數字或「-」。");
  const name=toolText(payload,"name",80,"工具名稱");if(!name)throw Error("請填寫工具名稱。");
  Object.assign(out,{tool_code:code,name,category:toolText(payload,"category",40,"分類"),brand:toolText(payload,"brand",60,"廠牌"),model:toolText(payload,"model",80,"型號"),serial_no:toolText(payload,"serial_no",80,"序號"),note:toolText(payload,"note",500,"備註"),quantity:toolCount(payload.quantity,"持有數量"),is_active:toolActive(payload.is_active)});
  return ["save_company_tool_v1",{p_actor:actor,p_payload:out}];
 }
 if(operation.endsWith("company_vehicle")){
  const plate=toolText(payload,"plate_no",12,"車牌").toUpperCase();
  if(!/^[A-Z0-9-]{2,12}$/.test(plate))throw Error("車牌限 2–12 個英文字母、數字或「-」。");
  Object.assign(out,{plate_no:plate,name:toolText(payload,"name",40,"貨車名稱"),note:toolText(payload,"note",200,"備註"),is_active:toolActive(payload.is_active)});
  return ["save_company_vehicle_v1",{p_actor:actor,p_payload:out}];
 }
 const checkoutDate=date(payload.checkout_date);if(!checkoutDate)throw Error("請填寫領用日期。");
 const vehicle=payload.vehicle_id===null||payload.vehicle_id===undefined||payload.vehicle_id===""?null:uuid(payload.vehicle_id);
 if(vehicle===null&&payload.vehicle_id)throw Error("貨車識別碼不正確，請重新選擇。");
 const borrowers=storageIds(payload.borrower_ids,1,20,"領用人");
 if(!Array.isArray(payload.lines)||payload.lines.length<1||payload.lines.length>100)throw Error("每張領用單須有 1–100 項工具。");
 const lines=payload.lines.map((value:unknown)=>{
  const row=(value&&typeof value==="object"&&!Array.isArray(value)?value:{}) as Row,tool=uuid(row.tool_id);
  if(!tool)throw Error("請選擇工具。");
  const returned=row.returned_on===null||row.returned_on===undefined||row.returned_on===""?null:date(row.returned_on);
  if(returned===null&&row.returned_on)throw Error("歸還日期格式不正確。");
  return {tool_id:tool,quantity:toolCount(row.quantity,"領用數量"),returned_on:returned,note:toolText(row,"note",200,"工具備註")};
 });
 if(new Set(lines.map(line=>line.tool_id)).size!==lines.length)throw Error("同一張領用單的工具不可重複，請合併數量。");
 Object.assign(out,{checkout_date:checkoutDate,vehicle_id:vehicle,borrower_ids:borrowers,lines,note:toolText(payload,"note",500,"備註")});
 return ["save_tool_checkout_v1",{p_actor:actor,p_action:action,p_payload:out}];
}
// 品項照片：沿用 inventory 權限。原圖存私有 Storage，縮圖與說明存資料庫；SQL 端再次檢查權限、張數、重複與版本。
const ITEM_PHOTO_OPERATIONS=new Set(["create_item_photo","update_item_photo","delete_item_photo"]);
const ITEM_PHOTO_BUCKET="inventory-item-photos",ITEM_PHOTO_KINDS=["box","label","product","other"],ITEM_PHOTO_MAX_BYTES=1_000_000,ITEM_PHOTO_THUMB_MAX_BYTES=40_000;
async function itemPhotoStorage(path:string,init:RequestInit){
 const headers=new Headers(init.headers);headers.set("apikey",key);headers.set("Authorization",`Bearer ${key}`);
 return timedFetch(`${url}/storage/v1/object/${path}`,{...init,headers},"照片儲存服務");
}
// 從 JPEG 標頭讀取寬高；不是 JPEG 或內容不完整時回傳 null。
function jpegSize(bytes:Uint8Array):{width:number;height:number}|null {
 if(bytes.length<4||bytes[0]!==0xff||bytes[1]!==0xd8||bytes[2]!==0xff)return null;
 let at=2;
 while(at+9<bytes.length){
  if(bytes[at]!==0xff)return null;
  const marker=bytes[at+1];
  if(marker===0xff){at++;continue;}
  if(marker===0xd9||marker===0xda)return null;
  if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){const height=bytes[at+5]<<8|bytes[at+6],width=bytes[at+7]<<8|bytes[at+8];return width&&height?{width,height}:null;}
  const length=bytes[at+2]<<8|bytes[at+3];if(length<2)return null;
  at+=2+length;
 }
 return null;
}
function itemPhotoBytes(value:unknown,limit:number,maxSide:number,label:string){
 if(typeof value!=="string"||!value||value.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw Error(`${label}內容不正確，請重新選擇照片。`);
 if(value.length/4*3>limit+2)throw Error(`${label}檔案過大，請重新選擇照片。`);
 const bytes=base64ToBytes(value),size=jpegSize(bytes);
 if(bytes.length>limit)throw Error(`${label}檔案過大，請重新選擇照片。`);
 if(!size||size.width>maxSide||size.height>maxSide)throw Error(`${label}必須是 JPEG 圖片，且長邊不超過 ${maxSide} 像素。`);
 return {bytes,...size};
}
function itemPhotoDetails(payload:Row,out:Row){
 if(Object.hasOwn(payload,"kind")){const kind=text(payload.kind);if(!ITEM_PHOTO_KINDS.includes(kind))throw Error("請選擇照片內容。");out.kind=kind;}
 storageText(payload,"caption",100,"照片說明",out);
}
// 移除 Storage 檔案；資料已完成變更，因此失敗只記錄，不讓使用者重送。
async function removeItemPhotoFiles(paths:string[]){
 if(!paths.length)return;
 try{
  const response=await itemPhotoStorage(ITEM_PHOTO_BUCKET,{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({prefixes:paths})});
  if(!response.ok)throw Error(String(response.status));
 }catch(error){console.error("ITEM_PHOTO_FILE_NOT_REMOVED",paths.join(","),error instanceof Error?error.message:"");}
}
async function itemPhotoPaths(itemId:string):Promise<string[]>{
 try{return (await getAll(`inventory_item_photos?inventory_item_id=eq.${itemId}&select=storage_path&order=id.asc`)).map(row=>String(row.storage_path));}
 catch{return [];}
}
async function itemPhotoOperation(operation:string,payload:Row,actor:string):Promise<unknown>{
 if(operation==="create_item_photo"){
  const item=uuid(payload.inventory_item_id);if(!item)throw Error("品項識別碼不正確，請重新載入。");
  const out:Row={kind:"box"};itemPhotoDetails(payload,out);
  const photo=itemPhotoBytes(payload.image,ITEM_PHOTO_MAX_BYTES,2000,"照片"),thumb=itemPhotoBytes(payload.thumb,ITEM_PHOTO_THUMB_MAX_BYTES,320,"縮圖");
  const id=crypto.randomUUID(),path=`${item}/${id}.jpg`,digest=new Uint8Array(await crypto.subtle.digest("SHA-256",photo.bytes));
  Object.assign(out,{id,inventory_item_id:item,file_size:photo.bytes.length,width_px:photo.width,height_px:photo.height,sha256:Array.from(digest,byte=>byte.toString(16).padStart(2,"0")).join(""),thumb:bytesToBase64(thumb.bytes)});
  const upload=await itemPhotoStorage(`${ITEM_PHOTO_BUCKET}/${path}`,{method:"POST",headers:{"Content-Type":"image/jpeg","x-upsert":"false"},body:photo.bytes});
  if(!upload.ok){console.error("ITEM_PHOTO_UPLOAD_FAILED",upload.status);throw Error("照片儲存失敗，請稍後重試。");}
  try{return await rpc("add_inventory_item_photo_v1",{p_actor:actor,p_payload:out});}
  catch(error){
   // 逾時不代表沒有寫入：確認資料列不存在才移除檔案；無法確認時保留檔案。
   let saved:Row[]|null=null;try{saved=await get(`inventory_item_photos?id=eq.${id}&select=id,inventory_item_id,is_primary,row_version`) as Row[];}catch{/* 保留檔案 */}
   if(saved?.length)return saved[0];
   if(saved)await removeItemPhotoFiles([path]);
   throw error;
  }
 }
 const id=uuid(payload.id);if(!id)throw Error("照片識別碼不正確，請重新載入。");
 const row_version=storageVersion(payload.row_version);
 if(operation==="update_item_photo"){
  const out:Row={id,row_version};itemPhotoDetails(payload,out);
  if(storageBool(payload.is_primary,"主要照片"))out.is_primary=true;
  return rpc("update_inventory_item_photo_v1",{p_actor:actor,p_payload:out});
 }
 const {storage_path,...result}=await rpc("delete_inventory_item_photo_v1",{p_actor:actor,p_id:id,p_row_version:row_version}) as Row;
 if(storage_path)await removeItemPhotoFiles([String(storage_path)]);
 return result;
}
// 讀取：摘要、縮圖（一次最多 60 張）、單一品項的全部照片、單張原圖（以 base64 回傳，不公開檔案網址）。
async function readItemPhotos(params:URLSearchParams,actor:string):Promise<Row>{
 const read=(filters:Row)=>rpc("inventory_item_photos_read_v1",{p_actor:actor,p_filters:filters}) as Promise<Row>;
 if(params.has("photo_ids"))return read({photo_ids:storageIds(text(params.get("photo_ids")).split(","),1,60,"照片")});
 if(params.has("inventory_item_id")){const item=uuid(params.get("inventory_item_id"));if(!item)throw Error("品項識別碼不正確，請重新載入。");return read({inventory_item_id:item});}
 if(!params.has("photo_id"))return read({});
 const id=uuid(params.get("photo_id"));if(!id)throw Error("照片識別碼不正確，請重新載入。");
 const photo=(await read({photo_id:id})).photo as Row,file=await itemPhotoStorage(`authenticated/${ITEM_PHOTO_BUCKET}/${photo.storage_path}`,{});
 if(!file.ok){console.error("ITEM_PHOTO_READ_FAILED",file.status);throw Error("照片讀取失敗，請稍後重試。");}
 return {photo:{id,mime_type:photo.mime_type,data:bytesToBase64(new Uint8Array(await file.arrayBuffer()))}};
}
// 倉儲配置（倉庫／排／組／層、品項上架位置）：沿用 inventory 權限；SQL 端再次檢查權限、版本與層級規則。
const STORAGE_OPERATIONS=new Set(["create_storage_layout","create_storage_location","update_storage_location","delete_storage_location","update_storage_location_categories","create_storage_assignment","update_storage_assignment","delete_storage_assignment","create_storage_remnant_placement","update_storage_remnant_placement","delete_storage_remnant_placement","save_storage_floor_plan","save_storage_shelf_type","delete_storage_shelf_type"]);
const storageCode=(value:unknown,label:string)=>{const code=text(value).toUpperCase();if(!/^[A-Z0-9]{1,10}$/.test(code))throw Error(`${label}限 1–10 個英文字母或數字。`);return code;};
const storageVersion=(value:unknown)=>{const n=Number(value);if(!Number.isInteger(n)||n<1)throw Error("資料版本不正確，請重新載入。");return n;};
const storageBool=(value:unknown,label:string)=>{if(value!==undefined&&typeof value!=="boolean")throw Error(`${label}格式不正確。`);return value===true;};
function storageIds(value:unknown,min:number,max:number,label:string):string[] {
 if(!Array.isArray(value))throw Error(`請選擇${label}。`);
 const ids=value.map(uuid);
 if(ids.some(id=>!id))throw Error(`${label}識別碼不正確，請重新載入。`);
 const unique=[...new Set(ids as string[])];
 if(unique.length<min||unique.length>max)throw Error(`${label}須選擇 ${min}–${max} 筆。`);
 return unique;
}
function storageText(payload:Row,key:string,max:number,label:string,out:Row){
 if(!Object.hasOwn(payload,key))return;
 if(payload[key]!==null&&typeof payload[key]!=="string")throw Error(`${label}格式不正確。`);
 const value=nullable(payload[key],max);if(value===null)throw Error(`${label}最多 ${max} 字。`);
 out[key]=value;
}
function storageRequest(operation:string,payload:Row,actor:string):[string,Row] {
 if(operation==="create_storage_layout"){
  const rows=Array.isArray(payload.row_codes)?payload.row_codes.map(code=>storageCode(code,"排代碼")):[];
  if(rows.length<1||rows.length>26||new Set(rows).size!==rows.length)throw Error("排代碼須為 1–26 個不重複的英文字母或數字。");
  const bays=Number(payload.bays_per_row),tiers=Number(payload.tiers_per_bay);
  if(!Number.isInteger(bays)||bays<1||bays>20||!Number.isInteger(tiers)||tiers<1||tiers>10)throw Error("每排組數須為 1–20，每組層數須為 1–10。");
  const out:Row={warehouse_code:storageCode(payload.warehouse_code,"倉庫代碼"),row_codes:rows,bays_per_row:bays,tiers_per_bay:tiers};
  storageText(payload,"warehouse_name",80,"倉庫名稱",out);
  return ["generate_storage_layout_v1",{p_actor:actor,p_payload:out}];
 }
 if(operation==="create_storage_location"||operation==="update_storage_location"){
  const out:Row={};
  if(operation==="create_storage_location"){
   const kind=text(payload.kind);
   if(!["warehouse","row","bay","tier"].includes(kind))throw Error("請選擇位置層級。");
   out.kind=kind;
   if(kind!=="warehouse"){const parent=uuid(payload.parent_id);if(!parent)throw Error("找不到上層位置，請重新載入。");out.parent_id=parent;}
   else if(text(payload.parent_id))throw Error("倉庫不可有上層位置。");
   out.code=storageCode(payload.code,"位置代碼");
  }else{
   const id=uuid(payload.id);if(!id)throw Error("位置識別碼不正確，請重新載入。");
   if(Object.hasOwn(payload,"kind")||Object.hasOwn(payload,"parent_id"))throw Error("位置的層級與上層不可變更。");
   out.id=id;out.row_version=storageVersion(payload.row_version);
   if(Object.hasOwn(payload,"code"))out.code=storageCode(payload.code,"位置代碼");
   if(Object.hasOwn(payload,"is_active")){if(typeof payload.is_active!=="boolean")throw Error("啟用狀態格式不正確。");out.is_active=payload.is_active;}
  }
  storageText(payload,"name",80,"名稱",out);storageText(payload,"note",500,"備註",out);
  if(payload.sort_order!==undefined&&payload.sort_order!==null&&payload.sort_order!==""){const n=Number(payload.sort_order);if(!Number.isInteger(n)||n<0||n>100000)throw Error("排序須為 0–100000 的整數。");out.sort_order=n;}
  return ["save_storage_location_v1",{p_actor:actor,p_payload:out}];
 }
 if(operation==="delete_storage_location"||operation==="delete_storage_assignment"){
  const id=uuid(payload.id);if(!id)throw Error("資料識別碼不正確，請重新載入。");
  return [operation==="delete_storage_location"?"delete_storage_location_v1":"delete_storage_assignment_v1",{p_actor:actor,p_id:id,p_row_version:storageVersion(payload.row_version)}];
 }
 if(operation==="update_storage_location_categories"){
  const mode=text(payload.mode)||"replace";
  if(!["replace","add","remove"].includes(mode))throw Error("種類規劃操作不正確。");
  return ["set_storage_location_categories_v1",{p_actor:actor,p_payload:{mode,location_ids:storageIds(payload.location_ids,1,200,"層"),category_ids:storageIds(payload.category_ids,mode==="replace"?0:1,30,"貨品種類")}}];
 }
 // 倉庫平面圖：地板尺寸＋全部圖塊（貨架＝排、走道、區域標示）一次儲存；SQL 端再檢查排、版本與地板範圍。
 if(operation==="save_storage_floor_plan"){
  const warehouse=uuid(payload.warehouse_id);if(!warehouse)throw Error("倉庫識別碼不正確，請重新載入。");
  const int=(value:unknown,min:number,max:number,label:string)=>{const n=Number(value);if(typeof value!=="number"||!Number.isInteger(n)||n<min||n>max)throw Error(`${label}須為 ${min}–${max} 的整數。`);return n;};
  const out:Row={warehouse_id:warehouse,width_cm:int(payload.width_cm,100,50000,"地板寬（公分）"),depth_cm:int(payload.depth_cm,100,50000,"地板深（公分）"),grid_cm:payload.grid_cm===undefined?50:Number(payload.grid_cm)};
  if(![10,25,50,100].includes(out.grid_cm as number))throw Error("格線須為 10、25、50 或 100 公分。");
  if(payload.row_version!==undefined&&payload.row_version!==null)out.row_version=storageVersion(payload.row_version);
  if(!Array.isArray(payload.blocks)||payload.blocks.length>500)throw Error("平面圖最多 500 個圖塊。");
  out.blocks=payload.blocks.map((value:unknown)=>{
   if(!value||typeof value!=="object"||Array.isArray(value))throw Error("圖塊格式不正確。");
   const b=value as Row,kind=text(b.kind);
   if(!["shelf","aisle","zone"].includes(kind))throw Error("圖塊種類不正確。");
   const block:Row={kind,x_cm:int(b.x_cm,0,50000,"圖塊位置"),y_cm:int(b.y_cm,0,50000,"圖塊位置"),width_cm:int(b.width_cm,10,50000,"圖塊長度"),depth_cm:int(b.depth_cm,10,50000,"圖塊寬度"),rotation:int(b.rotation,0,345,"旋轉角度")};
   if((block.rotation as number)%15)throw Error("旋轉角度須為每 15 度一格。");
   if(b.id!==undefined&&b.id!==null&&b.id!==""){const id=uuid(b.id);if(!id)throw Error("圖塊識別碼不正確，請重新載入。");block.id=id;}
   if(kind==="shelf"){
    const location=uuid(b.location_id);if(!location)throw Error("貨架須對應此倉庫的排。");block.location_id=location;
    if(b.shelf_type_id!==undefined&&b.shelf_type_id!==null&&b.shelf_type_id!==""){const type=uuid(b.shelf_type_id);if(!type)throw Error("貨架種類不正確，請重新選擇。");block.shelf_type_id=type;}
   }else if(text(b.location_id)||text(b.shelf_type_id))throw Error("走道與區域標示不能指定排或貨架種類。");
   storageText(b,"label",40,"圖塊標籤",block);
   return block;
  });
  return ["save_storage_floor_plan_v1",{p_actor:actor,p_payload:out}];
 }
 // 貨架種類：使用者自訂名稱與顏色，平面圖上的貨架以顏色區分。
 if(operation==="delete_storage_shelf_type"){
  const id=uuid(payload.id);if(!id)throw Error("貨架種類識別碼不正確，請重新載入。");
  return ["delete_storage_shelf_type_v1",{p_actor:actor,p_id:id,p_row_version:storageVersion(payload.row_version)}];
 }
 if(operation==="save_storage_shelf_type"){
  const out:Row={};
  if(payload.id!==undefined&&payload.id!==null&&payload.id!==""){
   const id=uuid(payload.id);if(!id)throw Error("貨架種類識別碼不正確，請重新載入。");
   out.id=id;out.row_version=storageVersion(payload.row_version);
   if(Object.hasOwn(payload,"is_active")){if(typeof payload.is_active!=="boolean")throw Error("啟用狀態格式不正確。");out.is_active=payload.is_active;}
  }
  if(!out.id||Object.hasOwn(payload,"name")){const name=limited(payload.name,40);if(!name)throw Error("請填寫貨架種類名稱（最多 40 字）。");out.name=name;}
  if(!out.id||Object.hasOwn(payload,"color")){const color=text(payload.color).toLowerCase();if(!/^#[0-9a-f]{6}$/.test(color))throw Error("請選擇顏色。");out.color=color;}
  storageText(payload,"note",200,"備註",out);
  if(payload.sort_order!==undefined&&payload.sort_order!==null&&payload.sort_order!==""){const n=Number(payload.sort_order);if(!Number.isInteger(n)||n<0||n>100000)throw Error("排序須為 0–100000 的整數。");out.sort_order=n;}
  return ["save_storage_shelf_type_v1",{p_actor:actor,p_payload:out}];
 }
 // 餘料箱（案場餘料入庫的散料，每列一箱）逐箱指定放置的層。
 if(operation==="delete_storage_remnant_placement"){
  const id=uuid(payload.id);if(!id)throw Error("餘料箱位置識別碼不正確，請重新載入。");
  return ["delete_storage_remnant_placement_v1",{p_actor:actor,p_id:id,p_row_version:storageVersion(payload.row_version)}];
 }
 if(operation==="create_storage_remnant_placement"||operation==="update_storage_remnant_placement"){
  const out:Row={confirm_category_mismatch:storageBool(payload.confirm_category_mismatch,"確認種類不符")};
  storageText(payload,"note",200,"備註",out);
  if(operation==="create_storage_remnant_placement"){
   const line=uuid(payload.remnant_line_id);if(!line)throw Error("請選擇餘料箱。");
   const location=uuid(payload.location_id);if(!location)throw Error("請選擇要放入的層。");
   out.remnant_line_id=line;out.location_id=location;
  }else{
   const id=uuid(payload.id);if(!id)throw Error("餘料箱位置識別碼不正確，請重新載入。");
   out.id=id;out.row_version=storageVersion(payload.row_version);
   if(Object.hasOwn(payload,"location_id")){const location=uuid(payload.location_id);if(!location)throw Error("請選擇要移到的層。");out.location_id=location;}
  }
  return ["save_storage_remnant_placement_v1",{p_actor:actor,p_payload:out}];
 }
 const out:Row={confirm_category_mismatch:storageBool(payload.confirm_category_mismatch,"確認種類不符"),is_primary:storageBool(payload.is_primary,"主要位置")};
 storageText(payload,"note",200,"備註",out);
 if(operation==="create_storage_assignment"){
  const location=uuid(payload.location_id);if(!location)throw Error("請選擇要放入的層。");
  out.location_id=location;out.inventory_item_ids=storageIds(payload.inventory_item_ids,1,20,"品項");
 }else{
  const id=uuid(payload.id);if(!id)throw Error("上架紀錄識別碼不正確，請重新載入。");
  out.id=id;out.row_version=storageVersion(payload.row_version);
  if(Object.hasOwn(payload,"location_id")){const location=uuid(payload.location_id);if(!location)throw Error("請選擇要移到的層。");out.location_id=location;}
 }
 return ["save_storage_assignment_v1",{p_actor:actor,p_payload:out}];
}
function requireOperation(user:AppUser|null,operation:string,payload:Row,legacyAllowed:Role[]): asserts user is AppUser {
 if(!user)throw new Error("請先以有效帳號登入。");
 const needed=operationPermission(operation,payload);
 if(!needed)throw new Error("您的帳號沒有執行此操作的權限。");
 if(!user.permissions&&["admin","operator","viewer"].includes(user.role)&&!legacyAllowed.includes(user.role))throw new Error("您的帳號沒有執行此操作的權限。");
 if(['upsert_customer_project_work_log','delete_standalone_work_log'].includes(operation)&&(payload.construction_plan_id||payload.id)&&hasConstructionPermission(user,'construction_logs',needed.action)){
  // The existing SQL entrypoint resolves the actual log identity and checks
  // plan ownership/other-author grants. Regular logs still use regular RBAC.
 }else if(user.permissions||!["admin","operator","viewer"].includes(user.role))requirePermission(user,needed.module,needed.action);
 if(["phone","monitoring","monitoring_import","equipment","history","credentials"].includes(needed.module))requirePermission(user,"site");
}
function requireWebsite(user:AppUser,website:string){
 if(!user.website_access?.[website]?.login)throw new Error('您沒有登入此網站的權限。');
}
function requestWebsite(request:Request,params:URLSearchParams,operation='',payload:Row={}):string{
 const scope=params.get('scope')||'',entity=params.get('entity')||'',system=request.headers.get('x-guc-system');
 if(!operation&&['finance','performance'].includes(scope)||/^(finance|ledger|analysis|performance)\./.test(operation))return 'accounting';
 if(system==='quotation'){
  if(scope==='session'||operation==='login'||operation==='logout')return 'accounting';
  throw new Error('此網站沒有執行此操作的權限。');
 }
 const siteModules=['phone','monitoring','monitoring_import','equipment','history','credentials'];
 // These commands check the service/kind-specific RBAC inside their handlers.
 // Website routing must include them without assigning a generic module grant.
 const siteOperation=siteModules.includes(operationPermission(operation,payload)?.module||'')||['import_site_spreadsheet','save_site_spreadsheet_template','create_site_drawing_batch','manage_site_drawing','manage_site_construction_view'].includes(operation);
 if(system==='site'){
  const siteScopes=['session','sites','site_customer','site_navigation','crm','construction_plans','nas_upload_context','site_spreadsheet','access_device_import','site_construction_views','site_construction_view','site_drawings','site_drawing_file','site_drawing_upload_context'];
  const siteEntity=/^(phone_|monitoring_|equipment_history)/.test(entity)||['audit_logs','maintenance_workers','customer_service_management','customers','projects','shared_work_log'].includes(entity);
  if(!operation&&!siteScopes.includes(scope)&&!siteEntity)throw new Error('案場網站沒有執行此操作的權限。');
  if(operation&&!['login','logout','export_data','manage_customer_service'].includes(operation)&&!siteOperation)throw new Error('案場網站沒有執行此操作的權限。');
  return 'site';
 }
 if(!operation&&(/^(phone_|monitoring_|equipment_history)/.test(entity)||['sites','site_customer','site_navigation','site_spreadsheet','access_device_import','site_construction_views','site_construction_view','site_drawings','site_drawing_file','site_drawing_upload_context'].includes(scope)))return 'site';
 if(siteOperation)return 'site';
 return 'erp';
}
function authorizeRead(user:AppUser,params:URLSearchParams,siteRequest:boolean) {
 const scope=text(params.get("scope"))||"dashboard",entity=text(params.get("entity"));
 if(scope==="dashboard_calendar"){if(entity||siteRequest)throw Error("不支援此行事曆查詢。");requirePermission(user,"dashboard");return;}
 if(scope==="material_estimates"){if(entity||siteRequest)throw Error("不支援此預計用料查詢。");requirePermission(user,"reports");return;}
 if(!siteRequest&&scope==='worklogs'&&!entity&&!hasPermission(user,'worklogs')&&hasConstructionPermission(user,'construction_plans')&&hasConstructionPermission(user,'construction_logs'))return;
 if(scope==="item_aliases"){if(entity||siteRequest)throw Error("不支援此品項對照查詢。");if(!["inventory","purchases","pickups"].some(module=>hasPermission(user,module)))throw Error("沒有品項對照查詢權限。");return;}
 if(scope==="item_photos"){if(entity||siteRequest)throw Error("不支援此品項照片查詢。");if(!["inventory","purchases","pickups"].some(module=>hasPermission(user,module)))throw Error("沒有品項照片查看權限。");return;}
 if(scope==="inventory_storage"){if(entity||siteRequest)throw Error("不支援此倉儲配置查詢。");if(!["inventory","purchases","pickups"].some(module=>hasPermission(user,module)))throw Error("沒有倉儲配置查看權限。");if(params.get("history_id"))requirePermission(user,"inventory");return;}
  if(scope==="assignment_management"){if(entity)throw new Error("不支援其他資料查詢。");requirePermission(user,"appointments");requirePermission(user,"projects");return;}
 if(["receipt_supplier_items","receipt_delivery_options"].includes(scope)){if(entity)throw Error("不支援其他資料查詢。");if(siteRequest)requirePermission(user,"site");requirePermission(user,"purchases");return;}
 if(scope==="site_returns"){if(params.has("entity"))throw Error("案場餘料入庫不支援其他資料查詢。");if(siteRequest)requirePermission(user,"site");requirePermission(user,"purchases");return;}
 if(scope==="tool_checkouts"){if(params.has("entity")||siteRequest)throw Error("工具領用單不支援其他資料查詢。");requirePermission(user,"pickups");return;}
 if(scope==="staff_reports"){if(params.has("entity")||siteRequest)throw Error("員工回報不支援其他資料查詢。");requirePermission(user,"staff_reports");return;}
 // 工作日誌附件原檔：看得到日誌的人都能檢視；日誌查看權限、私人資料範圍與隱藏狀態由 SQL 判斷。
 if(scope==="work_log_attachment_file"){if(params.has("entity")||siteRequest)throw Error("工作日誌附件不支援其他資料查詢。");if(!hasPermission(user,"worklogs")&&!hasConstructionPermission(user,"construction_logs"))throw new Error("沒有工作日誌附件的查看權限。");return;}
 if(scope==="system_backup_authorization"){
  const action=text(params.get("action"));
  if(!["VIEW","CREATE","UPDATE","DELETE"].includes(action))throw new Error("備份操作不正確。");
  requirePermission(user,"system_backups",action as PermissionAction);
  if(user.project_scoped||privateContext.getStore()?.configured&&!privateContext.getStore()?.direct)throw new Error("完整系統備份需要全部資料的專用權限。");
  return;
 }
 if(siteRequest)requirePermission(user,"site");
 // 已同步到案場承攬系統的工程圖、昇位圖與系統拓樸：案場承攬系統查看權限；客戶私有範圍由資料庫判斷。
 if(["site_construction_views","site_construction_view"].includes(scope)){if(entity)throw Error("不支援其他資料查詢。");requirePermission(user,"site");return;}
 // 案場圖面（案場承攬系統上傳的歷史圖面）：案場承攬系統查看權限；設備權限與客戶私有範圍由資料庫判斷。上傳資料夾僅限非專案限定帳號。
 if(["site_drawings","site_drawing_file","site_drawing_upload_context"].includes(scope)){
  if(entity)throw Error("不支援其他資料查詢。");requirePermission(user,"site");
  if(scope==="site_drawing_upload_context"&&user.project_scoped)throw new Error("您的帳號沒有執行此操作的權限。");
  return;
 }
 if(scope==='pending_work_log_items'&&!entity&&params.get('work_type')!=='維修紀錄'&&hasConstructionPermission(user,'construction_plans')&&hasConstructionPermission(user,'construction_logs'))return;
 if((["construction_plans","construction_drawings","construction_drawing_file","construction_equipment_history","construction_equipment_progress","construction_equipment_types","construction_cables","construction_riser","construction_riser_version","construction_site_views"].includes(scope)||scope==="nas_upload_context"&&params.has("construction_plan_id"))&&!entity){if(!hasConstructionPermission(user,'construction_plans'))throw new Error("沒有施工規劃查看權限。");return;}
 if(entity){
  const module=entity.startsWith("monitoring_")?"monitoring":entity.startsWith("phone_")?"phone":entity.startsWith("equipment_history")||entity==="maintenance_workers"?"history":({shared_work_log:"worklogs",audit_logs:"audit",customer_service_management:"customers",inventory:"inventory",customers:"customers",projects:"projects",suppliers:"suppliers",repairs:"repairs",pickups:"pickups",receipts:"purchases"} as Record<string,string>)[entity];
  if(!module)throw new Error("您的帳號沒有執行此操作的權限。");
  requirePermission(user,module);
  if(["monitoring","phone","history"].includes(module))requirePermission(user,"site");
  return;
 }
 if(scope==="access_device_import"){requireOperation(user,"import_access_devices",{},["admin","operator"]);return;}
 if(scope==="site_spreadsheet"){requirePermission(user,"site");return;}
 if(scope==="session"||scope==="settings"&&privateContext.getStore()?.can_configure)return;
 if(scope==="nas_upload_context"){
  requireOperation(user,"create_contract_site_attachment_batch",{},["admin","operator"]);
  if(user.project_scoped)throw new Error("您的帳號沒有執行此操作的權限。");
  return;
 }
 const modules:Record<string,string[]>={appointments:["appointments"],dashboard:["dashboard"],transactions:["purchases","pickups","inventory"],inventory:["inventory"],crm:["customers","projects","suppliers"],repairs:["repairs"],worklogs:["worklogs"],materials:["reports"],work_report:["reports"],material_estimates:["reports"],pending_work_log_items:["worklogs"],settings:["settings","users","audit"],backup:["backup"],sites:["site"],site_customer:["site"],site_navigation:["site"]};
 if(!modules[scope]?.some(module=>hasPermission(user,module)))throw new Error("您的帳號沒有執行此操作的權限。");
}
async function enforceWorkLogScope(user:AppUser,operation:string,payload:Row) {
 const needed=operationPermission(operation,payload);
 if(operation==="upsert_customer_project_work_log"&&payload.construction_plan_id){
  if(!hasConstructionPermission(user,'construction_logs',needed!.action))throw new Error('沒有施工日誌操作權限。');
  await rpc("assert_construction_log_access_v1",{p_user_id:user.id,p_plan_id:uuid(payload.construction_plan_id),p_log_id:uuid(payload.id),p_action:needed!.action});return;
 }
 if(needed?.module!=="worklogs"||!user.project_scoped)return;
 let projectId=uuid(payload.project_id);
 if(!projectId&&uuid(payload.site_id)){
  const sites=await get(`sites?id=eq.${uuid(payload.site_id)}&select=project_id`) as Row[];projectId=uuid(sites[0]?.project_id);
 }
 const logId=uuid(payload.id);
 await rpc("assert_work_log_access_v1",{p_user_id:user.id,p_project_id:projectId,p_log_id:logId,p_action:needed.action});
 if(needed.action!=="DELETE"){
  if(!projectId)throw new Error("您的帳號沒有執行建立專案的權限。");
  const projects=await get(`projects?id=eq.${projectId}&select=id,customer_id,name`) as Row[];
  if(projects.length!==1||(payload.customer_id&&projects[0].customer_id!==payload.customer_id)||(payload.project_name&&projects[0].name!==payload.project_name))throw new Error("您的帳號沒有執行變更專案的權限。");
 }
}
async function restrictedSnapshot(user:AppUser,scopeName:string,optionsOnly=false):Promise<Row|null> {
 if(scopeName==="transactions"&&!hasPermission(user,"purchases")&&!hasPermission(user,"pickups")&&hasPermission(user,"inventory"))return {scope:scopeName,current_user:publicUser(user),errors:[],receipts:[],pickups:[]};
 if(scopeName==='worklogs'&&!hasPermission(user,'worklogs'))return {...await constructionSnapshot(user),scope:scopeName};
 if(scopeName==="worklogs"&&user.project_scoped){const data=await privateReadRpc("work_log_scope_v1",{p_user_id:user.id},user) as Row;return {scope:scopeName,...data,customer_departments:await customerDepartmentRows(data.customers),customer_categories:await getAll(datasets.customer_categories.path),current_user:publicUser(user),errors:[],refreshed_at:new Date().toISOString()};}
 if(!user.permissions||user.role==="admin")return null;
 if(scopeName==="transactions"&&!hasPermission(user,"purchases")){
  requirePermission(user,"pickups");
  const data=await scopedSnapshot(user,"materials",optionsOnly);
  return withStorageSnapshot(user,{...data,scope:scopeName,categories:await getAll(datasets.categories.path),receipts:[],suppliers:[]},optionsOnly);
 }
 if(scopeName==="transactions"&&!hasPermission(user,"pickups")){
  requirePermission(user,"purchases");
  const [receipts,customers,suppliers,items,categories]=await Promise.all([getAll(datasets.receipts.path),getAll(datasets.customers.path),getAll(datasets.suppliers.path),getAll("inventory_items?select=id,inventory_code,category_id,item_name,brand,model,unit&order=inventory_code.asc"),getAll(datasets.categories.path)]);
  return withStorageSnapshot(user,{scope:scopeName,receipts,customers,customer_departments:await customerDepartmentRows(customers),customer_categories:await getAll(datasets.customer_categories.path),suppliers,items,categories,pickups:[],projects:[],current_user:publicUser(user),errors:[]},optionsOnly);
 }
 return null;
}
// 挑選客戶與貨品的畫面需要客戶／科室與貨品種類；只補在 RPC 已授權回傳的資料列上，不會多出資料列。
async function withAssignmentCustomer(data:Row):Promise<Row> {
 const records=(data.records||[]) as Row[];if(!records.length)return data;
 const projects=new Map((await getAll("projects?select=id,customer_id,department_id&order=id.asc") as Row[]).map(p=>[p.id,p]));
 return {...data,records:records.map(r=>({...r,customer_id:projects.get(r.project_id)?.customer_id??null,department_id:projects.get(r.project_id)?.department_id??null}))};
}
async function withItemCategories(data:Row):Promise<Row> {
 const items=(data.items||[]) as Row[];if(!items.length)return data;
 const [links,categories]=await Promise.all([getAll("inventory_items?select=id,category_id&order=id.asc"),getAll(datasets.categories.path)]) as [Row[],Row[]];
 const categoryOf=new Map(links.map(i=>[i.id,i.category_id])),names=new Map(categories.map(c=>[c.id,c.name]));
 return {...data,items:items.map(i=>({...i,category_id:categoryOf.get(i.id)??null,category:names.get(categoryOf.get(i.id))??"未分類"}))};
}
// 取貨或進貨人員的受限快照也附上倉儲配置與品項照片摘要（唯讀），供單據提示與唯讀配置圖使用；讀取失敗只列入 errors。
async function withStorageSnapshot(user:AppUser,snapshot:Row,optionsOnly:boolean):Promise<Row> {
 if(optionsOnly)return snapshot;
 const result:Row={...snapshot},parts=[["inventory_storage","inventory_storage_read_v3"],["item_photos","inventory_item_photos_read_v1"]];
 const settled=await Promise.allSettled(parts.map(([,name])=>rpc(name,{p_actor:user.id,p_filters:{}})));
 settled.forEach((entry,index)=>{
  if(entry.status==="fulfilled")result[parts[index][0]]=entry.value;
  else result.errors=[...(Array.isArray(result.errors)?result.errors:[]),{dataset:parts[index][0],message:entry.reason instanceof Error?entry.reason.message:"資料載入失敗。"}];
 });
 return result;
}

const publicUser = (user: AppUser | null) => user ? { id:user.id, username: user.username, display_name: user.display_name, role: user.role, role_name:user.role_name, project_scoped:user.project_scoped===true, permissions:user.permissions, website_access:user.website_access, private_access:privatePublicState() } : null;
async function currentUser(request: Request): Promise<AppUser | null> {
  const token = request.headers.get("authorization") ?? "";
  if (!token.startsWith("Bearer ")) return null;
  const auth = await timedFetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: token } }, "登入工作階段驗證");
  if (!auth.ok) return null;
  const identity = await auth.json() as { id?: string };
  const authUserId = uuid(identity.id);
  if (!authUserId) return null;
  const users = await get(`app_users?auth_user_id=eq.${authUserId}&is_active=eq.true&select=id,auth_user_id,username,display_name,role,is_active,row_version`) as AppUser[];
  if(users.length!==1)return null;
  const user=await hydratePermissions(users[0]);
  await initializePrivateAccess(user);
  return user;
}
function requireRole(user: AppUser | null, allowed: Role[]) {
  if (!user) throw new Error("請先以有效帳號登入。");
  if (!allowed.includes(user.role)) throw new Error("您的帳號沒有執行此操作的權限。");
}
type DatasetDefinition = { path: string; adminOnly?: boolean; paged?: boolean };
const datasets: Record<string, DatasetDefinition> = {
 app_roles:{path:"app_roles?select=*&order=is_system.desc,name.asc",adminOnly:true},
 role_permissions:{path:"role_permissions?select=*&order=role_code.asc,module.asc",adminOnly:true},
 project_access:{path:"project_workers?can_view=eq.true&select=*&order=user_id.asc,project_id.asc",adminOnly:true,paged:true},
 access_projects:{path:"projects?select=id,name,project_code,customer_id&order=project_code.asc,id.asc",adminOnly:true,paged:true},
  projects: { path: "projects?deleted_at=is.null&select=id,name,project_code,customer_id,department_id,project_type,construction_category,status,project_date,assigned_to,description,estimated_cost,actual_cost,started_on,completed_on,contract_start_date,contract_end_date,note,created_at,updated_at,row_version,source,updated_by&order=updated_at.desc,id.asc", paged: true },
  project_workers: { path: "project_workers?is_assignee=eq.true&select=project_id,user_id,created_at&order=created_at.asc", paged: true },
  items: { path: "inventory_items?select=id,inventory_code,category_id,model,brand,item_name,item_type,unit,legacy_unit,meters_per_unit,opening_quantity,opening_meters,cost_price,sale_price,inventory_status,default_supplier_id,note,created_at,updated_at,row_version,source,updated_by&order=inventory_code.asc,id.asc", paged: true },
  pickups: { path: "pickup_records?select=id,pickup_document_id,pickup_document_no,pickup_date,project_id,inventory_item_id,quantity,note,quantity_unit,remnant_line_id,package_unit_snapshot,row_version,created_at,updated_at,source,updated_by,created_by_user_id,created_by_username,work_log_id,request_id,request_row,source_receipt_line_id,work_assignment_id,project:projects!pickup_records_project_id_fkey(name,project_code,customer_id,department_id)&order=pickup_date.desc,created_at.desc,id.desc", paged: true },
  receipts: { path: "stock_receipts?select=stock_receipt_customers(customer_id,department_id),id,receipt_document_id,receipt_document_no,receipt_line_no,receipt_date,inventory_item_id,quantity,quantity_unit,package_unit_snapshot,unit_price,supplier_id,supplier,note,row_version,created_at,updated_at,source,updated_by&order=receipt_date.desc,created_at.desc,id.desc", paged: true },
  adjustments: { path: "stock_adjustments?select=id,inventory_item_id,before_quantity,after_quantity,difference_quantity,quantity_unit,package_unit_snapshot,adjusted_at,reason,idempotency_key,source,updated_by,created_at&order=adjusted_at.desc,id.desc", paged: true },
  audit_logs: { path: "audit_logs?select=id,entity_type,entity_id,action,source,actor,created_at&order=created_at.desc&limit=100" },
  site_audit_logs: { path: "audit_logs?select=id,entity_type,entity_id,action,source,actor,created_at&entity_type=in.(sites,site_work_logs,site_assets,phone_systems,phone_extensions,phone_terminal_points,maintenance_events,maintenance_event_equipment,maintenance_event_workers,maintenance_event_result)&order=created_at.desc&limit=200" },
  sync_runs: { path: "sync_runs?select=id,direction,status,source_name,total_records,processed_records,error_message,started_at,finished_at&order=started_at.desc&limit=20" },
  import_batches: { path: "import_batches?select=id,file_name,status,total_rows,valid_rows,error_rows,conflict_rows,created_at,completed_at&order=created_at.desc&limit=20" },
  conflicts: { path: "data_conflicts?select=id,entity_type,entity_id,status,created_at&status=eq.open&order=created_at.desc&limit=20" },
  suppliers: { path: "suppliers?select=id,name,contact_name,phone,email,address,note,created_at,updated_at,row_version&order=name.asc", paged: true },
  repair_items: { path: "repair_items?select=id,repair_no,source_maintenance_event_id,received_on,customer_id,department_id,inventory_item_id,quantity,serial_number,issue_description,supplier_id,sent_to_supplier_on,returned_from_supplier_on,returned_to_customer_on,status,supplier_reference,notes,source,updated_by,created_at,updated_at,row_version&order=received_on.desc,created_at.desc,id.desc", paged: true },
  customer_departments: { path: "customer_departments?select=id,customer_id,name,is_active,row_version,created_at,updated_at&order=customer_id.asc,name.asc,id.asc", paged: true },
  customer_categories: { path: "customer_categories?select=id,code,name,row_version&order=sort_order.asc,created_at.asc,id.asc", paged: true },
  customers: { path: "customers?select=is_private,id,customer_code,customer_category,name,phone,email,address,note,created_at,updated_at,row_version,deleted_at&order=customer_code.asc,id.asc", paged: true },
  contract_service_types: { path: "contract_service_types?select=id,code,name,equipment_import_template,sort_order,is_active,row_version,created_at,updated_at&order=sort_order.asc,name.asc", paged: true },
  customer_contract_services: { path: "customer_contract_services?is_active=eq.true&select=customer_id,service_type_id,created_at&order=created_at.asc", paged: true },
  customer_contacts: { path: "customer_contacts?select=id,customer_id,name,title,phone,email,is_primary,note,created_at,updated_at,row_version&order=is_primary.desc,name.asc" },
  construction_details: { path: "construction_details?select=project_id,scope,planned_start_on,planned_end_on,actual_start_on,actual_end_on,acceptance_on,acceptance_note" },
  maintenance_details: { path: "maintenance_details?select=project_id,reported_at,scheduled_at,arrived_at,issue_description,resolution,warranty_status" },
  project_costs: { path: "project_costs?select=id,project_id,cost_type,amount,occurred_on,note&order=occurred_on.desc" },
  accounts: { path: "app_users?select=id,username,display_name,role,is_active,row_version,created_at,updated_at&deleted_at=is.null&order=username.asc", adminOnly: true, paged: true },
  categories: { path: "product_categories?select=id,name,code_prefix,is_active,row_version,created_at,updated_at&order=name.asc" },
  sites: { path: "sites?select=id,site_code,site_name,customer_id,project_id,contract_service_type_id,contact_id,address,phone,status,notes,row_version,created_at,updated_at&order=site_code.asc" },
  site_floors: { path: "site_floors?select=*&order=site_id.asc,sort_order.asc,floor_code.asc" },
  site_locations: { path: "site_locations?select=*&order=site_id.asc,location_name.asc" },
  site_devices: { path: "site_devices?select=*&order=site_id.asc,device_no.asc" },
  site_routes: { path: "site_routes?select=*&order=site_id.asc,route_no.asc" },
  site_route_segments: { path: "site_route_segments?select=*&order=route_id.asc,sequence_no.asc" },
  site_work_logs: { path: "site_work_logs?select=*&deleted_at=is.null&order=log_date.desc,created_at.desc,id.desc", paged: true },
  site_work_log_workers: { path: "site_work_log_workers?select=work_log_id,user_id,created_at&order=created_at.asc,work_log_id.asc,user_id.asc", paged: true },
  site_workers: { path: "app_users?select=id,display_name,is_active,can_work_on_site&order=display_name.asc,id.asc", paged: true },
  site_notes: { path: "site_notes?select=*&order=importance.desc,created_at.desc" },
  site_assets: { path: "site_assets?select=*&order=created_at.desc,id.desc", paged: true },
  phone_systems: { path: "phone_systems?select=id,customer_id,contract_service_type_id,system_name,ip_address,installation_location,device_brand,device_model,notes,credential_configured,source,updated_by,row_version,created_at,updated_at&order=system_name.asc" },
  phone_extensions: { path: "phone_extensions?select=id,customer_id,contract_service_type_id,phone_system_id,line_type,extension_number,extension_name,building_name,floor,installation_location,device_brand,device_model,notes,source_reference,source,updated_by,row_version,created_at,updated_at&order=building_name.asc.nullslast,floor.asc.nullslast,extension_number.asc.nullslast" },
  phone_terminal_points: { path: "phone_terminal_points?select=id,customer_id,contract_service_type_id,phone_extension_id,endpoint_side,frame_name,frame_block,frame_position,terminal_code,slot_identifier,floor,installation_location,notes,source,source_reference,building_name,source_extension_number,source_phone_type,resolved_phone_type,field_match_status,field_match_message,row_version,created_at,updated_at&order=phone_extension_id.asc,endpoint_side.asc" },
  phone_credential_access_logs: { path: "phone_credential_access_logs?select=id,phone_system_id,customer_id,contract_service_type_id,action,actor,source,created_at&order=created_at.desc&limit=200", adminOnly: true },
  equipment_registry: { path: "equipment_registry?select=id,equipment_type,customer_id,service_id,site_id,source_table,source_id,display_name,search_key,status,installation_date,installation_precision,metadata,created_at,updated_at&status=eq.active&order=display_name.asc", paged: true },
  maintenance_events: { path: "maintenance_events?select=id,work_log_id,service_id,event_type,occurred_at,description,cause,handling_process,result,notes,pending_content,pending_completions,pending_sources,inventory_category_id,inventory_item_id,status,row_version,created_at,updated_at&order=occurred_at.desc,created_at.desc", paged: true },
  maintenance_event_equipment: { path: "maintenance_event_equipment?select=event_id,equipment_id,created_at&order=created_at.asc", paged: true },
  maintenance_event_workers: { path: "maintenance_event_workers?select=event_id,user_id,created_at&order=created_at.asc", paged: true }
};
const scopes: Record<string, string[]> = {
  site_navigation: ["customers", "customer_categories", "contract_service_types", "customer_contract_services"],
  dashboard: [], // Dedicated bounded dashboardSnapshot query below.
  transactions: ["customers", "projects", "items", "pickups", "receipts", "suppliers", "categories"],
  repairs: ["repair_items", "customers", "items", "suppliers", "categories"],
  inventory: ["items", "pickups", "receipts", "adjustments", "suppliers", "categories"],
  crm: ["customers", "contract_service_types", "customer_contract_services", "projects", "project_workers", "site_workers", "suppliers"],
  worklogs: ["customers", "contract_service_types", "customer_contract_services", "projects", "project_workers", "items", "categories", "pickups", "sites", "site_work_logs", "site_work_log_workers", "site_workers", "site_assets", "equipment_registry", "maintenance_events", "maintenance_event_equipment", "maintenance_event_workers"],
  sites: ["customers", "contract_service_types", "customer_contract_services", "projects", "project_workers", "items", "categories", "pickups", "sites", "site_floors", "site_devices", "site_routes", "site_work_logs", "site_work_log_workers", "site_workers", "site_notes", "site_assets", "maintenance_details", "phone_systems", "phone_extensions", "phone_terminal_points", "phone_credential_access_logs", "equipment_registry", "maintenance_events", "maintenance_event_equipment", "maintenance_event_workers", "site_audit_logs"],
  materials: ["customers", "projects", "items", "pickups", "site_work_logs", "site_work_log_workers", "site_workers"],
  settings: ["accounts","app_roles","role_permissions","project_access","access_projects"],
  backup: Object.keys(datasets)
};

async function siteCustomerSnapshot(params: URLSearchParams, user: AppUser, isPreviewGateway: boolean) {
  const customerId = uuid(params.get("customer_id")), serviceId = uuid(params.get("service_id"));
  if (!customerId || !serviceId) throw new Error("請選擇客戶與承攬內容。");
  const links = await get(`customer_contract_services?is_active=eq.true&customer_id=eq.${customerId}&service_type_id=eq.${serviceId}&select=customer_id`) as Row[];
  if (!links.length) throw new Error("此客戶沒有有效承攬內容。");
  const services = await get(`contract_service_types?id=eq.${serviceId}&is_active=eq.true&select=code`) as Row[];
  if (!services.length) throw new Error("承攬內容已停用。");
  requirePermission(user,services[0].code==="phone_system"?"phone":services[0].code==="surveillance"?"monitoring":"equipment");
  const phone = services[0].code === "phone_system";
  const result: Row = {current_user:publicUser(user),preview_readonly:isPreviewGateway,refreshed_at:new Date().toISOString(),errors:[],sites:[],site_devices:[],phone_systems:[],phone_extensions:[],phone_terminal_points:[],phone_credential_access_logs:[]};
  if (phone) {
    const names = ["phone_systems","phone_extensions","phone_terminal_points",...(user.role === "admin" ? ["phone_credential_access_logs"] : [])];
    await Promise.all(names.map(async name => { const path = datasets[name].path + `&customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceId}`; result[name] = await (name === "phone_credential_access_logs" ? get(path) : getAll(path)); }));
  } else {
    const sites = await getAll(`sites?customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceId}&select=id,site_name,customer_id,contract_service_type_id,status&order=id.asc`) as Row[];
    result.sites = sites;
    if (sites.length) result.site_devices = await getAll(`site_devices?site_id=in.(${sites.map(row=>row.id).join(",")})&deleted_at=is.null&select=${MONITORING_DEVICE_SELECT}&order=id.asc`);
  }
  return result;
}

// Audit export reads only metadata, with the same customer/service and private-data boundaries.
async function phoneSecurityAudit(params: URLSearchParams, user: AppUser) {
  requireRole(user,["admin"]);
  for(const module of ["site","phone","audit","data_export"])requirePermission(user,module);
  const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("service_id"));
  if(!customerId||!serviceId)throw new Error("請選擇客戶與電話承攬內容。");
  const page=Number(params.get("page")||1),size=Number(params.get("page_size")||100);
  if(!Number.isInteger(page)||page<1||page>100000||!Number.isInteger(size)||size<1||size>100)throw new Error("分頁格式不正確。");
  const [customers,links,services]=await Promise.all([
    get(`customers?id=eq.${customerId}&deleted_at=is.null&select=id`),
    get(`customer_contract_services?customer_id=eq.${customerId}&service_type_id=eq.${serviceId}&is_active=eq.true&select=customer_id`),
    get(`contract_service_types?id=eq.${serviceId}&code=eq.phone_system&is_active=eq.true&select=id`)
  ]);
  if(!customers.length||!links.length||!services.length)throw new Error("此客戶沒有可讀取的電話承攬內容。");
  const {records,total}=await getPage(`phone_credential_access_logs?select=id,phone_system_id,customer_id,contract_service_type_id,action,actor,source,created_at&customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceId}&order=created_at.desc,id.desc&limit=${size}&offset=${(page-1)*size}`);
  return {records,pagination:{page,page_size:size,total,page_count:Math.max(1,Math.ceil(total/size))}};
}

// Option refresh reuses the same scope authorization and row restrictions.
const FORM_REFERENCE_DATASETS = new Set(["item_aliases","customers","customer_categories","customer_departments","projects","project_workers","project_access","site_workers","suppliers","categories","items","contract_service_types","customer_contract_services","equipment_registry","app_roles","role_permissions","accounts","access_projects"]);
function referenceSnapshot(snapshot: Row): Row {
  return Object.fromEntries(Object.entries(snapshot).filter(([name])=>FORM_REFERENCE_DATASETS.has(name)||["scope","current_user","refreshed_at","errors","work_content_types"].includes(name)));
}
// 附件清單顯示上傳者姓名；帳號仍用於判斷是否為本人上傳。查不到姓名時畫面顯示帳號，不影響日誌載入。
async function withUploaderNames(snapshot:Row){
  const assets=(Array.isArray(snapshot.site_assets)?snapshot.site_assets:[]) as Row[];
  if(!assets.some(asset=>asset.work_log_id&&asset.uploaded_by))return snapshot;
  try{
    const names=new Map((await getAll("app_users?select=id,username,display_name&order=id.asc") as Row[]).map(row=>[row.username,row.display_name]));
    snapshot.site_assets=assets.map(asset=>names.get(asset.uploaded_by)?{...asset,uploaded_by_name:names.get(asset.uploaded_by)}:asset);
  }catch(error){console.error("attachment uploader names unavailable",error instanceof Error?error.message:"");}
  return snapshot;
}
async function withMaintenanceRepairState(snapshot: Row) {
  // Plan drawings are available only through their plan-authorized endpoints;
  // keep legacy attachment screens and project-scoped snapshot RPCs isolated.
  // 施工規劃工程圖與案場圖面各有專屬的讀取與權限流程，不放入一般附件快照；已刪除的附件也不再列出。
  if(Array.isArray(snapshot.site_assets))snapshot.site_assets=(snapshot.site_assets as Row[]).filter(asset=>!asset.construction_plan_id&&!asset.drawing_kind).filter(asset=>asset.upload_status!=="archived");
  const events=Array.isArray(snapshot.maintenance_events)?snapshot.maintenance_events as Row[]:[];
  const ids=events.map(event=>uuid(event.id)).filter((id):id is string=>!!id);
  if(!ids.length)return snapshot;
  try {
    const linked=new Set<string>();
    // Only query IDs already permitted by this snapshot; expose a boolean, not repair records.
    for(let offset=0;offset<ids.length;offset+=100){
      const rows=await getAll(`repair_items?select=source_maintenance_event_id&source_maintenance_event_id=in.(${ids.slice(offset,offset+100).join(",")})`);
      rows.forEach(row=>linked.add(String(row.source_maintenance_event_id)));
    }
    snapshot.maintenance_events=events.map(event=>({...event,repair_registered:linked.has(String(event.id))}));
  } catch(error) {
    // Fail closed for historical item associations; SQL remains the authority.
    snapshot.maintenance_events=events.map(event=>({...event,repair_registered:!!event.inventory_item_id}));
    snapshot.errors=[...(Array.isArray(snapshot.errors)?snapshot.errors:[]),{dataset:"maintenance_events",message:"維修品關聯查核失敗，請重新整理後再修改維修明細。"}];
  }
  return snapshot;
}
async function scopedSnapshot(user: AppUser, scopeName: string, optionsOnly = false) {
  const restricted=await restrictedSnapshot(user,scopeName,optionsOnly);if(restricted)return optionsOnly?referenceSnapshot(restricted):withMaintenanceRepairState(restricted);
  if(scopeName === "appointments")return appointmentSnapshot(user);
  if(scopeName === "dashboard")return dashboardSnapshot(user);
  let names = scopes[scopeName];
  if(["inventory","transactions"].includes(scopeName)&&names)names=[...names,"item_aliases","inventory_storage","item_photos"];
  if(scopeName==="crm"&&user.permissions&&user.role!=="admin")names=[...new Set([...(hasPermission(user,"customers")?["customers","contract_service_types","customer_contract_services"]:[]),...(hasPermission(user,"projects")?["customers","projects","project_workers","site_workers"]:[]),...(hasPermission(user,"suppliers")?["suppliers"]:[])])];
  if (!names) throw new Error("不支援的資料載入範圍。");
  if(!scopeName.startsWith("site")&&names.includes("customers"))names=[...new Set([...names,"customer_categories","customer_departments"])];
  const scopedData=user.project_scoped?(hasPermission(user,"worklogs")?await privateReadRpc("work_log_scope_v1",{p_user_id:user.id},user) as Row:{}):null;
  const protectedDatasets=["customers","projects","project_workers","sites","site_work_logs","site_work_log_workers","site_workers","site_assets","maintenance_events","maintenance_event_equipment","maintenance_event_workers"];
  if(optionsOnly)names=names.filter(name=>FORM_REFERENCE_DATASETS.has(name));
  const requests = names.map(async name => {
    if(name==="pickups"&&["worklogs","inventory"].includes(scopeName)&&!hasPermission(user,"pickups"))return [name,[]] as const;
    if(name==="receipts"&&scopeName==="inventory"&&!hasPermission(user,"purchases"))return [name,[]] as const;
    if(scopedData&&name==="customer_departments")return [name,await customerDepartmentRows(scopedData.customers)] as const;
    if(scopedData&&protectedDatasets.includes(name))return [name,scopedData[name]||[]] as const;
    if(name==="item_aliases")return [name,((await rpc("item_aliases_read_v1",{p_actor:user.id,p_filters:{integration:true}})) as Row).records] as const;
    if(name==="inventory_storage")return [name,await rpc("inventory_storage_read_v3",{p_actor:user.id,p_filters:{}})] as const;
    if(name==="item_photos")return [name,await rpc("inventory_item_photos_read_v1",{p_actor:user.id,p_filters:{}})] as const;
    const definition = datasets[name];
    if(name==="accounts"&&user.permissions&&!hasPermission(user,"users"))return [name,[]] as const;
    if (definition.adminOnly && user.role !== "admin" && !(["accounts","app_roles"].includes(name)&&user.permissions&&hasPermission(user,"users"))) return [name, []] as const;
    return [name, await (definition.paged ? getAll(definition.path) : get(definition.path))] as const;
  });
  const settled = await Promise.allSettled(requests);
  const result: Row = { scope: scopeName, current_user: publicUser(user), refreshed_at: new Date().toISOString(), errors: [] };
  if (["crm","worklogs"].includes(scopeName)) result.work_content_types = await rpc("erp_work_content_types_v1", {});
  const errors: Row[] = [];
  settled.forEach((entry, index) => {
    const name = names[index];
    if (entry.status === "fulfilled") result[entry.value[0]] = entry.value[1];
    else errors.push({ dataset: name, message: entry.reason instanceof Error ? entry.reason.message : "資料載入失敗。" });
  });
  result.errors = errors;
  const snapshot=await withMaintenanceRepairState(result);
  return scopeName==="worklogs"?withUploaderNames(snapshot):snapshot;
}

async function exportErpData(payload:Row,user:AppUser){
 requirePermission(user,'data_export');
 const resource=text(payload.resource);
 if(resource==='construction_equipment_matrix'){
  const projectId=uuid(payload.project_id),planId=uuid(payload.plan_id);
  if(!projectId||!planId)throw new Error('請指定施工規劃。');
  const scope=await rpc('construction_scope_v1',{p_actor_user_id:user.id,p_project_id:projectId}) as Row;
  const plan=((scope.construction_plans||[]) as Row[]).find(p=>p.id===planId&&p.project_id===projectId);
  if(!plan)throw new Error('沒有此施工規劃的匯出權限。');
  return {plan:{id:plan.id,project_id:projectId,content:plan.content,
    items:((plan.items||[]) as Row[]).map(({id,title})=>({id,title})),
    drawing_points:((plan.drawing_points||[]) as Row[]).map(({code,name})=>({code,name})),
    equipment_state:((plan.equipment_state||[]) as Row[]).map(({code,item,status})=>({code,item,status}))}};
 }
 const {ERP_EXPORT_SPECS,buildErpExport}=await import('./export-lists.ts');
 const spec=ERP_EXPORT_SPECS[resource];
 if(!spec)throw new Error('不支援的匯出清單。');
 requirePermission(user,spec.module);
 if(resource==='assignments'&&(payload.filters as Row|undefined)?.assignment_scope==='all')throw new Error('您的帳號沒有執行此操作的權限。');
 const prices=hasPermission(user,'purchase_prices');
 if(payload.describe===true)return buildErpExport(payload,{},prices);
 // Validate columns/scope before doing any large read. Price columns are denied here too.
 buildErpExport(payload,{},prices);
 const filters=payload.scope==='filtered'&&payload.filters&&typeof payload.filters==='object'?payload.filters as Row:{};
 let snapshot:Row;
 if(spec.scope==='audit'){
  const params=new URLSearchParams();for(const field of ['q','actor','module','action','from','to','event_kind','outcome','request_id','entity_id','actor_user_id','hide_verification'])if(filters[field])params.set(field,text(filters[field]));params.set('page_size','100');
  const rows:Row[]=[];let expected=0;
  for(let page=1;page<=10000;page++){params.set('page',String(page));const result=await auditRecords(params,user);expected=result.pagination.total;rows.push(...result.records);if(page>=result.pagination.page_count)break;if(page===10000)throw new Error('日誌超過匯出範圍，請縮小日期條件。');}
  if(rows.length!==expected)throw new Error('日誌資料於匯出期間變動，請重新匯出。');
  snapshot={audit_records:rows.map(r=>({...r,summary:`${r.actor||''} ${r.action||''} ${r.entity_type||''}`}))};
 }else if(spec.scope==='report'){
  const from=filters.from?date(filters.from):null,to=filters.to?date(filters.to):null,workType=text(filters.type)||null;
  if(filters.from&&!from||filters.to&&!to||from&&to&&from>to)throw new Error('日期區間不正確。');
  const options=await rpc('work_content_report_v1',{p_actor_user_id:user.id,p_project_id:null,p_from:from,p_to:to,p_work_type:workType,p_accounting:false}) as Row;
  const normalized=(v:unknown)=>text(v).normalize('NFKC').toLocaleLowerCase('zh-Hant');
  const customers=(options.customers||[]) as Row[];
  const projects=((options.projects||[]) as Row[]).filter(p=>{const c=customers.find(c=>c.id===p.customer_id);return !p.deleted_at&&!['clerical','site_survey'].includes(text(p.project_type))&&(!filters.project_id||p.id===filters.project_id)&&(!filters.customer_id||p.customer_id===filters.customer_id)&&(!filters.department_id||p.department_id===filters.department_id)&&(!filters.category||c?.customer_category===filters.category)&&(!workType||p.project_type===workType)&&(!filters.q||[p.name,p.project_code,c?.name].some(v=>normalized(v).includes(normalized(filters.q))));});
  const reports:Row[]=[];for(let start=0;start<projects.length;start+=4){const group=await Promise.all(projects.slice(start,start+4).map(p=>rpc('work_content_report_v1',{p_actor_user_id:user.id,p_project_id:p.id,p_from:from,p_to:to,p_work_type:workType,p_accounting:false}) as Promise<Row>));for(const result of group)if(result.report)reports.push(result.report as Row);}
  snapshot={reports};
 }else if(spec.scope==='site_returns'){
  snapshot={siteReturnData:await rpc('site_return_list_v1',{p_actor_user_id:user.id})};
 }else if(spec.scope==='construction_plans'){
  snapshot=await constructionSnapshot(user);
  snapshot.work_content_types=await rpc('erp_work_content_types_v1',{});
 }else if(spec.scope==='dashboard')snapshot=await dashboardSnapshot(user,true);
 else{
  snapshot=await scopedSnapshot(user,spec.scope) as Row;
  if(resource==='customer_services')snapshot.customer_contract_services=await getAll('customer_contract_services?select=customer_id,service_type_id,is_active,notes,created_at,updated_at&order=created_at.asc,customer_id.asc,service_type_id.asc');
  if(spec.scope==='worklogs'){mergeConstructionSnapshot(snapshot,await constructionSnapshot(user));snapshot.can_search_pickups=hasPermission(user,'pickups');}
  if(Array.isArray(snapshot.items))snapshot.stock_totals=await rpc('erp_stock_totals_v1',{p_actor_user_id:user.id});
  if(resource==='supplier_returns')Object.assign(snapshot,await rpc('supplier_return_list_v1',{p_actor_user_id:user.id}));
  if(resource==='receipts'&&prices){const context=await rpc('receipt_document_context_v1',{p_actor_user_id:user.id,p_document_ids:[...new Set(((snapshot.receipts||[]) as Row[]).map(r=>r.receipt_document_id||r.id))]}) as Row;snapshot.receipt_documents=context.documents;}
 }
 // Apply the existing privacy boundary BEFORE flattening IDs into human-readable cells.
 const safe=receiptPriceResponse(privateResponse(snapshot)) as Row;
 return buildErpExport(payload,safe,prices);
}

const queryDefinitions: Record<string, { table: string; select: string; search: string[]; sort: Record<string,string> }> = {
  inventory: { table: "inventory_items", select: "id,inventory_code,category_id,model,brand,item_name,item_type,unit,legacy_unit,meters_per_unit,opening_quantity,opening_meters,cost_price,sale_price,inventory_status,default_supplier_id,note,created_at,updated_at,row_version", search: ["inventory_code","item_name","brand","model","item_type"], sort: { code:"inventory_code", name:"item_name", type:"item_type", date:"created_at" } },
  customers: { table: "customers", select: "id,customer_code,customer_category,name,phone,email,address,note,created_at,updated_at,row_version,deleted_at", search: ["customer_code","customer_category","name","phone","email","address"], sort: { code:"customer_code", category:"customer_category", name:"name", date:"created_at" } },
  projects: { table: "projects", select: "id,name,project_code,customer_id,department_id,project_type,status,project_date,assigned_to,description,estimated_cost,note,created_at,updated_at,row_version", search: ["project_code","name","assigned_to","status"], sort: { code:"project_code", name:"name", status:"status", date:"created_at" } },
  suppliers: { table: "suppliers", select: "id,name,contact_name,phone,email,address,note,created_at,updated_at,row_version", search: ["name","contact_name","phone","email","address"], sort: { name:"name", date:"created_at" } },
  repairs: { table: "repair_items", select: "id,repair_no,source_maintenance_event_id,received_on,customer_id,department_id,inventory_item_id,quantity,serial_number,issue_description,supplier_id,sent_to_supplier_on,returned_from_supplier_on,returned_to_customer_on,status,supplier_reference,notes,created_at,updated_at,row_version", search: ["repair_no","received_on","serial_number","issue_description","status","supplier_reference"], sort: { code:"repair_no", status:"status", date:"received_on", updated:"updated_at" } },
  pickups: { table: "pickup_records", select: "pickup_document_id,pickup_document_no,id,pickup_date,project_id,inventory_item_id,quantity,quantity_unit,package_unit_snapshot,row_version,created_at,updated_at,created_by_username,work_log_id,request_id,request_row", search: ["pickup_date","created_by_username"], sort: { date:"pickup_date", created:"created_at" } },
  receipts: { table: "stock_receipts", select: "stock_receipt_customers(customer_id,department_id),id,receipt_document_id,receipt_document_no,receipt_line_no,receipt_date,inventory_item_id,quantity,quantity_unit,package_unit_snapshot,unit_price,supplier_id,supplier,note,row_version,created_at,updated_at", search: ["receipt_date","supplier","note"], sort: { date:"receipt_date", supplier:"supplier", created:"created_at" } },
  sites: { table: "sites", select: "id,site_code,site_name,customer_id,project_id,contract_service_type_id,contact_id,address,phone,status,notes,row_version,created_at,updated_at", search: ["site_code","site_name","address","phone","status"], sort: { code:"site_code", name:"site_name", status:"status", date:"created_at" } }
};
async function queryRecords(params: URLSearchParams,user:AppUser) {
  const definition = queryDefinitions[text(params.get("entity"))];
  if (!definition) throw new Error("不支援的查詢資料類型。");
  const sortField = definition.sort[text(params.get("sort"))] ?? Object.values(definition.sort)[0];
  const direction = params.get("direction") === "desc" ? "desc" : "asc";
  const term = text(params.get("search")).replace(/[,*()]/g, " ").slice(0,80);
  const limit = Math.min(Math.max(Number(params.get("limit")) || 200,1),500);
  let path = `${definition.table}?select=${definition.select}&order=${sortField}.${direction}&limit=${limit}`;
  if(["projects","customers"].includes(definition.table))path += "&deleted_at=is.null";
  const customerId = uuid(params.get("customer_id")), departmentId = departmentIdInput(params.get("department_id"));
  if (customerId && ["projects","repair_items"].includes(definition.table)) path += `&customer_id=eq.${customerId}`;
  if (departmentId && ["projects","repair_items"].includes(definition.table)) path += `&department_id=eq.${departmentId}`;
  if(user.project_scoped&&["projects","pickups"].includes(text(params.get("entity")))){
    const grants=await get(`project_workers?user_id=eq.${user.id}&can_view=eq.true&select=project_id`) as Row[];
    const ids=grants.map(row=>uuid(row.project_id)).filter(Boolean);
    const requestedProject=uuid(params.get("id")||params.get("project_id"));
    if(requestedProject&&!ids.includes(requestedProject))throw new Error("您的帳號沒有存取此專案的權限。");
    if(requestedProject)path+=`&${definition.table==="projects"?"id":"project_id"}=eq.${requestedProject}`;
    if(!ids.length)return {records:[],entity:params.get("entity"),sort:params.get("sort"),direction};
    path+=`&${definition.table==="projects"?"id":"project_id"}=in.(${ids.join(",")})`;
  }
  if (term) path += `&or=(${definition.search.map(field=>`${field}.ilike.*${encodeURIComponent(term)}*`).join(",")})`;
  return { records: await get(path), entity: params.get("entity"), sort: params.get("sort"), direction };
}

const MONITORING_DEVICE_SELECT = "id,site_id,project_id,construction_equipment_id,equipment_type,device_no,device_name,device_name_source,ip_address,device_type,network_cable_no,cabinet,building_name,floor,device_brand,device_model,details,notes,http_port,supports_audio,resolution_width,resolution_height,fps,access_station_no,serial_number,installed_on,warranty_end_on,manual_url,spreadsheet_fields,status,credential_configured,created_by,updated_by,created_at,updated_at,row_version";
const MONITORING_SORTS: Record<string,string> = {
  updated: "updated_at",
  name: "device_name",
  ip: "ip_address",
  type: "device_type",
  brand: "device_brand",
  cabinet: "cabinet",
  building: "building_name",
  floor: "floor_order",
};
// 建築物、樓層：沒有填寫的排最後；樓層依實際高低排序（floor_order：B1 → 1F → 10F → RF），建築物相同時再依樓層。
function monitoringOrder(sort: string, direction: string) {
  const field = MONITORING_SORTS[sort] || MONITORING_SORTS.updated;
  if (!["building","floor","location"].includes(sort)) return `${field}.${direction},id.asc`;
  return `${field}.${direction}.nullslast,${sort === "building" ? "floor_order.asc.nullslast," : ""}device_no.asc,id.asc`;
}
async function attachMonitoringDeviceDisplayData(records: Row[]) {
  const deviceIds = records.map(row => uuid(row.id)).filter((value): value is string => !!value);
  const siteIds = [...new Set(records.map(row => uuid(row.site_id)).filter((value): value is string => !!value))];
  const [credentials, sites] = await Promise.all([
    deviceIds.length ? get(`site_device_credentials?device_id=in.(${deviceIds.join(",")})&select=device_id,masked_username`) as Promise<Row[]> : Promise.resolve([]),
    siteIds.length ? get(`sites?id=in.(${siteIds.join(",")})&select=id,site_code,site_name,customer_id,contract_service_type_id`) as Promise<Row[]> : Promise.resolve([]),
  ]);
  const credentialByDevice = new Map(credentials.map(row => [String(row.device_id), row.masked_username]));
  const siteById = new Map(sites.map(row => [String(row.id), row]));
  return records.map(row => ({
    ...row,
    masked_username: credentialByDevice.get(String(row.id)) || null,
    site: siteById.get(String(row.site_id)) || null,
    customer_id: siteById.get(String(row.site_id))?.customer_id || null,
    contract_service_type_id: siteById.get(String(row.site_id))?.contract_service_type_id || null,
  }));
}
async function accessDeviceScope(customerId:string,serviceId:string) {
  const [links,services,customers]=await Promise.all([
    get(`customer_contract_services?is_active=eq.true&customer_id=eq.${customerId}&service_type_id=eq.${serviceId}&select=customer_id`),
    get(`contract_service_types?id=eq.${serviceId}&is_active=eq.true&select=code,name,equipment_import_template`),
    get(`customers?id=eq.${customerId}&deleted_at=is.null&select=id`)
  ]);
  if(!links.length||!customers.length||!services.some((s:Row)=>s.equipment_import_template==="access_control"))throw Error("此客戶沒有有效的門禁承攬關聯。");
}
async function siteSpreadsheetScope(params:URLSearchParams,user:AppUser,write=false,templateOnly=false) {
  const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("service_id")),kind=params.get("kind")||"devices",sourceId=uuid(params.get("source_id"));
  if(!customerId||!serviceId||!["devices","history"].includes(kind)||kind==="history"&&!sourceId&&!templateOnly||kind==="devices"&&params.get("source_id"))throw Error("請選擇有效的客戶、承攬及設備範圍。");
  requirePermission(user,"site");
  const [services,links,customers]=await Promise.all([
    get(`contract_service_types?id=eq.${serviceId}&is_active=eq.true&select=id,code,name,equipment_import_template`),
    get(`customer_contract_services?customer_id=eq.${customerId}&service_type_id=eq.${serviceId}&is_active=eq.true&select=customer_id`),
    get(`customers?id=eq.${customerId}&deleted_at=is.null&select=id`)
  ]);
  const service=services[0] as Row|undefined;
  if(!service||service.code==="phone_system"||!links.length||!customers.length)throw Error("找不到可用的非電話客戶承攬資料。");
  const module=service.code==="surveillance"?"monitoring":"equipment";
  requirePermission(user,module);
  const importModule=kind==="history"?"history":service.code==="surveillance"?"monitoring_import":"equipment";
  if(kind==="history")requirePermission(user,"history");
  if(write)requirePermission(user,importModule,"CREATE");
  if(sourceId){
    const records=await get(`site_devices?id=eq.${sourceId}&deleted_at=is.null&select=id,site_id`) as Row[];
    const sites=records[0]?await get(`sites?id=eq.${records[0].site_id}&customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceId}&select=id`):[];
    if(!sites.length)throw Error("找不到所選客戶承攬的有效設備。");
  }
  const deviceType=text(params.get("device_type"));if(deviceType&&!DEVICE_TYPES.includes(deviceType as MonitoringDeviceType)||kind==="history"&&deviceType)throw Error("範本設備類型不正確。");
  return {customer_id:customerId,service_id:serviceId,kind:kind as "devices"|"history",source_id:sourceId,device_type:deviceType,service,can_import:hasPermission(user,importModule,"CREATE"),can_manage_template:hasPermission(user,kind==="history"?"history":module,"UPDATE"),can_credentials:hasPermission(user,"credentials","UPDATE")};
}
async function saveSiteSpreadsheetTemplate(payload:Row,user:AppUser) {
  const {spreadsheetColumns}=await import('./site-spreadsheet.ts');
  const params=new URLSearchParams();for(const key of ["customer_id","service_id","kind","device_type"])if(payload[key]!=null)params.set(key,text(payload[key]));
  const scope=await siteSpreadsheetScope(params,user,false,true),name=limited(payload.name,120),columns=spreadsheetColumns(scope.kind,payload.columns),version=payload.row_version==null?null:Number(payload.row_version);
  if(!scope.can_manage_template)throw Error("沒有修改此承攬範本的權限。");
  if(!name||version!==null&&(!Number.isInteger(version)||version<1))throw Error("範本名稱或版本不正確。");
  return rpc("save_site_spreadsheet_template_v1",{p_actor_user_id:user.id,p_customer_id:scope.customer_id,p_service_id:scope.service_id,p_kind:scope.kind,p_device_type:scope.device_type,p_name:name,p_columns:columns,p_row_version:version});
}
async function importSiteSpreadsheet(payload:Row,user:AppUser) {
  const {siteSpreadsheetRow}=await import('./site-spreadsheet.ts');
  const params=new URLSearchParams();for(const key of ["customer_id","service_id","kind","source_id","device_type"])if(payload[key]!=null)params.set(key,text(payload[key]));
  const scope=await siteSpreadsheetScope(params,user,true),fileName=limited(payload.file_name,255),sheetName=limited(payload.sheet_name,120),fileHash=text(payload.file_hash),requestId=uuid(payload.request_id);
  if(!fileName||!sheetName||!requestId||!/^[0-9a-f]{64}$/.test(fileHash)||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>1000||JSON.stringify(payload.rows).length>8388608)throw Error("Excel 匯入資料不完整或超出大小限制。");
  const rows:Row[]=[];
  for(const candidate of payload.rows){
    const row=siteSpreadsheetRow(candidate,scope.kind);
    if(scope.kind==="devices")row.credential=await spreadsheetCredentialEnvelope(candidate as Row,user);
    rows.push(row);
  }
  return rpc("import_site_spreadsheet_v1",{p_customer_id:scope.customer_id,p_service_id:scope.service_id,p_kind:scope.kind,p_source_id:scope.source_id,p_file_name:fileName,p_sheet_name:sheetName,p_file_hash:fileHash,p_request_id:requestId,p_rows:rows,p_actor_user_id:user.id});
}
async function monitoringCustomerScope(customerId: string) {
  const services = await get("contract_service_types?code=eq.surveillance&is_active=eq.true&select=id&limit=1") as Row[];
  const serviceId = services.length ? uuid(services[0].id) : null;
  if (!serviceId) throw new Error("監控承攬服務尚未啟用。");
  const [links, sites] = await Promise.all([
    get(`customer_contract_services?is_active=eq.true&customer_id=eq.${customerId}&service_type_id=eq.${serviceId}&select=customer_id&limit=1`) as Promise<Row[]>,
    get(`sites?customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceId}&status=neq.closed&select=id,customer_id,contract_service_type_id&order=created_at.asc`) as Promise<Row[]>,
  ]);
  if (links.length !== 1) throw new Error("此客戶沒有有效的監控承攬關聯。");
  return { service_id: serviceId, sites };
}
async function monitoringDevices(params: URLSearchParams) {
  const page = Math.max(1, Math.floor(Number(params.get("page")) || 1));
  const pageSize = Math.min(100, Math.max(10, Math.floor(Number(params.get("page_size")) || 25)));
  const direction = params.get("direction") === "asc" ? "asc" : "desc";
  const sort = text(params.get("sort"));
  const search = text(params.get("search")).replace(/[,*()]/g, " ").slice(0, 80);
  let path = `site_devices?select=${MONITORING_DEVICE_SELECT}&deleted_at=is.null&${await monitoringSiteFilter()}&order=${monitoringOrder(sort,direction)}&limit=${pageSize}&offset=${(page - 1) * pageSize}`;
  const rawSiteId = text(params.get("site_id"));
  const siteId = rawSiteId ? uuid(rawSiteId) : null;
  if (rawSiteId && !siteId) throw new Error("案場編號不正確。");
  if (siteId) path += `&site_id=eq.${siteId}`;
  const rawCustomerId = text(params.get("customer_id"));
  const customerId = rawCustomerId ? uuid(rawCustomerId) : null;
  if (rawCustomerId && !customerId) throw new Error("客戶編號不正確。");
  const type = monitoringDeviceType(params.get("type"));
  const brand = text(params.get("brand")).slice(0, 120);
  const model = text(params.get("model")).slice(0, 160);
  const cabinet = text(params.get("cabinet")).slice(0, 160);
  const building = text(params.get("building")).slice(0, 160), floor = text(params.get("floor")).slice(0, 40);
  if (customerId) {
    const scope = await monitoringCustomerScope(customerId);
    if (!scope.sites.length) {
      return {
        records: [],
        pagination: { page, page_size: pageSize, total: 0, page_count: 1 },
        query: { search, customer_id: customerId, type: type || "", brand, model, cabinet, building, floor, sort: sort || "updated", direction },
      };
    }
    path += `&site_id=in.(${scope.sites.map(row => row.id).join(",")})`;
  }
  if (type) path += `&device_type=eq.${type}`;
  if (brand) path += `&device_brand=eq.${encodeURIComponent(brand)}`;
  if (model) path += `&device_model=eq.${encodeURIComponent(model)}`;
  if (cabinet) path += `&cabinet=eq.${encodeURIComponent(cabinet)}`;
  // __blank__：只列出尚未填寫的設備，方便批次補資料。
  if (building) path += building === "__blank__" ? "&building_name=is.null" : `&building_name=eq.${encodeURIComponent(building)}`;
  if (floor) path += floor === "__blank__" ? "&floor=is.null" : `&floor=eq.${encodeURIComponent(floor)}`;
  const cable=text(params.get("cable")).slice(0,160);if(cable)path+=`&network_cable_no=eq.${encodeURIComponent(cable)}`;
  if (search) path += `&or=(device_no.ilike.*${encodeURIComponent(search)}*,device_name.ilike.*${encodeURIComponent(search)}*,ip_address.ilike.*${encodeURIComponent(search)}*,device_brand.ilike.*${encodeURIComponent(search)}*,device_model.ilike.*${encodeURIComponent(search)}*,cabinet.ilike.*${encodeURIComponent(search)}*,building_name.ilike.*${encodeURIComponent(search)}*,floor.ilike.*${encodeURIComponent(search)}*)`;
  const result = await getPage(path);
  return {
    records: await attachMonitoringDeviceDisplayData(result.records),
    pagination: { page, page_size: pageSize, total: result.total, page_count: Math.max(1, Math.ceil(result.total / pageSize)) },
    query: { search, customer_id: customerId || "", type: type || "", brand, model, cabinet, building, floor, sort: sort || "updated", direction },
  };
}
async function monitoringSiteFilter() {
  const services=await get("contract_service_types?code=eq.surveillance&select=id") as Row[];
  const sites=services.length?await getAll(`sites?contract_service_type_id=in.(${services.map(service=>service.id).join(",")})&select=id`):[];
  return sites.length?`site_id=in.(${sites.map(site=>site.id).join(",")})`:"site_id=is.null";
}
async function monitoringDeviceDetail(params: URLSearchParams) {
  const id = uuid(params.get("id"));
  if (!id) throw new Error("監控設備編號不正確。");
  const records = await get(`site_devices?id=eq.${id}&deleted_at=is.null&${await monitoringSiteFilter()}&select=${MONITORING_DEVICE_SELECT}&limit=1`) as Row[];
  if (records.length !== 1) throw new Error("找不到監控設備。");
  return { record: (await attachMonitoringDeviceDisplayData(records))[0] };
}
async function equipmentHistory(params: URLSearchParams, user: AppUser) {
  const sourceTable = text(params.get("source_table"));
  const sourceId = uuid(params.get("source_id"));
  if (!["site_devices","phone_systems","phone_extensions","phone_terminal_points"].includes(sourceTable) || !sourceId) {
    throw new Error("設備履歷來源資料不正確。");
  }
  const result=await privateReadRpc("get_equipment_history_v1", { p_source_table: sourceTable, p_source_id: sourceId }, user) as Row;
  if(sourceTable==="site_devices"&&Array.isArray(result.events)&&result.events.length){
    const ids=(result.events as Row[]).map(row=>uuid(row.id)).filter(Boolean);
    const extra=ids.length?await get(`maintenance_events?id=in.(${ids.join(",")})&select=id,worker_names_text,spreadsheet_import_id,spreadsheet_fields`) as Row[]:[];
    result.events=(result.events as Row[]).map(row=>({...row,...extra.find(item=>item.id===row.id)}));
  }
  return result;
}
// The legacy dialog RPC deliberately limits its page to 100 rows. Spreadsheet
// reads fetch all visible links so a 1,000-row import can be exported completely.
async function siteSpreadsheetHistory(sourceId:string,user:AppUser) {
  const existing=await equipmentHistory(new URLSearchParams({source_table:"site_devices",source_id:sourceId}),user);
  const equipment=existing.equipment as Row|null;
  if(!equipment)return {equipment:null,events:[],summary:{total:0,last_maintenance:null}};
  const links=await getAll(`maintenance_event_equipment?equipment_id=eq.${equipment.id}&select=event_id&order=event_id.asc`);
  const ids=[...new Set(links.map(row=>uuid(row.event_id)).filter((id):id is string=>!!id))];
  const events:Row[]=[],workers:Row[]=[];
  for(let offset=0;offset<ids.length;offset+=100){
    const selected=ids.slice(offset,offset+100).join(",");
    events.push(...await getAll(`maintenance_events?id=in.(${selected})&status=eq.active&select=id,work_log_id,service_id,event_type,occurred_at,description,cause,handling_process,result,notes,status,row_version,created_at,updated_at,worker_names_text,spreadsheet_import_id,spreadsheet_fields&order=id.asc`));
    workers.push(...await getAll(`maintenance_event_workers?event_id=in.(${selected})&select=event_id,user_id&order=event_id.asc,user_id.asc`));
  }
  const userIds=[...new Set(workers.map(row=>uuid(row.user_id)).filter((id):id is string=>!!id))],people:Row[]=[];
  for(let offset=0;offset<userIds.length;offset+=100)people.push(...await get(`app_users?id=in.(${userIds.slice(offset,offset+100).join(",")})&select=id,display_name`) as Row[]);
  const byUser=new Map(people.map(person=>[person.id,person]));
  const result=events.map<Row>(event=>({...event,workers:workers.filter(worker=>worker.event_id===event.id).map(worker=>byUser.get(worker.user_id)).filter(Boolean)}))
    .sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||""))||String(b.created_at).localeCompare(String(a.created_at)));
  return {equipment,events:result,summary:{total:result.length,last_maintenance:result.find(event=>event.occurred_at)?.occurred_at||null}};
}
async function phoneTerminalVersions(params:URLSearchParams) {
 const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("service_id")),versionId=uuid(params.get("id"));
 if(!customerId||!serviceId)throw new Error("請選擇客戶與電話承攬。");
 await ensurePhoneContract(customerId,serviceId);
 const records=await getAll(`phone_terminal_versions?customer_id=eq.${customerId}&service_id=eq.${serviceId}&select=*&order=version_no.desc${versionId?`&id=eq.${versionId}`:""}`);
 if(versionId&&records.length!==1)throw new Error("找不到此客戶的電話端子版本。");
 const creators=[...new Set(records.map(row=>uuid(row.created_by)).filter(Boolean))];
 const people=creators.length?await get(`app_users?id=in.(${creators.join(",")})&select=id,display_name`) as Row[]:[];
 return {records:records.map(row=>({...row,created_by_name:people.find(person=>person.id===row.created_by)?.display_name||"—"})),...versionId?{items:await getAll(`phone_terminal_version_items?version_id=eq.${versionId}&select=terminal_id,snapshot&order=terminal_id.asc`)}:{}};
}
async function monitoringDeviceOptions(user: AppUser, params=new URLSearchParams()) {
  const customerId=uuid(params.get("customer_id"));
  const services = await get("contract_service_types?code=eq.surveillance&is_active=eq.true&select=id&limit=1") as Row[];
  const serviceId = services.length ? uuid(services[0].id) : null;
  const [types, sites, filters, links] = await Promise.all([
    get("monitoring_device_types?is_active=eq.true&select=code,name,sort_order&order=sort_order.asc") as Promise<Row[]>,
    serviceId ? get(`sites?contract_service_type_id=eq.${serviceId}&status=neq.closed&select=id,site_code,site_name&order=site_code.asc`) as Promise<Row[]> : Promise.resolve([]),
    customerId ? privateReadRpc("monitoring_customer_filters_v1",{p_customer_id:customerId},user) : Promise.resolve({types:[],brands:[],models:[],cabinets:[],network_cables:[],buildings:[],floors:[]}),
    serviceId ? get(`customer_contract_services?is_active=eq.true&service_type_id=eq.${serviceId}&select=customer_id`) as Promise<Row[]> : Promise.resolve([]),
  ]);
  const customerIds = [...new Set(links.map(row => uuid(row.customer_id)).filter((value): value is string => !!value))];
  const customers = customerIds.length ? await get(`customers?id=in.(${customerIds.join(",")})&select=id,customer_code,customer_category,name&order=customer_code.asc`) as Row[] : [];
  return {
    types,
    sites,
    customers,
    filters,
    current_user: publicUser(user),
  };
}
async function monitoringDeviceDashboard(user: AppUser) {
  const [devices, imports] = await Promise.all([
    get(`site_devices?deleted_at=is.null&${await monitoringSiteFilter()}&select=${MONITORING_DEVICE_SELECT}`) as Promise<Row[]>,
    get("monitoring_device_imports?select=id,file_name,sheet_name,total_count,inserted_count,status,actor,created_at&order=created_at.desc&limit=5") as Promise<Row[]>,
  ]);
  const byType = Object.fromEntries(DEVICE_TYPES.map(type => [type, devices.filter(row => row.device_type === type).length]));
  return {
    summary: {
      total: devices.length,
      active: devices.filter(row => row.status === "active").length,
      maintenance: devices.filter(row => row.status === "maintenance").length,
      credential_configured: devices.filter(row => row.credential_configured === true).length,
      by_type: byType,
    },
    recent_devices: await attachMonitoringDeviceDisplayData([...devices].sort((a,b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0,5)),
    recent_imports: imports,
    current_user: publicUser(user),
  };
}
async function monitoringDeviceImports(params: URLSearchParams) {
  const id = uuid(params.get("id"));
  if (id) {
    const [imports, rows] = await Promise.all([
      get(`monitoring_device_imports?id=eq.${id}&select=id,file_name,sheet_name,total_count,inserted_count,status,actor,created_at&limit=1`) as Promise<Row[]>,
      get(`monitoring_device_import_rows?import_id=eq.${id}&select=id,source_row,device_id,sanitized_payload,created_at&order=source_row.asc`) as Promise<Row[]>,
    ]);
    if (imports.length !== 1) throw new Error("找不到匯入紀錄。");
    return { record: imports[0], rows: rows.map(row=>({...row,sanitized_payload:redactAuditValue(row.sanitized_payload)})) };
  }
  const page = Math.max(1, Math.floor(Number(params.get("page")) || 1));
  const pageSize = Math.min(100, Math.max(10, Math.floor(Number(params.get("page_size")) || 25)));
  const result = await getPage(`monitoring_device_imports?select=id,file_name,sheet_name,total_count,inserted_count,status,actor,created_at&order=created_at.desc&limit=${pageSize}&offset=${(page - 1) * pageSize}`);
  return { records: result.records, pagination: { page, page_size: pageSize, total: result.total, page_count: Math.max(1, Math.ceil(result.total / pageSize)) } };
}
async function createAccount(payload: Row, actor: AppUser, firstAdmin = false) {
  const name = username(payload.username), displayName = limited(payload.display_name,80), userRole = role(payload.role), pass = password(payload.password);
  if (!name || !displayName || !userRole || !pass) throw new Error("請輸入帳號、名稱、角色與至少 12 碼的密碼。");
  if (typeof payload.password_confirmation === "string" && payload.password !== payload.password_confirmation) throw new Error("兩次輸入的密碼不一致。");
  if (!firstAdmin) {if(actor.permissions)requirePermission(actor,"users","CREATE");else requireRole(actor,["admin"]);if(actor.role!=="admin"&&userRole==="admin")throw new Error("權限不足：只有管理員可以建立管理員帳號。");}
  if (firstAdmin && userRole !== "admin") throw new Error("首位帳號必須為管理者。");
  const existing = await get(`app_users?username=eq.${encodeURIComponent(name)}&select=id`) as Row[];
  if (existing.length) throw new Error("此帳號名稱已被使用。");
  const auth = await authApi("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email: internalEmail(name), password: pass, email_confirm: true }) });
  const created = await auth.json().catch(() => ({})) as { id?: string; user?: { id?: string }; message?: string };
  const authUserId = uuid(created.id ?? created.user?.id);
  if (!auth.ok || !authUserId) throw new Error(created.message || "建立登入帳號失敗。");
  try {
    const rows = await insert("app_users", { auth_user_id: authUserId, username: name, display_name: displayName, role: userRole, is_active: true, created_by: firstAdmin ? null : actor.id }) as AppUser[];
    const profile = rows[0];
    await insert("audit_logs", { entity_type: "app_user", entity_id: profile.id, action: "insert", after_data: { username: name, display_name: displayName, role: userRole }, source: "web", actor: firstAdmin ? name : actor.display_name });
  } catch (error) {
    await authApi(`/auth/v1/admin/users/${authUserId}`, { method: "DELETE" });
    throw error;
  }
}
async function login(payload: Row) {
  const name = username(payload.username), pass = typeof payload.password === "string" ? payload.password : "";
  if (!name || !pass) throw new Error("請輸入帳號與密碼。");
  const profiles = await get(`app_users?username=eq.${encodeURIComponent(name)}&is_active=eq.true&select=id,auth_user_id,username,display_name,role,is_active,row_version`) as AppUser[];
  if (profiles.length !== 1) throw new Error("帳號或密碼錯誤。");
  const response = await timedFetch(`${url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify({ email: internalEmail(name), password: pass }) }, "帳號登入");
  const session = await response.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_at?: number };
  if (!response.ok || !session.access_token) throw new Error("帳號或密碼錯誤。");
  return { session: { access_token: session.access_token, refresh_token: session.refresh_token ?? null, expires_at: session.expires_at ?? null }, user: await hydratePermissions(profiles[0]) };
}
async function updateAccount(payload: Row, actor: AppUser) {
  if(actor.permissions)requirePermission(actor,"users","UPDATE");else requireRole(actor,["admin"]);
  const id = uuid(payload.id), name = username(payload.username), displayName = limited(payload.display_name,80), userRole = role(payload.role), version = Number(payload.row_version), active = typeof payload.is_active === "boolean" ? payload.is_active : null;
  if (!id || !name || !displayName || !userRole || active === null || !Number.isInteger(version) || version < 1) throw new Error("帳號資料不完整。");
  const profiles = await get(`app_users?id=eq.${id}&deleted_at=is.null&select=id,auth_user_id,username,display_name,role,is_active,row_version`) as AppUser[];
  if (profiles.length !== 1) throw new Error("找不到帳號資料。");
  const target = profiles[0];
  if(actor.role!=="admin"&&(target.role==="admin"||userRole!==target.role))throw new Error("權限不足：只有管理員可以修改角色或管理員帳號。");
  if (target.id === actor.id && (!active || userRole !== target.role)) throw new Error("不可移除目前登入管理者的最高權限。");
  if (target.role === "admin" && target.is_active && (!active || userRole !== "admin")) {
    const admins = await get("app_users?role=eq.admin&is_active=eq.true&select=id") as Row[];
    if (admins.length <= 1) throw new Error("系統至少必須保留一位啟用中的管理者。");
  }
  if (name !== target.username) {
    const duplicates = await get(`app_users?username=eq.${encodeURIComponent(name)}&id=neq.${id}&select=id`) as Row[];
    if (duplicates.length) throw new Error("此帳號名稱已被使用。");
  }
  const passwordRequested = payload.password !== "" && payload.password !== undefined;
  const maybePassword = passwordRequested ? password(payload.password) : null;
  if (passwordRequested && !maybePassword) throw new Error("新密碼至少需 12 碼。");
  if (passwordRequested && payload.password !== payload.password_confirmation) throw new Error("兩次輸入的新密碼不一致。");
  const response = await db(`app_users?id=eq.${id}&row_version=eq.${version}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ username: name, display_name: displayName, role: userRole, is_active: active }) });
  const rows = response.ok ? await response.json() as AppUser[] : [];
  if (rows.length !== 1) throw new Error("帳號已被其他管理者更新，請重新載入後再修改。");
  if (name !== target.username || maybePassword) {
    const authPatch: Row = {};
    if (name !== target.username) { authPatch.email = internalEmail(name); authPatch.email_confirm = true; }
    if (maybePassword) authPatch.password = maybePassword;
    const changed = await authApi(`/auth/v1/admin/users/${target.auth_user_id}`, { method: "PUT", body: JSON.stringify(authPatch) });
    if (!changed.ok) {
      await db(`app_users?id=eq.${id}&row_version=eq.${rows[0].row_version}`, { method: "PATCH", body: JSON.stringify({ username: target.username, display_name: target.display_name, role: target.role, is_active: target.is_active }) });
      throw new Error("登入帳號或密碼更新失敗，使用者資料已回復原值。");
    }
  }
  await insert("audit_logs", { entity_type: "app_user", entity_id: target.id, action: "update", before_data: { username: target.username, display_name: target.display_name, role: target.role, is_active: target.is_active }, after_data: { username: name, display_name: displayName, role: userRole, is_active: active, password_changed: !!maybePassword }, source: "web", actor: actor.display_name });
}
async function deleteAccount(payload: Row, actor: AppUser) {
  if(actor.permissions)requirePermission(actor,"users","DELETE");else requireRole(actor,["admin"]);
  const id = uuid(payload.id);
  if (!id) throw new Error("帳號資料不正確。");
  if (id === actor.id) throw new Error("不可刪除目前登入的管理者帳號。");
  const profiles = await get(`app_users?id=eq.${id}&deleted_at=is.null&select=id,auth_user_id,username,display_name,role,is_active,row_version`) as AppUser[];
  if (profiles.length !== 1) throw new Error("找不到帳號資料。");
  const target = profiles[0];
  if(actor.role!=="admin"&&target.role==="admin")throw new Error("權限不足：只有管理員可以刪除管理員帳號。");
  if (target.role === "admin" && target.is_active) {
    const admins = await get("app_users?role=eq.admin&is_active=eq.true&select=id") as Row[];
    if (admins.length <= 1) throw new Error("系統至少必須保留一位啟用中的管理者。");
  }
  // 已有紀錄參照的帳號不能真正刪除（會切斷歷史）：資料庫改為停用並標記刪除，並封鎖登入帳號；沒有紀錄的帳號照常刪除。
  const retire = await rpc("retire_app_user_v1", { p_actor_user_id: actor.id, p_user_id: target.id }) as Row;
  if (retire.retired) {
    const banned = await authApi(`/auth/v1/admin/users/${target.auth_user_id}`, { method: "PUT", body: JSON.stringify({ ban_duration: "876000h" }) });
    await insert("audit_logs", { entity_type: "app_user", entity_id: target.id, action: "delete", before_data: { username: target.username, display_name: target.display_name, role: target.role, is_active: target.is_active }, after_data: { retired: true, is_active: false, login_banned: banned.ok, reason: "historical references kept" }, source: "web", actor: actor.display_name });
    return { retired: true, login_banned: banned.ok };
  }
  await insert("audit_logs", { entity_type: "app_user", entity_id: target.id, action: "delete", before_data: { username: target.username, display_name: target.display_name, role: target.role }, source: "web", actor: actor.display_name });
  const response = await authApi(`/auth/v1/admin/users/${target.auth_user_id}`, { method: "DELETE" });
  if (!response.ok) throw new Error("刪除帳號失敗。");
  return { retired: false };
}
// 案場承攬設備（非監控承攬項目）的詳細欄位：以 Excel 範本的穩定欄位代碼對應 site_devices 欄位，只處理有送出的欄位。
// 帳號與密碼仍由加密帳密流程管理，不在此更新；自訂範本欄位存於 spreadsheet_fields。
const SITE_DEVICE_STATUSES=["planned","installed","tested","active","inactive","maintenance"];
const SITE_DEVICE_TEXT:Record<string,[number,string]>={device_brand:[120,"品牌"],device_model:[160,"型號"],access_station_no:[80,"站號"],network_cable_no:[120,"網路線號"],cabinet:[160,"機櫃"],
  details:[4000,"詳細資料"],notes:[4000,"備註"],serial_number:[160,"序號"],equipment_type:[160,"設備類型"]};
// 建築物、樓層：只處理有送出的欄位；連續空白併成一個，樓層存成半形大寫（與資料庫 site_device_location_v1 相同）。
const SITE_DEVICE_LOCATION:Record<string,[number,string]>={building_name:[160,"建築物"],floor:[40,"樓層"]};
function siteDeviceLocation(values: Row) {
  // 設置區域已停用：更新前開啟的舊畫面仍送出內容時拒絕，避免內容無聲消失。
  if(text(values.installation_location))throw new Error("「設置區域」已停用，請重新整理頁面，改填建築物、樓層或備註。");
  const row:Row={};
  for(const [key,[max,label]] of Object.entries(SITE_DEVICE_LOCATION)){
    if(!Object.prototype.hasOwnProperty.call(values,key))continue;
    const raw=values[key];if(raw!==null&&raw!==undefined&&typeof raw!=="string")throw new Error(`${label}格式不正確。`);
    let value=text(raw).replace(/\s+/g," ").trim();if(key==="floor")value=value.normalize("NFKC").toUpperCase();
    if(value.length>max||/[\u0000-\u001f\u007f]/.test(value))throw new Error(`${label}最多 ${max} 字，且不可含控制字元。`);
    row[key]=value||null;
  }
  return row;
}
const SITE_DEVICE_INTEGER:Record<string,[number,number,string]>={http_port:[1,65535,"連接埠"],resolution_width:[1,16384,"解析度（寬）"],resolution_height:[1,16384,"解析度（高）"],fps:[1,240,"FPS"]};
function siteDeviceDetailInput(values: Row) {
  const row:Row=siteDeviceLocation(values),has=(key:string)=>Object.prototype.hasOwnProperty.call(values,key),fail=(label:string)=>{throw new Error(`${label}格式不正確。`);};
  for(const [key,[max,label]] of Object.entries(SITE_DEVICE_TEXT))if(has(key)){const value=nullable(values[key],max);if(value===null)fail(label);row[key]=value||null;}
  for(const [key,[min,max,label]] of Object.entries(SITE_DEVICE_INTEGER))if(has(key)){const raw=text(values[key]),value=Number(raw);if(raw&&(!Number.isInteger(value)||value<min||value>max))fail(label);row[key]=raw?value:null;}
  if(has("ip_address")){const value=ipAddress(values.ip_address);if(value===null)fail("IP 位址");row.ip_address=value||null;}
  if(has("supports_audio")){const raw=values.supports_audio;row.supports_audio=raw===null||raw===""?null:raw===true||raw==="true"?true:raw===false||raw==="false"?false:fail("支援音訊");}
  for(const [key,label] of [["installed_on","安裝日期"],["warranty_end_on","保固到期日"]] as const)if(has(key)){
    const raw=text(values[key]);if(!raw){row[key]=null;continue;}
    const value=date(raw),day=value?new Date(value+"T00:00:00Z"):null;if(!value||!day||Number.isNaN(day.getTime())||day.toISOString().slice(0,10)!==value)fail(label);row[key]=value;
  }
  if(has("manual_url")){const value=nullable(values.manual_url,1000);if(value===null||(value&&!/^https?:\/\/\S+$/i.test(value)))fail("說明書網址");row.manual_url=value||null;}
  if(has("spreadsheet_fields")){
    const fields=values.spreadsheet_fields;
    if(!fields||typeof fields!=="object"||Array.isArray(fields)||Object.keys(fields).length>50)fail("自訂欄位");
    const result:Record<string,string>={};
    for(const [key,value] of Object.entries(fields as Row)){
      if(!key.trim()||key.length>120||/[\u0000-\u001f]/.test(key)||/password|passwd|密碼|帳密|secret|token|api.?key/i.test(key)||["__proto__","constructor","prototype"].includes(key.toLowerCase())||(value!==null&&typeof value!=="string")||String(value??"").length>4000)fail("自訂欄位");
      result[key]=String(value??"").trim();
    }
    row.spreadsheet_fields=result;
  }
  return row;
}
// 自訂欄位以送出的鍵覆蓋，空白代表清除；未送出的鍵（例如範本後來移除的欄位）保留，避免調整範本造成資料遺失。
function mergeSpreadsheetFields(current: unknown, next: Record<string,string>) {
  const merged:Record<string,string>={...(current&&typeof current==="object"&&!Array.isArray(current)?current as Record<string,string>:{})};
  for(const [key,value] of Object.entries(next)){if(value)merged[key]=value;else delete merged[key];}
  return merged;
}
function monitoringDeviceInput(payload: Row) {
  const values=monitoringImportInput(payload),status=text(payload.status)||"active",audio=payload.supports_audio;
  if(!SITE_DEVICE_STATUSES.includes(status))throw new Error("設備狀態不正確。");
  const supportsAudio=audio===null||audio===undefined||audio===""?null:audio===true||audio==="true"?true:audio===false||audio==="false"?false:undefined;
  if(supportsAudio===undefined)throw new Error("音訊欄位不正確。");
  return {...values,...siteDeviceLocation(payload),status,supports_audio:supportsAudio};
}
function monitoringImportInput(payload: Row) {
  const deviceName=limited(payload.device_name,160),address=ipAddress(payload.ip_address),type=monitoringDeviceType(payload.device_type);
  const cable=nullable(payload.network_cable_no,120),cabinet=nullable(payload.cabinet,160),brand=limited(payload.device_brand,120),model=limited(payload.device_model,160),details=nullable(payload.details,4000),manualUrl=httpUrl(payload.manual_url);
  const port=payload.http_port===null||payload.http_port===undefined||payload.http_port===""?null:Number(payload.http_port);
  if(!deviceName||address===null||!type||cable===null||cabinet===null||!brand||!model||details===null||manualUrl===null||(port!==null&&(!Number.isInteger(port)||port<1||port>65535)))throw new Error("請完整填寫有效的監控設備匯入資料。");
  return {device_name:deviceName,ip_address:address,device_type:type,network_cable_no:cable||null,cabinet:cabinet||null,device_brand:brand,device_model:model,details:details||null,http_port:port,manual_url:manualUrl||null,status:"active"};
}
function maintenanceEventsInput(value: unknown) {
  if (!Array.isArray(value) || value.length > 20) throw new Error("設備維修事件必須是 0 至 20 筆。");
  return value.map((candidate,index) => {
    const row = candidate && typeof candidate === "object" && !Array.isArray(candidate) ? candidate as Row : null;
    if (!row) throw new Error(`第 ${index+1} 筆設備維修事件格式不正確。`);
    const id = text(row.id) ? uuid(row.id) : null;
    const rowVersion = id ? Number(row.row_version) : null;
    const categoryId = text(row.inventory_category_id) ? uuid(row.inventory_category_id) : null;
    const inventoryItemId = text(row.inventory_item_id) ? uuid(row.inventory_item_id) : null;
    if ((row.inventory_category_id != null && row.inventory_category_id !== "" && !categoryId) || (row.inventory_item_id != null && row.inventory_item_id !== "" && !inventoryItemId)
      || (inventoryItemId && !categoryId)) throw new Error(`第 ${index+1} 筆維修明細：請先選擇有效的設備種類與品項。`);
    const serviceId = uuid(row.service_id);
    const occurredAt = date(row.occurred_at);
    const eventType = text(row.event_type).toUpperCase();
    const validEventType = MAINTENANCE_EVENT_TYPES.includes(eventType as typeof MAINTENANCE_EVENT_TYPES[number])
      || (id && LEGACY_MAINTENANCE_EVENT_TYPES.includes(eventType as typeof LEGACY_MAINTENANCE_EVENT_TYPES[number]));
    const description = limited(row.description,4000);
    const result = limited(row.result,2000);
    const cause = nullable(row.cause,2000);
    const handlingProcess = nullable(row.handling_process,2000);
    const notes = nullable(row.notes,2000);
    const pending = nullable(row.pending_content,2000);
    const clientKey = row.client_key === undefined ? null : uuid(row.client_key);
    if ((row.client_key !== undefined && !clientKey) || (row.pending_content !== undefined && (typeof row.pending_content !== "string" || pending === null))) throw new Error(`第 ${index+1} 筆未完成內容或事件識別碼不正確。`);
    const equipmentIds = Array.isArray(row.equipment_ids) ? row.equipment_ids.map(uuid) : [];
    const workerIds = Array.isArray(row.worker_user_ids) ? row.worker_user_ids.map(uuid) : [];
    if ((text(row.id) && !id) || (id && (!Number.isInteger(rowVersion) || Number(rowVersion) < 1)) || !serviceId || !occurredAt
      || !validEventType || !description || !result
      || cause === null || handlingProcess === null || notes === null || (row.equipment_ids !== undefined && !Array.isArray(row.equipment_ids))
      || (row.worker_user_ids !== undefined && !Array.isArray(row.worker_user_ids)) || equipmentIds.length > 100 || equipmentIds.some(item => !item)
      || new Set(equipmentIds).size !== equipmentIds.length || workerIds.length > 30 || workerIds.some(item => !item)
      || new Set(workerIds).size !== workerIds.length) {
      throw new Error(`第 ${index+1} 筆設備維修事件內容、設備或處理人員不完整。`);
    }
    return {
      ...(Object.prototype.hasOwnProperty.call(row,"inventory_category_id") ? {inventory_category_id:categoryId} : {}),
      ...(Object.prototype.hasOwnProperty.call(row,"inventory_item_id") ? {inventory_item_id:inventoryItemId} : {}),
      ...(Object.prototype.hasOwnProperty.call(row,"handling_process") ? {handling_process:handlingProcess || null} : {}),
      id, row_version: rowVersion, service_id: serviceId, occurred_at: occurredAt, event_type: eventType,
      description, cause: cause || null, result,
      ...(Object.prototype.hasOwnProperty.call(row,"notes") ? {notes:notes || null} : {}),
      ...(row.pending_content !== undefined ? {pending_content:pending} : {}),
      ...(clientKey ? {client_key:clientKey} : {}), equipment_ids: equipmentIds, worker_user_ids: workerIds };
  });
}

async function change(operation: string, payload: Row, user: AppUser | null) {
  if(operation==="save_site_spreadsheet_template"){
    if(!user)throw Error("請先登入。");
    return saveSiteSpreadsheetTemplate(payload,user);
  }
  if(operation==="import_site_spreadsheet"){
    if(!user)throw Error("請先登入。");
    return importSiteSpreadsheet(payload,user);
  }
  // 案場圖面：登記已寫入 NAS 的圖面、修改／刪除（封存）／還原。設備權限、客戶私有範圍、NAS 路徑與版本由資料庫函式在同一交易內檢查。
  if(operation==="create_site_drawing_batch"||operation==="manage_site_drawing"||operation==="manage_site_construction_view"){
    if(!user)throw Error("請先登入。");
    if(user.project_scoped)throw new Error("您的帳號沒有執行此操作的權限。");
    requirePermission(user,"site");
    if(operation==="create_site_drawing_batch"){
      const customerId=uuid(payload.customer_id),serviceId=uuid(payload.service_id);
      if(!customerId||!serviceId||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>30)throw new Error("圖面缺少客戶、承攬內容或檔案資料。");
      return rpc("register_site_drawings_v1",{p_actor_user_id:user.id,p_customer_id:customerId,p_service_id:serviceId,p_rows:payload.rows});
    }
    if(!uuid(payload.id)||!Number.isInteger(payload.row_version)||!["update","archive","restore"].includes(text(payload.action)))throw new Error("請重新讀取圖面後再操作。");
    // ERP 同步的圖面：修改只影響案場顯示，刪除只在案場移除（可還原），ERP 原圖不變。
    if(operation==="manage_site_construction_view")return rpc("manage_site_construction_view_v1",{p_actor_user_id:user.id,p_view_id:payload.id,p_payload:payload});
    return rpc("manage_site_drawing_v1",{p_actor_user_id:user.id,p_asset_id:payload.id,p_payload:payload});
  }
  if(operation==="set_construction_item_completed"){
    if(!uuid(payload.id)||!Number.isInteger(payload.row_version)||typeof payload.is_completed!=="boolean")throw new Error("施工子項目或版本不正確。");
    return rpc("set_construction_item_completed_v1",{p_actor_user_id:user!.id,p_item_id:uuid(payload.id),p_row_version:payload.row_version,p_completed:payload.is_completed});
  }
  if(operation==="save_construction_plan"||operation==="delete_construction_plan"){
    if(!hasConstructionPermission(user!,'construction_plans',operation==='delete_construction_plan'?'DELETE':payload.row_version?'UPDATE':'CREATE'))throw new Error('沒有施工規劃操作權限。');
    if(!uuid(payload.id))throw new Error("施工規劃編號不正確。");
    return rpc("save_construction_plan_v1",{p_actor_user_id:user!.id,p_payload:payload,p_delete:operation==="delete_construction_plan"});
  }
  if(operation==="save_construction_roster"){
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    if(!uuid(payload.plan_id)||!Array.isArray(payload.points)||!payload.versions)throw Error("請重新核對清冊資料。");
    return rpc("save_construction_roster_v1",{p_actor_user_id:user.id,p_plan_id:payload.plan_id,p_payload:payload});
  }
  if(operation==="batch_construction_roster"){
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    if(!uuid(payload.project_id)||!Array.isArray(payload.plans)||!payload.plans.every(uuid)||!Array.isArray(payload.points)||!payload.versions||(payload.assign_item_id&&!uuid(payload.assign_item_id)))throw Error("請重新核對批次建立的設備資料。");
    return rpc("batch_construction_roster_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:payload});
  }
  if(operation==="assign_construction_item_equipment"){
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    if(!uuid(payload.item_id)||!Number.isInteger(payload.row_version)||!(payload.codes===null||Array.isArray(payload.codes)&&payload.codes.every((code:unknown)=>typeof code==="string")))throw Error("請重新核對子項目與設備。");
    return rpc("assign_construction_item_equipment_v1",{p_actor_user_id:user.id,p_item_id:payload.item_id,p_payload:{row_version:payload.row_version,codes:payload.codes}});
  }
  if(operation==="transfer_construction_equipment"){
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    if(!uuid(payload.project_id)||!uuid(payload.from_plan_id)||!uuid(payload.to_plan_id)||(payload.to_item_id&&!uuid(payload.to_item_id))||!Array.isArray(payload.codes)||!payload.codes.every((code:unknown)=>typeof code==="string"))throw Error("請重新核對要轉移的設備。");
    return rpc("transfer_construction_equipment_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{from_plan_id:payload.from_plan_id,to_plan_id:payload.to_plan_id,to_item_id:payload.to_item_id||null,codes:payload.codes}});
  }
  if(operation==="sync_construction_roster_site"){
    // 清冊同步到案場承攬系統：預覽（dry_run）與寫入共用同一函式；案場承攬權限與可同步的承攬項目由資料庫判斷。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    const mapping=payload.mapping??{};
    const validMapping=mapping&&typeof mapping==="object"&&!Array.isArray(mapping)&&Object.keys(mapping).length<=200
      &&Object.entries(mapping as Row).every(([type,service])=>type.length<=160&&(service===null||!!uuid(service)));
    // codes：只同步勾選的設備；未提供時處理全部設備（相容舊版畫面）。
    const codes=payload.codes??null;
    const validCodes=codes===null||Array.isArray(codes)&&codes.length<=5000&&codes.every((code:unknown)=>typeof code==="string"&&code.length>=1&&code.length<=80);
    if(!uuid(payload.project_id)||typeof payload.dry_run!=="boolean"||!validMapping||!validCodes)throw Error("請重新核對同步設定。");
    return rpc("sync_construction_roster_site_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{dry_run:payload.dry_run,mapping,...(codes?{codes}:{})}});
  }
  if(operation==="rename_construction_equipment"){
    // 修改設備編號：同步更新此案各施工規劃清冊、子項目指派、工程圖定位，以及由本案同步到案場承攬系統的設備；權限與版本由資料庫判斷。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    const versions=payload.versions;
    if(!uuid(payload.project_id)||typeof payload.from!=="string"||typeof payload.to!=="string"||payload.from.length>80||payload.to.length>80
      ||!versions||typeof versions!=="object"||Array.isArray(versions)||(payload.reason!=null&&(typeof payload.reason!=="string"||payload.reason.length>500)))throw Error("請重新核對要修改的設備編號。");
    return rpc("rename_construction_equipment_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{from:payload.from,to:payload.to,versions,reason:payload.reason??null}});
  }
  if(operation==="save_construction_equipment_type"){
    // 設備類型縮寫（編號開頭）維護：各工作內容共用；限定工作內容的角色、重複與版本由資料庫判斷。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有維護設備類型縮寫的權限。");
    if(payload.id!=null&&(!uuid(payload.id)||!Number.isInteger(payload.row_version)))throw Error("請重新核對設備類型縮寫。");
    return rpc("save_construction_equipment_type_v1",{p_actor_user_id:user.id,p_payload:{...(payload.id!=null?{id:payload.id,row_version:payload.row_version}:{}),
      name:text(payload.name),code_prefix:text(payload.code_prefix),basis:text(payload.basis),is_standard:payload.is_standard===true,is_active:payload.is_active!==false}});
  }
  if(operation==="save_construction_cable_links"){
    // 線路新增、修改、刪除：端點、權限與版本由資料庫判斷（須能管理此案清冊）。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊與線路的權限。");
    const links=payload.links??[],remove=payload.delete??[];
    if(!uuid(payload.project_id)||!Array.isArray(links)||!Array.isArray(remove)||links.length+remove.length<1||links.length+remove.length>1000
      ||![...links,...remove].every(row=>row&&typeof row==="object"&&!Array.isArray(row))||JSON.stringify(payload).length>2_000_000)throw Error("請重新核對線路資料。");
    return rpc("save_construction_cable_links_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{links,delete:remove}});
  }
  if(operation==="save_construction_equipment_specs"){
    // 設備規格（耗電、PoE 預算、連接埠、機櫃容量）：設備須為此案清冊設備；權限與版本由資料庫判斷。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    const specs=payload.specs;
    if(!uuid(payload.project_id)||!Array.isArray(specs)||specs.length<1||specs.length>1000
      ||!specs.every((row:unknown)=>row&&typeof row==="object"&&!Array.isArray(row))||JSON.stringify(specs).length>1_000_000)throw Error("請重新核對設備規格。");
    return rpc("save_construction_equipment_specs_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{specs}});
  }
  if(operation==="save_construction_riser_layout"){
    // 昇位圖手動版面（各元件位移）：整份覆寫並檢查版本。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    const overrides=payload.overrides;
    if(!uuid(payload.project_id)||!overrides||typeof overrides!=="object"||Array.isArray(overrides)||JSON.stringify(overrides).length>200_000
      ||!(payload.row_version===null||Number.isInteger(payload.row_version)))throw Error("請重新核對版面調整資料。");
    return rpc("save_construction_riser_layout_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{overrides,row_version:payload.row_version}});
  }
  if(operation==="save_construction_riser_version"){
    // 儲存圖面版本（草稿）：保存當時的 SVG 快照與資料摘要。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    const svg=payload.svg,summary=payload.data_summary??{};
    if(!uuid(payload.project_id)||typeof svg!=="string"||!svg.startsWith("<svg")||new TextEncoder().encode(svg).length>1_500_000
      ||typeof payload.title!=="string"||!["A4","A3","A2"].includes(payload.paper)||(payload.note!=null&&typeof payload.note!=="string")
      ||!summary||typeof summary!=="object"||Array.isArray(summary)||JSON.stringify(summary).length>20_000)throw Error("請重新核對圖面版本資料（圖面最大 1.5 MB）。");
    return rpc("save_construction_riser_version_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{svg,title:payload.title,paper:payload.paper,note:payload.note??null,data_summary:summary}});
  }
  if(operation==="sync_construction_site_views"){
    // 工程圖、昇位圖、系統拓樸同步到案場承攬系統：以送出的勾選為準（未勾選的移除）；清冊管理與案場承攬權限由資料庫判斷。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    const drawings=payload.drawings,version=(value:unknown)=>value===null||value===undefined?null:uuid(value);
    const validVersion=(value:unknown)=>value===null||value===undefined||!!uuid(value);
    if(!uuid(payload.project_id)||!uuid(payload.service_id)||!Array.isArray(drawings)||drawings.length>500||!drawings.every((id:unknown)=>!!uuid(id))
      ||!validVersion(payload.riser_version_id)||!validVersion(payload.topology_version_id))throw Error("請重新核對要同步的圖面。");
    return rpc("sync_construction_site_views_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{service_id:payload.service_id,drawings,
      riser_version_id:version(payload.riser_version_id),topology_version_id:version(payload.topology_version_id)}});
  }
  if(operation==="approve_construction_riser_version"){
    // 核定圖面版本：核定後不可修改或刪除。
    if(!user || !hasConstructionPermission(user,'construction_plans','UPDATE'))throw Error("沒有管理設備清冊的權限。");
    if(!uuid(payload.project_id)||!uuid(payload.version_id))throw Error("圖面版本不正確。");
    return rpc("approve_construction_riser_version_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{id:payload.version_id}});
  }
  if(operation==="assign_construction_drawing_equipment"){
    if(!uuid(payload.asset_id)||!Number.isInteger(payload.row_version)||!(payload.codes===null||Array.isArray(payload.codes)&&payload.codes.every((code:unknown)=>typeof code==="string")))throw new Error("請重新讀取工程圖。");
    return rpc("assign_construction_drawing_equipment_v1",{p_actor_user_id:user!.id,p_asset_id:payload.asset_id,p_payload:{row_version:payload.row_version,codes:payload.codes}});
  }
  if(operation==="manage_construction_drawing"){
    if(!uuid(payload.asset_id)||!Number.isInteger(payload.row_version)||!(payload.action==="update"||payload.action==="archive"))throw new Error("請重新讀取工程圖。");
    return rpc("manage_construction_drawing_v1",{p_actor_user_id:user!.id,p_asset_id:payload.asset_id,p_payload:payload});
  }
  if(operation==="save_construction_equipment_progress"){
    // 設備進度批次更新：存為設備進度紀錄（不建立工作日誌）；權限、版本與每格檢查由資料庫函式在同一交易內完成。
    const plans=payload.plans;
    if(!user||!uuid(payload.project_id)||!uuid(payload.request_id)||!["work_log","drawing"].includes(text(payload.source))
      ||(payload.source==="work_log"&&!uuid(payload.source_log_id))||(payload.source==="drawing"&&!date(payload.log_date))
      ||!Array.isArray(plans)||plans.length<1||plans.length>50
      ||plans.some((p:unknown)=>{const row=p as Row;return !row||typeof row!=="object"||!uuid(row.plan_id)||!Array.isArray(row.changes)||row.changes.length<1||row.changes.length>2000
        ||(row.changes as unknown[]).some(c=>{const cell=c as Row;return !cell||typeof cell!=="object"||typeof cell.code!=="string"||!uuid(cell.item)||!["pending","working","done","na"].includes(text(cell.status))||(cell.before!==undefined&&cell.before!==null&&!["pending","working","done","na"].includes(text(cell.before)));});}))
      throw new Error("請重新開啟設備進度視窗後再儲存。");
    return rpc("save_construction_equipment_progress_v1",{p_actor_user_id:user.id,p_project_id:payload.project_id,p_payload:{request_id:payload.request_id,source:payload.source,source_log_id:payload.source_log_id??null,log_date:payload.log_date??null,
      plans:plans.map((p:unknown)=>{const row=p as Row;return {plan_id:row.plan_id,changes:(row.changes as Row[]).map(c=>({code:c.code,item:c.item,status:c.status,...(c.before?{before:c.before}:{})}))};})}});
  }
  if(operation==="import_construction_matrix"){
    if(!uuid(payload.plan_id)||!uuid(payload.request_id)||!Number.isInteger(payload.row_version))throw new Error("請重新核對施工規劃與匯入版本。");
    return rpc("import_construction_matrix_v1",{p_actor_user_id:user!.id,p_plan_id:payload.plan_id,p_payload:payload});
  }
  if(operation==="save_construction_drawing_marker"){
    if(!uuid(payload.asset_id)||typeof payload.code!=="string"||typeof payload.sha256!=="string")throw new Error("請指定工程圖及設備編號。");
    return rpc("save_construction_drawing_marker_v1",{p_actor_user_id:user!.id,p_asset_id:payload.asset_id,p_sha256:payload.sha256,p_code:payload.code,p_expected:payload.expected??null,p_position:payload.position??null});
  }
  if(operation==="create_construction_drawing_batch"){
    const planId=uuid(payload.construction_plan_id),projectId=uuid(payload.project_id),customerId=uuid(payload.customer_id),serviceId=uuid(payload.contract_service_type_id);
    if(!planId||!projectId||!customerId||!serviceId||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>30||payload.work_log_id)throw new Error("工程圖缺少施工規劃、承攬內容或工作內容資料。");
    const context=await rpc("construction_drawing_upload_context_v1",{p_actor_user_id:user!.id,p_plan_id:planId,p_service_type_id:serviceId}) as Row;
    if(context.project_id!==projectId||context.customer_id!==customerId)throw new Error("工程圖與施工規劃、客戶或工作內容不相符。");
    return rpc("register_construction_drawings_v1",{p_actor_user_id:user!.id,p_plan_id:planId,p_service_type_id:serviceId,p_rows:payload.rows});
  }
  if(operation==="upsert_customer_project_work_log"){
    if(payload.construction_plan_id&&!uuid(payload.construction_plan_id))throw new Error("施工規劃編號不正確。");
    if(uuid(payload.id)){
      const records=await get(`site_work_logs?id=eq.${uuid(payload.id)}&select=*`) as Row[];
      const plan=records[0]?.construction_plan_id;
      if(plan&&!payload.construction_plan_id)payload={...payload,construction_plan_id:plan};
    }
  }
  await enforceWorkLogScope(user!,operation,payload);
  if(operation==="delete_app_role"){requireRole(user,["admin"]);return rpc("delete_app_role_v1",{p_actor_user_id:user!.id,p_code:role(payload.code),p_row_version:payload.row_version??null});}
  if(operation==="save_app_role"){requireRole(user,["admin"]);return rpc("save_app_role_v1",{p_actor_user_id:user!.id,p_code:role(payload.code),p_name:limited(payload.name,80),p_project_scoped:payload.project_scoped===true,p_row_version:payload.row_version??null,p_permissions:payload.permissions});}
  if(operation==="save_user_project_access"){requireRole(user,["admin"]);return rpc("save_user_project_access_v1",{p_actor_user_id:user!.id,p_user_id:uuid(payload.user_id),p_row_version:Number(payload.row_version),p_grants:payload.grants});}
  if(operation==="create_phone_terminal_version") {requireOperation(user,operation,payload,["admin","operator"]);return rpc("create_phone_terminal_version_v1",{p_customer_id:uuid(payload.customer_id),p_service_id:uuid(payload.service_id),p_name:limited(payload.name,120),p_effective_date:date(payload.effective_date),p_note:nullable(payload.note,2000),p_actor_user_id:user!.id});}
  const actor = user?.username || "site-owner";
  const meta = { source: "web", updated_by: actor };
  if (operation === "upsert_monitoring_device") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const values = monitoringDeviceInput(payload);
    const id = text(payload.id) ? uuid(payload.id) : null;
    const rowVersion = id ? Number(payload.row_version) : null;
    if ((text(payload.id) && !id) || (id && (!Number.isInteger(rowVersion) || Number(rowVersion) < 1))) throw new Error("監控設備或版本不正確。");
    const credentialRequested = typeof payload.login_username === "string" || typeof payload.login_password === "string";
    if (credentialRequested) { if(user?.permissions)requirePermission(user,"credentials","UPDATE");else requireRole(user,["admin"]); }
    const credential = credentialRequested ? await deviceCredentialEnvelope(payload.login_username, payload.login_password) : null;
    const customerId=uuid(payload.customer_id);
    if(!customerId)throw new Error("請選擇有效客戶。");
    return rpc("save_monitoring_device_v4",{p_id:id,p_row_version:rowVersion,p_customer_id:customerId,p_values:values,p_credential:credential,p_actor_user_id:user!.id});
  }
  if(operation === "batch_update_monitoring_devices") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const customerId=uuid(payload.customer_id),patch=payload.patch;
    if(!customerId||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>200||!patch||typeof patch!=="object"||Array.isArray(patch))throw new Error("請選擇客戶、1 至 200 筆設備與修改欄位。");
    const rows=payload.rows.map(candidate=>{const row=candidate as Row;const id=uuid(row?.id),version=Number(row?.row_version);if(!id||!Number.isInteger(version)||version<1)throw new Error("設備編號或版本不正確。");return{id,row_version:version};});
    if(new Set(rows.map(row=>row.id)).size!==rows.length)throw new Error("設備清單不可重複。");
    const fields=Object.keys(patch),allowed=["device_type","device_brand","device_model","network_cable_no","cabinet","building_name","floor","http_port","supports_audio","status","manual_url","details"];
    if(!fields.length||fields.some(field=>!allowed.includes(field)))throw new Error("請勾選有效的批次修改欄位。");
    const normalized=monitoringDeviceInput({device_name:"批次修改",device_type:"camera",device_brand:"未修改",device_model:"未修改",...patch as Row});
    const values=Object.fromEntries(fields.map(field=>[field,normalized[field as keyof typeof normalized]]));
    return rpc("batch_update_monitoring_devices_v1",{p_customer_id:customerId,p_rows:rows,p_patch:values,p_actor_user_id:user!.id});
  }
  if (operation === "delete_monitoring_device") {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("監控設備或版本不正確。");
    return rpc("delete_monitoring_device_v1",{p_id:id,p_row_version:rowVersion,p_actor:actor});
  }
  // 監控以外承攬內容的設備：批次修改與批次刪除（每次 1～200 台，整批成功或整批取消；權限、範圍、版本由資料庫再次檢查）。
  if(operation==="batch_update_site_devices"||operation==="batch_delete_site_devices") {
    requireOperation(user,operation,payload,operation==="batch_delete_site_devices"?["admin"]:["admin","operator"]);
    const customerId=uuid(payload.customer_id),serviceId=uuid(payload.contract_service_type_id);
    if(!customerId||!serviceId||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>200)throw new Error("請選擇客戶、承攬內容與 1 至 200 台設備。");
    const rows=payload.rows.map(candidate=>{const row=candidate as Row,id=uuid(row?.id),version=Number(row?.row_version);if(!id||!Number.isInteger(version)||version<1)throw new Error("設備編號或版本不正確。");return{id,row_version:version};});
    if(new Set(rows.map(row=>row.id)).size!==rows.length)throw new Error("設備清單不可重複。");
    if(operation==="batch_delete_site_devices")return rpc("batch_delete_site_devices_v1",{p_customer_id:customerId,p_service_id:serviceId,p_rows:rows,p_actor_user_id:user!.id});
    const patch=payload.patch;
    if(!patch||typeof patch!=="object"||Array.isArray(patch))throw new Error("請勾選有效的批次修改欄位。");
    const fields=Object.keys(patch),allowed=["equipment_type","device_brand","device_model","network_cable_no","cabinet","building_name","floor","status","installed_on","warranty_end_on","notes"];
    if(!fields.length||fields.some(field=>!allowed.includes(field)))throw new Error("請勾選有效的批次修改欄位。");
    const values=siteDeviceDetailInput(patch as Row);
    if(fields.includes("status")){const status=text((patch as Row).status);if(!SITE_DEVICE_STATUSES.includes(status))throw new Error("設備狀態不正確。");values.status=status;}
    return rpc("batch_update_site_devices_v1",{p_customer_id:customerId,p_service_id:serviceId,p_rows:rows,p_patch:values,p_actor_user_id:user!.id});
  }
  if(operation==="import_access_devices") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const customerId=uuid(payload.customer_id),serviceId=uuid(payload.service_id),fileName=limited(payload.file_name,255),sheetName=limited(payload.sheet_name,120),fileHash=text(payload.file_hash);
    if(!customerId||!serviceId||!fileName||!sheetName||!/^[0-9a-f]{64}$/.test(fileHash)||!Array.isArray(payload.rows)||!payload.rows.length||payload.rows.length>1000)throw Error("門禁匯入資料不完整。");
    await accessDeviceScope(customerId,serviceId);
    const rows:Row[]=[];
    for(const candidate of payload.rows){
      if(!candidate||typeof candidate!=="object"||Array.isArray(candidate))throw Error("門禁匯入列格式不正確。");
      const row=candidate as Row,deviceName=limited(row.device_name,160),model=limited(row.device_model,160),address=ipAddress(row.ip_address),station=nullable(row.access_station_no,80),notes=nullable(row.notes,1000),port=row.http_port==null?null:Number(row.http_port),sourceRow=Number(row.source_row);
      if(!deviceName||!model||address===null||station===null||notes===null||(port!==null&&(!Number.isInteger(port)||port<1||port>65535))||!Number.isInteger(sourceRow)||sourceRow<2)throw Error("門禁匯入列資料不完整或格式不正確。");
      const username=text(row.login_username),password=typeof row.login_password==="string"?row.login_password:"";
      if(username||password)requirePermission(user,"credentials","UPDATE");
      const credential=await deviceCredentialEnvelope(username,password);
      rows.push({device_name:deviceName,device_model:model,ip_address:address||null,http_port:port,access_station_no:station||null,notes:notes||null,source_row:sourceRow,credential});
    }
    return rpc("import_access_devices_v1",{p_customer_id:customerId,p_service_id:serviceId,p_file_name:fileName,p_sheet_name:sheetName,p_file_hash:fileHash,p_rows:rows,p_actor_user_id:user.id});
  }
  if (operation === "import_monitoring_devices") {
    requireOperation(user,operation,payload,["admin"]);
    const fileName=limited(payload.file_name,255),sheetName=limited(payload.sheet_name,120),fileHash=text(payload.file_hash).toLowerCase(),customerId=uuid(payload.customer_id);
    if(!fileName||!sheetName||!/^[0-9a-f]{64}$/.test(fileHash)||!customerId||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>1000) throw new Error("監控設備匯入資料不完整。");
    await monitoringCustomerScope(customerId);
    const rows=[] as Row[];
    for(let index=0;index<payload.rows.length;index+=1){
      const candidate=payload.rows[index];
      if(!candidate||typeof candidate!=="object"||Array.isArray(candidate)) throw new Error(`第 ${index+2} 列資料格式不正確。`);
      const row=candidate as Row,values=monitoringImportInput(row);
      const sourceRow=Number(row.source_row);
      if(!Number.isInteger(sourceRow)||sourceRow<2) throw new Error(`第 ${index+2} 列來源列號不正確。`);
      const loginUsername=text(row.login_username),loginPassword=typeof row.login_password==="string"?row.login_password:"";
      if(loginUsername.length>256||loginPassword.length>512||(loginPassword&&!loginUsername))throw new Error(`第 ${sourceRow} 列登入帳號或密碼不正確。`);
      const credential=loginUsername&&loginPassword?await deviceCredentialEnvelope(loginUsername,loginPassword):null;
      rows.push({...values,source_row:sourceRow,...(credential?{credential}:{}),masked_username:loginUsername?maskedDeviceUsername(loginUsername):null,password_provided:Boolean(loginPassword)});
    }
    return rpc("import_monitoring_devices_v3",{p_file_name:fileName,p_sheet_name:sheetName,p_file_hash:fileHash,p_customer_id:customerId,p_rows:rows,p_actor:actor});
  }
  if (operation === "create_project") { requireOperation(user,operation,payload,["admin","operator"]); const name = limited(payload.name,120); if (!name) throw new Error("請輸入 1 至 120 個字的專案名稱。"); return insert("projects", {name,...meta}); }
  if (operation === "create_supplier") { requireOperation(user,operation,payload,["admin"]); const name=limited(payload.name,160),contact_name=nullable(payload.contact_name,120),phone=nullable(payload.phone,50),email=optionalEmail(payload.email),address=nullable(payload.address,500),note=nullable(payload.note,1000); if(!name||contact_name===null||phone===null||email===null||address===null||note===null) throw new Error("請完整填寫有效的供應商資料。"); return insert("suppliers",{name,contact_name:contact_name||null,phone:phone||null,email:email||null,address:address||null,note:note||null,...meta}); }
  if (operation === "update_supplier") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version),name=limited(payload.name,160),contact_name=nullable(payload.contact_name,120),phone=nullable(payload.phone,50),email=optionalEmail(payload.email),address=nullable(payload.address,500),note=nullable(payload.note,1000); if(!id||!Number.isInteger(rowVersion)||rowVersion<1||!name||contact_name===null||phone===null||email===null||address===null||note===null) throw new Error("請完整填寫有效的供應商資料。"); return updateVersioned("suppliers",id,rowVersion,{name,contact_name:contact_name||null,phone:phone||null,email:email||null,address:address||null,note:note||null,...meta},"供應商資料已被其他使用者更新，請重新載入後再修改。"); }
  if (operation === "delete_supplier") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version); if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("供應商資料或版本不正確。"); return rpc("delete_supplier_record",{p_id:id,p_row_version:rowVersion,p_actor:actor}); }
  if (operation === "upsert_repair_item") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const id=text(payload.id)?uuid(payload.id):null,rowVersion=id?Number(payload.row_version):null,received_on=date(payload.received_on),customer_id=uuid(payload.customer_id),inventory_item_id=uuid(payload.inventory_item_id),quantity=positive(payload.quantity),serial_number=nullable(payload.serial_number,160),issue_description=limited(payload.issue_description,2000),supplier_id=text(payload.supplier_id)?uuid(payload.supplier_id):null,status=repairStatus(payload.status),supplier_reference=nullable(payload.supplier_reference,160),sent_to_supplier_on=optionalDate(payload.sent_to_supplier_on),returned_from_supplier_on=optionalDate(payload.returned_from_supplier_on),returned_to_customer_on=optionalDate(payload.returned_to_customer_on),notes=nullable(payload.notes,2000);
    if((text(payload.id)&&!id)||(id&&(!Number.isInteger(rowVersion)||Number(rowVersion)<1))||!received_on||!customer_id||!inventory_item_id||quantity===null||!Number.isInteger(quantity)||serial_number===null||!issue_description||(text(payload.supplier_id)&&!supplier_id)||!status||supplier_reference===null||sent_to_supplier_on===null||returned_from_supplier_on===null||returned_to_customer_on===null||notes===null) throw new Error("請完整填寫有效的維修品資料，數量須為正整數。");
    const supplierRequired=["sent_to_supplier","supplier_returned","returned_to_customer"].includes(status);
    if(supplierRequired&&!supplier_id) throw new Error("此維修狀態必須選擇送修供應商。");
    if((sent_to_supplier_on&&sent_to_supplier_on<received_on)||(returned_from_supplier_on&&returned_from_supplier_on<(sent_to_supplier_on||received_on))||(returned_to_customer_on&&returned_to_customer_on<(returned_from_supplier_on||sent_to_supplier_on||received_on))) throw new Error("維修流程日期順序不正確，請由收件日期依序填寫。");
    const parameters={p_id:id,p_row_version:rowVersion,p_received_on:received_on,p_customer_id:customer_id,p_inventory_item_id:inventory_item_id,p_quantity:quantity,p_serial_number:serial_number||null,p_issue_description:issue_description,p_supplier_id:supplier_id,p_sent_to_supplier_on:sent_to_supplier_on||null,p_returned_from_supplier_on:returned_from_supplier_on||null,p_returned_to_customer_on:returned_to_customer_on||null,p_status:status,p_supplier_reference:supplier_reference||null,p_notes:notes||null,p_actor:actor};
    if(Object.hasOwn(payload,"department_id"))return rpc("upsert_repair_item_department_v1",{...parameters,p_department_id:departmentIdInput(payload.department_id)});
    return rpc("upsert_repair_item_v1",parameters);
  }
  if (operation === "delete_repair_item") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version); if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("維修品資料或版本不正確。"); return rpc("delete_repair_item_v1",{p_id:id,p_row_version:rowVersion,p_actor:actor}); }
  if (operation === "manage_customer_service") {
    requireOperation(user,operation,payload,["admin"]);
    const customer=uuid(payload.customer_id),service=uuid(payload.service_id),action=text(payload.action),version=Number(payload.row_version),notes=nullable(payload.notes,2000);
    if(!customer||!service||!["create","update","delete"].includes(action)||notes===null||typeof payload.is_active!=="boolean"||(action!=="create"&&(!Number.isInteger(version)||version<1)))throw new Error("承攬內容資料不正確。");
    return rpc("manage_customer_service_v1",{p_customer_id:customer,p_service_id:service,p_action:action,p_row_version:action==="create"?null:version,p_is_active:payload.is_active,p_notes:notes,p_actor_user_id:user!.id});
  }
  if (operation === "save_equipment_history") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const equipmentId=uuid(payload.equipment_id),requestId=uuid(payload.request_id),event=payload.event as Row;
    if(!equipmentId||!requestId||!event||Array.isArray(event)||!date(event.occurred_at)||!limited(event.description,4000)||!limited(event.result,2000)||nullable(event.cause,2000)===null||nullable(event.notes,2000)===null||!Array.isArray(event.worker_user_ids)||event.worker_user_ids.length<1||event.worker_user_ids.length>30||event.worker_user_ids.some(id=>!uuid(id)))throw new Error("請填寫日期、處理方式、結果及有效處理人員。");
    return rpc("save_equipment_history_v1",{p_equipment_id:equipmentId,p_event:event,p_actor_user_id:user!.id,p_request_id:requestId});
  }
  if (["create_customer_department","update_customer_department","deactivate_customer_department"].includes(operation)) {
    requireOperation(user,operation,payload,["admin"]);
    const isCreate=operation==="create_customer_department",isDeactivate=operation==="deactivate_customer_department";
    const id=uuid(payload.id),customer_id=uuid(payload.customer_id),rowVersion=Number(payload.row_version),name=limited(payload.name,120);
    if(!customer_id||(!isCreate&&(!id||!Number.isInteger(rowVersion)||rowVersion<1))||(isCreate&&(payload.id!=null||payload.row_version!=null)))throw new Error("請選擇客戶並重新載入科室後再操作。");
    if(!isDeactivate&&(!name||(payload.is_active!=null&&typeof payload.is_active!=="boolean")))throw new Error("科室名稱須為 1–120 個字，狀態須有效。");
    return rpc("manage_customer_department_v1",{p_action:isCreate?"create":isDeactivate?"deactivate":"update",p_id:isCreate?null:id,p_row_version:isCreate?null:rowVersion,p_customer_id:customer_id,p_name:name,p_is_active:isDeactivate?false:typeof payload.is_active==="boolean"?payload.is_active:isCreate?true:null,p_actor:actor});
  }
  if (["create_contract_service_type","update_contract_service_type","delete_contract_service_type"].includes(operation)) {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version),name=limited(payload.name,80),sortOrder=payload.sort_order;
    if(operation!=="create_contract_service_type"&&(!id||!Number.isInteger(rowVersion)||rowVersion<1))throw new Error("請重新載入承攬內容後再操作。");
    if(operation!=="delete_contract_service_type"&&(!name||typeof sortOrder!=="number"||!Number.isInteger(sortOrder)||sortOrder<0||sortOrder>100000))throw new Error("承攬名稱須為 1–80 個字；排序須為 0–100000 的整數。");
    return rpc("manage_contract_service_type_v1",{p_action:operation.split("_")[0],p_id:id,p_row_version:operation==="create_contract_service_type"?null:rowVersion,p_name:name,p_sort_order:operation==="delete_contract_service_type"?null:sortOrder,p_actor:actor});
  }
  if (["create_customer_category","update_customer_category","delete_customer_category"].includes(operation)) {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version),name=limited(payload.name,80);
    if(operation!=="create_customer_category"&&(!id||!Number.isInteger(rowVersion)||rowVersion<1))throw new Error("請重新載入客戶分類後再操作。");
    if(operation!=="delete_customer_category"&&!name)throw new Error("分類名稱須為 1–80 個字。");
    return rpc("manage_customer_category_v1",{p_action:operation.split("_")[0],p_id:id,p_row_version:operation==="create_customer_category"?null:rowVersion,p_name:name,p_actor:actor});
  }
  if (operation === "create_customer") { requireOperation(user,operation,payload,["admin"]); const category=customerCategory(payload.customer_category),name=limited(payload.name,160),phone=nullable(payload.phone,50),email=optionalEmail(payload.email),address=nullable(payload.address,500),note=nullable(payload.note,1000),service_codes=Array.isArray(payload.contract_service_codes)?payload.contract_service_codes.map(text):[]; if(!category||!name||phone===null||email===null||address===null||note===null||service_codes.some(code=>!/^[a-z0-9_]{2,64}$/.test(code))||new Set(service_codes).size!==service_codes.length) throw new Error("請完整填寫客戶分類、承攬內容及有效的客戶資料。"); return rpc("create_customer_with_contracts_v1",{p_customer_category:category,p_name:name,p_phone:phone||null,p_email:email||null,p_address:address||null,p_note:note||null,p_service_codes:service_codes,p_actor:actor}); }
  if (operation === "update_customer") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version),category=customerCategory(payload.customer_category),name=limited(payload.name,160),phone=nullable(payload.phone,50),email=optionalEmail(payload.email),address=nullable(payload.address,500),note=nullable(payload.note,1000),service_codes=Array.isArray(payload.contract_service_codes)?payload.contract_service_codes.map(text):[]; if(!id||!Number.isInteger(rowVersion)||rowVersion<1||!category||!name||phone===null||email===null||address===null||note===null||service_codes.some(code=>!/^[a-z0-9_]{2,64}$/.test(code))||new Set(service_codes).size!==service_codes.length) throw new Error("請完整填寫客戶分類、承攬內容及有效的客戶資料。"); return rpc("update_customer_with_contracts_v1",{p_id:id,p_row_version:rowVersion,p_customer_category:category,p_name:name,p_phone:phone||null,p_email:email||null,p_address:address||null,p_note:note||null,p_service_codes:service_codes,p_actor:actor}); }
  if (operation === "delete_customer") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version); if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("客戶資料或版本不正確。"); return rpc("delete_customer_record",{p_id:id,p_row_version:rowVersion,p_actor:actor}); }
  if (operation === "create_customer_contact") { requireOperation(user,operation,payload,["admin"]); const customer_id=uuid(payload.customer_id),name=limited(payload.name,120),title=nullable(payload.title,120),phone=nullable(payload.phone,50),email=optionalEmail(payload.email),note=nullable(payload.note,500); if(!customer_id||!name||title===null||phone===null||email===null||note===null) throw new Error("請完整填寫有效的聯絡人資料。"); return insert("customer_contacts",{customer_id,name,title:title||null,phone:phone||null,email:email||null,note:note||null,is_primary:!!payload.is_primary,...meta}); }
  if (operation === "create_erp_project" || operation === "update_erp_project") { requireOperation(user,operation,payload,["admin","operator"]); const isUpdate=operation==="update_erp_project",id=isUpdate?uuid(payload.id):null,rowVersion=isUpdate?Number(payload.row_version):null,name=limited(payload.name,120),customer_id=uuid(payload.customer_id),project_type=text(payload.project_type),status=text(payload.status),project_date=date(payload.project_date),description=nullable(payload.description,2000),note=nullable(payload.note,1000),estimated_cost=payload.estimated_cost === "" ? null : nonNegative(payload.estimated_cost),worker_user_ids=Array.isArray(payload.worker_user_ids)?payload.worker_user_ids.map(uuid):[]; if((isUpdate&&(!id||!Number.isInteger(rowVersion)||Number(rowVersion)<1))||!name||!customer_id||!project_date||!["construction","repair","maintenance","delivery","clerical","site_survey"].includes(project_type)||!["in_progress","completed"].includes(status)||description===null||note===null||estimated_cost===undefined||worker_user_ids.some(workerId=>!workerId)||new Set(worker_user_ids).size!==worker_user_ids.length||worker_user_ids.length>30) throw new Error("請完整填寫專案資料、狀態與有效的負責人。"); const category=text(payload.construction_category);if(category&&!["small_purchase","tender"].includes(category)||category&&project_type!=="construction")throw new Error("工程施工分類不正確。");const args={p_project_date:project_date,p_id:id,p_row_version:rowVersion,p_name:name,p_customer_id:customer_id,p_project_type:project_type,p_status:status,p_description:description||null,p_estimated_cost:estimated_cost,p_note:note||null,p_worker_user_ids:worker_user_ids,p_actor:actor};if(Object.hasOwn(payload,"contract_start_date")||Object.hasOwn(payload,"contract_end_date")){
      const contract:Row={};
      for(const field of ["contract_start_date","contract_end_date"])if(Object.hasOwn(payload,field)){
        const value=text(payload[field]);if(value&&!date(value))throw new Error("請輸入有效的履約日期。");contract[field]=value||null;
      }
      if(contract.contract_start_date&&contract.contract_end_date&&String(contract.contract_start_date)>String(contract.contract_end_date))throw new Error("履約開始日期不可晚於履約截止日期。");
      return rpc("upsert_erp_project_contract_v1",{p_actor_user_id:user!.id,p_payload:{id,row_version:rowVersion,name,customer_id,project_type,status,project_date,description:description||null,note:note||null,estimated_cost,worker_user_ids,
        ...(Object.hasOwn(payload,"construction_category")?{construction_category:category||null}:{}),...(Object.hasOwn(payload,"department_id")?{department_id:departmentIdInput(payload.department_id)}:{}),...contract}});
    }return Object.hasOwn(payload,"department_id")?rpc("upsert_erp_project_department_v1",{...args,p_construction_category:category||null,p_construction_category_provided:Object.hasOwn(payload,"construction_category"),p_department_id:departmentIdInput(payload.department_id)}):Object.hasOwn(payload,"construction_category")?rpc("upsert_erp_project_with_workers_v4",{...args,p_construction_category:category||null}):rpc("upsert_erp_project_with_workers_v3",args); }
  if (operation === "delete_erp_project") { requireOperation(user,operation,payload,["admin","operator"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version); if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("專案資料或版本不正確。"); return rpc("delete_project_record",{p_id:id,p_row_version:rowVersion,p_actor:actor}); }
  if (operation === "upsert_customer_appointment") {
    requireOperation(user,operation,payload,["admin"]);

    const id=text(payload.id)?uuid(payload.id):null,rowVersion=id?Number(payload.row_version):null;
    const customerId=uuid(payload.customer_id),assigneeId=uuid(payload.assignee_user_id),when=date(payload.appointment_date);
    const instructions=limited(payload.instructions,2000),contact=nullable(payload.contact_name,120),phone=nullable(payload.contact_phone,50),notes=nullable(payload.notes,2000);
    if((payload.id&&!id)||(id&&(!Number.isInteger(rowVersion)||Number(rowVersion)<1))||!customerId||!assigneeId||!when||!instructions||contact===null||phone===null||notes===null||!["repair","site_visit","quotation","construction"].includes(text(payload.appointment_type))||!["pending","in_progress","completed","cancelled"].includes(text(payload.status)))throw new Error("請完整填寫有效的預約資料。");
    const reminderDays=Object.hasOwn(payload,"reminder_days")?Number(payload.reminder_days):null;
    if(reminderDays!==null&&(!Number.isInteger(reminderDays)||reminderDays<0||reminderDays>365))throw new Error("提醒天數須為 0 至 365 的整數。");
    // Null/omitted dates from older clients preserve the original assignment date.
    const assignedDate=payload.assigned_date==null?null:date(payload.assigned_date);
    if(payload.assigned_date!=null&&(!assignedDate||assignedDate<'0001-01-01'||!Number.isFinite(Date.parse(assignedDate+'T00:00:00Z'))||new Date(assignedDate+'T00:00:00Z').toISOString().slice(0,10)!==assignedDate))throw new Error("請填寫有效的指派日期。");
    const args={p_reminder_days:reminderDays,p_id:id,p_row_version:rowVersion,p_customer_id:customerId,p_department_id:departmentIdInput(payload.department_id),p_appointment_type:payload.appointment_type,p_appointment_date:when,p_contact_name:contact,p_contact_phone:phone,p_instructions:instructions,p_assignee_user_id:assigneeId,p_status:payload.status,p_notes:notes,p_actor_user_id:user!.id,p_actor:actor};
    return assignedDate?rpc("upsert_customer_appointment_v3",{...args,p_assigned_date:assignedDate}):rpc("upsert_customer_appointment_v2",args);
  }
  if (["update_work_assignment","cancel_work_assignment"].includes(operation)) {
    if(!user)throw new Error("請先登入。");
    requirePermission(user,"appointments");requirePermission(user,"projects");requirePermission(user,"projects",operation==="cancel_work_assignment"?"DELETE":"UPDATE");
    const id=uuid(payload.id),version=Number(payload.row_version);if(!id||!Number.isInteger(version)||version<1)throw new Error("工作指派資料或版本不正確。");
    if(operation==="update_work_assignment")assignmentSchedule(payload);
    const args={p_actor_user_id:user.id,p_actor:actor,p_id:id,p_row_version:version};
    return operation==="cancel_work_assignment"?rpc("cancel_work_assignment_v1",args):rpc("update_work_assignment_v1",{...args,p_payload:payload});
  }
  // 同次多人指派整批修改：同一交易內修改所有尚未完成人員的共同內容；各人的責任人不變。
  if (operation === "update_work_assignment_group") {
    if(!user)throw new Error("請先登入。");
    requirePermission(user,"appointments");requirePermission(user,"projects");requirePermission(user,"projects","UPDATE");
    const members=Array.isArray(payload.assignments)?payload.assignments.map(value=>{const row=value&&typeof value==="object"&&!Array.isArray(value)?value as Row:{};return {id:uuid(row.id),row_version:Number(row.row_version)};}):[];
    if(members.length<2||members.length>30||members.some(row=>!row.id||!Number.isInteger(row.row_version)||row.row_version<1)||new Set(members.map(row=>row.id)).size!==members.length)throw new Error("整批修改需包含同次指派的 2 至 30 位人員，請重新整理。");
    const status=text(payload.status),projectId=uuid(payload.project_id),instructions=limited(payload.instructions,2000);
    const planId=text(payload.construction_plan_id)?uuid(payload.construction_plan_id):null,planItemId=text(payload.construction_item_id)?uuid(payload.construction_item_id):null;
    if(status&&!["pending","in_progress"].includes(status))throw new Error("請選擇待處理或處理中；由責任人回報完成。");
    if(!projectId||!instructions)throw new Error("請選擇工作內容並填寫 1 至 2000 字的工作說明。");
    if((text(payload.construction_plan_id)&&!planId)||(text(payload.construction_item_id)&&!planItemId)||(planItemId&&!planId))throw new Error("請選擇有效的施工規劃與子項目。");
    return rpc("update_work_assignment_group_v1",{p_actor_user_id:user.id,p_actor:actor,p_payload:{assignments:members,project_id:projectId,instructions,status:status||null,construction_plan_id:planId,construction_item_id:planItemId,...assignmentSchedule(payload)}});
  }
  if (operation === "create_work_assignment") {
    requireOperation(user,operation,payload,["admin"]);
    requirePermission(user!,"appointments");requirePermission(user!,"projects");requirePermission(user!,"projects","CREATE");
    if(Object.prototype.hasOwnProperty.call(payload,"assignee_user_ids")){
      const ids=Array.isArray(payload.assignee_user_ids)?payload.assignee_user_ids.map(value=>uuid(value)):[];
      const requestId=uuid(payload.request_id),mode=text(payload.project_mode)||"existing",type=text(payload.assignment_type),instructions=limited(payload.instructions,2000);
      const planId=uuid(payload.construction_plan_id),planItemId=uuid(payload.construction_item_id),projectId=uuid(payload.project_id);
      const itemId=uuid(payload.inventory_item_id),quantity=payload.pickup_quantity==null||payload.pickup_quantity===""?null:positive(payload.pickup_quantity);
      if(!requestId||ids.length<1||ids.length>30||ids.some(id=>!id)||new Set(ids).size!==ids.length||text(payload.assignee_user_id))throw new Error("請選擇 1 至 30 位不同的指派人員並重新開啟表單。");
      if(!["existing","manual"].includes(mode)||!["general","pickup"].includes(type)||!instructions||(type==="pickup"&&(!itemId||quantity===null))||(type==="general"&&(text(payload.inventory_item_id)||quantity!==null)))throw new Error("請完整填寫有效的指派資料。");
      if((text(payload.construction_plan_id)&&!planId)||(text(payload.construction_item_id)&&!planItemId)||(planItemId&&!planId))throw new Error("請選擇有效的施工規劃與子項目。");
      const normalized:Row={project_mode:mode,project_id:projectId,assignee_user_ids:ids,assignment_type:type,instructions,inventory_item_id:itemId,pickup_quantity:quantity,construction_plan_id:planId,construction_item_id:planItemId,...assignmentSchedule(payload)};
      if(mode==="manual"){
        const name=limited(payload.project_name,120),customerId=uuid(payload.customer_id),projectType=text(payload.project_type),projectDate=date(payload.project_date);
        if(text(payload.project_id)||planId||planItemId||!name||!customerId||!projectDate||!["construction","repair","maintenance","delivery","clerical","site_survey"].includes(projectType))throw new Error("請填寫新工作內容名稱、客戶、工作日期與類型；新工作尚無施工規劃。");
        Object.assign(normalized,{project_name:name,customer_id:customerId,department_id:departmentIdInput(payload.department_id),project_type:projectType,project_date:projectDate});
      }else if(!projectId)throw new Error("請選擇尚未完成的工作內容。");
      return rpc("create_work_assignments_v1",{p_actor_user_id:user!.id,p_actor:actor,p_request_id:requestId,p_payload:normalized});
    }
    const projectId=uuid(payload.project_id),assigneeId=uuid(payload.assignee_user_id),assignmentType=text(payload.assignment_type),instructions=limited(payload.instructions,2000),itemId=text(payload.inventory_item_id)?uuid(payload.inventory_item_id):null,quantity=payload.pickup_quantity==null||payload.pickup_quantity===""?null:positive(payload.pickup_quantity);
    const mode=text(payload.project_mode)||"existing";
    if(!["existing","manual"].includes(mode)||!assigneeId||!["general","pickup"].includes(assignmentType)||!instructions||(assignmentType==="pickup"&&(!itemId||quantity===null))||(assignmentType==="general"&&(itemId!==null||quantity!==null)))throw new Error("請完整填寫工作內容、責任人與有效的指派資料。");
    const args={p_assignee_user_id:assigneeId,p_assignment_type:assignmentType,p_instructions:instructions,p_inventory_item_id:itemId,p_pickup_quantity:quantity,p_created_by_user_id:user!.id,p_actor:actor};
    if(mode==="manual"){
      const name=limited(payload.project_name,120),customerId=uuid(payload.customer_id),projectType=text(payload.project_type),projectDate=date(payload.project_date);
      if(text(payload.project_id)||!name||!customerId||!projectDate||!["construction","repair","maintenance","delivery","clerical","site_survey"].includes(projectType))throw new Error("請填寫新工作內容名稱、客戶、工作日期與類型。");
      return rpc("create_work_assignment_with_project_v1",{...args,p_project_name:name,p_customer_id:customerId,p_department_id:departmentIdInput(payload.department_id),p_project_type:projectType,p_project_date:projectDate});
    }
    if(!projectId)throw new Error("請選擇尚未完成的工作內容。");
    return rpc("create_work_assignment_v1",{...args,p_project_id:projectId});
  }
  if (operation === "close_work_content") {
    requireOperation(user,operation,payload,["admin","operator"]);
    if(!user)throw new Error("請先以有效帳號登入。");
    const id=uuid(payload.id),workLogId=uuid(payload.work_log_id),rowVersion=Number(payload.row_version);
    if(!id||!workLogId||!Number.isInteger(rowVersion)||rowVersion<1)throw new Error("結案資料不完整，請重新整理後再試。");
    return rpc("close_work_content_from_log_v1",{p_id:id,p_row_version:rowVersion,p_work_log_id:workLogId,p_actor_user_id:user.id,p_actor:actor});
  }
  if (operation === "complete_work_assignment") {
    if(!user)throw new Error("請先以有效帳號登入。");
    const id=uuid(payload.id),rowVersion=Number(payload.row_version);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1)throw new Error("工作指派資料或版本不正確。");
    return rpc("complete_work_assignment_v1",{p_id:id,p_row_version:rowVersion,p_actor_user_id:user.id,p_actor:actor});
  }
  if (operation === "acknowledge_work_assignment") {
    if(!user)throw new Error("請先以有效帳號登入。");
    const id=uuid(payload.id),rowVersion=Number(payload.row_version);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1)throw new Error("完成通知資料或版本不正確。");
    return rpc("acknowledge_work_assignment_v1",{p_id:id,p_row_version:rowVersion,p_actor_user_id:user.id,p_actor:actor});
  }
  if (operation === "bulk_update_inventory_items") { requireOperation(user,operation,payload,["admin"]); const ids=Array.isArray(payload.item_ids) ? payload.item_ids.map(uuid) : []; const patch=payload.patch; if(!ids.length||ids.some(id=>!id)||!patch||typeof patch!=="object"||Array.isArray(patch)) throw new Error("請選擇商品並填寫有效的批次修改內容。"); return rpc("apply_inventory_bulk_update_v2",{p_item_ids:ids,p_patch:patch,p_actor:actor}); }
  if (operation === "update_product_category") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),row_version=Number(payload.row_version),name=limited(payload.name,80),prefix=text(payload.code_prefix).toUpperCase(); if(!id||!Number.isInteger(row_version)||row_version<1||!name||!/^[A-Z]{1,3}$/.test(prefix)||typeof payload.is_active!=="boolean")throw new Error("請填寫有效的貨品種類資料。"); return rpc("update_product_category_v1",{p_id:id,p_row_version:row_version,p_name:name,p_code_prefix:prefix,p_is_active:payload.is_active,p_actor:actor}); }
  if (operation === "delete_product_category") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),row_version=Number(payload.row_version); if(!id||!Number.isInteger(row_version)||row_version<1)throw new Error("請重新載入貨品種類後再操作。"); return rpc("delete_product_category_v1",{p_id:id,p_row_version:row_version,p_actor:actor}); }
  if (operation === "create_product_category") { requireOperation(user,operation,payload,["admin"]); const name=limited(payload.name,80),code_prefix=text(payload.code_prefix).toUpperCase(); if(!name||!/^[A-Z]{1,3}$/.test(code_prefix)) throw new Error("貨品種類名稱須為 1–80 個字，編號字首限 1–3 個英文字母。"); return rpc("create_product_category_v1",{p_name:name,p_code_prefix:code_prefix,p_actor:actor}); }
  const openingMeters=(value:unknown)=>{const n=value==null||value===''?0:Number(value);if(!Number.isFinite(n)||n<0||n>=1e12||Math.abs(n*100-Math.round(n*100))>0.000001)throw Error("期初米數須為非負數，最多兩位小數。");return n;};
  const cableMeters=(value:unknown)=>{const meters=value==null||value===''?null:Number(value);if(meters!==null&&(!Number.isFinite(meters)||meters<=0||meters>=1e12||Math.abs(meters*100-Math.round(meters*100))>0.000001))throw Error('預設長度須為正數，最多兩位小數。');return meters;};
  if(operation === "save_project_material_estimate"){requireOperation(user,operation,payload,["admin","operator"]);return rpc("save_project_material_estimate_v1",{p_actor_user_id:user.id,p_payload:payload});}
  if(operation === "save_item_alias"){requireOperation(user,operation,payload,["admin"]);return rpc("save_item_alias_v1",{p_actor:user.id,p_payload:payload});}
  if(operation === "import_item_aliases"){requireOperation(user,operation,payload,["admin"]);return rpc("import_item_aliases_v1",{p_actor:user.id,p_rows:payload.rows});}
  if(STORAGE_OPERATIONS.has(operation)){requireOperation(user,operation,payload,["admin"]);const [fn,args]=storageRequest(operation,payload,user.id);return rpc(fn,args);}
  if(ITEM_PHOTO_OPERATIONS.has(operation)){requireOperation(user,operation,payload,["admin"]);return itemPhotoOperation(operation,payload,user.id);}
  if(TOOL_OPERATIONS.has(operation)){requireOperation(user,operation,payload,["admin","operator"]);const [fn,args]=toolRequest(operation,payload,user.id);return rpc(fn,args);}
  if(STAFF_REPORT_OPERATIONS.has(operation)){requireOperation(user,operation,payload,["admin","operator"]);const [fn,args]=staffReportRequest(operation,payload,user.id);return redactStaffReportResult(await rpc(fn,args));}
  if (operation === "create_inventory_item") { requireOperation(user,operation,payload,["admin"]); const category_id=uuid(payload.category_id),brand=limited(payload.brand,120),item_name=limited(payload.item_name,200),unit=limited(payload.unit,30),model=nullable(payload.model,120),opening_quantity=nonNegative(payload.opening_quantity); if (!category_id||!brand||!item_name||!unit||model===null||opening_quantity===null) throw new Error("請完整填寫品項資料，期初庫存不可小於 0。"); const result=await rpc("create_inventory_items_batch_v1",{p_rows:[{category_id,model:model||null,brand,item_name,unit,opening_quantity,opening_meters:openingMeters(payload.opening_meters),meters_per_unit:cableMeters(payload.meters_per_unit)}],p_actor:actor}) as Row[];return result[0]; }
  if (operation === "create_inventory_item_batch") { requireOperation(user,operation,payload,["admin"]); if(!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>200) throw new Error("每次必須建立 1 至 200 筆品項。"); const rows=payload.rows.map((value,index)=>{ if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error(`第 ${index+1} 筆品項格式不正確。`); const row=value as Row,category_id=uuid(row.category_id),brand=limited(row.brand,120),item_name=limited(row.item_name,200),unit=limited(row.unit,30),model=nullable(row.model,120),opening_quantity=nonNegative(row.opening_quantity); if(!category_id||!brand||!item_name||!unit||model===null||opening_quantity===null||!Number.isInteger(opening_quantity)) throw new Error(`第 ${index+1} 筆品項資料不完整，期初庫存須為 0 以上整數。`); return {category_id,brand,item_name,unit,model:model||null,opening_quantity,opening_meters:openingMeters(row.opening_meters),meters_per_unit:cableMeters(row.meters_per_unit)}; }); const keys=rows.map(row=>[row.category_id,row.item_name,row.brand,row.model||""].map(value=>String(value).trim().toLocaleLowerCase("zh-Hant")).join("|")); if(new Set(keys).size!==keys.length) throw new Error("同一批次中有重複品項，請檢查種類、名稱、品牌與型號。"); return rpc("create_inventory_items_batch_v1",{p_rows:rows,p_actor:actor}); }
  if (operation === "update_inventory_item" && payload.units_only === true) {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version),unit=limited(payload.unit,30);
    const meters=payload.meters_per_unit==null||payload.meters_per_unit===''?null:Number(payload.meters_per_unit);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1||!unit)throw Error("請選擇有效品項並填寫貨品單位。");
    if(meters!==null&&(!Number.isFinite(meters)||meters<=0||meters>=1e12||Math.abs(meters*100-Math.round(meters*100))>0.000001))throw Error("每單位米數須為正數，最多兩位小數。");
    // The same inventory permission, version check, audit and database guards
    // apply. This mode changes only units; an old form snapshot or concurrent
    // master-data refresh must not cause unrelated field writes.
    const response=await db(`inventory_items?id=eq.${id}&row_version=eq.${rowVersion}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({unit,...(Object.hasOwn(payload,"meters_per_unit")?{meters_per_unit:meters}:{}),...meta})});
    if(!response.ok){
      const failure=await response.json().catch(()=>({})) as {code?:string;message?:string};
      if(["P0001","23514"].includes(failure.code||""))throw Error(failure.message||"米數或單位不正確。");
      throw Error("貨品單位更新失敗。");
    }
    const rows=await response.json();
    if(!Array.isArray(rows)||rows.length!==1)throw Error("此品項已被其他管理者更新，請重新載入後再編輯。");
    return;
  }
  if (operation === "update_inventory_item") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),category_id=uuid(payload.category_id),item_name=limited(payload.item_name,200),brand=limited(payload.brand,120),model=nullable(payload.model,120),unit=limited(payload.unit,30),opening_quantity=nonNegative(payload.opening_quantity),row_version=Number(payload.row_version); if (!id||!category_id||!item_name||!brand||model===null||!unit||opening_quantity===null||!Number.isInteger(opening_quantity)||!Number.isInteger(row_version)||row_version<1) throw new Error("請完整填寫品項資料，期初庫存須為 0 以上整數。"); const meters=payload.meters_per_unit==null||payload.meters_per_unit===''?null:Number(payload.meters_per_unit);if(meters!==null&&(!Number.isFinite(meters)||meters<=0||meters>=1e12||Math.abs(meters*100-Math.round(meters*100))>0.000001))throw Error('每箱／捲米數須為正數，最多兩位小數。'); const categories=await get(`product_categories?id=eq.${category_id}&is_active=eq.true&select=id,name`) as {id:string;name:string}[]; if(categories.length!==1) throw new Error("請選擇有效的貨品種類。"); const response=await db(`inventory_items?id=eq.${id}&row_version=eq.${row_version}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({item_name,category_id,item_type:categories[0].name,brand,model:model||null,unit,opening_quantity,...(Object.hasOwn(payload,"opening_meters")?{opening_meters:openingMeters(payload.opening_meters)}:{}),...(Object.hasOwn(payload,"meters_per_unit")?{meters_per_unit:meters}:{}),...meta})}); if (!response.ok) { const failure=await response.json().catch(()=>({})) as {code?:string;message?:string};if(["P0001","23514"].includes(failure.code||""))throw Error(failure.message||"米數或單位不正確。"); if(failure.code==="23505") throw new Error("相同種類、名稱、品牌與型號的品項已存在。"); throw new Error("品項更新失敗。"); } const rows=await response.json(); if (!Array.isArray(rows)||rows.length!==1) throw new Error("此品項已被其他管理者更新，請重新載入後再編輯。"); return; }
  if (operation === "delete_inventory_item") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),row_version=Number(payload.row_version); if(!id||!Number.isInteger(row_version)||row_version<1) throw new Error("品項資料或版本不正確。"); const photos=await itemPhotoPaths(id),result=await rpc("delete_inventory_item",{p_id:id,p_row_version:row_version,p_actor:actor}); await removeItemPhotoFiles(photos); return result; }
  if (["create_site_return","update_site_return","cancel_site_return","delete_site_return"].includes(operation)) {
    requireOperation(user,operation,payload,["admin","operator"]);
    const documentId=uuid(payload.document_id),requestId=uuid(payload.request_id),action=operation.split('_')[0];
    if(!documentId||!requestId||action!=="create"&&(!Number.isInteger(payload.row_version)||Number(payload.row_version)<1))throw Error("入庫單識別碼或版本不正確。");
    const writing=["create","update"].includes(action);
    const rows=writing&&Array.isArray(payload.rows)?payload.rows.map((value:unknown)=>{const row=value as Row,id=uuid(row?.inventory_item_id),quantity=Number(row?.quantity);if(!id||!Number.isFinite(quantity)||quantity<=0||quantity>=1e12||Math.abs(quantity*100-Math.round(quantity*100))>0.000001)throw Error("材料品項或入庫數量不正確。");const quantity_unit=row.quantity_unit??'package',lengths=row.lengths??[];if(!['package','meter'].includes(String(quantity_unit))||!Array.isArray(lengths)||lengths.length>100||lengths.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<=0||n>=1e12||Math.abs(n*100-Math.round(n*100))>0.000001))throw Error('入庫米數明細不正確。');const extra:Row={};if(Object.hasOwn(row,'id')){if(!uuid(row.id))throw Error('入庫明細識別碼不正確。');extra.id=uuid(row.id);}if(Object.hasOwn(row,'is_remnant_box')){if(typeof row.is_remnant_box!=='boolean'||row.is_remnant_box&&quantity_unit!=='meter')throw Error('餘料箱請填寫個別米數。');extra.is_remnant_box=row.is_remnant_box;}if(Object.hasOwn(row,'box_label')){const label=nullable(row.box_label,80);if(label===null||typeof row.box_label!=='string')throw Error('箱號最多80字。');extra.box_label=label;}return {inventory_item_id:id,quantity,quantity_unit,lengths,...extra};}):[];
    if(writing&&(rows.length<1||rows.length>50||!date(payload.return_date)||!uuid(payload.customer_id)||!uuid(payload.project_id)))throw Error("請完整填寫客戶、工作案名、日期與 1 至 50 筆明細。");
    const note=writing?nullable(payload.note,500):"";if(note===null)throw Error("備註最多 500 字。");
    return rpc("save_site_return_v1",{p_actor_user_id:user.id,p_document_id:documentId,p_request_id:requestId,p_row_version:action==="create"?null:payload.row_version,p_action:action,p_return_date:writing?date(payload.return_date):null,p_customer_id:writing?uuid(payload.customer_id):null,p_project_id:writing?uuid(payload.project_id):null,p_rows:rows,p_note:note||""});
  }
  if(operation==="confirm_receipt_delivery"){
    if(!user)throw new Error("請先以有效帳號登入。");
    requirePermission(user,"purchases","VIEW");
    const document_id=uuid(payload.document_id),delivery_date=date(payload.delivery_date),customer_id=uuid(payload.customer_id),project_id=uuid(payload.project_id),destination=text(payload.destination);
    if(!document_id||!delivery_date||!["company","site"].includes(destination)||(destination==="site"&&(!customer_id||!project_id))||(destination==="company"&&(payload.customer_id||payload.project_id)))throw Error("請選擇有效的送達位置、日期與工作內容。");
    return rpc("confirm_receipt_delivery_v1",{p_actor_user_id:user!.id,p_document_id:document_id,p_destination:destination,p_delivery_date:delivery_date,p_customer_id:customer_id,p_project_id:project_id});
  }
  if (operation === "update_pickup_document" || operation === "delete_pickup_document" || operation === "delete_stock_receipt_document") {
    requireOperation(user,operation,payload,operation==="update_pickup_document"?["admin","operator"]:["admin"]);
    const document_id=uuid(payload.document_id);
    if(!document_id||!Array.isArray(payload.existing)||payload.existing.length<1||payload.existing.length>50)throw new Error("單據版本不正確，請重新整理。");
    const existing=payload.existing.map(value=>{const row=value as Row,id=uuid(row?.id),row_version=Number(row?.row_version);if(!id||!Number.isInteger(row_version)||row_version<1)throw new Error("單據版本不正確，請重新整理。");return {id,row_version};});
    if(operation==="delete_stock_receipt_document")return rpc("delete_receipt_delivery_document_v1",{p_document_id:document_id,p_existing:existing,p_actor_user_id:user!.id});
    if(operation!=="update_pickup_document")return rpc("delete_stock_document_v1",{p_kind:operation==="delete_pickup_document"?"pickup":"receipt",p_document_id:document_id,p_existing:existing,p_actor_user_id:user!.id});
    const pickup_date=date(payload.pickup_date),project_id=uuid(payload.project_id),customer_id=uuid(payload.customer_id);
    if(!pickup_date||!project_id||!customer_id||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>50)throw new Error("請填寫完整的取貨單。");
    const matched=await get(`projects?id=eq.${project_id}&customer_id=eq.${customer_id}&select=id`) as Row[];
    if(matched.length!==1)throw new Error("取貨工作內容與客戶不相符，請重新選擇。");
    const rows=payload.rows.map(value=>{const row=value as Row,id=row?.id?uuid(row.id):null,inventory_item_id=uuid(row?.inventory_item_id),quantity=positive(row?.quantity),note=nullable(row?.note,500),quantity_unit=row?.quantity_unit??"package",new_item=transactionNewItem(row,user);
      if(!row||typeof row!=="object"||Array.isArray(row)||(row.id&&!id)||(!inventory_item_id&&!new_item)||quantity===null||!["package","meter"].includes(String(quantity_unit))||(quantity_unit==='meter'?Math.abs(quantity*100-Math.round(quantity*100))>0.000001:!Number.isInteger(quantity))||note===null)throw new Error("取貨明細不正確，散料數量最多兩位小數。");
      return {id,inventory_item_id,quantity,note,quantity_unit,...(new_item?{new_item}:{}),...pickupRemnantInput(row,quantity_unit)};});
    const args={p_document_id:document_id,p_existing:existing,p_pickup_date:pickup_date,p_project_id:project_id,p_rows:rows,p_actor_user_id:user!.id};
    return rows.some(row=>row.new_item)?rpc("update_transaction_inline_items_v1",{p_kind:"pickup",p_actor:user!.id,p_arguments:args}):rpc("save_pickup_document_v1",args);
  }
  if (operation === "create_pickup") { requireOperation(user,operation,payload,["admin","operator"]); const pickup_date=date(payload.pickup_date),project_id=uuid(payload.project_id),inventory_item_id=uuid(payload.inventory_item_id),quantity=positive(payload.quantity); if(!pickup_date||!project_id||!inventory_item_id||quantity===null) throw new Error("請填寫完整的取貨資料。"); return rpc("create_pickup_record_v2",{p_pickup_date:pickup_date,p_project_id:project_id,p_inventory_item_id:inventory_item_id,p_quantity:quantity,p_created_by_user_id:user!.id,p_created_by_username:user!.username,p_actor:actor}); }
  if (operation === "create_pickup_batch") {
    requireOperation(user,operation,payload,["admin","operator"]);
    if(!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>20) throw new Error("每次必須登錄 1 至 20 筆取貨資料。");
    const work_log_id=text(payload.work_log_id)?uuid(payload.work_log_id):null,request_id=text(payload.request_id)?uuid(payload.request_id):null;
    if((text(payload.work_log_id)&&!work_log_id)||(text(payload.request_id)&&!request_id)||work_log_id&&!request_id) throw new Error("工作日誌取貨的關聯或防重複識別碼不正確。");
    const rows=payload.rows.map((value,index)=>{
      if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error(`第 ${index+1} 筆取貨資料格式不正確。`);
      const row=value as Row,customer_id=uuid(row.customer_id),pickup_date=date(row.pickup_date),project_id=uuid(row.project_id),inventory_item_id=uuid(row.inventory_item_id),quantity=positive(row.quantity),quantity_unit=row.quantity_unit??"package",new_item=transactionNewItem(row,user);
      if(!customer_id||!pickup_date||!project_id||(!inventory_item_id&&!new_item)||quantity===null||!["package","meter"].includes(String(quantity_unit))||(quantity_unit==='meter'?Math.abs(quantity*100-Math.round(quantity*100))>0.000001:!Number.isInteger(quantity))) throw new Error(`第 ${index+1} 筆取貨資料不完整，散料數量最多兩位小數。`);
      const note=nullable(row.note,500);if(note===null||(row.note!=null&&typeof row.note!=="string"))throw new Error(`第 ${index+1} 筆取貨備註須為 500 字以內文字。`);return {customer_id,pickup_date,project_id,inventory_item_id,quantity,note:note||null,quantity_unit,...(new_item?{new_item}:{}),...pickupRemnantInput(row,quantity_unit)};
    });

    const relations = [...new Map(rows.map(row=>[row.project_id,row.customer_id])).entries()];
    for (const [projectId,customerId] of relations) {
      const matched = await get(`projects?id=eq.${projectId}&customer_id=eq.${customerId}&select=id`) as Row[];
      if (matched.length !== 1) throw new Error("取貨專案與客戶不相符，請重新選擇。");
    }
    const args={p_rows:rows.map(({customer_id:_,...row})=>row),p_created_by_user_id:user!.id,p_created_by_username:user!.username,p_work_log_id:work_log_id,p_request_id:request_id,p_actor:actor};
    return rows.some(row=>row.new_item)?rpc("create_transaction_inline_items_v1",{p_kind:"pickup",p_actor:user!.id,p_arguments:args}):rpc("create_pickup_records_batch_v2",args);
  }
  if (operation === "update_pickup") { requireOperation(user,operation,payload,["admin","operator"]); const id=uuid(payload.id),row_version=Number(payload.row_version),pickup_date=date(payload.pickup_date),project_id=uuid(payload.project_id),inventory_item_id=uuid(payload.inventory_item_id),quantity=positive(payload.quantity); if(!id||!Number.isInteger(row_version)||row_version<1||!pickup_date||!project_id||!inventory_item_id||quantity===null) throw new Error("請填寫完整的取貨資料。"); const hasNote=Object.hasOwn(payload,"note"),note=nullable(payload.note,500);if(hasNote&&(note===null||(payload.note!=null&&typeof payload.note!=="string")))throw new Error("取貨備註須為 500 字以內文字。");return rpc(hasNote?"update_pickup_record_v2":"update_pickup_record",{p_id:id,p_row_version:row_version,p_pickup_date:pickup_date,p_project_id:project_id,p_inventory_item_id:inventory_item_id,p_quantity:quantity,...(hasNote?{p_note:note||null}:{}),p_actor:actor}); }
  if (operation === "delete_pickups") { requireOperation(user,operation,payload,["admin"]); const ids=Array.isArray(payload.ids)?payload.ids.map(uuid):[]; if(!ids.length||ids.some(id=>!id)) throw new Error("請選擇有效的取貨紀錄。"); return rpc("delete_pickup_records",{p_ids:ids,p_actor:actor}); }
  if(operation==='delete_supplier_return'){
    requireOperation(user,operation,payload,['admin']);
    const document_id=uuid(payload.document_id),request_id=uuid(payload.request_id),row_version=payload.row_version;
    if(!document_id||!request_id||!Number.isInteger(row_version)||Number(row_version)<1)throw Error('退貨單版本不正確，請重新讀取。');
    return rpc('save_supplier_return_v1',{p_actor_user_id:user!.id,p_action:'delete',p_payload:{document_id,request_id,row_version}});
  }
  if (["create_stock_receipt_document","update_stock_receipt_document","create_supplier_return","update_supplier_return"].includes(operation)) {
    const supplierReturn=operation.endsWith("_supplier_return"),documentLabel=supplierReturn?"退貨":"進貨";
    requireOperation(user,operation,payload,["admin","operator"]);
    const document_id=uuid(payload.document_id),receipt_date=date(supplierReturn?payload.return_date:payload.receipt_date),supplier_id=uuid(payload.supplier_id);
    if(!document_id||!receipt_date||!supplier_id||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>20||!Array.isArray(payload.existing)||payload.existing.length>20)throw new Error(`請填寫完整的${documentLabel}單及 1 至 20 筆明細。`);
    const rows=payload.rows.map(value=>{const row=value as Row,id=row?.id?uuid(row.id):null,inventory_item_id=uuid(row?.inventory_item_id),quantity=positive(row?.quantity),note=nullable(row?.note,500),new_item=transactionNewItem(row,user);if(new_item&&supplierReturn)throw Error("退貨單僅可選擇既有品項。");
      const quantity_unit=row?.quantity_unit??"package";if(!["package","meter"].includes(String(quantity_unit))||!row||typeof row!=="object"||Array.isArray(row)||(row.id&&!id)||(!inventory_item_id&&!new_item)||quantity===null||(quantity_unit==="meter"?Math.abs(quantity*100-Math.round(quantity*100))>0.000001:!Number.isInteger(quantity))||note===null)throw new Error(`${documentLabel}明細不正確，散料數量最多兩位小數。`);
      if(Object.hasOwn(row,"unit_price")&&row.unit_price!==null&&(typeof row.unit_price!=="number"||!Number.isFinite(row.unit_price)||row.unit_price<0||row.unit_price>=1e12))throw new Error("單價格式不正確。"); return {id,inventory_item_id,quantity,quantity_unit,note,...(new_item?{new_item}:{}),...(supplierReturn?pickupRemnantInput(row,quantity_unit):{}),...(Object.hasOwn(row,"unit_price")?{unit_price:row.unit_price}:{})};});
    const existing=payload.existing.map(value=>{const row=value as Row,id=uuid(row?.id),row_version=Number(row?.row_version);if(!id||!Number.isInteger(row_version)||row_version<1)throw new Error(`${documentLabel}單版本不正確，請重新整理。`);return {id,row_version};});
    const customer_ids=receiptCustomerIds(payload.customer_ids);
    if(payload.document_no!==undefined&&payload.document_no!==null&&typeof payload.document_no!=="string")throw new Error(`${documentLabel}單號格式不正確。`);
    const document_no=typeof payload.document_no==="string"?payload.document_no.trim():null;
    if(document_no&&(document_no.length>64||/[\u0000-\u001f\u007f]/.test(document_no)))throw new Error(`${documentLabel}單號最多 64 字，不能包含換行或控制字元。`);
    const numberArgs=Object.hasOwn(payload,"document_no")?{p_document_no:document_no||null}:{};
    const metadata:Row={};
    if(Object.hasOwn(payload,"receipt_metadata")){
      const input=payload.receipt_metadata as Row;
      if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!["tax_mode","tax_rate_basis_points","project_id","discount_amount"].includes(k)))throw new Error(`${documentLabel}單設定不正確。`);
      if(Object.hasOwn(input,"discount_amount")){if(typeof input.discount_amount!=="number"||!Number.isSafeInteger(input.discount_amount)||input.discount_amount<0||input.discount_amount>=1e14)throw new Error("折扣須為非負整數金額。");requirePermission(user,"purchase_prices","VIEW");metadata.discount_amount=input.discount_amount;}
      if(Object.hasOwn(input,"tax_mode")||Object.hasOwn(input,"tax_rate_basis_points")){
        if(!["exclusive","inclusive"].includes(String(input.tax_mode))||typeof input.tax_rate_basis_points!=="number"||!Number.isInteger(input.tax_rate_basis_points)||input.tax_rate_basis_points<0||input.tax_rate_basis_points>10000)throw new Error("計價模式或稅率不正確。");
        requirePermission(user,"purchase_prices","VIEW");metadata.tax_mode=input.tax_mode;metadata.tax_rate_basis_points=input.tax_rate_basis_points;
      }
      if(Object.hasOwn(input,"project_id")){if(input.project_id!==null&&!uuid(input.project_id))throw new Error("工作內容編號不正確。");metadata.project_id=input.project_id;}
    }
    if(supplierReturn){
      const request_id=uuid(payload.request_id),create=operation==='create_supplier_return',row_version=payload.row_version;
      if(!request_id||(create?row_version!=null:!Number.isInteger(row_version)||Number(row_version)<1))throw Error('退貨單版本或重試識別碼不正確。');
      return rpc('save_supplier_return_v1',{p_actor_user_id:user!.id,p_action:create?'create':'update',p_payload:{document_id,request_id,row_version:row_version??null,document_no:document_no||null,return_date:receipt_date,supplier_id,rows,customer_ids,customer_departments:receiptDepartmentsInput(payload.customer_departments,customer_ids),receipt_metadata:metadata}});
    }
    const args={p_document_id:document_id,p_create:operation==="create_stock_receipt_document",p_existing:existing,...numberArgs,...(Object.hasOwn(payload,"receipt_metadata")?{p_metadata:metadata}:{}),
      p_receipt_date:receipt_date,p_supplier_id:supplier_id,p_rows:rows,p_customer_ids:customer_ids,p_customer_departments:receiptDepartmentsInput(payload.customer_departments,customer_ids),p_actor_user_id:user!.id};
    if(!rows.some(row=>row.new_item))return rpc("save_stock_receipt_document_v5",args);
    return rpc(args.p_create?"create_transaction_inline_items_v1":"update_transaction_inline_items_v1",{p_kind:"receipt",p_actor:user!.id,p_arguments:args});
  }
  if (operation === "create_stock_receipt_batch") { requireOperation(user,operation,payload,["admin","operator"]); if(!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>20) throw new Error("每次必須登錄 1 至 20 筆進貨資料。"); const rows=payload.rows.map((value,index)=>{ if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error(`第 ${index+1} 筆進貨資料格式不正確。`); const row=value as Row,receipt_date=date(row.receipt_date),inventory_item_id=uuid(row.inventory_item_id),quantity=positive(row.quantity),supplier_id=uuid(row.supplier_id),note=nullable(row.note,500); if(!receipt_date||!inventory_item_id||quantity===null||!Number.isInteger(quantity)||!supplier_id||note===null) throw new Error(`第 ${index+1} 筆進貨資料不完整，數量須為正整數。`); return {receipt_date,inventory_item_id,quantity,supplier_id,note:note||null}; });  if(Object.hasOwn(payload,"customer_departments")){const ids=receiptCustomerIds(payload.customer_ids);return rpc("create_stock_receipts_department_v1",{p_rows:rows,p_customer_ids:ids,p_customer_departments:receiptDepartmentsInput(payload.customer_departments,ids),p_actor_user_id:user!.id});} return Object.hasOwn(payload,"customer_ids")?rpc("create_stock_receipts_with_customers_v1",{p_rows:rows,p_customer_ids:receiptCustomerIds(payload.customer_ids),p_actor_user_id:user!.id}):rpc("create_stock_receipt_records_batch_v2",{p_rows:rows,p_actor:actor}); }
  if (operation === "update_stock_receipt") { requireOperation(user,operation,payload,["admin","operator"]); const id=uuid(payload.id),row_version=Number(payload.row_version),receipt_date=date(payload.receipt_date),inventory_item_id=uuid(payload.inventory_item_id),quantity=positive(payload.quantity),supplier_id=uuid(payload.supplier_id),note=nullable(payload.note,500); if(!id||!Number.isInteger(row_version)||row_version<1||!receipt_date||!inventory_item_id||quantity===null||!supplier_id||note===null) throw new Error("請填寫完整的進貨入庫資料。"); const departmentArgs=Object.hasOwn(payload,"customer_departments")?{p_customer_departments:receiptDepartmentsInput(payload.customer_departments,receiptCustomerIds(payload.customer_ids))}:{}; return rpc(Object.hasOwn(payload,"customer_departments")?"update_stock_receipt_department_v1":"update_stock_receipt_with_customers_v1",{...departmentArgs,p_id:id,p_row_version:row_version,p_receipt_date:receipt_date,p_inventory_item_id:inventory_item_id,p_quantity:quantity,p_supplier_id:supplier_id,p_note:note||null,p_customer_ids:Object.hasOwn(payload,"customer_ids")?receiptCustomerIds(payload.customer_ids):null,p_actor_user_id:user!.id}); }
  if (operation === "delete_stock_receipts") { requireOperation(user,operation,payload,["admin"]); const ids=Array.isArray(payload.ids)?payload.ids.map(uuid):[]; if(!ids.length||ids.some(id=>!id)) throw new Error("請選擇有效的進貨紀錄。"); return rpc("delete_stock_receipt_records",{p_ids:ids,p_actor:actor}); }
  if (operation === "create_stock_adjustment") { requireOperation(user,operation,payload,["admin"]); const inventory_item_id=uuid(payload.inventory_item_id),after_quantity=nonNegative(payload.after_quantity),reason=nullable(payload.reason,500),idempotency_key=uuid(payload.idempotency_key),quantity_unit=payload.quantity_unit??'package';if(!inventory_item_id||after_quantity===null||after_quantity>=1e12||!['package','meter'].includes(String(quantity_unit))||(quantity_unit==='meter'?Math.abs(after_quantity*100-Math.round(after_quantity*100))>0.000001:!Number.isInteger(after_quantity))||reason===null||!idempotency_key)throw Error('請選擇品項及有效的校正數量，散料最多兩位小數。');if(quantity_unit==='meter'&&Object.hasOwn(payload,'meter_source')){const source=payload.meter_source;if(source!=='unboxed'&&!uuid(source))throw Error('餘料來源不正確。');return rpc('count_inventory_remnant_v1',{p_actor_user_id:user!.id,p_item:inventory_item_id,p_line:source==='unboxed'?null:uuid(source),p_after:after_quantity,p_reason:reason||null,p_request:idempotency_key});}return quantity_unit==='meter'?rpc('apply_stock_adjustment_meter_v1',{p_inventory_item_id:inventory_item_id,p_after_quantity:after_quantity,p_reason:reason||null,p_idempotency_key:idempotency_key,p_actor_user_id:user!.id}):rpc("apply_stock_adjustment_verified_v1",{p_inventory_item_id:inventory_item_id,p_after_quantity:after_quantity,p_reason:reason||null,p_idempotency_key:idempotency_key,p_actor:actor}); }
  if (operation === "upsert_phone_system") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const id=text(payload.id)?uuid(payload.id):null,rowVersion=id?Number(payload.row_version):null,customer_id=uuid(payload.customer_id),service_type_id=uuid(payload.contract_service_type_id),system_name=limited(payload.system_name,160),ip_address=ipAddress(payload.ip_address),installation_location=nullable(payload.installation_location,300),device_brand=nullable(payload.device_brand,120),device_model=nullable(payload.device_model,160),notes=nullable(payload.notes,2000);
    if((text(payload.id)&&!id)||(id&&(!Number.isInteger(rowVersion)||Number(rowVersion)<1))||!customer_id||!service_type_id||!system_name||ip_address===null||installation_location===null||device_brand===null||device_model===null||notes===null) throw new Error("請完整填寫有效的總機系統資料。");
    await ensurePhoneContract(customer_id,service_type_id);
    const values={system_name,ip_address:ip_address||null,installation_location:installation_location||null,device_brand:device_brand||null,device_model:device_model||null,notes:notes||null,source:"site_data",updated_by:actor};
    return id?updatePhoneSystem(id,Number(rowVersion),customer_id,service_type_id,values):insert("phone_systems",{customer_id,contract_service_type_id:service_type_id,...values});
  }
  if (operation === "delete_phone_system") {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("總機資料或版本不正確。");
    return rpc("delete_phone_system_v1",{p_id:id,p_row_version:rowVersion,p_actor:actor});
  }
  if (operation === "upsert_phone_extension") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const sourceFieldsProvided=Object.prototype.hasOwnProperty.call(payload,"source_terminal_group")||Object.prototype.hasOwnProperty.call(payload,"source_terminal_board");
    const id=text(payload.id)?uuid(payload.id):null,rowVersion=id?Number(payload.row_version):null,customer_id=uuid(payload.customer_id),service_type_id=uuid(payload.contract_service_type_id),phone_system_id=text(payload.phone_system_id)?uuid(payload.phone_system_id):null,line_type=text(payload.line_type)||"extension",extension_number=nullable(payload.extension_number,40),extension_name=nullable(payload.extension_name,160),building_name=nullable(payload.building_name,80),floor=nullable(payload.floor,80),installation_location=nullable(payload.installation_location,300),device_brand=nullable(payload.device_brand,120),device_model=nullable(payload.device_model,160),notes=nullable(payload.notes,2000),source_terminal_group=nullable(payload.source_terminal_group,160),source_terminal_board=nullable(payload.source_terminal_board,80),system_slot=nullable(payload.system_slot,120),system_terminal_code=nullable(payload.system_terminal_code,80),field_slot=nullable(payload.field_slot,120),field_terminal_code=nullable(payload.field_terminal_code,80);
    if((text(payload.id)&&!id)||(id&&(!Number.isInteger(rowVersion)||Number(rowVersion)<1))||(text(payload.phone_system_id)&&!phone_system_id)||!customer_id||!service_type_id||!["extension","trunk","special"].includes(line_type)||(sourceFieldsProvided&&!source_terminal_group)||[extension_number,extension_name,building_name,floor,installation_location,device_brand,device_model,notes,source_terminal_group,source_terminal_board,system_slot,system_terminal_code,field_slot,field_terminal_code].some(value=>value===null)) throw new Error("請完整填寫有效的電話、來源端子、插槽與端子資料。");
    await ensurePhoneContract(customer_id,service_type_id);
    return rpc("upsert_phone_extension_v3",{p_customer_id:customer_id,p_contract_service_type_id:service_type_id,p_phone_system_id:phone_system_id,p_id:id,p_row_version:rowVersion,p_line_type:line_type,p_extension_number:extension_number||null,p_extension_name:extension_name||null,p_building_name:building_name||null,p_floor:floor||null,p_installation_location:installation_location||null,p_device_brand:device_brand||null,p_device_model:device_model||null,p_notes:notes||null,p_source_terminal_group:source_terminal_group||null,p_source_terminal_board:source_terminal_board||null,p_source_fields_provided:sourceFieldsProvided,p_system_slot:system_slot||null,p_system_terminal_code:system_terminal_code||null,p_field_slot:field_slot||null,p_field_terminal_code:field_terminal_code||null,p_actor:actor});
  }
  if (operation === "import_phone_terminal_rows") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const customer_id=uuid(payload.customer_id),service_type_id=uuid(payload.contract_service_type_id),file_name=limited(payload.file_name,255),import_type=text(payload.import_type);
    if(!customer_id||!service_type_id||!file_name||!["system","field"].includes(import_type)||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>1000) throw new Error("端子匯入資料不完整或超過 1000 筆。");
    let rows=payload.rows.map((value,index)=>{
      if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error(`第 ${index+1} 筆端子資料格式不正確。`);
      const row=value as Row,preview_status=text(row.preview_status),preview_message=nullable(row.preview_message,500),frame_name=nullable(row.frame_name,160),board=nullable(row.board,80),slot=text(row.slot),terminal_position=nullable(row.terminal_position,80),terminal_type=nullable(row.terminal_type,200),extension_number=nullable(row.extension_number,40),building=nullable(row.building,80),floor=nullable(row.floor,80),installation_location=nullable(row.installation_location,300),phone_type=text(row.phone_type)||"unknown",phone_type_match_status=text(row.phone_type_match_status),phone_type_match_message=nullable(row.phone_type_match_message,500),source_sheet=limited(row.source_sheet,120),source_row=Number(row.source_row),source_column=Number(row.source_column),existing_extension_id=text(row.existing_extension_id)?uuid(row.existing_extension_id):null;
      if(!["new","update","skip","error"].includes(preview_status)||preview_message===null||frame_name===null||board===null||terminal_position===null||terminal_type===null||extension_number===null||building===null||floor===null||installation_location===null||!["digital","analog","ip","trunk","unknown"].includes(phone_type)||(phone_type_match_status&&!["matched","unmatched","conflict","empty","not_applicable"].includes(phone_type_match_status))||phone_type_match_message===null||!source_sheet||!Number.isInteger(source_row)||source_row<1||!Number.isInteger(source_column)||source_column<1||source_column>16384||(text(row.existing_extension_id)&&!existing_extension_id)) throw new Error(`第 ${index+1} 筆端子資料欄位不完整。`);
      if(["new","update"].includes(preview_status)&&(!frame_name||!board||!/^[0-9]{1,5}$/.test(slot)||Number(slot)<1||Number(slot)>10000)) throw new Error(`第 ${index+1} 筆可匯入資料缺少端子群組、端子板或有效槽位。`);
      if(preview_status==="error"&&!preview_message) throw new Error(`第 ${index+1} 筆錯誤資料缺少原因。`);
      return {preview_status,preview_message:preview_message||null,frame_name:frame_name||null,board:board||null,slot,terminal_position:terminal_position||null,terminal_type:terminal_type||null,extension_number:extension_number||null,building:building||null,floor:floor||null,installation_location:installation_location||null,phone_type,phone_type_match_status:phone_type_match_status||null,phone_type_match_message:phone_type_match_message||null,source_sheet,source_row,source_column,existing_extension_id,raw:row.raw&&typeof row.raw==="object"&&!Array.isArray(row.raw)?row.raw:{}};
    });
    await ensurePhoneContract(customer_id,service_type_id);
    if(import_type==="field"){
      // The database rechecks customer-scoped matching and preserves every physical slot.
      return await rpc("import_phone_field_rows_v1", {
        p_customer_id:customer_id,p_contract_service_type_id:service_type_id,
        p_file_name:file_name,p_rows:rows,p_actor:actor,
      });
    }
    rows=rows.map(row=>({...row,phone_type_match_status:"not_applicable",phone_type_match_message:"系統端匯入不執行話機類型查詢"}));
    const eligibleRows=rows.filter(row=>row.preview_status==="new"||row.preview_status==="update");
    const keys=eligibleRows.map(row=>`${import_type}|${text(row.frame_name)}|${text(row.building)}|${text(row.floor)}|${text(row.board)}|${row.slot}`);
    if(new Set(keys).size!==keys.length) throw new Error("匯入檔案包含重複的棟名、樓層、端子板與槽位。");
    const numbers=eligibleRows.map(row=>text(row.extension_number)).filter(Boolean);
    if(new Set(numbers).size!==numbers.length) throw new Error("匯入檔案包含無法唯一對應的重複號碼。");
    const result=await rpc("import_phone_terminal_rows_v1",{p_customer_id:customer_id,p_contract_service_type_id:service_type_id,p_file_name:file_name,p_import_type:import_type,p_rows:rows,p_actor:actor}) as Row;
    const matchCounts=rows.reduce((counts,row)=>{const status=text(row.phone_type_match_status);if(status in counts)counts[status as keyof typeof counts]+=1;return counts;},{matched:0,unmatched:0,conflict:0,empty:0});
    const logId=uuid(result?.log_id);
    let failureReasons:unknown[]=[];
    if(logId){
      try{const logs=await get(`phone_terminal_import_logs?id=eq.${logId}&select=failure_reasons&limit=1`) as {failure_reasons?:unknown}[];if(Array.isArray(logs[0]?.failure_reasons))failureReasons=logs[0].failure_reasons;}
      catch{/* The import is already committed; a follow-up log read must not turn success into a retryable failure. */}
    }
    return {...result,phone_type_matched:matchCounts.matched,phone_type_unmatched:matchCounts.unmatched,phone_type_conflict:matchCounts.conflict,phone_type_empty:matchCounts.empty,failure_reasons:failureReasons};
  }
  if (operation === "delete_phone_extension") {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("電話資料或版本不正確。");
    return rpc("delete_phone_extension_v1",{p_id:id,p_row_version:rowVersion,p_actor:actor});
  }
  if (operation === "batch_update_phone_extensions" || operation === "batch_delete_phone_extensions") {
    requireOperation(user,operation,payload,operation === "batch_delete_phone_extensions" ? ["admin"] : ["admin","operator"]);
    const customer_id=uuid(payload.customer_id),service_type_id=uuid(payload.contract_service_type_id);
    if(!customer_id||!service_type_id||!Array.isArray(payload.rows)||payload.rows.length<1||payload.rows.length>100) throw new Error("請選擇目前頁面的 1 至 100 筆電話資料。");
    const rows=payload.rows.map((value,index)=>{
      if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error(`第 ${index+1} 筆選取資料格式不正確。`);
      const row=value as Row,id=uuid(row.id),row_version=Number(row.row_version);
      if(!id||!Number.isInteger(row_version)||row_version<1) throw new Error(`第 ${index+1} 筆電話資料或版本不正確。`);
      return {id,row_version};
    });
    if(new Set(rows.map(row=>row.id)).size!==rows.length) throw new Error("選取資料包含重複電話，請重新選取。");
    await ensurePhoneContract(customer_id,service_type_id);
    if(operation==="batch_delete_phone_extensions") return rpc("batch_delete_phone_extensions_v1",{p_customer_id:customer_id,p_contract_service_type_id:service_type_id,p_rows:rows,p_actor:actor});
    if(!payload.patch||typeof payload.patch!=="object"||Array.isArray(payload.patch)) throw new Error("請勾選至少一個要批次修改的欄位。");
    const rawPatch=payload.patch as Row,allowed=["building_name","floor","installation_location","source_terminal_group","source_terminal_board"];
    const invalidKeys=Object.keys(rawPatch).filter(key=>!allowed.includes(key));
    if(invalidKeys.length) throw new Error("批次修改包含不支援的欄位。");
    const limits:Record<string,number>={building_name:80,floor:80,installation_location:300,source_terminal_group:160,source_terminal_board:80};
    const patch:Row={};
    for(const key of allowed){
      if(!Object.prototype.hasOwnProperty.call(rawPatch,key)) continue;
      if(rawPatch[key] !== null && typeof rawPatch[key] !== "string") throw new Error("批次修改欄位格式不正確。");
      const value=nullable(rawPatch[key],limits[key]);
      if(value===null) throw new Error("批次修改欄位超過長度限制。");
      patch[key]=value||null;
    }
    if(!Object.keys(patch).length) throw new Error("請勾選至少一個要批次修改的欄位。");
    if(Object.prototype.hasOwnProperty.call(patch,"source_terminal_board")&&!Object.prototype.hasOwnProperty.call(patch,"source_terminal_group")) throw new Error("修改來源端子板時，請一併勾選來源端子群組。");
    if(Object.prototype.hasOwnProperty.call(patch,"source_terminal_group")&&!patch.source_terminal_group) throw new Error("來源端子群組不可清空。");
    return rpc("batch_update_phone_extensions_v1",{p_customer_id:customer_id,p_contract_service_type_id:service_type_id,p_rows:rows,p_patch:patch,p_actor:actor});
  }
  if (operation === "set_phone_system_credential") {
    requireOperation(user,operation,payload,["admin"]);
    const phone_system_id=uuid(payload.phone_system_id),login_username=typeof payload.login_username==="string"?payload.login_username:"",login_password=typeof payload.login_password==="string"?payload.login_password:"";
    if(!phone_system_id||login_username.length<1||login_username.length>256||login_password.length<1||login_password.length>512) throw new Error("總機登入帳號或密碼格式不正確。");
    return rpc("store_phone_system_credential_v1",{p_phone_system_id:phone_system_id,p_login_username:login_username,p_login_password:login_password,p_actor:actor});
  }
  if (operation === "reveal_phone_system_credential") {
    requireOperation(user,operation,payload,["admin"]);
    const phone_system_id=uuid(payload.phone_system_id);
    if(!phone_system_id) throw new Error("請選擇有效的總機系統。");
    const customerId=uuid(payload.customer_id),serviceId=uuid(payload.service_id);
    if(!customerId||!serviceId)throw new Error("請選擇設備管理的客戶與承攬內容。");
    await verifyDeviceCredentialAccess(user!,payload);
    await ensurePhoneContract(customerId,serviceId);
    const systems=await get(`phone_systems?select=id&id=eq.${phone_system_id}&customer_id=eq.${customerId}&contract_service_type_id=eq.${serviceId}`) as Row[];
    if(systems.length!==1)throw new Error("設備不屬於目前管理範圍。");
    return rpc("reveal_phone_system_credential_v1",{p_phone_system_id:phone_system_id,p_actor:actor});
  }
  if (operation === "create_site") { requireOperation(user,operation,payload,["admin","operator"]); const site_name=limited(payload.site_name,160),customer_id=uuid(payload.customer_id),project_id=text(payload.project_id)?uuid(payload.project_id):null,contact_id=text(payload.contact_id)?uuid(payload.contact_id):null,address=nullable(payload.address,500),phone=nullable(payload.phone,50),status=text(payload.status),notes=nullable(payload.notes,1000); if(!site_name||!customer_id||address===null||phone===null||notes===null||!["active","inactive","closed"].includes(status)) throw new Error("請完整填寫有效的案場資料。"); return rpc("create_site_auto_number_v1",{p_site_name:site_name,p_customer_id:customer_id,p_project_id:project_id,p_contact_id:contact_id,p_address:address||null,p_phone:phone||null,p_status:status,p_notes:notes||null,p_actor:actor}); }
  if (operation === "update_site") { requireOperation(user,operation,payload,["admin","operator"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version),site_name=limited(payload.site_name,160),customer_id=uuid(payload.customer_id),project_id=text(payload.project_id)?uuid(payload.project_id):null,contact_id=text(payload.contact_id)?uuid(payload.contact_id):null,address=nullable(payload.address,500),phone=nullable(payload.phone,50),status=text(payload.status),notes=nullable(payload.notes,1000); if(!id||!Number.isInteger(rowVersion)||rowVersion<1||!site_name||!customer_id||address===null||phone===null||notes===null||!["active","inactive","closed"].includes(status)) throw new Error("請完整填寫有效的案場資料。"); if(project_id){const rows=await get(`projects?id=eq.${project_id}&customer_id=eq.${customer_id}&select=id`) as Row[];if(rows.length!==1)throw new Error("所選專案不屬於此客戶。");} if(contact_id){const rows=await get(`customer_contacts?id=eq.${contact_id}&customer_id=eq.${customer_id}&select=id`) as Row[];if(rows.length!==1)throw new Error("所選聯絡人不屬於此客戶。");} return updateVersioned("sites",id,rowVersion,{site_name,customer_id,project_id,contact_id,address:address||null,phone:phone||null,status,notes:notes||null,...meta},"案場資料已被其他使用者更新，請重新載入後再修改。"); }
  if (operation === "delete_site") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version); if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("案場資料或版本不正確。"); return rpc("delete_site_record_v1",{p_id:id,p_row_version:rowVersion,p_actor:actor}); }
  if (operation === "upsert_customer_project_work_log") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const id=text(payload.id)?uuid(payload.id):null,rowVersion=text(payload.id)?Number(payload.row_version):null,project_id=text(payload.project_id)?uuid(payload.project_id):null,customer_id=uuid(payload.customer_id),project_name=limited(payload.project_name,120),log_date=date(payload.log_date),work_type=text(payload.work_type),summary=nullable(payload.summary,2000),time_period=nullable(payload.time_period,80),status=text(payload.status),worker_user_ids=Array.isArray(payload.worker_user_ids)?payload.worker_user_ids.map(uuid):[],legacyRequest=!Object.prototype.hasOwnProperty.call(payload,"time_period")&&!Object.prototype.hasOwnProperty.call(payload,"status");
    if((text(payload.id)&&!id)||(id&&(!Number.isInteger(rowVersion)||Number(rowVersion)<1))||(text(payload.project_id)&&!project_id)||!customer_id||!project_name||!log_date||!["工程施工","維修紀錄","維護保養","送貨","文書作業","場勘"].includes(work_type)||summary===null||worker_user_ids.some(workerId=>!workerId)||new Set(worker_user_ids).size!==worker_user_ids.length||worker_user_ids.length>30) throw new Error("請完整填寫工作日誌、工作類型與有效的施工人員。");
    if(Object.hasOwn(payload,"department_id")){
      if(time_period===null||!["in_progress","completed"].includes(status))throw new Error("請完整填寫工作日誌時段與狀態。");
      const requestId=payload.request_id==null||payload.request_id===""?null:uuid(payload.request_id);
      if(payload.request_id!=null&&payload.request_id!==""&&!requestId)throw new Error("工作日誌送出識別碼不正確。");
      const parameters={p_id:id,p_row_version:rowVersion,p_project_id:project_id,p_customer_id:customer_id,p_project_name:project_name,p_log_date:log_date,p_work_type:work_type,p_summary:summary||null,p_time_period:time_period||null,p_status:status,p_worker_user_ids:worker_user_ids,p_reporter_user_id:user!.id,p_maintenance_events:maintenanceEventsInput(payload.maintenance_events??[]),p_actor:actor,p_department_id:departmentIdInput(payload.department_id),p_request_id:requestId};
      const hasRepairPending=Object.hasOwn(payload,"resolved_maintenance_items")||parameters.p_maintenance_events.some(event=>Object.hasOwn(event,"pending_content")||Object.hasOwn(event,"client_key"));
      if(hasRepairPending&&(!Object.hasOwn(payload,"completed_content")||!Object.hasOwn(payload,"pending_content")))throw new Error("維修未完成資料需由完整工作日誌表單送出。");
      if(Object.hasOwn(payload,"completed_content")||Object.hasOwn(payload,"pending_content")){
        if(!Object.hasOwn(payload,"completed_content")||!Object.hasOwn(payload,"pending_content")||!requestId)throw new Error("請完整送出已完成／未完成內容與送出識別碼。");
        const completed=payload.completed_content,pending=payload.pending_content;
        if(!(completed===null&&pending===null)&&!(typeof completed==="string"&&typeof pending==="string"&&completed.length<=2000&&pending.length<=2000))throw new Error("已完成／未完成內容格式不正確。");
        if(typeof completed==="string"&&typeof pending==="string"&&[completed.trim(),pending.trim()].filter(Boolean).join("\n")!==(summary||""))throw new Error("工作內容與已完成／未完成內容不一致。");
        if(Object.hasOwn(payload,"reporter_on_site")||Object.hasOwn(payload,"subcontractor_count")||Object.hasOwn(payload,"resolved_pending_items")||hasRepairPending){
          if(typeof payload.reporter_on_site!=="boolean"||typeof payload.subcontractor_count!=="number"||!Number.isInteger(payload.subcontractor_count)||payload.subcontractor_count<0||payload.subcontractor_count>1000||!Array.isArray(payload.resolved_pending_items)||payload.resolved_pending_items.length>100)throw new Error("到場、代工人數或待辦資料不正確。");
          return rpc("save_work_log_workforce_v1",{p_actor_user_id:user!.id,p_payload:{...payload,maintenance_events:parameters.p_maintenance_events}});
        }
        if(payload.construction_plan_id)return rpc("save_construction_work_log_v1",{p_actor_user_id:user!.id,p_plan_id:uuid(payload.construction_plan_id),p_payload:{...payload,maintenance_events:parameters.p_maintenance_events}});
        return rpc("upsert_work_log_sections_v1",{...parameters,p_completed_content:completed,p_pending_content:pending});
      }
      if(payload.construction_plan_id)throw new Error("施工日誌需使用完整的工作日誌儲存流程。");
      return rpc("upsert_customer_project_work_log_department_v1",parameters);
    }
    if(payload.construction_plan_id)throw new Error("施工日誌需使用完整的工作日誌儲存流程。");
    if(legacyRequest)return rpc("upsert_customer_project_work_log_v2",{p_id:id,p_row_version:rowVersion,p_project_id:project_id,p_customer_id:customer_id,p_project_name:project_name,p_log_date:log_date,p_work_type:work_type,p_summary:summary||null,p_worker_user_ids:worker_user_ids,p_reporter_user_id:user!.id,p_actor:actor});
    if(time_period===null||!["in_progress","completed"].includes(status))throw new Error("請完整填寫工作日誌時段與狀態。");
    if(Object.prototype.hasOwnProperty.call(payload,"maintenance_events")){
      const maintenance_events=maintenanceEventsInput(payload.maintenance_events);
      const requestId = text(payload.request_id) ? uuid(payload.request_id) : null;
      if (payload.request_id != null && payload.request_id !== "" && !requestId) throw new Error("工作日誌送出識別碼不正確。");
      const parameters = {p_id:id,p_row_version:rowVersion,p_project_id:project_id,p_customer_id:customer_id,p_project_name:project_name,p_log_date:log_date,p_work_type:work_type,p_summary:summary||null,p_time_period:time_period||null,p_status:status,p_worker_user_ids:worker_user_ids,p_reporter_user_id:user!.id,p_maintenance_events:maintenance_events,p_actor:actor};
      return requestId
        ? rpc("upsert_customer_project_work_log_with_maintenance_v2",{...parameters,p_request_id:requestId})
        : rpc("upsert_customer_project_work_log_with_maintenance_v1",parameters);
    }
    return rpc("upsert_customer_project_work_log_v3",{p_id:id,p_row_version:rowVersion,p_project_id:project_id,p_customer_id:customer_id,p_project_name:project_name,p_log_date:log_date,p_work_type:work_type,p_summary:summary||null,p_time_period:time_period||null,p_status:status,p_worker_user_ids:worker_user_ids,p_reporter_user_id:user!.id,p_actor:actor});
  }
  if (operation === "delete_standalone_work_log") {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("工作日誌資料或版本不正確。");
    return rpc("soft_delete_site_work_log_v1",{p_id:id,p_row_version:rowVersion,p_reason:nullable(payload.reason,500)||"管理員刪除",p_actor_user_id:user!.id,p_actor:actor});
  }
  if (operation === "void_maintenance_event") {
    requireOperation(user,operation,payload,["admin"]);
    const id=uuid(payload.id),rowVersion=Number(payload.row_version),reason=limited(payload.reason,500);
    if(!id||!Number.isInteger(rowVersion)||rowVersion<1||!reason) throw new Error("請提供有效的維修事件與作廢原因。");
    return rpc("void_maintenance_event_v1",{p_id:id,p_row_version:rowVersion,p_reason:reason,p_actor_user_id:user!.id,p_actor:actor});
  }
  if (operation === "upsert_contract_site_entry") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const module=text(payload.module),customer_id=uuid(payload.customer_id),service_type_id=uuid(payload.contract_service_type_id),id=text(payload.id)?uuid(payload.id):null,rowVersion=Number(payload.row_version),values=payload.values&&typeof payload.values==="object"&&!Array.isArray(payload.values)?payload.values as Row:null;
    if(!customer_id||!service_type_id||!values||(text(payload.id)&&!id)||(id&&(!Number.isInteger(rowVersion)||rowVersion<1))) throw new Error("案場承攬明細資料不完整。");
    const site=await ensureContractSite(customer_id,service_type_id,actor);
    const save=(table:string,row:Row)=>id?updateSiteDetail(table,id,rowVersion,site.id,{...row,...meta}):insert(table,{site_id:site.id,...row,...meta});
    if(module==="floors"){
      const floor_code=limited(values.floor_code,20),floor_name=limited(values.floor_name,80),description=nullable(values.description,500),sort_order=text(values.sort_order)?Number(values.sort_order):0;
      if(!floor_code||!floor_name||description===null||!Number.isInteger(sort_order))throw new Error("請完整填寫樓層資料。");
      return save("site_floors",{floor_code,floor_name,description:description||null,sort_order});
    }
    if(module==="routes"){
      const route_no=limited(values.route_no,80),from_location=limited(values.from_location,160),to_location=limited(values.to_location,160),route_description=nullable(values.route_description,2000),cable_type=nullable(values.cable_type,120);
      if(!route_no||!from_location||!to_location||route_description===null||cable_type===null)throw new Error("請完整填寫走線資料。");
      return save("site_routes",{route_no,from_location,to_location,route_description:route_description||null,cable_type:cable_type||null});
    }
    if(module==="devices"){
      const device_no=limited(values.device_no,80),device_name=limited(values.device_name,160),inventory_item_id=text(values.inventory_item_id)?uuid(values.inventory_item_id):null,status=text(values.status)||"planned";
      if(!device_no||!device_name||(text(values.inventory_item_id)&&!inventory_item_id)||!SITE_DEVICE_STATUSES.includes(status))throw new Error("請完整填寫設備點位資料。");
      const detail=siteDeviceDetailInput(values);
      if(id){
        // 修改：依範本欄位代碼只更新送出的欄位；保留 ERP 清冊關聯（project_id、construction_equipment_id）、庫存品項與資料來源。
        if(detail.spreadsheet_fields){
          const current=await get(`site_devices?id=eq.${id}&site_id=eq.${site.id}&deleted_at=is.null&select=spreadsheet_fields`) as Row[];
          if(current.length!==1)throw new Error("案場資料已被其他使用者更新，請重新載入後再修改。");
          detail.spreadsheet_fields=mergeSpreadsheetFields(current[0].spreadsheet_fields,detail.spreadsheet_fields as Record<string,string>);
        }
        return updateSiteDetail("site_devices",id,rowVersion,site.id,{device_no,device_name,status,...(inventory_item_id?{inventory_item_id}:{}),...detail,updated_by:actor});
      }
      return insert("site_devices",{site_id:site.id,project_id:null,inventory_item_id,device_no,device_name,status,...detail,...meta});
    }
    if(module==="notes"){
      const note_type=limited(values.note_type,80),title=limited(values.title,160),content=limited(values.content,4000),importance=text(values.importance);
      if(!note_type||!title||!content||!["normal","important","warning"].includes(importance))throw new Error("請完整填寫施工備忘。");
      return save("site_notes",{note_type,title,content,importance});
    }
    throw new Error("不支援的承攬案場明細類型。");
  }
  if (operation === "delete_contract_site_entry") {
    requireOperation(user,operation,payload,["admin"]);
    const module=text(payload.module),customer_id=uuid(payload.customer_id),service_type_id=uuid(payload.contract_service_type_id),id=uuid(payload.id),rowVersion=Number(payload.row_version),tables:Record<string,string>={floors:"site_floors",routes:"site_routes",devices:"site_devices",notes:"site_notes"},table=tables[module];
    if(!customer_id||!service_type_id||!id||!table||!Number.isInteger(rowVersion)||rowVersion<1)throw new Error("案場承攬明細或版本不正確。");
    const sites=await get(`sites?customer_id=eq.${customer_id}&contract_service_type_id=eq.${service_type_id}&select=id&limit=2`) as {id:string}[];
    if(sites.length!==1)throw new Error("找不到案場與承攬內容的關聯。");
    return deleteSiteDetail(table,id,rowVersion,sites[0].id);
  }
  if (operation === "upsert_project_site_entry") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const module=text(payload.module),project_id=uuid(payload.project_id),id=text(payload.id)?uuid(payload.id):null,rowVersion=Number(payload.row_version),values=payload.values&&typeof payload.values==="object"&&!Array.isArray(payload.values)?payload.values as Row:null;
    if(!project_id||!values||(text(payload.id)&&!id)||(id&&(!Number.isInteger(rowVersion)||rowVersion<1))) throw new Error("案場明細資料不完整。");
    if(module==="maintenance"){
      const reported_at=date(values.reported_at),issue_description=limited(values.issue_description,4000),resolution=nullable(values.resolution,4000),rawWarranty=text(values.warranty_status),warrantyMap:Record<string,string>={"":"unknown","未知":"unknown","unknown":"unknown","保固內":"in_warranty","in_warranty":"in_warranty","保固外":"out_of_warranty","out_of_warranty":"out_of_warranty"},warranty_status=warrantyMap[rawWarranty];
      if(!reported_at||!issue_description||resolution===null||!warranty_status) throw new Error("請完整填寫維修紀錄。");
      const existing=await get(`maintenance_details?project_id=eq.${project_id}&select=project_id,row_version`) as {project_id:string;row_version:number}[];
      if(existing.length){
        if(!Number.isInteger(rowVersion)||rowVersion<1) throw new Error("維修紀錄版本不正確，請重新整理後再修改。");
        const response=await db(`maintenance_details?project_id=eq.${project_id}&row_version=eq.${rowVersion}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({reported_at,issue_description,resolution:resolution||null,warranty_status,...meta})});
        const rows=response.ok?await response.json() as Row[]:[];if(rows.length!==1)throw new Error("維修紀錄已被其他使用者更新，請重新載入後再修改。");return rows[0];
      }
      return insert("maintenance_details",{project_id,reported_at,issue_description,resolution:resolution||null,warranty_status,...meta});
    }
    const site=await ensureProjectSite(project_id,actor);
    const save=(table:string,row:Row)=>id?updateSiteDetail(table,id,rowVersion,site.id,{...row,...meta}):insert(table,{site_id:site.id,...row,...meta});
    if(module==="floors"){
      const floor_code=limited(values.floor_code,20),floor_name=limited(values.floor_name,80),description=nullable(values.description,500),sort_order=text(values.sort_order)?Number(values.sort_order):0;
      if(!floor_code||!floor_name||description===null||!Number.isInteger(sort_order))throw new Error("請完整填寫樓層資料。");return save("site_floors",{floor_code,floor_name,description:description||null,sort_order});
    }
    if(module==="routes"){
      const route_no=limited(values.route_no,80),from_location=limited(values.from_location,160),to_location=limited(values.to_location,160),route_description=nullable(values.route_description,2000),cable_type=nullable(values.cable_type,120);
      if(!route_no||!from_location||!to_location||route_description===null||cable_type===null)throw new Error("請完整填寫走線資料。");return save("site_routes",{route_no,from_location,to_location,route_description:route_description||null,cable_type:cable_type||null});
    }
    if(module==="devices"){
      const device_no=limited(values.device_no,80),device_name=limited(values.device_name,160),inventory_item_id=text(values.inventory_item_id)?uuid(values.inventory_item_id):null,status=text(values.status)||"planned",notes=nullable(values.notes,1000);
      if(!device_no||!device_name||(text(values.inventory_item_id)&&!inventory_item_id)||!["planned","installed","tested"].includes(status)||notes===null)throw new Error("請完整填寫設備點位資料。");return save("site_devices",{project_id,inventory_item_id,device_no,device_name,status,notes:notes||null});
    }
    if(module==="logs"){
      const log_date=date(values.log_date),title=limited(values.title,160),summary=nullable(values.summary,2000),work_type=text(values.work_type),worker_user_ids=Array.isArray(values.worker_user_ids)?values.worker_user_ids.map(uuid):[];
      if(!log_date||!title||summary===null||!["工程施工","維修紀錄","維護保養","送貨","文書作業","場勘"].includes(work_type)||worker_user_ids.some(workerId=>!workerId)||new Set(worker_user_ids).size!==worker_user_ids.length||worker_user_ids.length>30)throw new Error("請完整填寫工作日誌、工作類型與有效的施工人員。");
      return rpc("upsert_project_site_work_log_v1",{p_project_id:project_id,p_id:id,p_row_version:id?rowVersion:null,p_log_date:log_date,p_title:title,p_summary:summary||null,p_work_type:work_type,p_worker_user_ids:worker_user_ids,p_reporter_user_id:user!.id,p_actor:actor});
    }
    if(module==="notes"){
      const note_type=limited(values.note_type,80),title=limited(values.title,160),content=limited(values.content,4000),importance=text(values.importance);
      if(!note_type||!title||!content||!["normal","important","warning"].includes(importance))throw new Error("請完整填寫施工備忘。");return save("site_notes",{note_type,title,content,importance});
    }
    throw new Error("不支援的案場明細類型。");
  }
  if (operation === "delete_project_site_entry") {
    requireOperation(user,operation,payload,["admin"]);
    const module=text(payload.module),project_id=uuid(payload.project_id),id=uuid(payload.id),rowVersion=Number(payload.row_version);
    if(!project_id||!id||!Number.isInteger(rowVersion)||rowVersion<1)throw new Error("案場明細資料或版本不正確。");
    if(module==="maintenance"){
      if(id!==project_id)throw new Error("維修紀錄與專案不相符。");
      const response=await db(`maintenance_details?project_id=eq.${project_id}&row_version=eq.${rowVersion}`,{method:"DELETE",headers:{Prefer:"return=representation"}}),rows=response.ok?await response.json() as Row[]:[];
      if(rows.length!==1)throw new Error("維修紀錄已被其他使用者更新，請重新載入後再刪除。");return;
    }
    const tables:Record<string,string>={floors:"site_floors",routes:"site_routes",devices:"site_devices",logs:"site_work_logs",notes:"site_notes"},table=tables[module];
    if(!table)throw new Error("不支援的案場明細類型。");
    const sites=await get(`sites?project_id=eq.${project_id}&select=id&limit=2`) as {id:string}[];
    if(sites.length!==1)throw new Error("找不到案場與專案的關聯。");if(module==="logs")return rpc("soft_delete_site_work_log_v1",{p_id:id,p_row_version:rowVersion,p_reason:nullable(payload.reason,500)||"封存日誌",p_actor_user_id:user!.id,p_actor:actor});return deleteSiteDetail(table,id,rowVersion,sites[0].id);
  }
  if (operation === "create_site_floor") { requireOperation(user,operation,payload,["admin","operator"]); const site_id=uuid(payload.site_id),floor_code=limited(payload.floor_code,20),floor_name=limited(payload.floor_name,80),description=nullable(payload.description,500),sort_order=Number(payload.sort_order); if(!site_id||!floor_code||!floor_name||description===null||!Number.isInteger(sort_order)) throw new Error("請完整填寫樓層資料。"); return insert("site_floors",{site_id,floor_code,floor_name,description:description||null,sort_order,...meta}); }
  if (operation === "create_site_route") { requireOperation(user,operation,payload,["admin","operator"]); const site_id=uuid(payload.site_id),floor_id=text(payload.floor_id)?uuid(payload.floor_id):null,route_no=limited(payload.route_no,80),from_location=limited(payload.from_location,160),to_location=limited(payload.to_location,160),route_description=nullable(payload.route_description,2000),cable_type=nullable(payload.cable_type,120),notes=nullable(payload.notes,1000); if(!site_id||!route_no||!from_location||!to_location||route_description===null||cable_type===null||notes===null) throw new Error("請完整填寫走線資料。"); return insert("site_routes",{site_id,floor_id,route_no,from_location,to_location,route_description:route_description||null,cable_type:cable_type||null,notes:notes||null,...meta}); }
  if (operation === "create_site_device") { requireOperation(user,operation,payload,["admin","operator"]); const site_id=uuid(payload.site_id),project_id=text(payload.project_id)?uuid(payload.project_id):null,inventory_item_id=text(payload.inventory_item_id)?uuid(payload.inventory_item_id):null,floor_id=text(payload.floor_id)?uuid(payload.floor_id):null,device_no=limited(payload.device_no,80),device_name=limited(payload.device_name,160),notes=nullable(payload.notes,1000); if(!site_id||!device_no||!device_name||notes===null) throw new Error("請完整填寫設備點位資料。"); return insert("site_devices",{site_id,project_id,inventory_item_id,floor_id,device_no,device_name,notes:notes||null,...meta}); }
  if (operation === "create_site_work_log") { requireOperation(user,operation,payload,["admin","operator"]); const site_id=uuid(payload.site_id),log_date=date(payload.log_date),title=limited(payload.title,160),summary=nullable(payload.summary,2000),work_type=text(payload.work_type); if(!site_id||!log_date||!title||summary===null||!["工程施工","維修紀錄","維護保養","送貨","文書作業","場勘"].includes(work_type)) throw new Error("請完整填寫工作日誌與有效的工作類型。"); return insert("site_work_logs",{site_id,log_date,title,summary:summary||null,work_type,reporter_user_id:user!.id,...meta}); }
  if (operation === "create_site_note") { requireOperation(user,operation,payload,["admin","operator"]); const site_id=uuid(payload.site_id),floor_id=text(payload.floor_id)?uuid(payload.floor_id):null,note_type=limited(payload.note_type,80),title=limited(payload.title,160),content=limited(payload.content,4000),importance=text(payload.importance); if(!site_id||!note_type||!title||!content||!["normal","important","warning"].includes(importance)) throw new Error("請完整填寫施工備忘。"); return insert("site_notes",{site_id,floor_id,note_type,title,content,importance,...meta}); }
  if (operation === "create_site_asset") { requireOperation(user,operation,payload,["admin","operator"]); const site_id=uuid(payload.site_id),floor_id=text(payload.floor_id)?uuid(payload.floor_id):null,asset_type=text(payload.asset_type),title=limited(payload.title,160),description=nullable(payload.description,1000); if(!site_id||!["drawing","architecture","photo","work_log","acceptance","maintenance","other"].includes(asset_type)||!title||description===null) throw new Error("請完整填寫附件索引資料。"); return insert("site_assets",{site_id,floor_id,asset_type,title,description:description||null,...meta}); }
  if (operation === "create_contract_site_attachment_batch") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const customer_id=uuid(payload.customer_id),service_type_id=uuid(payload.contract_service_type_id),project_id=uuid(payload.project_id),values=Array.isArray(payload.rows)?payload.rows:[];
    if(!customer_id||!service_type_id||!project_id||values.length<1||values.length>10) throw new Error("承攬附件缺少客戶、承攬內容或專案資料。");
    const customers=await get(`customers?id=eq.${customer_id}&select=id,name`) as {id:string;name:string}[];
    const services=await get(`contract_service_types?id=eq.${service_type_id}&is_active=eq.true&select=id,name`) as {id:string;name:string}[];
    const links=await get(`customer_contract_services?is_active=eq.true&customer_id=eq.${customer_id}&service_type_id=eq.${service_type_id}&select=customer_id`) as {customer_id:string}[];
    const projects=await get(`projects?id=eq.${project_id}&customer_id=eq.${customer_id}&select=id,name`) as {id:string;name:string}[];
    if(customers.length!==1||services.length!==1||links.length!==1||projects.length!==1) throw new Error("找不到客戶、承攬內容與專案的有效關聯。");
    const workLogId=payload.work_log_id?uuid(payload.work_log_id):null;
    if(payload.work_log_id&&!workLogId)throw new Error("工作日誌 ID 不正確。");
    const createOnly=attachmentsCreateOnly(project_id);
    let uploadFolder="";
    const rows=values.map((value,index)=>{
      if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error(`第 ${index+1} 筆附件索引格式不正確。`);
      const row=value as Row,id=uuid(row.id),log_date=date(row.log_date),asset_type=text(row.asset_type),original_name=limited(row.original_name,160),description=nullable(row.description,1000),mime_type=limited(row.mime_type,160),file_size=nonNegative(row.file_size),nas_path=limited(row.nas_path,1000),uploaded_at=text(row.uploaded_at),sha256=text(row.sha256).toLowerCase(),conflict_resolution=text(row.conflict_resolution)||"new";
      if(!id||!log_date||!["photo","document"].includes(asset_type)||!original_name||description===null||!mime_type||file_size===null||!Number.isInteger(file_size)||!nas_path||Number.isNaN(Date.parse(uploaded_at))||!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`第 ${index+1} 筆附件索引資料不完整。`);
      const slash=nas_path.lastIndexOf("/"),folder=slash>0?nas_path.slice(0,slash):"",storedName=slash>0?nas_path.slice(slash+1):"",expectedFolder=`/GUC-ERP/${safePathPart(customers[0].name)}/${safePathPart(services[0].name)}/${safePathPart(projects[0].name)}/${log_date}`;
      if(folder!==expectedFolder||!storedName||storedName!==safePathPart(storedName)||!["new","overwrite","rename"].includes(conflict_resolution)||(conflict_resolution!=="rename"&&storedName!==safePathPart(original_name))) throw new Error(`第 ${index+1} 筆 NAS 路徑與客戶、承攬內容、專案或日期不相符。`);
      if(uploadFolder&&folder!==uploadFolder) throw new Error("同一批附件必須保存在相同日期資料夾。");
      if(createOnly&&conflict_resolution==="overwrite")throw new Error("此工作內容的附件不可覆蓋，請選擇另存新檔。");
      uploadFolder=folder;
      return {id,project_id,work_log_id:null,asset_type,title:original_name,description:description||null,original_name,mime_type,file_size,nas_path,upload_status:"uploaded",uploaded_by:user!.username,uploaded_at,sha256,...(createOnly?{create_only:true,target_work_log_id:workLogId}:{})};
    });
    if(new Set(rows.map(row=>row.id)).size!==rows.length||new Set(rows.map(row=>row.nas_path)).size!==rows.length) throw new Error("附件索引中有重複檔案。");
    if(workLogId){
      return rpc("register_work_log_attachments_v1",{p_customer_id:customer_id,p_service_type_id:service_type_id,p_project_id:project_id,p_work_log_id:workLogId,p_rows:rows,p_actor:actor});
    }
    return rpc("register_contract_site_attachments_v2",{p_customer_id:customer_id,p_service_type_id:service_type_id,p_project_id:project_id,p_rows:rows,p_actor:actor});
  }
  if (operation === "set_work_log_hidden") {
    requireRole(user,["admin"]);
    const id=uuid(payload.id);
    if(!id||typeof payload.hidden!=="boolean")throw new Error("請重新整理工作日誌後再設定。");
    return rpc("set_work_log_hidden_v1",{p_actor_user_id:user!.id,p_id:id,p_hidden:payload.hidden});
  }
  if (operation === "delete_work_log_attachment") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const id=uuid(payload.id),rowVersion=payload.row_version;
    if(!id||!Number.isInteger(rowVersion)||Number(rowVersion)<1)throw new Error("請重新整理附件清單後再刪除。");
    return rpc("delete_work_log_attachment_v1",{p_actor_user_id:user.id,p_asset_id:id,p_row_version:rowVersion});
  }
  if (operation === "create_site_attachment_batch") {
    requireOperation(user,operation,payload,["admin","operator"]);
    const project_id=uuid(payload.project_id),values=Array.isArray(payload.rows)?payload.rows:[];
    if(!project_id||values.length<1||values.length>10) throw new Error("附件索引資料不完整。");
    const projects=await get(`projects?id=eq.${project_id}&select=id,name,customer_id`) as {id:string;name:string;customer_id:string}[];
    if(projects.length!==1) throw new Error("找不到附件所屬專案。");
    const customers=await get(`customers?id=eq.${projects[0].customer_id}&select=id,name`) as {id:string;name:string}[];
    if(customers.length!==1) throw new Error("找不到附件所屬客戶。");
    let uploadFolder="";
    const rows=values.map((value,index)=>{
      if(!value||typeof value!=="object"||Array.isArray(value)) throw new Error(`第 ${index+1} 筆附件索引格式不正確。`);
      const row=value as Row,id=uuid(row.id),work_log_id=text(row.work_log_id)?uuid(row.work_log_id):null,log_date=date(row.log_date),asset_type=text(row.asset_type),original_name=limited(row.original_name,160),description=nullable(row.description,1000),mime_type=limited(row.mime_type,160),file_size=nonNegative(row.file_size),nas_path=limited(row.nas_path,1000),uploaded_at=text(row.uploaded_at),sha256=text(row.sha256).toLowerCase(),conflict_resolution=text(row.conflict_resolution)||"new";
      if(!id||(text(row.work_log_id)&&!work_log_id)||!log_date||!["photo","document"].includes(asset_type)||!original_name||description===null||!mime_type||file_size===null||!Number.isInteger(file_size)||!nas_path||Number.isNaN(Date.parse(uploaded_at))||!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`第 ${index+1} 筆附件索引資料不完整。`);
      const slash=nas_path.lastIndexOf("/"),folder=slash>0?nas_path.slice(0,slash):"",storedName=slash>0?nas_path.slice(slash+1):"",expectedFolder=`/GUC-ERP/${safePathPart(customers[0].name)}/${safePathPart(projects[0].name)}/${log_date}`;
      if(folder!==expectedFolder||!storedName||storedName!==safePathPart(storedName)||!["new","overwrite","rename"].includes(conflict_resolution)||(conflict_resolution!=="rename"&&storedName!==safePathPart(original_name))) throw new Error(`第 ${index+1} 筆 NAS 路徑與客戶、專案或日期不相符。`);
      if(uploadFolder&&folder!==uploadFolder) throw new Error("同一批附件必須保存在相同日期資料夾。");
      uploadFolder=folder;
      return {id,work_log_id,asset_type,title:original_name,description:description||null,original_name,mime_type,file_size,nas_path,upload_status:"uploaded",uploaded_by:user!.username,uploaded_at,sha256};
    });
    if(new Set(rows.map(row=>row.id)).size!==rows.length||new Set(rows.map(row=>row.nas_path)).size!==rows.length) throw new Error("附件索引中有重複檔案。");
    const workLogIds=[...new Set(rows.map(row=>row.work_log_id).filter(Boolean))] as string[];
    if(workLogIds.length){
      const logs=await get(`site_work_logs?id=in.(${workLogIds.join(",")})&select=id,site_id`) as {id:string;site_id:string}[];
      if(logs.length!==workLogIds.length) throw new Error("關聯工作日誌不存在或已刪除。");
      const siteIds=[...new Set(logs.map(log=>log.site_id))];
      const sites=await get(`sites?id=in.(${siteIds.join(",")})&project_id=eq.${project_id}&select=id`) as {id:string}[];
      if(sites.length!==siteIds.length) throw new Error("關聯工作日誌不屬於此專案。");
    }
    return rpc("register_site_attachments_v2",{p_project_id:project_id,p_rows:rows,p_actor:actor});
  }
  if (operation === "delete_site_entry") { requireOperation(user,operation,payload,["admin"]); const id=uuid(payload.id),rowVersion=Number(payload.row_version),entity=text(payload.entity); const tables:Record<string,string>={floor:"site_floors",route:"site_routes",device:"site_devices",note:"site_notes",asset:"site_assets"}; if(!id||!Number.isInteger(rowVersion)||rowVersion<1||(!tables[entity]&&entity!=="work_log")) throw new Error("案場明細資料不正確。"); if(entity==="work_log")return rpc("soft_delete_site_work_log_v1",{p_id:id,p_row_version:rowVersion,p_reason:"管理員刪除",p_actor_user_id:user!.id,p_actor:actor}); return deleteVersioned(tables[entity],id,rowVersion); }
  if (operation === "restore_database_backup") { requireOperation(user,operation,payload,["admin"]); if(!payload.backup||typeof payload.backup!=="object"||Array.isArray(payload.backup)) throw new Error("請提供已驗證的資料庫備份。"); return rpc("restore_inventory_backup",{p_backup:payload.backup,p_actor:actor}); }

  if (operation === "create_account") return createAccount(payload, user!);
  if (operation === "update_account") return updateAccount(payload, user!);
  if (operation === "delete_account") return deleteAccount(payload, user!);
  throw new Error("不支援的操作。");
}
type AuditContext = { actor: string; actorId: string; requestId: string; sourceIp: string; userAgent: string; system: string; operation?: string; target?: Row; entityType?: string; action?: string; preview?: boolean };
async function privateReadRpc(name: string, args: Row, user: AppUser) {
 return rpc(`private_${name}`, {...args,p_private_actor:user.id});
}
type PrivateScope={canViewReceiptPrices?:boolean;actorId?:string;visibility_version?:number;configured?:boolean;direct?:boolean;filters?:Record<string,Record<string,string[]|boolean>>;blocked_ids?:string[];protected_user_ids?:string[];mutation_project_ids?:string[];hidden_ids?:string[];hidden_logs?:Row[];restricted_logs?:Row[];requests?:Row[];configuration?:Row|null;configuration_users?:Row[];can_configure?:boolean;sharedResult?:boolean};
const privateContext=new AsyncLocalStorage<PrivateScope>();
async function initializePrivateAccess(user:AppUser){
 const result=await rpc("erp_private_scope_v1",{p_user_id:user.id}) as PrivateScope;
 if(typeof result?.configured!=="boolean"||!result.filters||!Array.isArray(result.blocked_ids)||!Array.isArray(result.hidden_ids))throw new Error("私人資料權限檢查失敗，請聯絡管理員。");
 Object.assign(privateContext.getStore()!,result,{actorId:user.id,canViewReceiptPrices:hasPermission(user,"purchase_prices")});
}

async function privateOperation(operation:string,payload:Row,user:AppUser){
 if(operation==="configure_erp_private_access")return rpc("configure_erp_private_access_v1",{p_actor_user_id:user.id,p_owner_user_id:uuid(payload.owner_user_id),p_viewer_user_ids:payload.viewer_user_ids,p_row_version:payload.row_version??null});
 if(operation==="set_customer_private"){requireRole(user,["admin"]);return rpc("set_customer_private_v1",{p_actor_user_id:user.id,p_customer_id:uuid(payload.customer_id),p_row_version:payload.row_version,p_is_private:payload.is_private});}
 if(operation==="request_work_log_access"){requirePermission(user,"worklogs");return rpc("request_work_log_access_v1",{p_actor_user_id:user.id,p_work_log_id:uuid(payload.work_log_id)});}
 if(operation==="review_work_log_access")return rpc("review_work_log_access_v1",{p_actor_user_id:user.id,p_request_id:uuid(payload.request_id),p_row_version:payload.row_version,p_approved:payload.approved});
 return rpc("acknowledge_work_log_access_v1",{p_actor_user_id:user.id,p_request_id:uuid(payload.request_id)});
}
function privatePublicState(){
 const scope=privateContext.getStore();
 return scope?{visibility_version:scope.visibility_version,configured:scope.configured===true,direct:scope.direct===true,configuration:scope.configuration||null,configuration_users:scope.configuration_users||[],can_configure:scope.can_configure===true,restricted_logs:scope.restricted_logs||[],requests:scope.requests||[],hidden_logs:scope.hidden_logs||[]}:null;
}
function privateReadPath(path:string){
 // filters 已依帳號計算：私人資料（未設定或為查看人時為空），再加上管理員隱藏的日誌。
 const scope=privateContext.getStore();if(!scope?.filters)return path;
 const [table,query=""]=path.split("?"),filters=scope.filters[table];
 if(!filters)return path;
 if(filters._deny_all)return table+"?select=id&limit=0";
 const params=new URLSearchParams(query),predicates:string[]=[];
 for(const [column,ids]of Object.entries(filters)){
  if(Array.isArray(ids)&&ids.length)predicates.push('or('+column+'.is.null,'+column+'.not.in.('+ids.join(',')+'))');
 }
 if(predicates.length){
  const existing=params.get("and");if(existing)predicates.unshift(existing.slice(1,-1));
  params.set("and","("+predicates.join(",")+")");
 }
 return table+"?"+params.toString();
}
function privateReadRequest(path:string,init:RequestInit={}){
 if(init.method&&init.method!=="GET")return{path,init};
 const filtered=privateReadPath(path);
 if(filtered.length<=6000||filtered===path)return{path:filtered,init};
 const scope=privateContext.getStore(),separator=path.indexOf("?"),table=separator<0?path:path.slice(0,separator);
 if(!scope?.actorId||!uuid(scope.actorId)||!/^[a-z_]+$/.test(table)||!scope.filters?.[table])throw new Error("私人資料查詢範圍不正確。");
 return{path:`rpc/private_select_${table}_v1${separator<0?"":path.slice(separator)}`,init:{...init,method:"POST",body:JSON.stringify({p_private_actor:scope.actorId})}};
}
function privateContainsId(value:unknown,blocked:Set<string>):boolean{
 if(typeof value==="string")return (value.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)||[]).some(id=>blocked.has(id.toLowerCase()));
 if(Array.isArray(value))return value.some(v=>privateContainsId(v,blocked));
 return !!value&&typeof value==="object"&&Object.values(value).some(v=>privateContainsId(v,blocked));
}
// 管理員隱藏的日誌（含維修紀錄與附件）：一般使用者不能直接指定。
// 取貨單保留原本的日誌關聯；結清來源與維修品來源只是既有關聯，由資料庫判斷。
const HIDDEN_LOG_REFERENCES=new Set(["source_log_id","source_event_id","source_maintenance_event_id"]);
function containsHiddenLog(value:unknown,hidden:Set<string>,skipLogLink:boolean,key=""):boolean{
 if(typeof value==="string")return !HIDDEN_LOG_REFERENCES.has(key)&&!(skipLogLink&&key==="work_log_id")&&hidden.has(value.trim().toLowerCase());
 if(Array.isArray(value))return value.some(item=>containsHiddenLog(item,hidden,skipLogLink,key));
 return !!value&&typeof value==="object"&&Object.entries(value).some(([name,item])=>containsHiddenLog(item,hidden,skipLogLink,name));
}
function assertHiddenLogs(payload:unknown,skipLogLink=false){
 const hidden=privateContext.getStore()?.hidden_ids;
 if(hidden?.length&&containsHiddenLog(payload,new Set(hidden),skipLogLink))throw new Error("此工作日誌已由管理員隱藏，沒有查看或修改的權限。");
}
function assertPrivatePayload(payload:unknown){
 const scope=privateContext.getStore();
 if(scope?.configured&&!scope.direct&&privateContainsId(payload,new Set(scope.blocked_ids)))throw new Error("沒有此私人資料的操作權限。");
}
async function assertPrivateMutation(operation:string,payload:Row){
 assertPrivatePayload(payload);
 assertHiddenLogs(payload,operationPermission(operation,payload)?.module==="pickups");
 const scope=privateContext.getStore();if(!scope?.configured||scope.direct)return;
 // A password reset or identity change could otherwise impersonate an allowed viewer.
 if(["update_account","delete_account"].includes(operation)&&scope.protected_user_ids?.includes(String(payload.id)))throw new Error("沒有管理此私人資料授權帳號的權限。");
 if(["update_erp_project","delete_erp_project"].includes(operation)&&scope.mutation_project_ids?.includes(String(payload.id)))throw new Error("此工作內容包含私人日誌，沒有連動修改的權限。");
 if(operation==="upsert_customer_project_work_log"){
  const projectId=uuid(payload.project_id);
  if(projectId&&scope.mutation_project_ids?.includes(projectId)){
   const projects=await get(`projects?id=eq.${projectId}&select=name,customer_id,department_id`) as Row[];
   const project=projects[0];
   if(!project||payload.project_name!==project.name||payload.customer_id!==project.customer_id||Object.hasOwn(payload,"department_id")&&(payload.department_id||null)!==(project.department_id||null))throw new Error("此工作內容包含私人日誌，沒有連動修改名稱或歸屬的權限。");
  }
 }
}
function receiptPriceResponse(body:unknown):unknown{
 if(privateContext.getStore()?.canViewReceiptPrices)return body;
 if(Array.isArray(body))return body.map(receiptPriceResponse);
 if(!body||typeof body!=="object")return body;
 return Object.fromEntries(Object.entries(body as Row).filter(([key])=>!["unit_price","receipt_financials","receipt_tax_mode","receipt_tax_rate_basis_points","receipt_discount_amount","discount_amount","financials","tax_mode","tax_rate_basis_points"].includes(key)).map(([key,value])=>[key,receiptPriceResponse(value)]));
}
// 管理員隱藏的日誌、維修紀錄、附件與施工人員關聯不回傳給一般使用者。
// 取貨單、計薪來源等只引用日誌編號的資料照常回傳；進度歷程中已遮蔽標題的項目（can_open=false）也保留。
function hiddenLogResponse(body:unknown):unknown{
 const scope=privateContext.getStore();
 if(!scope?.hidden_ids?.length||scope.sharedResult)return body;
 const hidden=new Set(scope.hidden_ids),has=(value:unknown)=>typeof value==="string"&&hidden.has(value);
 function visit(value:unknown):unknown{
  if(Array.isArray(value))return value.map(visit).filter(v=>v!==undefined);
  if(!value||typeof value!=="object")return value;
  const row=value as Row,masked=row.can_open===false||(row.log as Row|undefined)?.can_open===false;
  if(!masked&&(has(row.id)||has(row.event_id)||row.user_id&&has(row.work_log_id)))return undefined;
  return Object.fromEntries(Object.entries(row).map(([key,v])=>[key,key==="private_access"?v:visit(v)]));
 }
 return visit(body);
}
function privateResponse(body:unknown):unknown{
 return privateDataResponse(hiddenLogResponse(body));
}
function privateDataResponse(body:unknown):unknown{
 const scope=privateContext.getStore();
 if(!scope?.configured||scope.direct||scope.sharedResult)return body;
 const blocked=new Set(scope.blocked_ids);
 function visit(value:unknown):unknown{
  if(Array.isArray(value))return value.map(visit).filter(v=>v!==undefined);
  if(!value||typeof value!=="object")return value;
  const row=value as Row;
  if(Object.entries(row).some(([key,v])=>(key==="id"||key.endsWith("_id"))&&typeof v==="string"&&blocked.has(v)))return undefined;
  return Object.fromEntries(Object.entries(row).map(([key,v])=>[key,key==="private_access"?v:visit(v)]));
 }
 return visit(body);
}
const auditContext = new AsyncLocalStorage<AuditContext>();
const requestMetrics = new AsyncLocalStorage<{started:number;requests:number;transportMs:number}>();
function auditHeaders(request: Request, user?: AppUser): AuditContext {
  return { actor:user?.display_name||user?.username||"",actorId:user?.id||"",requestId:crypto.randomUUID(),sourceIp:(request.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,64),userAgent:(request.headers.get("user-agent")||"").slice(0,512),system:request.headers.get("x-guc-system")==="site"?"site":"erp" };
}
function auditProjection(record: Row): Row {
  return {...record,before_data:redactAuditValue(record.before_data),after_data:redactAuditValue(record.after_data),
    event_kind:record.event_kind||"legacy",outcome:record.outcome||"recorded",
    actor_evidence:record.actor_user_id?"account":record.actor?"text":"unknown"};
}
function redactAuditValue(value: unknown, depth=0): unknown {
  if(depth>12)return "[已省略]";
  if(Array.isArray(value))return value.map(item=>redactAuditValue(item,depth+1));
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,/login[_-]?username|login[_-]?account|password|passwd|pwd|token|authorization|cookie|secret|credential|cipher|encryption|private.?key|service.?role|api.?key|密碼|金鑰/i.test(key)?"[已遮蔽]":redactAuditValue(item,depth+1)]));
  if(typeof value==="string")return value.replace(/Bearer\s+\S+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|(?:password|token|secret|密碼)\s*[:=]\s*[^\s,;]+/gi,"[已遮蔽]");
  return value;
}
const AUDIT_ENTITIES:Record<string,string[]>={"customers":["customer_departments","customer_categories","customers","customer_contacts","customer_contract_services","contract_service_types"],"projects":["project_material_estimates","project","projects","project_workers","construction_plans","construction_plan_items","construction_plan_assignees","construction_equipment_types","construction_details","maintenance_details","project_costs"],"assignments":["work_assignment","work_assignments","staff_reports","staff_report_items","staff_report_messages"],"worklogs":["site_work_logs","hidden_work_logs","site_work_log_workers","site_assets","attachments","work_log_access_requests"],"repairs":["repair_items","repair_item","maintenance_events","maintenance_event_equipment","maintenance_event_workers","maintenance_event_result"],"phone":["phone_systems","phone_extensions","phone_terminal_points","phone_terminal_import_logs","phone_system_credentials","phone_terminal_versions"],"monitoring":["sites","site_devices","site_device_credentials","monitoring_device_imports","access_device_imports","site_spreadsheet_imports","site_spreadsheet_templates"],"inventory":["supplier_item_aliases","inventory_item","inventory_items","product_categories","stock_adjustment","stock_adjustments","suppliers","bulk_update_batches","bulk_update_batch_items","inventory_storage_locations","inventory_storage_location_categories","inventory_storage_assignments","inventory_storage_remnant_placements","inventory_storage_shelf_types","inventory_storage_floor_plans","inventory_storage_floor_blocks","inventory_item_photos"],"transactions":["stock_receipt","stock_receipts","stock_receipt_customers","stock_transaction_documents","pickup_record","pickup_records","supplier_return_documents","supplier_return_lines","supplier_return_customers","site_return_documents","site_return_lines","company_tools","company_vehicles","tool_checkout_documents","tool_checkout_borrowers","tool_checkout_lines"],"accounts":["app_user","app_users","session","app_roles","role_permissions","project_access","erp_private_access"],"accounting":["accounting_material_prices","accounting_worker_wages","supplier_payment_terms","accounting_payroll","accounting_payables"],"performance":["performance_access","performance_reviews","performance_periods","performance_templates","performance_shared_tasks"],"system":["system_operation","system_backup"]};
// Metadata only: never persist submitted passwords, salary values or request bodies.
function auditOperation(operation:string,payload:Row){
 const needed=operationPermission(operation,payload),module=needed?.module||"";
 const types:Record<string,string>={users:"app_users",settings:"app_roles",customers:"customers",suppliers:"suppliers",appointments:"work_assignments",projects:"project",inventory:"inventory_item",pickups:"pickup_record",purchases:"stock_receipt",repairs:"repair_items",phone:"phone_extensions",credentials:"phone_system_credentials",monitoring:"site_devices",monitoring_import:"monitoring_device_imports",history:"maintenance_events",worklogs:"site_work_logs",equipment:"site_devices",backup:"system_backup"};
 let entityType=types[module]||"system_operation";
  if(operation.includes("item_alias"))entityType="supplier_item_aliases";
  if(STORAGE_OPERATIONS.has(operation))entityType=operation.includes("floor_plan")?"inventory_storage_floor_plans":operation.includes("shelf_type")?"inventory_storage_shelf_types":operation.includes("remnant")?"inventory_storage_remnant_placements":operation.includes("assignment")?"inventory_storage_assignments":operation.includes("categories")?"inventory_storage_location_categories":"inventory_storage_locations";
  if(ITEM_PHOTO_OPERATIONS.has(operation))entityType="inventory_item_photos";
  if(TOOL_OPERATIONS.has(operation))entityType=operation.endsWith("company_tool")?"company_tools":operation.endsWith("company_vehicle")?"company_vehicles":"tool_checkout_documents";
  if(STAFF_REPORT_OPERATIONS.has(operation))entityType="staff_reports";
  if(operation==="delete_work_log_attachment")entityType="site_assets";
 if(/supplier_return/.test(operation))entityType="supplier_return_documents";
 else if(/site_return/.test(operation))entityType="site_return_documents";
 else if(/construction/.test(operation))entityType="construction_plans";
 else if(/work_assignment/.test(operation))entityType="work_assignments";
 else if(operation.startsWith("finance."))entityType=operation.includes("terms")?"supplier_payment_terms":"accounting_payroll";
 else if(operation.startsWith("performance."))entityType="performance_reviews";
 const action=/import/.test(operation)?"import":/export/.test(operation)?"export":operation==="delete_work_log_attachment"?"delete":needed?({CREATE:"insert",UPDATE:"update",DELETE:"delete",VIEW:"update"}[needed.action]):/delete|cancel|void/.test(operation)?"delete":/create/.test(operation)?"insert":"update";
 const references:string[]=[];
 const collect=(value:unknown,depth=0)=>{if(depth>8||references.length>5000)return;if(Array.isArray(value)){for(const item of value)collect(item,depth+1);}else if(value&&typeof value==="object")for(const [key,v]of Object.entries(value)){if(/^(id|.*_ids?)$/.test(key)){for(const item of Array.isArray(v)?v:[v]){const id=uuid(item);if(id)references.push(id);}}else if(v&&typeof v==="object")collect(v,depth+1);}};
 collect(payload);
 return {entityType,action,target:{id:uuid(payload.id)||uuid(payload.document_id)||uuid(payload.project_id),references:[...new Set(references)]}};
}
async function recordAuditOutcome(response:Response){
 const context=auditContext.getStore();
 if(context?.preview||!context?.actorId||!context.operation||["login","logout","check_monitoring_ip_conflicts"].includes(context.operation))return response;
 try{
   await insert("audit_logs",{entity_type:context.entityType||"system_operation",entity_id:context.target?.id||null,action:context.action||"update",event_kind:"request",outcome:response.ok?"completed":"failed",source:"web",actor:context.actor,
    after_data:{operation:context.operation,http_status:response.status,references:context.target?.references||[]}});
 }catch{
   // Business writes may already have committed: never turn success into a retryable
   // failure. Transactional change events remain; expose the missing result event.
   response.headers.set("X-GUC-Audit-Warning","outcome-not-recorded");
   console.error("AUDIT_OUTCOME_NOT_RECORDED",context.requestId);
   const body=await response.clone().json().catch(()=>null);
   if(body&&typeof body==="object")return new Response(JSON.stringify({...body,audit_warning:"操作結果已回傳，但送出結果日誌未完整記錄，請通知管理員；不要因此重複送出。"}),{status:response.status,headers:response.headers});
 }
 return response;
}
const VERIFICATION_ACCOUNT_PATTERN="^qah?[0-9a-f]{12}$";
async function auditRecords(params: URLSearchParams, user: AppUser) {
  if(user.permissions)requirePermission(user,"audit");else requireRole(user,["admin"]);
  const page=Math.max(1,Math.min(10000,Number(params.get("page"))||1)),size=Math.max(1,Math.min(100,Number(params.get("page_size"))||25));
  if(!Number.isInteger(page)||!Number.isInteger(size))throw new Error("分頁格式不正確。");
  const direction=params.get("sort_direction")||"desc";
  if(!["asc","desc"].includes(direction))throw new Error("日誌排序方向不正確。");
  const query=new URLSearchParams({select:"*",order:`created_at.${direction},id.${direction}`,limit:String(size),offset:String((page-1)*size)});
  const from=params.get("from"),to=params.get("to"),moduleName=params.get("module")||"",action=params.get("action")||"";
  if((from&&!date(from))||(to&&!date(to))||(from&&to&&from>to))throw new Error("日期區間不正確。");
  if(from)query.append("created_at",`gte.${from}T00:00:00+08:00`);
  if(to)query.append("created_at",`lt.${new Date(Date.parse(to)+86400000).toISOString().slice(0,10)}T00:00:00+08:00`);
  if(moduleName){if(!AUDIT_ENTITIES[moduleName])throw new Error("日誌模組不正確。");query.set("entity_type",`in.(${AUDIT_ENTITIES[moduleName].join(',')})`);}
  const actions:Record<string,string>={create:"*insert*,*create*,*add*",update:"*update*,*edit*,*set*",delete:"*delete*,*remove*",import:"*import*",export:"*export*",login:"login",logout:"logout",batch:"*batch*,*bulk*"};
  if(action){if(!actions[action])throw new Error("操作類型不正確。");query.set("action",`ilike(any).{${actions[action]}}`);}
  const safe=(v:string)=>v.normalize('NFKC').replace(/[(),.*{}"\\%_]/g," ").trim().slice(0,100);
  const actor=safe(params.get("actor")||""),keyword=safe(params.get("q")||"");
  if(actor)query.set("actor",`ilike.*${actor}*`);
  // Search only metadata in SQL; JSON casts are not accepted as PostgREST filter columns.
  if(keyword){
    const aliases:Record<string,string[]>={新增:["insert","create"],修改:["update"],刪除:["delete"],登入:["login"],登出:["logout"],匯入:["import"],批次:["batch","bulk"],客戶:["customers","customer_contract_services"],工作日誌:["site_work_logs","site_work_log_workers"],電話:["phone_"],監控:["site_devices","monitoring_"],承攬:["contract_service"],維修:["repair","maintenance_"]};
    const terms=[keyword,...(aliases[keyword]||[])];
    query.set("or",`(${terms.flatMap(term=>["actor","entity_type","action","source"].map(field=>`${field}.ilike.*${term}*`)).join(',')})`);
  }
  for(const [field,allowed] of Object.entries({event_kind:["legacy","change","request"],outcome:["recorded","completed","failed"]})){
    const value=params.get(field);if(value){if(!allowed.includes(value))throw new Error("日誌篩選格式不正確。");query.set(field,`eq.${value}`);}
  }
  for(const field of ["request_id","entity_id","actor_user_id"]){const value=params.get(field);if(value){if(!uuid(value))throw new Error("日誌識別碼不正確。");query.set(field,`eq.${value}`);}}
  if(params.get("id")){if(!/^\d+$/.test(params.get("id")!))throw new Error("日誌識別碼不正確。");query.set("id",`eq.${params.get("id")}`);}
  // Release/diagnostic tooling creates and deletes temporary accounts directly in the
  // database (no operator), named qa/qah + 12 hex. Written null-safe so no other row is hidden.
  if(params.get("hide_verification")==="1"){
    const name=(column:string)=>`or(${column}->>username.is.null,${column}->>username.not.match."${VERIFICATION_ACCOUNT_PATTERN}")`;
    query.set("and",`(or(entity_type.not.in.(app_users,app_user),actor.not.is.null,actor_user_id.not.is.null,and(${name("after_data")},${name("before_data")})))`);
  }
  const response=await db(`audit_logs?${query}`,{headers:{Prefer:"count=exact"}});
  if(!response.ok)throw new Error("日誌查詢失敗。");
  const records=(await response.json() as Row[]).map(auditProjection),total=Number(response.headers.get("content-range")?.split('/')[1]||0);
  await auditDisplayNames(records);
  let history:Row|undefined;
  if(params.get("include_history")==="1"){
    // Same authorized/private read path as the list; no unrestricted summary RPC.
    const response=await db("audit_logs?select=id,created_at&order=created_at.asc,id.asc&limit=1",{headers:{Prefer:"count=exact"}});
    if(!response.ok)throw Error("歷史範圍查詢失敗。");
    const first=await response.json() as Row[];history={first_at:first[0]?.created_at||null,total:Number(response.headers.get("content-range")?.split('/')[1]||0)};
  }
  return {records,history,pagination:{page,page_size:size,total,page_count:Math.max(1,Math.ceil(total/size))}};
}
async function auditDisplayNames(records: Row[]) {
  const definitions: [string,string,string[]][] = [
    ["app_users","display_name",["user_id","worker_user_ids","reporter_user_id"]],
    ["customers","name",["customer_id"]],["projects","name",["project_id"]],
    ["contract_service_types","name",["service_type_id","service_id","contract_service_type_id"]],
    ["inventory_items","item_name",["inventory_item_id"]]
  ];
  const objects=records.flatMap(record=>[record.before_data,record.after_data]).filter(value=>value&&typeof value==="object"&&!Array.isArray(value)) as Row[];
  const lookups=await Promise.all(definitions.map(async([table,label,fields])=>{
    const ids=[...new Set(objects.flatMap(row=>fields.flatMap(field=>Array.isArray(row[field])?row[field] as unknown[]:[row[field]])).map(uuid).filter(Boolean))].slice(0,250);
    const rows=ids.length?await get(`${table}?select=id,${label}&id=in.(${ids})`) as Row[]:[];
    return {fields,names:new Map(rows.map(row=>[row.id,row[label]]))};
  }));
  for(const record of records)for(const side of ["before","after"]){
    const original=record[`${side}_data`];if(!original||typeof original!=="object"||Array.isArray(original))continue;
    const display={...original as Row};
    for(const {fields,names} of lookups)for(const field of fields){const value=display[field];if(Array.isArray(value))display[field]=value.map(id=>names.get(id)||id);else if(names.has(value))display[field]=names.get(value);}
    record[`display_${side}`]=display;
  }
}
async function appointmentSnapshot(user:AppUser) {
  requirePermission(user,"appointments");
  const rows=await getAll("work_assignments?select=*&assignment_type=eq.appointment"+"&order=appointment_date.asc,id.asc") as Row[];
  const customerIds=[...new Set(rows.map(row=>uuid(row.customer_id)).filter(Boolean))];
  const customers=hasPermission(user,"appointments","CREATE")||hasPermission(user,"appointments","UPDATE")?await getAll(datasets.customers.path):customerIds.length?await getAll(`customers?select=id,customer_code,name,customer_category&id=in.(${customerIds})`):[];
  const assigneeIds=[...new Set(rows.map(row=>uuid(row.assignee_user_id)).filter(Boolean))];
  const users=hasPermission(user,"appointments","CREATE")||hasPermission(user,"appointments","UPDATE")?await getAll(datasets.site_workers.path):assigneeIds.length?await getAll(`app_users?select=id,display_name,is_active&id=in.(${assigneeIds})&order=display_name.asc,id.asc`):[];
  return {scope:"appointments",current_user:publicUser(user),customer_appointments:rows,customers,customer_departments:await customerDepartmentRows(customers),customer_categories:await getAll(datasets.customer_categories.path),site_workers:users,errors:[],refreshed_at:new Date().toISOString()};
}
async function constructionSnapshot(user:AppUser,projectId:string|null=null) {
 const data=await rpc("construction_scope_v1",{p_actor_user_id:user.id,p_project_id:projectId}) as Row;
 return {...data,scope:"construction_plans",current_user:publicUser(user),customer_departments:await customerDepartmentRows(data.customers),customer_categories:await getAll(datasets.customer_categories.path),errors:[]};
}
function mergeConstructionSnapshot(snapshot:Row,extra:Row,referencesOnly=false) {
 const originalLogs=(snapshot.site_work_logs||[]) as Row[],visibleLogs=(extra.site_work_logs||[]) as Row[];
 const excluded=new Set(originalLogs.filter(row=>row.construction_plan_id&&!visibleLogs.some(log=>log.id===row.id)).map(row=>row.id));
 for(const key of ["projects","customers","customer_departments","site_workers","project_workers",...(referencesOnly?[]:["site_work_log_workers","site_work_logs"])]){
  let existing=(snapshot[key]||[]) as Row[];
  if(key==="site_work_logs")existing=existing.filter(row=>!row.construction_plan_id);
  if(key==="site_work_log_workers")existing=existing.filter(row=>!excluded.has(row.work_log_id));
  const keyOf=(row:Row)=>String(row.id||`${row.project_id||row.work_log_id}:${row.user_id}`);
  snapshot[key]=[...new Map([...existing,...((extra[key]||[]) as Row[])].map(row=>[keyOf(row),row])).values()];
 }
 // Child records cannot reveal a plan log hidden by ownership/private rules.
 for(const key of ["site_assets","maintenance_events"])if(Array.isArray(snapshot[key]))snapshot[key]=(snapshot[key] as Row[]).filter(row=>!excluded.has(row.work_log_id));
 snapshot.construction_plans=extra.construction_plans||[];
 return snapshot;
}
async function dashboardCalendarSnapshot(user:AppUser,params:URLSearchParams){
 const from=date(params.get('from')),to=date(params.get('to'));
 const calendar=await rpc('dashboard_calendar_v1',{p_actor_user_id:user.id,p_from:from,p_to:to}) as Row;
 if(hasConstructionPermission(user,'construction_plans')){
  const scope=await rpc('construction_scope_v1',{p_actor_user_id:user.id,p_project_id:null}) as Row;
  const plans=((scope.construction_plans||[]) as Row[]).filter(p=>String(p.construction_date)>=from!&&String(p.construction_date)<=to!&&p.status!=='cancelled'&&Array.isArray(p.assignee_user_ids)&&p.assignee_user_ids.length);
  const projects=(scope.projects||[]) as Row[],customers=(scope.customers||[]) as Row[],workers=(scope.site_workers||[]) as Row[];
  calendar.records=[...((calendar.records||[]) as Row[]),...plans.map(p=>{const project=projects.find(r=>r.id===p.project_id),people=(p.assignee_user_ids as string[]).map(id=>({id,name:workers.find(w=>w.id===id)?.display_name||'歷史人員'}));return {...p,id:'construction:'+p.id,construction_plan_id:p.id,assignment_type:'construction',calendar_date:p.construction_date,date_source:'施工規劃日期',instructions:p.content,project:project?.name||'—',project_code:project?.project_code||'—',customer:customers.find(c=>c.id===project?.customer_id)?.name||'—',assignee:people.map(w=>w.name).join('、'),calendar_people:people,creator:workers.find(w=>w.id===p.created_by_user_id)?.display_name||'—'};})];
 }
 return {...calendar,current_user:publicUser(user),errors:[]};
}
async function dashboardSnapshot(user: AppUser, allLists=false) {
  const readList=(path:string)=>allLists?getAll(path.replace(/&limit=\d+(?=&|$)/,"")):get(path);
  const started=performance.now();
  const previousBusinessDate=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(Date.now()-86400000));
  const scoped=user.project_scoped?await privateReadRpc("work_log_scope_v1",{p_user_id:user.id},user) as Row:null;
  const assignmentTypes=[...(hasPermission(user,"worklogs")||hasPermission(user,"projects")?["general"]:[]),...(hasPermission(user,"pickups")?["pickup"]:[]),...(hasPermission(user,"appointments")?["appointment"]:[])];
  const [projects,repairs,logs,pendingAssignments,completedAssignments]=await Promise.all([
    !hasPermission(user,"projects")?[]:scoped?((scoped.projects||[]) as Row[]).filter(p=>p.status!=="completed"&&!p.deleted_at).slice(0,allLists?undefined:15):readList("projects?deleted_at=is.null&select=id,project_code,name,customer_id,status,assigned_to,updated_at&status=neq.completed&order=updated_at.desc,id.desc&limit=15"),
    !hasPermission(user,"repairs")?[]:readList("repair_items?select=id,repair_no,received_on,customer_id,department_id,inventory_item_id,issue_description,status,created_at&order=received_on.desc,created_at.desc,id.desc&limit=15"),
    !hasPermission(user,"worklogs")?[]:scoped?((scoped.site_work_logs||[]) as Row[]).filter(log=>log.log_date===previousBusinessDate):getAll(`site_work_logs?select=id,log_date,project_id,title,summary,created_at&deleted_at=is.null&log_date=eq.${previousBusinessDate}&order=created_at.asc,id.asc`),
    !assignmentTypes.length?[]:readList(`work_assignments?assignment_type=in.(${assignmentTypes.join(",")})&select=id,assignment_request_id,project_id,customer_id,appointment_type,appointment_date,construction_plan_id,construction_item_id,construction_plan_title,construction_item_title,assignee_user_id,created_by_user_id,assignment_type,instructions,inventory_item_id,pickup_quantity,assigned_date,assigned_time,status,completed_at,completion_acknowledged_at,row_version,created_at,updated_at&assignee_user_id=eq.${user.id}&status=in.(pending,in_progress)&order=created_at.asc,id.asc&limit=100`),
    !assignmentTypes.length?[]:readList(`work_assignments?assignment_type=in.(${assignmentTypes.join(",")})&select=id,assignment_request_id,project_id,customer_id,appointment_type,appointment_date,construction_plan_id,construction_item_id,construction_plan_title,construction_item_title,assignee_user_id,created_by_user_id,assignment_type,instructions,inventory_item_id,pickup_quantity,assigned_date,assigned_time,status,completed_at,completion_acknowledged_at,row_version,created_at,updated_at&created_by_user_id=eq.${user.id}&status=eq.completed&completion_acknowledged_at=is.null&order=completed_at.asc,id.asc&limit=100`),
  ]) as Row[][];
  const unique=(rows:Row[],field:string)=>[...new Set(rows.map(row=>uuid(row[field])).filter(Boolean))];
  const assignments=[...pendingAssignments,...completedAssignments],projectIds=unique([...logs,...assignments],"project_id"),itemIds=unique([...repairs,...assignments],"inventory_item_id"),logIds=unique(logs,"id"),assignmentUserIds=[...new Set([...unique(assignments,"assignee_user_id"),...unique(assignments,"created_by_user_id")])];
  const [relatedProjects,items,workers,assignmentUsers]=await Promise.all([
    projectIds.length?getAll(`projects?select=id,project_code,name,customer_id&id=in.(${projectIds})&order=id.asc`):[],
    itemIds.length?getAll(`inventory_items?select=id,item_name,brand,model&id=in.(${itemIds})&order=id.asc`):[],
    logIds.length?getAll(`site_work_log_workers?select=work_log_id,user_id&work_log_id=in.(${logIds})&order=work_log_id.asc,user_id.asc`):[],
    assignmentUserIds.length?getAll(`app_users?select=id,display_name&id=in.(${assignmentUserIds})&order=id.asc`):[]
  ]) as Row[][];
  const customerIds=unique([...projects,...repairs,...relatedProjects,...assignments],"customer_id"),workerIds=unique(workers,"user_id");
  const [customers,users]=await Promise.all([
    customerIds.length?getAll(`customers?select=id,name&id=in.(${customerIds})&order=id.asc`):[],
    workerIds.length?getAll(`app_users?select=id,display_name&id=in.(${workerIds})&order=id.asc`):[]
  ]) as Row[][];
  const lookup=(rows:Row[],id:unknown,field:string)=>rows.find(row=>row.id===id)?.[field]||"—";
  const assignmentProjection=(row:Row)=>{const project=relatedProjects.find(project=>project.id===row.project_id);return {...row,project_code:project?.project_code||"—",project:row.assignment_type==="appointment"?({repair:"客戶報修",site_visit:"預約場刊",quotation:"索取報價",construction:"預約施工"}[String(row.appointment_type)]||"客戶預約事項"):project?.name||"已刪除工作內容",customer:lookup(customers,row.customer_id||project?.customer_id,"name"),assignee:lookup(assignmentUsers,row.assignee_user_id,"display_name"),creator:lookup(assignmentUsers,row.created_by_user_id,"display_name"),item:lookup(items,row.inventory_item_id,"item_name")};};
  const construction=hasConstructionPermission(user,'construction_plans')?await rpc("construction_scope_v1",{p_actor_user_id:user.id,p_project_id:null}) as Row:{};
  const constructionOwnedProjects=new Set(((construction.project_workers||[]) as Row[]).filter(w=>w.user_id===user.id&&w.is_assignee===true).map(w=>w.project_id));
  const pendingConstruction=((construction.construction_plans||[]) as Row[]).filter(p=>["pending","in_progress"].includes(String(p.status))&&Array.isArray(p.assignee_user_ids)&&p.assignee_user_ids.length);
  const visibleConstruction=pendingConstruction.filter(p=>(p.assignee_user_ids as string[]).includes(user.id));
  const constructionUsers=[...((construction.site_workers||[]) as Row[])],knownConstructionUsers=new Set(constructionUsers.map(row=>row.id));
  // The existing scope lists active workers. Preserve historical names for
  // disabled accounts only when an already-authorized visible plan refers to them.
  const missingConstructionUserIds=[...new Set(visibleConstruction.flatMap(p=>[...(p.assignee_user_ids as unknown[]),p.created_by_user_id]).map(uuid).filter((id):id is string=>!!id&&!knownConstructionUsers.has(id)))];
  for(let start=0;start<missingConstructionUserIds.length;start+=100)constructionUsers.push(...await getAll(`app_users?select=id,display_name&id=in.(${missingConstructionUserIds.slice(start,start+100)})&order=id.asc`) as Row[]);
  const constructionProjection=(p:Row)=>{
    const project=((construction.projects||[]) as Row[]).find(row=>row.id===p.project_id);
    return {...p,id:`construction:${p.id}`,construction_plan_id:p.id,assignment_type:"construction",project_code:project?.project_code||"—",project:project?.name||"—",customer:lookup((construction.customers||[]) as Row[],project?.customer_id,"name"),instructions:p.content,creator:lookup(constructionUsers,p.created_by_user_id,"display_name"),assignee:(p.assignee_user_ids as string[]).map(id=>lookup(constructionUsers,id,"display_name")).join("、")};
  };
  const constructionTasks=pendingConstruction.filter(p=>(p.assignee_user_ids as string[]).includes(user.id)).map(constructionProjection);
  // 員工回報提醒（未讀與未結案筆數）；讀取失敗時首頁其他資料照常顯示。
  const staffReports=hasPermission(user,"staff_reports")?await rpc("staff_report_summary_v1",{p_actor:user.id}).catch(()=>null):null;
  return {scope:"dashboard",current_user:publicUser(user),errors:[],refreshed_at:new Date().toISOString(),dashboard:{staff_reports:staffReports,construction_progress:((construction.construction_plans||[]) as Row[]).filter(p=>constructionOwnedProjects.has(p.project_id)).map(p=>({...p,project:lookup((construction.projects||[]) as Row[],p.project_id,"name")})),previous_business_date:previousBusinessDate,projects:projects.map(p=>({...p,customer:lookup(customers,p.customer_id,"name")})),repairs:repairs.map(p=>({...p,customer:lookup(customers,p.customer_id,"name"),item:lookup(items,p.inventory_item_id,"item_name")})),worklogs:logs.map(p=>({...p,customer:lookup(customers,relatedProjects.find(project=>project.id===p.project_id)?.customer_id,"name"),project:lookup(relatedProjects,p.project_id,"name"),workers:workers.filter(w=>w.work_log_id===p.id).map(w=>lookup(users,w.user_id,"display_name")).join("、")})),assignments:{pending:[...pendingAssignments.map(assignmentProjection),...constructionTasks],completed:completedAssignments.map(assignmentProjection)}},timing:{gateway_ms:Math.round((performance.now()-started)*100)/100}};
}
async function monitoringIpConflicts(payload: Row) {
  const customerId=uuid(payload.customer_id),ips=Array.isArray(payload.ips)?[...new Set(payload.ips.map(v=>ipAddress(v)).filter(Boolean))]:[];
  if(!customerId||ips.length>250)throw new Error("客戶或 IP 批次格式不正確（每批最多 250 筆）。");
  const services=await get("contract_service_types?select=id&code=eq.surveillance&is_active=eq.true&limit=1") as Row[];
  if(!services[0])throw new Error("找不到監控承攬分類。");
  const links=await get(`customer_contract_services?is_active=eq.true&select=customer_id&customer_id=eq.${customerId}&service_type_id=eq.${services[0].id}&limit=1`) as Row[];
  if(!links.length)throw new Error("找不到有效的客戶承攬關聯。");
  const sites=await get(`sites?select=id&customer_id=eq.${customerId}&contract_service_type_id=eq.${services[0].id}`) as Row[];
  if(!sites.length||!ips.length)return {ips:[]};
  const records=await getAll(`site_devices?select=id,ip_address&order=id.asc&deleted_at=is.null&site_id=in.(${sites.map(s=>s.id)})&ip_address=in.(${ips.map(ip=>`"${ip}"`).join(',')})`);
  return {ips:[...new Set(records.map(row=>row.ip_address))]};
}

function attachmentsCreateOnly(projectId:string){
  const access=privateContext.getStore();
  return Boolean(access?.configured&&!access.direct&&access.mutation_project_ids?.includes(projectId));
}

async function nasUploadContext(params:URLSearchParams,user:AppUser) {
  if(params.has("construction_plan_id")){
    const planId=uuid(params.get("construction_plan_id")),projectId=uuid(params.get("project_id")),customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("contract_service_type_id"));
    if(!planId||!projectId||!customerId||!serviceId||params.get("work_log_id"))throw new Error("工程圖缺少有效的施工規劃、承攬內容、客戶或工作內容編號。");
    const context=await rpc("construction_drawing_upload_context_v1",{p_actor_user_id:user.id,p_plan_id:planId,p_service_type_id:serviceId}) as Row;
    if(context.project_id!==projectId||context.customer_id!==customerId)throw new Error("施工規劃與客戶或工作內容不相符。");
    return {...context,scope:"nas_upload_context",current_user:publicUser(user),protected_paths:[],errors:[]};
  }
  const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("contract_service_type_id")),projectId=uuid(params.get("project_id"));
  if(!customerId||!serviceId||!projectId)throw new Error("缺少有效的客戶、承攬內容或專案編號。");
  const createOnly=attachmentsCreateOnly(projectId);
  // Old NAS servers cannot enforce create-only writes. Keep those callers blocked.
  if(createOnly&&params.get("attachment_policy")!=="create_only_v1")throw new Error("此工作內容包含私人日誌，沒有共用附件目錄的操作權限。");
  // Only the four selected rows are needed; do not load the full sites/worklogs/equipment snapshot.
  const [customers,services,links,projects]=await Promise.all([
    get(`customers?select=id,name&id=eq.${customerId}&limit=1`),
    get(`contract_service_types?select=id,name,is_active&id=eq.${serviceId}&is_active=eq.true&limit=1`),
    get(`customer_contract_services?select=customer_id,service_type_id,is_active&customer_id=eq.${customerId}&service_type_id=eq.${serviceId}&is_active=eq.true&limit=1`),
    get(`projects?select=id,name,customer_id&id=eq.${projectId}&customer_id=eq.${customerId}&limit=1`)
  ]) as Row[][];
  if(customers.length!==1||services.length!==1||links.length!==1||projects.length!==1)throw new Error("找不到有效的客戶承攬內容或專案關聯，請重新選擇。");
  const workLogId=text(params.get("work_log_id"));
  if(workLogId){
    if(!uuid(workLogId))throw new Error("工作日誌 ID 不正確。");
    const logs=await get(`site_work_logs?select=id&deleted_at=is.null&id=eq.${workLogId}&project_id=eq.${projectId}&limit=1`) as Row[];
    if(logs.length!==1)throw new Error("工作日誌與工作內容不相符，請重新整理。");
  }
  const protectedPaths=workLogId&&!createOnly?(await getAll(`site_assets?select=nas_path&project_id=eq.${projectId}&work_log_id=neq.${workLogId}`) as Row[]).map(row=>row.nas_path):[];
  return {scope:"nas_upload_context",current_user:publicUser(user),customers,contract_service_types:services,customer_contract_services:links,projects,can_overwrite:!createOnly,...(workLogId?{work_log_id:workLogId,protected_paths:protectedPaths}:{}),errors:[]};
}

async function handleRequest(request: Request) {
  try {
    const requestUrl = new URL(request.url);
    const isPreviewGateway = requestUrl.pathname.replace(/\/+$/, "").includes("/inventory-gateway-preview");
    const requestAudit=auditContext.getStore();if(requestAudit)requestAudit.preview=isPreviewGateway;
    if(request.method === "GET") {
      const user = await currentUser(request);
      if (!user) return json({error:"請先以有效帳號登入。"},401);
      const params = requestUrl.searchParams;
      requireWebsite(user,requestWebsite(request,params));
      if(params.get("scope")==="finance"){
        const module=params.get("module")||"";
        if(module==="accounting_ledger"||module==="accounting_analysis"||module==="accounting_labor"){
          if(module==="accounting_labor") { requirePermission(user,"accounting_payroll"); if(!date(params.get("month")))throw Error("請選擇有效月份。"); }
          else if(module==="accounting_analysis"){requirePermission(user,"accounting_prices");requirePermission(user,params.get("mode")==="project"?"accounting_reports":"accounting_tax");}
          else {requirePermission(user,"accounting_prices");requirePermission(user,params.get("ledger_scope")==="purchases"?"accounting_payables":"quotation_invoices");}
          if(params.get("id")&&!uuid(params.get("id")))throw Error("資料識別不正確。");
          let result;
          if(module==="accounting_ledger")result=await rpc("accounting_ledger_read_v1",{p_actor:user.id,p_filters:{scope:params.get("ledger_scope")||"sales",year:params.get("year")||"2026",month:params.get("month")||null,supplier_id:params.get("supplier_id")||null,quotation_id:params.get("quotation_id")||null}});
          else if(module==="accounting_analysis")result=await rpc("accounting_analysis_read_v1",{p_actor:user.id,p_mode:params.get("mode")||"annual",p_year:Number(params.get("year")||2026),p_project:params.get("id")||null});
          else result=await rpc("accounting_labor_read_v1",{p_actor:user.id,p_month:date(params.get("month")),p_payroll:params.get("id")||null});
          return new Response(JSON.stringify({finance:result,current_user:publicUser(user)}),{headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store, private"}});
        }
        if(!["accounting_payables","accounting_payroll"].includes(module))throw Error("不支援的會計查詢。");
        requirePermission(user,module);
        const month=date(params.get("month"));if(!month)throw Error("請選擇有效月份。");
        const id=params.get("id");if(id&&!uuid(id))throw Error("資料識別不正確。");
        const result=await rpc("accounting_finance_read_v1",{p_actor:user.id,p_module:module,p_month:month,p_id:id||null});
        return new Response(JSON.stringify({finance:result,current_user:publicUser(user)}),{headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store, private"}});
      }
      if(params.get("scope")==="performance"){
        if(Deno.env.get("GUC_PERFORMANCE_ENABLED")!=="true")return json({error:"績效功能尚未啟用。"},404);
        requirePermission(user,"performance");
        const options:Row={};for(const k of ["id","year","quarter","evidence_id"])if(params.has(k))options[k]=params.get(k);
        const mode=params.get("mode")||"list";
        const result=await rpc("performance_read_v1",{p_actor:user.id,p_mode:mode,p_options:options});
        return json({scope:"performance",performance:result,current_user:publicUser(user),errors:[]});
      }
      authorizeRead(user,params,request.headers.get("x-guc-system")==="site");
      if(params.get("scope")==="inventory_storage"){const history=params.get("history_id");if(history&&!uuid(history))throw Error("位置識別碼不正確。");return json({inventory_storage:await rpc("inventory_storage_read_v3",{p_actor:user.id,p_filters:history?{history_id:history}:{}}),current_user:publicUser(user)});}
      if(params.get("scope")==="item_photos")return json({item_photos:await readItemPhotos(params,user.id),current_user:publicUser(user)});
      if(params.get("scope")==="item_aliases")return json(await rpc("item_aliases_read_v1",{p_actor:user.id,p_filters:{q:params.get("q")||"",supplier_id:params.get("supplier_id")||"",status:params.get("status")||"",history_id:params.get("history_id")||null,export:params.get("export")==="1"}}));
      if(params.get("scope")==="system_backup_authorization")return json({current_user:publicUser(user),authorized:true,action:params.get("action"),capabilities:{view:hasPermission(user,"system_backups","VIEW"),create:hasPermission(user,"system_backups","CREATE"),restore:hasPermission(user,"system_backups","UPDATE")}});
      if(params.get("entity")!=="shared_work_log")params.forEach((value,key)=>{assertPrivatePayload(value);assertHiddenLogs({[key]:value});});
      if(params.get("entity")==="shared_work_log"){requirePermission(user,"worklogs");const result=await rpc("read_shared_work_log_v1",{p_actor_user_id:user.id,p_work_log_id:uuid(params.get("id"))});privateContext.getStore()!.sharedResult=true;return json({record:result,current_user:publicUser(user)});}
      const entity = text(params.get("entity"));
      if(entity === "phone_security_audit")return json(await phoneSecurityAudit(params,user));
      if(entity === "phone_terminal_versions")return json(await phoneTerminalVersions(params));
      if(entity === "audit_logs")return json(await auditRecords(params,user));
       if (entity === "monitoring_devices") return json({...(await monitoringDevices(params)),current_user:publicUser(user),preview_readonly:isPreviewGateway});
       if (entity === "monitoring_device_detail") return json({...(await monitoringDeviceDetail(params)),current_user:publicUser(user),preview_readonly:isPreviewGateway});
       if (entity === "customer_service_management") {
         const customer=uuid(params.get("customer_id"));if(!customer)throw new Error("客戶編號不正確。");
         const [records,services]=await Promise.all([getAll(`customer_contract_services?customer_id=eq.${customer}&select=customer_id,service_type_id,is_active,notes,created_at,updated_at,row_version&order=created_at.asc`),getAll(datasets.contract_service_types.path)]);
         return json({records,services,current_user:publicUser(user),preview_readonly:isPreviewGateway});
       }
       if (entity === "equipment_history_search") {
         const customer=uuid(params.get("customer_id")),service=uuid(params.get("service_id"));if(!customer||!service)throw new Error("請選擇客戶與承攬內容。");
         return json({...await privateReadRpc("search_equipment_history_v1",{p_customer_id:customer,p_service_id:service,p_search:text(params.get("search")).slice(0,160),p_type:text(params.get("type")).slice(0,60),p_page:Math.max(1,Number(params.get("page"))||1)},user) as Row,preview_readonly:isPreviewGateway});
       }
       if (entity === "maintenance_workers") return json({records:await get("app_users?is_active=eq.true&can_work_on_site=eq.true&select=id,display_name&order=display_name.asc")});
       if (entity === "equipment_history") return json({...(await equipmentHistory(params,user) as Row),current_user:publicUser(user),preview_readonly:isPreviewGateway});
      if (entity === "monitoring_device_options") return json({...(await monitoringDeviceOptions(user,params)),preview_readonly:isPreviewGateway});
      if (entity === "monitoring_device_dashboard") return json({...(await monitoringDeviceDashboard(user)),preview_readonly:isPreviewGateway});
      if (entity === "monitoring_device_imports") return json({...(await monitoringDeviceImports(params)),current_user:publicUser(user),preview_readonly:isPreviewGateway});
      if (params.has("entity")) return json(await queryRecords(params,user));
      const scopeName = text(params.get("scope")) || "dashboard";
      if(scopeName==="receipt_supplier_items"){const supplier=uuid(params.get("supplier_id"));if(!supplier)throw Error("供應商編號不正確。");return json(await rpc("receipt_supplier_items_v1",{p_actor_user_id:user.id,p_supplier_id:supplier}));}
      if(scopeName==="receipt_delivery_options")return json(await rpc("receipt_delivery_options_v1",{p_actor_user_id:user.id}));
      if(scopeName==="dashboard_calendar")return json(await dashboardCalendarSnapshot(user,params));
      if(scopeName==="assignment_management")return json({...await withAssignmentCustomer(await rpc("work_assignment_management_v1",{p_actor_user_id:user.id}) as Row),current_user:publicUser(user),errors:[]});
      if(scopeName==="site_returns")return json({...await rpc("site_return_list_v1",{p_actor_user_id:user.id}) as Row,current_user:publicUser(user),errors:[]});
      if(scopeName==="tool_checkouts")return json({...await rpc("tool_checkout_read_v1",{p_actor:user.id}) as Row,current_user:publicUser(user),errors:[]});
      if(scopeName==="staff_reports")return json({...redactStaffReportResult(await rpc("staff_reports_read_v1",{p_actor:user.id})) as Row,current_user:publicUser(user),errors:[]});
      if(scopeName==="material_estimates"){const id=uuid(params.get("project_id"));if(!id)throw Error("請選擇工作內容。");return json(await withItemCategories(await rpc("project_material_estimates_v1",{p_actor_user_id:user.id,p_project_id:id,p_options:true}) as Row));}
      if(scopeName==="materials"||scopeName==="work_report"){
        const id=params.get("project_id");if(id&&!uuid(id))throw new Error("工作內容編號不正確。");
        const data=await rpc("work_content_report_v1",{p_actor_user_id:user.id,p_project_id:id?uuid(id):null,p_from:date(params.get("from")),p_to:date(params.get("to")),p_work_type:params.get("work_type")||null,p_accounting:false}) as Row;
        if(id&&data.report)(data.report as Row).materialEstimates=await rpc("project_material_estimates_v1",{p_actor_user_id:user.id,p_project_id:uuid(id),p_options:false});
        return json({...data,scope:scopeName,current_user:publicUser(user),customer_categories:await getAll(datasets.customer_categories.path),customer_departments:await customerDepartmentRows(data.customers),errors:[]});
      }
      if(scopeName==="pending_work_log_items"){
        const project=uuid(params.get("project_id")),day=date(params.get("from")),exclude=uuid(params.get("exclude_id"));
        if(!project||!day||params.get("exclude_id")&&!exclude)throw new Error("工作內容或日期不正確。");
        return json(await rpc(params.get("work_type")==="維修紀錄" ? "pending_maintenance_items_v1" : "pending_work_log_items_v1",{p_actor_user_id:user.id,p_project_id:project,p_log_date:day,p_exclude_id:exclude}));
      }
      if(scopeName==="construction_plans"){
        const projectId=params.get("project_id");if(projectId&&!uuid(projectId))throw new Error("工作內容編號不正確。");
        return json(await constructionSnapshot(user,projectId?uuid(projectId):null));
      }
      // 設備類型縮寫表，與此工作內容各編號開頭目前的最大號（清冊、同客戶其他工作內容、舊編號、案場設備）。
      if(scopeName==="construction_equipment_types"){
        const projectId=params.get("project_id");if(projectId&&!uuid(projectId))throw new Error("工作內容編號不正確。");
        return json({...await rpc("construction_equipment_types_v1",{p_actor_user_id:user.id,p_project_id:projectId?uuid(projectId):null}) as Row,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      // 設備編號異動歷程、設備進度紀錄（工程圖分頁）與線路清冊：查看權限由資料庫依施工規劃範圍判斷。
      if(scopeName==="construction_equipment_history"||scopeName==="construction_equipment_progress"||scopeName==="construction_cables"){
        const projectId=uuid(params.get("project_id"));if(!projectId)throw new Error("工作內容編號不正確。");
        const data=scopeName==="construction_cables"
          ?await rpc("construction_cable_links_v1",{p_actor_user_id:user.id,p_project_id:projectId}) as Row
          :scopeName==="construction_equipment_progress"
          ?{progress:await rpc("construction_equipment_progress_history_v1",{p_actor_user_id:user.id,p_project_id:projectId})}
          :{history:await rpc("construction_equipment_code_changes_v1",{p_actor_user_id:user.id,p_project_id:projectId})};
        return json({...data,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      // 昇位圖資料（線路、設備規格、版面調整、圖面版本清單）與單一圖面版本快照：查看權限由資料庫依施工規劃範圍判斷。
      if(scopeName==="construction_riser"||scopeName==="construction_riser_version"){
        const projectId=uuid(params.get("project_id"));if(!projectId)throw new Error("工作內容編號不正確。");
        const versionId=scopeName==="construction_riser_version"?uuid(params.get("version_id")):null;
        if(scopeName==="construction_riser_version"&&!versionId)throw new Error("圖面版本編號不正確。");
        const data=scopeName==="construction_riser"
          ?await rpc("construction_riser_v1",{p_actor_user_id:user.id,p_project_id:projectId}) as Row
          :{version:await rpc("construction_riser_version_v1",{p_actor_user_id:user.id,p_project_id:projectId,p_version_id:versionId})};
        return json({...data,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      // 圖面同步到案場承攬系統：ERP 同步視窗（此案的承攬內容、工程圖、圖面版本與已同步項目）。
      if(scopeName==="construction_site_views"){
        const projectId=uuid(params.get("project_id"));if(!projectId)throw new Error("工作內容編號不正確。");
        return json({...await rpc("construction_site_views_v1",{p_actor_user_id:user.id,p_project_id:projectId}) as Row,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      // 案場承攬系統：已同步的圖面清單（客戶 × 承攬內容）與單一圖面內容（昇位圖／系統拓樸 SVG；工程圖由 ERP 的 NAS 服務讀檔）。
      if(scopeName==="site_construction_views"){
        const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("service_id"));
        if(!customerId||!serviceId)throw new Error("請選擇客戶與承攬內容。");
        return json({...await rpc("site_construction_views_v1",{p_actor_user_id:user.id,p_customer_id:customerId,p_service_id:serviceId,p_include_removed:params.get("include_archived")==="1"}) as Row,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if(scopeName==="site_construction_view"){
        const viewId=uuid(params.get("view_id"));if(!viewId)throw new Error("圖面編號不正確。");
        return json({view:await rpc("site_construction_view_content_v1",{p_actor_user_id:user.id,p_view_id:viewId}),scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if(scopeName==="construction_drawings"){
        const planId=uuid(params.get("plan_id"));if(!planId)throw new Error("施工規劃編號不正確。");
        return json({...await rpc("construction_drawings_v1",{p_actor_user_id:user.id,p_plan_id:planId,p_upload:false}) as Row,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if(scopeName==="site_drawings"){
        const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("service_id"));
        if(!customerId||!serviceId)throw new Error("請選擇客戶與承攬內容。");
        return json({...await rpc("site_drawings_v1",{p_actor_user_id:user.id,p_customer_id:customerId,p_service_id:serviceId,p_include_archived:params.get("include_archived")==="1"}) as Row,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if(scopeName==="site_drawing_file"){
        const assetId=uuid(params.get("asset_id"));if(!assetId)throw new Error("圖面編號不正確。");
        return json({asset:await rpc("site_drawing_file_v1",{p_actor_user_id:user.id,p_asset_id:assetId}),scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if(scopeName==="site_drawing_upload_context"){
        const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("contract_service_type_id")),action=text(params.get("action"));
        if(!customerId||!serviceId||!["create","update"].includes(action))throw new Error("圖面缺少有效的客戶或承攬內容。");
        return json({...await rpc("site_drawing_upload_context_v1",{p_actor_user_id:user.id,p_customer_id:customerId,p_service_id:serviceId,p_action:action}) as Row,scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if(scopeName==="work_log_attachment_file"){
        const assetId=uuid(params.get("asset_id"));if(!assetId)throw new Error("附件編號不正確。");
        return json({asset:await rpc("work_log_attachment_file_v1",{p_actor_user_id:user.id,p_asset_id:assetId}),scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if(scopeName==="construction_drawing_file"){
        const assetId=uuid(params.get("asset_id"));if(!assetId)throw new Error("工程圖編號不正確。");
        return json({asset:await rpc("construction_drawing_file_v1",{p_actor_user_id:user.id,p_asset_id:assetId}),scope:scopeName,current_user:publicUser(user),errors:[]});
      }
      if (scopeName === "nas_upload_context") return json(await nasUploadContext(params,user));
      if(scopeName==="site_spreadsheet") {
        const templateOnly=params.get("template_only")==="1";
        const scope=await siteSpreadsheetScope(params,user,false,templateOnly);
        const snapshot:Row=templateOnly?{}:scope.kind==="devices"?await siteCustomerSnapshot(params,user,isPreviewGateway):await siteSpreadsheetHistory(scope.source_id!,user);
        const templates=await get(`site_spreadsheet_templates?service_id=eq.${scope.service_id}&kind=eq.${scope.kind}&device_type=eq.${scope.device_type}&select=id,service_id,kind,device_type,name,columns,row_version,updated_at`);
        return json({...scope,template:templates[0]||null,...templateOnly?{}:{records:scope.kind==="devices"?snapshot.site_devices:snapshot.events,equipment:snapshot.equipment},current_user:publicUser(user),preview_readonly:isPreviewGateway});
      }
      if (scopeName === "access_device_import") {
        const customerId=uuid(params.get("customer_id")),serviceId=uuid(params.get("service_id"));
        if(!customerId||!serviceId)throw Error("請選擇客戶與門禁承攬。");
        await accessDeviceScope(customerId,serviceId);
        const snapshot=await siteCustomerSnapshot(params,user,isPreviewGateway);
        return json({records:snapshot.site_devices,can_credentials:hasPermission(user,"credentials","UPDATE"),preview_readonly:isPreviewGateway});
      }
      if (scopeName === "site_customer") return json(await siteCustomerSnapshot(params,user,isPreviewGateway));
      if (scopeName === "session") return json({ scope: scopeName, current_user: publicUser(user), preview_readonly:isPreviewGateway, errors: [], refreshed_at: new Date().toISOString() });
      const snapshot=await scopedSnapshot(user, scopeName, params.get("options_only")==="1") as Row;
      if((Array.isArray(snapshot.receipts)||scopeName==="transactions")&&hasPermission(user,"purchases")){
        const context=await rpc("receipt_document_context_v1",{p_actor_user_id:user.id,p_document_ids:[...new Set(((snapshot.receipts||[]) as Row[]).map(r=>r.receipt_document_id||r.id))]}) as Row;
        if(Array.isArray(snapshot.receipts))snapshot.receipt_documents=context.documents;
        snapshot.money_settings=context.money_settings;
        if(scopeName==="transactions"&&params.get("options_only")!=="1")Object.assign(snapshot,await rpc("supplier_return_list_v1",{p_actor_user_id:user.id}));
      }
      if(scopeName==="worklogs"){
       const construction=hasConstructionPermission(user,'construction_plans')?await constructionSnapshot(user):{site_work_logs:[],construction_plans:[]};
       mergeConstructionSnapshot(snapshot,construction,params.get("options_only")==="1");
      }
      if(Array.isArray(snapshot.items))snapshot.stock_totals=await rpc("erp_stock_totals_v1",{p_actor_user_id:user.id});
      return json(snapshot);
    }
    if(request.method !== "POST") return json({error:"僅支援 GET 與 POST。"},405);
    const body=await request.json() as {operation?:unknown;payload?:unknown};
    const operation = text(body.operation), payload = body.payload&&typeof body.payload==="object"&&!Array.isArray(body.payload)?body.payload as Row:{};
    const context=auditContext.getStore();
    if(context){const meta=auditOperation(operation,payload);Object.assign(context,{operation,...meta});}
    if (operation === "login") { const logged = await login(payload);try{requireWebsite(logged.user,requestWebsite(request,requestUrl.searchParams,'login',payload));}catch(error){await timedFetch(`${url}/auth/v1/logout?scope=local`,{method:'POST',headers:{apikey:key,Authorization:'Bearer '+logged.session.access_token}},'結束未授權工作階段');throw error;} if(request.headers.get("x-guc-system")==="site")requirePermission(logged.user,"site"); if(!isPreviewGateway){Object.assign(auditContext.getStore()!,auditHeaders(request,logged.user));await insert("audit_logs",{entity_type:"session",entity_id:logged.user.id,action:"LOGIN",actor:logged.user.username,source:"web"});} return json({ session: logged.session, current_user: publicUser(logged.user), errors: [], refreshed_at: new Date().toISOString() }, 200); }
    if(operation === "check_monitoring_ip_conflicts"){const user=await currentUser(request);if(!user)return json({error:"請先登入。"},401);requireWebsite(user,requestWebsite(request,requestUrl.searchParams,operation,payload));requirePermission(user,"site");requirePermission(user,"monitoring");assertPrivatePayload(payload);return json(await monitoringIpConflicts(payload));}
    if(operation==="export_data"){const exportUser=await currentUser(request);if(!exportUser)return json({error:"請先登入。"},401);requireWebsite(exportUser,requestWebsite(request,requestUrl.searchParams,operation,payload));Object.assign(auditContext.getStore()!,auditHeaders(request,exportUser));if(request.headers.get("x-guc-system")==="site")requirePermission(exportUser,"site");return json(await exportErpData(payload,exportUser));}
    if (isPreviewGateway) return json({error:"Preview 環境僅允許登入與讀取；所有寫入均已封鎖。",code:"PREVIEW_READ_ONLY"},403);
    if (operation === "bootstrap_admin") {
      const existing = await get("app_users?select=id&limit=1") as Row[];
      if (existing.length) throw new Error("首位管理者已建立。");
      await createAccount({ ...payload, role: "admin" }, { id: "", auth_user_id: "", username: "", display_name: "", role: "admin", is_active: true, row_version: 1 }, true);
      return json({ ok: true, refreshed_at: new Date().toISOString() }, 201);
    }
    const user = await currentUser(request);
    if (!user) return json({error:"請先以有效帳號登入。"},401);
    Object.assign(auditContext.getStore()!,auditHeaders(request,user));
    if(operation !== "logout")requireWebsite(user,requestWebsite(request,requestUrl.searchParams,operation,payload));
    if(operation === "logout"){await insert("audit_logs",{entity_type:"session",entity_id:user.id,action:"LOGOUT",actor:user.username,source:"web"});return json({ok:true});}
    if(request.headers.get("x-guc-system")==="site")requirePermission(user,"site");
    if(operation.startsWith("ledger.")||operation.startsWith("analysis.")){
      const ledger=operation.startsWith("ledger."),op=operation.slice(ledger?7:9);
      requirePermission(user,"accounting_prices");
      requirePermission(user,ledger?(op.startsWith("supplier_")?"accounting_payables":"quotation_invoices"):(op.startsWith("tax_")||op==="overhead_save"?"accounting_tax":"accounting_reports"));
      const result=await rpc(ledger?"accounting_ledger_command_v1":"accounting_analysis_command_v1",{p_actor:user.id,p_operation:op,p_payload:payload});
      return json({ok:true,result,current_user:publicUser(user)},201);
    }
    if(operation.startsWith("finance.")){
      const op=operation.slice(8),module=op==="terms_save"?"accounting_payables":"accounting_payroll";
      requirePermission(user,module);
      if(isPreviewGateway&&op!=="payroll_calculate")return json({error:"目前為唯讀預覽。"},403);
      const result=await rpc(["labor_allocate","employer_month_save"].includes(op)?"accounting_labor_command_v1":"accounting_finance_command_v1",{p_actor:user.id,p_operation:op,p_payload:payload});
      return json({ok:true,result,current_user:publicUser(user)},op==="payroll_calculate"?200:201);
    }
    if(operation.startsWith("performance.")){
      if(Deno.env.get("GUC_PERFORMANCE_ENABLED")!=="true")return json({error:"績效功能尚未啟用。"},404);
      requirePermission(user,"performance");
      const result=await rpc("performance_command_v1",{p_actor:user.id,p_operation:operation.slice(12),p_payload:payload});
      return json({ok:true,result,current_user:publicUser(user)},201);
    }
    if(["request_work_log_access","review_work_log_access","acknowledge_work_log_access","configure_erp_private_access","set_customer_private"].includes(operation)){
      const result=await privateOperation(operation,payload,user);return json({ok:true,private_access:{result},current_user:publicUser(user)},201);
    }
    await assertPrivateMutation(operation,payload);
    if(operation==="restore_database_backup"&&privateContext.getStore()?.configured&&!privateContext.getStore()?.direct)throw new Error("私人資料啟用時，沒有資料復原權限。");
    const result = await change(operation,payload,user);
    if (operation === "reveal_phone_system_credential") {
      const credential = Array.isArray(result) ? result[0] : null;
      if (!credential) throw new Error("無法取得總機登入資料。");
      return json({ ok: true, credential, current_user: publicUser(user), refreshed_at: new Date().toISOString() },200);
    }
    if (operation === "import_phone_terminal_rows") {
      return json({ ok: true, result, current_user: publicUser(user), refreshed_at: new Date().toISOString() },201);
    }
    return json({ ok: true, result: publicMutationResult(result ?? null), current_user: publicUser(user), refreshed_at: new Date().toISOString() },201);
  } catch(error) {
    const message=error instanceof Error?error.message:"系統暫時無法完成操作。";
    if(message==="DEVICE_VERIFICATION_REQUIRED")return json({error:"請在設備管理輸入目前登入帳號的正確密碼，完成驗證後才能顯示帳密。",code:"DEVICE_VERIFICATION_REQUIRED"},403);
    const status=message.includes("權限")||message.includes("沒有執行")?403:message.startsWith("找不到")?404:message.includes("其他使用者")||message.includes("已被其他有效設備")?409:400;
    return json({error:message,code:status===403?"FORBIDDEN":status===404?"NOT_FOUND":status===409?"CONFLICT":"VALIDATION_ERROR"},status);
  }
}
// Legacy single-row writers return the table composite. Internal cost snapshots
// are only exposed through the accounting report's current-reader ACL checks.
function publicMutationResult(value: unknown): unknown { if(Array.isArray(value))return value.map(publicMutationResult);if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).filter(([key])=>!["cable_unit_cost_snapshot","cable_cost_source_receipt_ids","cable_cost_project_id_snapshot"].includes(key)).map(([key,item])=>[key,publicMutationResult(item)]));return value; }
Deno.serve(request => auditContext.run(auditHeaders(request), () => requestMetrics.run({started:performance.now(),requests:0,transportMs:0},async()=>{
  const response=await privateContext.run({},async()=>{const response=await handleRequest(request);return recordAuditOutcome(response);}),metrics=requestMetrics.getStore()!;
  response.headers.set("Server-Timing",`gateway;dur=${(performance.now()-metrics.started).toFixed(2)}, upstream;dur=${metrics.transportMs.toFixed(2)};desc="auth and database transport sum", upstream_requests;desc="${metrics.requests}"`);
  return response;
})));


function transactionNewItem(row:Row,user:AppUser|null):Row|null {
 if(!Object.hasOwn(row||{},'new_item'))return null;
 if(!user)throw Error('請先登入。');
 requirePermission(user,'inventory','VIEW');requirePermission(user,'inventory','CREATE');
 const input=row.new_item as Row;
 if(!input||typeof input!=='object'||Array.isArray(input)||row.inventory_item_id||row.quantity_unit&&row.quantity_unit!=='package')throw Error('新貨品明細不正確。');
 const category_id=uuid(input.category_id),item_name=limited(input.item_name,200),brand=limited(input.brand,120),model=nullable(input.model,120),unit=limited(input.unit,30);
 if(!category_id||!item_name||!brand||!unit||model===null)throw Error('請填寫新貨品種類、名稱、品牌及單位。');
 return {category_id,item_name,brand,model:model||null,unit};
}
function pickupRemnantInput(row:Row,unit:unknown):Row{
 if(!Object.hasOwn(row,'remnant_line_id'))return {};
 if(row.remnant_line_id!==null&&(!uuid(row.remnant_line_id)||unit!=='meter'))throw Error('請選擇有效的餘料箱，餘料箱必須以米取貨。');
 return {remnant_line_id:row.remnant_line_id===null?null:uuid(row.remnant_line_id)};
}
