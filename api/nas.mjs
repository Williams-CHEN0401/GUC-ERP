import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const LOCAL_SUPABASE_BASE = "http://guc-supabase-functions:9000";
if (process.env.GUC_LOCAL_SUPABASE === "true" && (process.env.GUC_LOCAL_DOCKER !== "true" || process.env.SUPABASE_FUNCTIONS_URL !== LOCAL_SUPABASE_BASE)) {
  throw new Error("Local Supabase requires the configured Docker Edge Runtime.");
}
const SUPABASE_BASE = process.env.GUC_LOCAL_SUPABASE === "true" ? LOCAL_SUPABASE_BASE : "https://bfgjdxhhnfotkjrbdckr.supabase.co/functions/v1";
const GATEWAY_NAME = process.env.VERCEL_ENV === "production" ? "inventory-gateway" : "inventory-gateway-preview";
const GATEWAY_ENDPOINT = `${SUPABASE_BASE}/${GATEWAY_NAME}`;
const MAX_FILES = 10;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 45_000;
const MAX_FOLDER_ATTEMPTS = 100;
const PREFLIGHT_TICKET_TTL_MS = 2 * 60 * 1000;
const NAS_CONCURRENCY = 3;
const CHUNK_BYTES = 3 * 1024 * 1024;
const INLINE_TAIL_BYTES = 4 * 1024 * 1024;
const CHUNK_TICKET_TTL_MS = 15 * 60 * 1000;
const ALLOWED_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "pdf", "docx", "xlsx"]);
const DRAWING_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "pdf", "dwg", "dxf"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRAWING_ROOT = "/施工規劃圖";
const DRAWING_MAX_FILES = 30;

function validDrawingFolderParts(parts, planId) {
  return UUID_PATTERN.test(planId) && Array.isArray(parts) && parts.length === 5
    && parts.every(part => typeof part === "string" && part === safePart(part) && part !== "." && part !== "..")
    && /^\d{4}-\d{2}-\d{2}$/.test(parts[3]) && parts[4] === planId;
}

function drawingFileName(value, attempt = 0) {
  const original = String(value || ""), extension = original.split(".").pop().toLowerCase();
  const suffix = `${attempt ? ` (${attempt})` : ""}.${extension}`;
  return `${safePart(original.slice(0, -(extension.length + 1)), "工程圖").slice(0, 100 - suffix.length)}${suffix}`;
}

function validTicketFolder(payload, config) {
  const drawing = Boolean(payload.construction_plan_id);
  const length = drawing ? 5 : 4;
  if (!Array.isArray(payload.folder_parts) || payload.folder_parts.length !== length || payload.folder_parts.some(part => part !== safePart(part))) return false;
  if (drawing && (config.root !== DRAWING_ROOT || !validDrawingFolderParts(payload.folder_parts, payload.construction_plan_id))) return false;
  return payload.target_folder === `${config.root}/${payload.folder_parts.join("/")}` && Number.isInteger(payload.existing_folder_depth) && payload.existing_folder_depth >= 0 && payload.existing_folder_depth <= length;
}

export class HttpError extends Error {
  constructor(status, message, code = "NAS_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function firstText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function elapsedMs(startedAt) {
  return Math.max(0, Date.now() - startedAt);
}

export async function mapWithConcurrency(items, limit, mapper) {
  const source = Array.from(items || []), results = new Array(source.length);
  let cursor = 0;
  const workerCount = Math.min(source.length, Math.max(1, Number(limit) || 1));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (cursor < source.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(source[index], index);
    }
  }));
  return results;
}

function ticketSecret(config) {
  return createHash("sha256").update(`guc-erp:nas-preflight:v1\0${config.password}`, "utf8").digest();
}

function authorizationHash(authorization) {
  return createHash("sha256").update(String(authorization || ""), "utf8").digest("base64url");
}

function signTicketPayload(config, encodedPayload) {
  return createHmac("sha256", ticketSecret(config)).update(encodedPayload, "utf8").digest("base64url");
}

export function createPreflightTicket(config, payload, authorization, now = Date.now()) {
  const body = {
    ...payload,
    version: 1,
    issued_at: now,
    expires_at: now + PREFLIGHT_TICKET_TTL_MS,
    nonce: randomUUID(),
    authorization_hash: authorizationHash(authorization)
  };
  const encodedPayload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  return `${encodedPayload}.${signTicketPayload(config, encodedPayload)}`;
}

function ticketError(message = "NAS 預檢結果已失效，請重新檢查後上傳。") {
  return new HttpError(409, message, "PREFLIGHT_TICKET_INVALID");
}

export function verifyPreflightTicket(config, ticket, expected, authorization, now = Date.now()) {
  const value = firstText(ticket);
  if (!value || value.length > 12_000) throw ticketError();
  const [encodedPayload, providedSignature, ...extra] = value.split(".");
  if (!encodedPayload || !providedSignature || extra.length) throw ticketError();
  const expectedSignature = signTicketPayload(config, encodedPayload);
  const providedBuffer = Buffer.from(providedSignature, "utf8"), expectedBuffer = Buffer.from(expectedSignature, "utf8");
  if (providedBuffer.length !== expectedBuffer.length || !timingSafeEqual(providedBuffer, expectedBuffer)) throw ticketError();
  let payload;
  try { payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")); } catch { throw ticketError(); }
  if (payload?.version !== 1 || !Number.isFinite(payload.issued_at) || !Number.isFinite(payload.expires_at)) throw ticketError();
  if (payload.expires_at <= now || payload.issued_at > now + 30_000 || payload.expires_at - payload.issued_at !== PREFLIGHT_TICKET_TTL_MS) throw ticketError();
  if (payload.authorization_hash !== authorizationHash(authorization) || payload.actor !== expected.actor) throw ticketError();
  for (const key of ["customer_id", "contract_service_type_id", "project_id"]) {
    if (payload[key] !== expected[key]) throw ticketError();
  }
  if((payload.work_log_id||"")!==(expected.work_log_id||""))throw ticketError();
  if ((payload.construction_plan_id || "") !== (expected.construction_plan_id || "")) throw ticketError();
  const expectedNames = validateFileNames(expected.file_names, expected.construction_plan_id ? DRAWING_MAX_FILES : MAX_FILES, Boolean(expected.construction_plan_id));
  if (!Array.isArray(payload.file_names) || payload.file_names.length !== expectedNames.length || payload.file_names.some((name, index) => name !== expectedNames[index])) throw ticketError();
  if (!validTicketFolder(payload, config)) throw ticketError();
  return payload;
}

export function safePart(value, fallback = "未分類") {
  return String(value || fallback)
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\x00-\x1F]/g, "_")
    .replace(/[. ]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100).replace(/[\uD800-\uDBFF]$/, "") || fallback;
}

function encodedPath(pathname) {
  return `/${String(pathname).split("/").filter(Boolean).map((part) => encodeURIComponent(part)).join("/")}`;
}

export function nasConfig(drawing = false) {
  const url = String(process.env.NAS_WEBDAV_URL || "").replace(/\/+$/, "");
  const username = String(process.env.NAS_WEBDAV_USERNAME || "");
  const password = String(process.env.NAS_WEBDAV_PASSWORD || "");
  const root = drawing === true ? DRAWING_ROOT : String(process.env.NAS_WEBDAV_ROOT || "/GUC-ERP").replace(/\/+$/, "") || "/GUC-ERP";
  const missing = [["NAS_WEBDAV_URL", url], ["NAS_WEBDAV_USERNAME", username], ["NAS_WEBDAV_PASSWORD", password]].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new HttpError(503, `NAS 環境變數尚未完整設定（缺少：${missing.join("、")}）。`, "NAS_CONFIG_MISSING");
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw new HttpError(500, "NAS_WEBDAV_URL 必須使用 HTTPS。", "NAS_URL_INSECURE");
  if (root !== (drawing === true ? DRAWING_ROOT : "/GUC-ERP")) throw new HttpError(500, "NAS_WEBDAV_ROOT 必須設定為 /GUC-ERP。", "NAS_ROOT_INVALID");
  return { url, username, password, root };
}

function logEvent(level, event, fields = {}) {
  const payload = { service: "erp-nas", event, ...fields };
  const writer = level === "error" ? console.error : level === "warn" ? console.warn : console.info;
  writer(JSON.stringify(payload));
}

// system：代為查詢的網站（案場承攬系統讀取已同步的工程圖時為 "site"，閘道依案場網站的權限判斷）。
async function gatewayRequest(path, authorization, label, system = "") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    return await fetch(`${GATEWAY_ENDPOINT}${path}`, {
      headers: system ? { Authorization: authorization, "x-guc-system": system } : { Authorization: authorization },
      cache: "no-store",
      signal: controller.signal
    });
  } catch (error) {
    if (error?.name === "AbortError") throw new HttpError(504, `${label}回應逾時，請稍後再試。`, "GATEWAY_TIMEOUT");
    throw new HttpError(502, `目前無法連接${label}。`, "GATEWAY_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
  }
}

async function currentUser(request, system = "") {
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new HttpError(401, "請先登入 ERP。", "AUTH_REQUIRED");
  const response = await gatewayRequest("?scope=session", authorization, "ERP 登入服務", system);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.current_user) throw new HttpError(401, "ERP 登入狀態已失效，請重新登入。", "AUTH_EXPIRED");
  return { user: data.current_user, authorization };
}

function requireLegacyAttachmentPermission(user) {
  const permitted = user.role === "admin" || (Array.isArray(user.permissions)
    ? user.permissions.some(p => p.module === "equipment" && p.can_create === true) && user.permissions.some(p => p.module === "site" && p.can_view === true)
    : ["admin", "operator"].includes(user.role));
  if (!permitted || user.project_scoped) throw new HttpError(403, "目前帳號沒有附件上傳權限。", "ROLE_FORBIDDEN");
}

async function resolveUploadContext(customerId, contractServiceTypeId, projectId, authorization, workLogId = "", constructionPlanId = "") {
  const params = new URLSearchParams({ scope: "nas_upload_context", attachment_policy: "create_only_v1", customer_id: customerId, contract_service_type_id: contractServiceTypeId, project_id: projectId, ...(workLogId?{work_log_id:workLogId}:{}), ...(constructionPlanId ? {construction_plan_id: constructionPlanId} : {}) });
  const response = await gatewayRequest(`?${params}`, authorization, "ERP 承攬資料服務");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError([400, 401, 403, 404, 409].includes(response.status) ? response.status : 502, data.error || "無法讀取 ERP 承攬資料。", "CONTRACT_LOOKUP_FAILED");
  if(workLogId&&data.work_log_id!==workLogId)throw new HttpError(400,"工作日誌關聯驗證失敗。","WORK_LOG_INVALID");
  const customer = Array.isArray(data.customers) ? data.customers.find((row) => row.id === customerId) : null;
  const contractService = Array.isArray(data.contract_service_types) ? data.contract_service_types.find((row) => row.id === contractServiceTypeId && row.is_active !== false) : null;
  const linked = Array.isArray(data.customer_contract_services) && data.customer_contract_services.some((row) => row.customer_id === customerId && row.service_type_id === contractServiceTypeId && row.is_active !== false);
  if (!customer || !contractService || !linked) throw new HttpError(400, "找不到客戶承攬內容或關聯已失效，請重新選擇。", "CONTRACT_NOT_FOUND");
  const project = Array.isArray(data.projects) ? data.projects.find((row) => row.id === projectId && row.customer_id === customerId) : null;
  if (!project) throw new HttpError(400, "找不到此客戶的專案；缺少專案時禁止上傳。", "PROJECT_REQUIRED");
  if (constructionPlanId) {
    if (data.construction_plan_id !== constructionPlanId || data.can_upload !== true) throw new HttpError(403, "沒有此施工規劃的工程圖上傳權限。", "DRAWING_ACCESS_DENIED");
    const parts = data.folder_parts;
    if (!validDrawingFolderParts(parts, constructionPlanId) || parts[0] !== safePart(customer.name, "未命名客戶") || parts[1] !== safePart(contractService.name, "未命名承攬內容") || parts[2] !== safePart(project.name, "未命名專案") || parts[3] !== formatTaipeiDate()) throw new HttpError(409, "工程圖資料夾關聯不正確，請重新讀取施工規劃。", "DRAWING_CONTEXT_INVALID");
    return { folderParts: parts, logDate: parts[3], protectedPaths: Array.isArray(data.protected_paths) ? data.protected_paths : [] };
  }

  return {
    contractServiceName: safePart(contractService.name, "未命名承攬內容"),
    customerName: safePart(customer.name, "未命名客戶"),
    projectName: safePart(project.name, "未命名專案"),
    logDate: formatTaipeiDate(),
    canOverwrite: data.can_overwrite !== false,
    protectedPaths: Array.isArray(data.protected_paths)?data.protected_paths:[]
  };
}

export function formatTaipeiDate(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export async function davRequest(config, method, pathname, body, extraHeaders = {}) {
  const controller = new AbortController();
  const timeoutMs = Number(config.requestTimeoutMs) > 0 ? Number(config.requestTimeoutMs) : REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${config.url}${encodedPath(pathname)}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.username}:${config.password}`, "utf8").toString("base64")}`,
        ...extraHeaders
      },
      body,
      redirect: "error",
      signal: controller.signal
    });
  } catch (error) {
    if (error?.name === "AbortError") throw new HttpError(504, "NAS 回應逾時，請稍後再試。", "NAS_TIMEOUT");
    throw new HttpError(502, "Vercel 目前無法連接 NAS WebDAV。", "NAS_UNREACHABLE");
  } finally {
    clearTimeout(timer);
  }
}

function statusError(status, action, root = "/GUC-ERP") {
  if (status === 401) return new HttpError(502, "NAS 專用帳號或密碼不正確。", "NAS_AUTH_FAILED");
  if (status === 403) return new HttpError(502, `NAS 專用帳號沒有 ${root} 存取權限。`, "NAS_PERMISSION_DENIED");
  if (status === 404) return new HttpError(502, `NAS 上找不到 ${root} 共用資料夾。`, "NAS_ROOT_MISSING");
  if (status === 423) return new HttpError(503, "NAS 目標目前被鎖定，請稍後再試。", "NAS_LOCKED");
  if (status >= 500) return new HttpError(502, `NAS ${action}暫時失敗（${status}）。`, "NAS_UPSTREAM_ERROR");
  return new HttpError(502, `NAS ${action}失敗（${status}）。`, "NAS_UNEXPECTED_STATUS");
}

async function requireRoot(config, request = davRequest) {
  const response = await request(config, "PROPFIND", config.root, undefined, { Depth: "0" });
  if (![200, 207].includes(response.status)) throw statusError(response.status, "根目錄檢查", config.root);
}

async function pathExists(config, pathname, request = davRequest) {
  const response = await request(config, "PROPFIND", pathname, undefined, { Depth: "0" });
  if ([200, 207].includes(response.status)) return true;
  if (response.status === 404) return false;
  throw statusError(response.status, "路徑檢查", config.root);
}

export async function ensureNestedFolder(config, parts, request = davRequest, knownExistingDepth = 0) {
  let pathname = config.root;
  for (let index = 0; index < parts.length; index += 1) {
    const rawPart = parts[index];
    pathname += `/${safePart(rawPart)}`;
    if (index < knownExistingDepth) continue;
    if (await pathExists(config, pathname, request)) continue;
    const created = await request(config, "MKCOL", pathname);
    if (![201, 204, 405].includes(created.status)) throw statusError(created.status, "資料夾建立", config.root);
    if (created.status === 405 && !(await pathExists(config, pathname, request))) throw new HttpError(409, "NAS 資料夾建立發生競態衝突，請重試。", "NAS_FOLDER_RACE");
  }
  return pathname;
}

export async function inspectNestedFolders(config, parts, request = davRequest) {
  let pathname = config.root, parentExists = true;
  const folders = [];
  for (const rawPart of parts) {
    pathname += `/${safePart(rawPart)}`;
    const exists = parentExists ? await pathExists(config, pathname, request) : false;
    folders.push({ pathname, exists });
    parentExists = exists;
  }
  return folders;
}

function splitFileName(fileName) {
  const index = fileName.lastIndexOf(".");
  return index > 0 ? { stem: fileName.slice(0, index), extension: fileName.slice(index) } : { stem: fileName, extension: "" };
}

export function renamedFileName(fileName, attempt) {
  const { stem, extension } = splitFileName(safePart(fileName, "附件"));
  return safePart(`${stem} (${attempt})${extension}`, "附件");
}

export async function allocateRenamedFile(config, targetFolder, fileName, request = davRequest, drawing = false) {
  for (let attempt = 2; attempt <= 101; attempt += 1) {
    const storedName = drawing ? drawingFileName(fileName, attempt) : renamedFileName(fileName, attempt);
    const nasPath = `${targetFolder}/${storedName}`;
    if (!(await pathExists(config, nasPath, request))) return { storedName, nasPath };
  }
  throw new HttpError(409, "同名檔案過多，無法取得可用的新檔名。", "NAS_RENAME_LIMIT");
}

async function preflightFiles(config, targetFolder, fileNames, request = davRequest, maxFiles = MAX_FILES, drawing = false) {
  return mapWithConcurrency(validateFileNames(fileNames,maxFiles,drawing), NAS_CONCURRENCY, async (storedName) => {
    const nasPath = `${targetFolder}/${storedName}`;
    const exists = await pathExists(config, nasPath, request);
    const suggestion = exists ? await allocateRenamedFile(config, targetFolder, storedName, request, drawing) : null;
    return { name: storedName, nas_path: nasPath, exists, suggested_name: suggestion?.storedName || "" };
  });
}

export function formatFolderTimestamp(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Taipei",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value])
  );
  return `${parts.year}${parts.month}${parts.day}_${parts.hour}${parts.minute}${parts.second}`;
}

export function folderCandidateName(baseName, timestamp, attempt) {
  if (attempt === 0) return baseName;
  if (attempt === 1) return `${baseName}_${timestamp}`;
  return `${baseName}_${timestamp}_${String(attempt).padStart(2, "0")}`;
}

export async function allocateUploadFolder(config, baseName, now = new Date(), request = davRequest) {
  const timestamp = formatFolderTimestamp(now);
  for (let attempt = 0; attempt < MAX_FOLDER_ATTEMPTS; attempt += 1) {
    const name = folderCandidateName(baseName, timestamp, attempt);
    const pathname = `${config.root}/${name}`;
    if (await pathExists(config, pathname, request)) continue;

    const created = await request(config, "MKCOL", pathname);
    if ([201, 204].includes(created.status)) return { pathname, collisionResolved: attempt > 0, attempt };
    if ([405, 409, 412].includes(created.status)) continue;
    throw statusError(created.status, "資料夾建立", config.root);
  }
  throw new HttpError(409, "NAS 無法取得唯一資料夾名稱，請稍後再試。", "NAS_FOLDER_COLLISION_LIMIT");
}

function supportedFile(file, drawing = false) {
  const extension = String(file.name || "").split(".").pop()?.toLowerCase() || "";
  return (drawing ? DRAWING_EXTENSIONS : ALLOWED_EXTENSIONS).has(extension);
}

export function validateUploadFiles(files, maxFiles = MAX_FILES, maxTotal = MAX_TOTAL_BYTES, drawing = false) {
  if (!files.length || files.length > maxFiles) throw new HttpError(400, `請選擇 1～${maxFiles} 個附件。`, "FILE_COUNT_INVALID");
  if (files.reduce((sum, file) => sum + Number(file.size || 0), 0) > maxTotal) throw new HttpError(413, `單次附件合計不可超過 ${maxTotal/1024/1024} MB。`, "TOTAL_SIZE_EXCEEDED");
  for (const file of files) {
    if (!Number(file.size)) throw new HttpError(400, `${safePart(file.name, "附件")} 是空白檔案，請重新選擇。`, "EMPTY_FILE");
    if (file.size > MAX_FILE_BYTES) throw new HttpError(413, `${safePart(file.name, "附件")} 超過 20 MB。`, "FILE_SIZE_EXCEEDED");
    if (!String(file.name || "").trim() || String(file.name).length > 160) throw new HttpError(400, "附件檔名不可空白或超過 160 個字元。", "FILE_NAME_INVALID");
    if (!supportedFile(file, drawing)) throw new HttpError(415, `${safePart(file.name, "附件")} 的檔案格式不支援。`, "FILE_TYPE_UNSUPPORTED");
  }
  const names = files.map((file) => (drawing ? drawingFileName(file.name) : safePart(file.name, "附件")).toLocaleLowerCase("zh-Hant"));
  if (new Set(names).size !== names.length) throw new HttpError(400, "同一批附件不可包含重複檔名。", "DUPLICATE_FILE_NAME");
}

export function validateFileNames(names, maxFiles = MAX_FILES, drawing = false) {
  if (!Array.isArray(names) || names.length < 1 || names.length > maxFiles) throw new HttpError(400, `請提供 1～${maxFiles} 個附件檔名。`, "FILE_COUNT_INVALID");
  const sanitized = names.map((name) => {
    const original = firstText(name);
    if (!original || original.length > 160) throw new HttpError(400, "附件檔名不可空白或超過 160 個字元。", "FILE_NAME_INVALID");
    const extension = original.split(".").pop()?.toLowerCase() || "";
    if (!(drawing ? DRAWING_EXTENSIONS : ALLOWED_EXTENSIONS).has(extension)) throw new HttpError(415, `${safePart(original, "附件")} 的檔案格式不支援。`, "FILE_TYPE_UNSUPPORTED");
    return drawing ? drawingFileName(original) : safePart(original, "附件");
  });
  if (new Set(sanitized.map((name) => name.toLocaleLowerCase("zh-Hant"))).size !== sanitized.length) throw new HttpError(400, "同一批附件不可包含重複檔名。", "DUPLICATE_FILE_NAME");
  return sanitized;
}

function contentLengthFromPropfind(xml) {
  const match = String(xml || "").match(/<(?:[^:>]+:)?getcontentlength[^>]*>\s*(\d+)\s*<\/(?:[^:>]+:)?getcontentlength>/i);
  return match ? Number(match[1]) : null;
}

export async function verifyUploadedFile(config, nasPath, expectedBytes, request = davRequest) {
  const head = await request(config, "HEAD", nasPath);
  if ([200, 204].includes(head.status)) {
    const length = head.headers?.get?.("content-length");
    if (length !== null && Number(length) !== expectedBytes) throw new HttpError(502, "NAS 檔案大小驗證失敗。", "NAS_SIZE_MISMATCH");
    return true;
  }
  if (head.status === 404) throw new HttpError(502, "NAS 寫入後找不到檔案。", "NAS_VERIFY_MISSING");
  if (![405, 501].includes(head.status)) throw statusError(head.status, "檔案驗證", config.root);

  const propfind = await request(config, "PROPFIND", nasPath, undefined, { Depth: "0" });
  if (![200, 207].includes(propfind.status)) throw statusError(propfind.status, "檔案驗證", config.root);
  const recordedBytes = contentLengthFromPropfind(await propfind.text());
  if (recordedBytes !== null && recordedBytes !== expectedBytes) throw new HttpError(502, "NAS 檔案大小驗證失敗。", "NAS_SIZE_MISMATCH");
  return true;
}

export function drawingMimeType(name) {
  const extension = String(name || "").split(".").pop().toLowerCase();
  return ({ pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", heic: "image/heic", heif: "image/heif" })[extension] || "application/octet-stream";
}

function matchesFileContent(ext, bytes) {
  const header = bytes.subarray(0, 4096), ascii = header.toString("latin1");
  return ext === "pdf" ? ascii.startsWith("%PDF-")
    : ext === "png" ? header.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : ["jpg", "jpeg"].includes(ext) ? header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
    : ext === "webp" ? ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP"
    : ["heic", "heif"].includes(ext) ? ascii.slice(4, 8) === "ftyp" && /heic|heix|hevc|hevx|mif1|msf1/.test(ascii.slice(8, 40))
    : ext === "dwg" ? /^AC10\d{2}/.test(ascii)
    : ext === "dxf" ? ascii.startsWith("AutoCAD Binary DXF\r\n\x1a\0") || /^\s*0\s*\r?\n\s*SECTION\s*\r?\n/i.test(ascii.replace(/^\xef\xbb\xbf/, "")) : false;
}

export function validateDrawingBytes(name, bytes) {
  if (!matchesFileContent(String(name || "").split(".").pop().toLowerCase(), bytes)) throw new HttpError(415, "工程圖內容與副檔名不符，請確認原始檔案格式。", "DRAWING_CONTENT_INVALID");
}

async function uploadFile(config, targetFolder, file, conflictAction = "new", request = davRequest, drawing = false) {
  const totalStartedAt = Date.now(), readStartedAt = Date.now();
  const buffer = Buffer.from(await file.arrayBuffer());
  if (drawing) validateDrawingBytes(file.name, buffer);
  const readMs = elapsedMs(readStartedAt), conflictStartedAt = Date.now();
  const id = randomUUID(), originalName = String(file.name || "attachment"), safeName = drawing ? drawingFileName(originalName) : safePart(originalName, "attachment");
  let storedName = safeName, nasPath = `${targetFolder}/${storedName}`, resolution = "new";
  const exists = await pathExists(config, nasPath, request);
  if (exists) {
    if (conflictAction === "cancel") return { skipped: true, originalName, reason: "使用者取消同名檔案" };
    if (conflictAction === "rename") { const allocated = await allocateRenamedFile(config, targetFolder, safeName, request, drawing); storedName = allocated.storedName; nasPath = allocated.nasPath; resolution = "rename"; }
    else if (conflictAction === "overwrite") resolution = "overwrite";
    else throw new HttpError(409, `${safeName} 已存在，請選擇覆蓋、另存新檔或取消。`, "NAS_FILE_CONFLICT");
  }
  const conflictMs = elapsedMs(conflictStartedAt), putStartedAt = Date.now();
  const response = await request(config, "PUT", nasPath, buffer, {
    "Content-Type": drawing ? drawingMimeType(file.name) : file.type || "application/octet-stream",
    "Content-Length": String(buffer.length),
    [resolution === "overwrite" ? "If-Match" : "If-None-Match"]: "*"
  });
  if (response.status === 412) throw new HttpError(409, `${storedName} 的狀態已改變，請重新檢查後再上傳。`, "NAS_FILE_RACE");
  if (![200, 201, 204].includes(response.status)) throw statusError(response.status, "檔案寫入", config.root);
  const putMs = elapsedMs(putStartedAt), verifyStartedAt = Date.now();
  await verifyUploadedFile(config, nasPath, buffer.length, request);
  const verifyMs = elapsedMs(verifyStartedAt), hashStartedAt = Date.now();
  const sha256 = createHash("sha256").update(buffer).digest("hex"), hashMs = elapsedMs(hashStartedAt);
  return { id, originalName, storedName, nasPath, conflictResolution: resolution, size: buffer.length, sha256, timing: { read_ms: readMs, conflict_ms: conflictMs, put_ms: putMs, verify_ms: verifyMs, hash_ms: hashMs, total_ms: elapsedMs(totalStartedAt) } };
}

// Each browser request stays below the hosting payload limit; NAS keeps the original bytes.
export function verifyChunkTicket(config, value, expected, authorization, now = Date.now()) {
  if (typeof value !== "string" || value.length > 16000) throw ticketError();
  const [encoded, signature, ...extra] = value.split(".");
  if (!encoded || !signature || extra.length) throw ticketError();
  const validSignature = signTicketPayload(config, encoded);
  if (signature.length !== validSignature.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(validSignature))) throw ticketError();
  let ticket;
  try { ticket = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { throw ticketError(); }
  if (ticket.version !== 2 || ticket.purpose !== "nas-chunks" || !Number.isFinite(ticket.expires_at) || ticket.expires_at <= now || ticket.expires_at - ticket.issued_at !== CHUNK_TICKET_TTL_MS || ticket.issued_at > now + 30000) throw ticketError();
  if (ticket.authorization_hash !== authorizationHash(authorization) || ticket.actor !== expected.actor) throw ticketError();
  for (const key of ["customer_id", "contract_service_type_id", "project_id"]) if (ticket[key] !== expected[key]) throw ticketError();
  if((ticket.work_log_id||"")!==(expected.work_log_id||""))throw ticketError();
  if ((ticket.construction_plan_id || "") !== (expected.construction_plan_id || "")) throw ticketError();
  if (!/^[a-f0-9-]{36}$/.test(ticket.nonce) || !/^[a-f0-9]{64}$/.test(ticket.sha256) || !Number.isInteger(ticket.size) || ticket.size < 1 || ticket.size > MAX_FILE_BYTES) throw ticketError();
  if (ticket.tail_bytes !== undefined && (!Number.isInteger(ticket.tail_bytes) || ticket.tail_bytes < 0 || ticket.tail_bytes > Math.min(ticket.size, INLINE_TAIL_BYTES))) throw ticketError();
  if (ticket.existing_folder_depth !== undefined && (!Number.isInteger(ticket.existing_folder_depth) || ticket.existing_folder_depth < 0 || ticket.existing_folder_depth > (expected.construction_plan_id ? 5 : 4))) throw ticketError();
  validateFileNames([ticket.name], MAX_FILES, Boolean(expected.construction_plan_id));
  if (!validTicketFolder({ ...ticket, existing_folder_depth: ticket.existing_folder_depth || 0 }, config)) throw ticketError();
  return ticket;
}

function requireOverwritePermission(action, context) {
  if (action === "overwrite" && context?.canOverwrite === false) {
    throw new HttpError(409, "此工作內容的附件不可覆蓋，請選擇另存新檔。", "NAS_OVERWRITE_FORBIDDEN");
  }
}

async function handleChunkUpload({ config, form, mode, user, authorization, customerId, contractServiceTypeId, projectId, workLogId, constructionPlanId, requestId, authMs, formMs, checkedContext }) {
  const startedAt = Date.now();
  const expected = { actor: user.username, customer_id: customerId, contract_service_type_id: contractServiceTypeId, project_id: projectId, ...(workLogId?{work_log_id:workLogId}:{}), ...(constructionPlanId ? {construction_plan_id: constructionPlanId} : {}) };
  if (mode === "begin_file") {
    const name = firstText(form.get("file_name")), size = Number(form.get("file_size")), sha256 = firstText(form.get("sha256"));
    validateUploadFiles([{ name, size }], MAX_FILES, MAX_TOTAL_BYTES, Boolean(constructionPlanId));
    if (!Number.isInteger(size) || !/^[a-f0-9]{64}$/.test(sha256)) throw new HttpError(400, "附件大小或校驗資料不正確。", "FILE_METADATA_INVALID");
    const preflight = verifyPreflightTicket(config, firstText(form.get("preflight_ticket")), { ...expected, file_names: [name] }, authorization);
    if (preflight.expected_size !== undefined && preflight.expected_size !== size) throw ticketError();
    const tailBytes = form.get("inline_tail") === "true" ? Math.min(size, INLINE_TAIL_BYTES) : 0;
    const conflict = firstText(form.get("conflict_action")) || "new";
    requireOverwritePermission(conflict, checkedContext);
    if (!["new", "rename", "overwrite"].includes(conflict)) throw new HttpError(400, "同名檔案處理選項不正確。", "CONFLICT_ACTION_INVALID");
    const now = Date.now(), ticket = {
      ...expected, version: 2, purpose: "nas-chunks", issued_at: now, expires_at: now + CHUNK_TICKET_TTL_MS,
      authorization_hash: authorizationHash(authorization), nonce: randomUUID(), name, size, sha256,
      mime_type: firstText(form.get("mime_type")).slice(0, 150) || "application/octet-stream",
      description: firstText(form.get("description")).slice(0, 1000), asset_type: firstText(form.get("attachment_type")) === "document" ? "document" : "photo",
      conflict, folder_parts: preflight.folder_parts, target_folder: preflight.target_folder,
      tail_bytes: tailBytes, existing_folder_depth: preflight.existing_folder_depth
    };
    const stage = `${config.root}/.erp-upload-${ticket.nonce}`;
    const created = await davRequest(config, "MKCOL", stage);
    if (created.status !== 201) throw statusError(created.status, "上傳暫存建立", config.root);
    const encoded = Buffer.from(JSON.stringify(ticket)).toString("base64url");
    return json({ ok: true, upload_ticket: `${encoded}.${signTicketPayload(config, encoded)}`, chunk_bytes: CHUNK_BYTES, tail_bytes: tailBytes, chunk_count: Math.ceil((size - tailBytes) / CHUNK_BYTES) });
  }
  const ticket = verifyChunkTicket(config, firstText(form.get("upload_ticket")), expected, authorization);
  const tailBytes = ticket.tail_bytes || 0, prefixBytes = ticket.size - tailBytes;
  const stage = `${config.root}/.erp-upload-${ticket.nonce}`, count = Math.ceil(prefixBytes / CHUNK_BYTES);
  if (mode === "cancel_file") {
    const removed = await davRequest(config, "DELETE", stage);
    if (![200, 204, 404].includes(removed.status)) throw statusError(removed.status, "上傳暫存清除", config.root);
    return json({ ok: true });
  }
  if (mode === "upload_chunk") {
    const index = Number(form.get("chunk_index")), chunk = form.get("chunk");
    if (!form.has("chunk_index") || !Number.isInteger(index) || index < 0 || index >= count || !chunk || typeof chunk.arrayBuffer !== "function" || chunk.size !== Math.min(CHUNK_BYTES, prefixBytes - index * CHUNK_BYTES)) throw new HttpError(400, "照片分段大小或順序不正確。", "CHUNK_INVALID");
    const response = await davRequest(config, "PUT", `${stage}/${index}.part`, Buffer.from(await chunk.arrayBuffer()), { "Content-Type": "application/octet-stream", "Content-Length": String(chunk.size) });
    if (![200, 201, 204].includes(response.status)) throw statusError(response.status, "照片分段傳送", config.root);
    return json({ ok: true, chunk_index: index });
  }
  // Recheck current customer/service/project access before creating a final attachment.
  const tail = form.get("tail");
  if (tailBytes && (!tail || typeof tail.arrayBuffer !== "function" || tail.size !== tailBytes)) throw new HttpError(409, "照片最後一段不完整，請重新上傳。", "CHUNK_TAIL_INVALID");
  if (!tailBytes && tail) throw new HttpError(400, "照片分段格式不正確。", "CHUNK_TAIL_INVALID");
  const contextStartedAt = Date.now();
  // checkedContext was resolved for this same request moments ago; avoid a second identical Gateway lookup.
  const finalContext=checkedContext||await resolveUploadContext(customerId, contractServiceTypeId, projectId, authorization,workLogId,constructionPlanId);
  requireOverwritePermission(ticket.conflict, finalContext);
  if(ticket.conflict==="overwrite"&&finalContext.protectedPaths.includes(`${ticket.target_folder}/${constructionPlanId ? drawingFileName(ticket.name) : safePart(ticket.name)}`))throw new HttpError(409,"此檔案已屬於其他工作日誌，請選擇另存新檔。","WORK_LOG_FILE_CONFLICT");
  const contextMs = elapsedMs(contextStartedAt), readStartedAt = Date.now();
  const parts = await mapWithConcurrency(Array.from({ length: count }, (_, i) => i), NAS_CONCURRENCY, async index => {
    const response = await davRequest(config, "GET", `${stage}/${index}.part`);
    if (response.status === 404) throw new HttpError(409, "照片尚未傳送完整，請重新上傳。", "CHUNK_MISSING");
    if (!response.ok) throw statusError(response.status, "照片分段讀取", config.root);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== Math.min(CHUNK_BYTES, prefixBytes - index * CHUNK_BYTES)) throw new HttpError(409, "照片分段不完整，請重新上傳。", "CHUNK_SIZE_MISMATCH");
    return bytes;
  });
  if (tailBytes) parts.push(Buffer.from(await tail.arrayBuffer()));
  const readMs = elapsedMs(readStartedAt), bytes = Buffer.concat(parts);
  if (createHash("sha256").update(bytes).digest("hex") !== ticket.sha256) throw new HttpError(409, "照片內容校驗失敗，請重新上傳。", "FILE_HASH_MISMATCH");
  await ensureNestedFolder(config, ticket.folder_parts, davRequest, ticket.existing_folder_depth || 0);
  const result = await uploadFile(config, ticket.target_folder, new File([bytes], ticket.name, { type: ticket.mime_type }), ticket.conflict, davRequest, Boolean(constructionPlanId));
  const uploaded = { id: result.id, customer_id: customerId, contract_service_type_id: contractServiceTypeId, project_id: projectId,
    ...(constructionPlanId ? {construction_plan_id: constructionPlanId} : {}),
    log_date: ticket.folder_parts[3], title: result.originalName, description: ticket.description, asset_type: ticket.asset_type,
    original_name: result.originalName, mime_type: constructionPlanId ? drawingMimeType(result.originalName) : ticket.mime_type, file_size: result.size, nas_path: result.nasPath,
    stored_name: result.storedName, conflict_resolution: result.conflictResolution, upload_status: "uploaded", uploaded_by: user.username,
    uploaded_at: new Date().toISOString(), sha256: result.sha256 };
  try { const removed = await davRequest(config, "DELETE", stage); if (![200, 204, 404].includes(removed.status)) logEvent("warn", "chunk_cleanup_failed"); }
  catch { logEvent("warn", "chunk_cleanup_failed"); }
  logEvent("info", "chunk_upload_completed", { request_id: requestId, bytes: result.size, chunks: count, inline_tail_bytes: tailBytes, nas_payload_bytes: prefixBytes * 2 + result.size, timing: { auth_ms: authMs, form_ms: formMs, context_ms: contextMs, chunk_read_ms: readMs, final_write_ms: result.timing.total_ms, total_ms: authMs + formMs + elapsedMs(startedAt) } });
  return json({ ok: true, upload_folder: ticket.target_folder, uploaded: [uploaded], failed: [] }, 201);
}

// site：案場承攬系統讀取已同步的工程圖（mode=site_drawing&view_id=…），權限為案場承攬系統查看權限與同步紀錄，
// 其餘與施工規劃的工程圖讀取相同（同一份 NAS 原檔、相同的路徑與完整性檢查）。
async function readDrawing(request, config, authorization, site = false) {
  const url = new URL(request.url), requestedId = firstText(url.searchParams.get(site ? "view_id" : "asset_id"));
  if (!UUID_PATTERN.test(requestedId)) throw new HttpError(400, "請選擇已保存的工程圖。", "DRAWING_ASSET_REQUIRED");
  const query = site ? { scope: "site_construction_view", view_id: requestedId } : { scope: "construction_drawing_file", asset_id: requestedId };
  const response = await gatewayRequest(`?${new URLSearchParams(query)}`, authorization, "ERP 工程圖服務", site ? "site" : "");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError([400,401,403,404,409].includes(response.status) ? response.status : 502, data.error || "無法讀取工程圖。", "DRAWING_ACCESS_DENIED");
  if (site && (data.view?.id !== requestedId || data.view?.view_type !== "drawing")) throw new HttpError(404, "找不到已同步的工程圖。", "DRAWING_NOT_FOUND");
  const asset = site ? data.view.asset : data.asset;
  if (!asset || (!site && asset.id !== requestedId) || !UUID_PATTERN.test(String(asset.id || "")) || !asset.construction_plan_id || asset.storage_provider !== "nas") throw new HttpError(404, "找不到工程圖。", "DRAWING_NOT_FOUND");
  const pathname = String(asset.nas_path || ""), legacyPrefix = `/GUC-ERP/施工規劃/${asset.project_id}/${asset.construction_plan_id}/`;
  const segments = pathname.startsWith(`${DRAWING_ROOT}/`) ? pathname.slice(DRAWING_ROOT.length + 1).split("/") : [];
  const validNewPath = segments.length === 6 && validDrawingFolderParts(segments.slice(0, 5), asset.construction_plan_id);
  const legacyName = pathname.startsWith(legacyPrefix) ? pathname.slice(legacyPrefix.length) : "";
  const name = validNewPath ? segments[5] : legacyName;
  if (!UUID_PATTERN.test(asset.project_id) || !UUID_PATTERN.test(asset.construction_plan_id) || !name || name !== safePart(name) || name === "." || name === ".." || !supportedFile({ name }, true)) throw new HttpError(409, "工程圖儲存路徑不正確，請聯絡管理員。", "DRAWING_PATH_INVALID");
  return sendDrawingFile(url, config, asset, pathname, name, MAX_FILE_BYTES, validNewPath ? DRAWING_ROOT : "/GUC-ERP");
}

// 由 NAS 讀出原檔並核對大小與雜湊值（工程圖、案場圖面與工作日誌附件共用）。
async function readNasOriginal(config, asset, pathname, maxBytes, root, label = "工程圖") {
  const remote = await davRequest(config, "GET", pathname);
  if (remote.status === 404) throw new HttpError(404, `NAS 上找不到這份${label}。`, "DRAWING_FILE_MISSING");
  if (!remote.ok) throw statusError(remote.status, `${label}讀取`, root);
  const reader = remote.body?.getReader(), parts = [];
  let size = 0;
  if (Number(remote.headers.get("content-length")) > maxBytes) { await remote.body?.cancel(); throw new HttpError(413, `${label}超過可下載的大小。`, "FILE_SIZE_EXCEEDED"); }
  if (reader) {
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; reader.cancel().catch(() => {}); }, REQUEST_TIMEOUT_MS);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (timedOut) throw new HttpError(504, `NAS ${label}讀取逾時，請稍後再試。`, "NAS_TIMEOUT");
        if (done) break;
        size += value.length;
        if (size > maxBytes) { await reader.cancel(); throw new HttpError(413, `${label}超過可下載的大小。`, "FILE_SIZE_EXCEEDED"); }
        parts.push(Buffer.from(value));
      }
    } finally { clearTimeout(timer); reader.releaseLock(); }
  }
  const bytes = Buffer.concat(parts);
  if (!size || (Number.isFinite(Number(asset.file_size)) && size !== Number(asset.file_size)) || (asset.sha256 && createHash("sha256").update(bytes).digest("hex") !== asset.sha256)) throw new HttpError(409, `NAS 原檔與${label}紀錄不符，請聯絡管理員確認。`, "DRAWING_INTEGRITY_MISMATCH");
  return bytes;
}

async function sendDrawingFile(url, config, asset, pathname, name, maxBytes, root) {
  const bytes = await readNasOriginal(config, asset, pathname, maxBytes, root);
  validateDrawingBytes(name, bytes);
  return originalFileResponse(url, bytes, drawingMimeType(name), drawingFileName(asset.original_name || name), "drawing");
}

// 只有 PDF 與瀏覽器能安全顯示的圖片會以 inline 回傳，其他格式一律下載；回應不快取，也不允許在本站執行內容。
function originalFileResponse(url, bytes, mime, downloadName, fallbackName) {
  const inline = url.searchParams.get("download") !== "1" && ["application/pdf", "image/png", "image/jpeg", "image/webp"].includes(mime);
  const filename = encodeURIComponent(downloadName).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return new Response(bytes, { headers: {
    "Content-Type": mime, "Content-Length": String(bytes.length), "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${fallbackName}"; filename*=UTF-8''${filename}`,
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'", "Referrer-Policy": "no-referrer"
  } });
}

// 工作日誌附件：上傳者與管理員檢視或下載原檔。權限與 NAS 路徑由閘道（資料庫）決定，這裡再核對路徑、大小與雜湊值。
// 附件上傳時只檢查副檔名，因此格式依實際內容判斷；認不出來的（例如 Word、Excel）一律以下載方式提供。
export function attachmentMimeType(bytes) {
  const ext = ["pdf", "png", "jpg", "webp", "heic"].find(type => matchesFileContent(type, bytes));
  return ext ? drawingMimeType(`file.${ext}`) : "application/octet-stream";
}

export function validAttachmentPath(pathname, root = "/GUC-ERP") {
  const value = String(pathname || "");
  if (!value.startsWith(`${root}/`) || /[\\\u0000-\u001f\u007f]/.test(value)) return false;
  const segments = value.slice(root.length + 1).split("/");
  return segments.length >= 2 && segments.every(part => part && part !== "." && part !== "..") && supportedFile({ name: segments.at(-1) });
}

async function readWorkLogAttachment(request, config, authorization) {
  const url = new URL(request.url), requestedId = firstText(url.searchParams.get("asset_id"));
  if (!UUID_PATTERN.test(requestedId)) throw new HttpError(400, "請選擇已上傳的附件。", "ATTACHMENT_ASSET_REQUIRED");
  const response = await gatewayRequest(`?${new URLSearchParams({ scope: "work_log_attachment_file", asset_id: requestedId })}`, authorization, "ERP 附件服務");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError([400, 401, 403, 404, 409].includes(response.status) ? response.status : 502, data.error || "無法讀取附件。", "ATTACHMENT_ACCESS_DENIED");
  const asset = data.asset;
  if (!asset || asset.id !== requestedId || !UUID_PATTERN.test(String(asset.work_log_id || "")) || asset.storage_provider !== "nas") throw new HttpError(404, "找不到附件。", "ATTACHMENT_NOT_FOUND");
  if (!validAttachmentPath(asset.nas_path, config.root)) throw new HttpError(409, "附件儲存路徑不正確，請聯絡管理員。", "ATTACHMENT_PATH_INVALID");
  const bytes = await readNasOriginal(config, asset, asset.nas_path, MAX_FILE_BYTES, config.root, "附件");
  return originalFileResponse(url, bytes, attachmentMimeType(bytes), safePart(asset.original_name || asset.nas_path.split("/").pop(), "attachment"), "attachment");
}

// ── 案場圖面：案場承攬系統上傳的歷史工程圖、昇位圖與系統拓樸 ─────────────────────────────
// 由案場承攬系統的伺服器轉送（/api/nas?target=site_drawing）。權限與 NAS 資料夾由閘道依案場承攬系統的權限決定；
// 檔案存於 /施工規劃圖/客戶/承攬內容/案場圖面/上傳日期/檔名。一律分段上傳（每段 3 MB），單檔最大 50 MB；
// 同名檔案一律另存新檔，不覆寫 NAS 上任何既有檔案。上傳完成後由案場承攬系統呼叫閘道登記索引。
const SITE_DRAWING_FOLDER = "案場圖面";
const SITE_DRAWING_MAX_BYTES = 50 * 1024 * 1024;

export function validSiteDrawingFolderParts(parts) {
  return Array.isArray(parts) && parts.length === 4
    && parts.every(part => typeof part === "string" && part === safePart(part) && part !== "." && part !== "..")
    && parts[2] === SITE_DRAWING_FOLDER && /^\d{4}-\d{2}-\d{2}$/.test(parts[3]);
}

export function validateSiteDrawingFile(name, size) {
  const original = firstText(name);
  if (!original || original.length > 160) throw new HttpError(400, "圖面檔名不可空白或超過 160 個字元。", "FILE_NAME_INVALID");
  if (!supportedFile({ name: original }, true)) throw new HttpError(415, `${safePart(original, "圖面")} 的檔案格式不支援。`, "FILE_TYPE_UNSUPPORTED");
  if (!Number.isInteger(size) || size < 1) throw new HttpError(400, `${safePart(original, "圖面")} 是空白檔案，請重新選擇。`, "EMPTY_FILE");
  if (size > SITE_DRAWING_MAX_BYTES) throw new HttpError(413, `${safePart(original, "圖面")} 超過 50 MB。`, "FILE_SIZE_EXCEEDED");
  return original;
}

async function resolveSiteDrawingContext(customerId, serviceId, action, authorization) {
  const params = new URLSearchParams({ scope: "site_drawing_upload_context", customer_id: customerId, contract_service_type_id: serviceId, action });
  const response = await gatewayRequest(`?${params}`, authorization, "ERP 案場資料服務", "site");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError([400, 401, 403, 404, 409].includes(response.status) ? response.status : 502, data.error || "無法讀取案場資料。", "SITE_DRAWING_CONTEXT_FAILED");
  const parts = data.folder_parts;
  if (data.customer_id !== customerId || data.contract_service_type_id !== serviceId || data.action !== action || data.upload_root !== DRAWING_ROOT
    || !validSiteDrawingFolderParts(parts) || parts[3] !== formatTaipeiDate()) throw new HttpError(409, "案場圖面資料夾關聯不正確，請重新整理後再上傳。", "SITE_DRAWING_CONTEXT_INVALID");
  return { folderParts: parts };
}

function createSiteDrawingTicket(config, payload, authorization, now = Date.now()) {
  const body = { ...payload, version: 3, purpose: "site-drawing-chunks", issued_at: now, expires_at: now + CHUNK_TICKET_TTL_MS, nonce: randomUUID(), authorization_hash: authorizationHash(authorization) };
  const encoded = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  return { ticket: body, value: `${encoded}.${signTicketPayload(config, encoded)}` };
}

export function verifySiteDrawingTicket(config, value, expected, authorization, now = Date.now()) {
  if (typeof value !== "string" || !value || value.length > 16000) throw ticketError();
  const [encoded, signature, ...extra] = value.split(".");
  if (!encoded || !signature || extra.length) throw ticketError();
  const validSignature = signTicketPayload(config, encoded);
  if (signature.length !== validSignature.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(validSignature))) throw ticketError();
  let ticket;
  try { ticket = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { throw ticketError(); }
  if (ticket?.version !== 3 || ticket.purpose !== "site-drawing-chunks" || !Number.isFinite(ticket.expires_at) || ticket.expires_at <= now
    || ticket.expires_at - ticket.issued_at !== CHUNK_TICKET_TTL_MS || ticket.issued_at > now + 30000) throw ticketError();
  if (ticket.authorization_hash !== authorizationHash(authorization) || ticket.actor !== expected.actor) throw ticketError();
  for (const key of ["customer_id", "contract_service_type_id", "action"]) if (ticket[key] !== expected[key]) throw ticketError();
  if (!UUID_PATTERN.test(String(ticket.nonce || "")) || !/^[a-f0-9]{64}$/.test(String(ticket.sha256 || "")) || !validSiteDrawingFolderParts(ticket.folder_parts)) throw ticketError();
  try { validateSiteDrawingFile(ticket.name, ticket.size); } catch { throw ticketError(); }
  return ticket;
}

async function readSiteDrawing(request, config, authorization) {
  const url = new URL(request.url), requestedId = firstText(url.searchParams.get("asset_id"));
  if (!UUID_PATTERN.test(requestedId)) throw new HttpError(400, "請選擇已保存的圖面。", "DRAWING_ASSET_REQUIRED");
  const response = await gatewayRequest(`?${new URLSearchParams({ scope: "site_drawing_file", asset_id: requestedId })}`, authorization, "ERP 案場資料服務", "site");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new HttpError([400, 401, 403, 404, 409].includes(response.status) ? response.status : 502, data.error || "無法讀取圖面。", "DRAWING_ACCESS_DENIED");
  const asset = data.asset;
  if (!asset || asset.id !== requestedId || asset.storage_provider !== "nas") throw new HttpError(404, "找不到圖面。", "DRAWING_NOT_FOUND");
  const pathname = String(asset.nas_path || "");
  const segments = pathname.startsWith(`${DRAWING_ROOT}/`) ? pathname.slice(DRAWING_ROOT.length + 1).split("/") : [];
  const name = segments.length === 5 && validSiteDrawingFolderParts(segments.slice(0, 4)) ? segments[4] : "";
  if (!name || name !== safePart(name) || name === "." || name === ".." || !supportedFile({ name }, true)) throw new HttpError(409, "圖面儲存路徑不正確，請聯絡管理員。", "DRAWING_PATH_INVALID");
  return sendDrawingFile(url, config, asset, pathname, name, SITE_DRAWING_MAX_BYTES, DRAWING_ROOT);
}

async function handleSiteDrawing(request, requestId) {
  const { user, authorization } = await currentUser(request, "site");
  if (user.project_scoped) throw new HttpError(403, "目前帳號沒有案場圖面的操作權限。", "ROLE_FORBIDDEN");
  const config = nasConfig(true);
  if (request.method === "GET") return readSiteDrawing(request, config, authorization);
  const form = await request.formData();
  const mode = firstText(form.get("mode")), customerId = firstText(form.get("customer_id")), serviceId = firstText(form.get("contract_service_type_id"));
  const action = firstText(form.get("action"));
  if (!UUID_PATTERN.test(customerId) || !UUID_PATTERN.test(serviceId) || !["create", "update"].includes(action)) throw new HttpError(400, "缺少客戶、承攬內容或操作資料；圖面未上傳。", "UPLOAD_CONTEXT_REQUIRED");
  const expected = { actor: user.username, customer_id: customerId, contract_service_type_id: serviceId, action };
  if (mode === "begin_file") {
    const name = validateSiteDrawingFile(form.get("file_name"), Number(form.get("file_size"))), size = Number(form.get("file_size")), sha256 = firstText(form.get("sha256"));
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new HttpError(400, "圖面的校驗資料不正確。", "FILE_METADATA_INVALID");
    const context = await resolveSiteDrawingContext(customerId, serviceId, action, authorization);
    const { ticket, value } = createSiteDrawingTicket(config, { ...expected, name, size, sha256, folder_parts: context.folderParts }, authorization);
    const created = await davRequest(config, "MKCOL", `${config.root}/.erp-upload-${ticket.nonce}`);
    if (created.status !== 201) throw statusError(created.status, "上傳暫存建立", config.root);
    return json({ ok: true, upload_ticket: value, chunk_bytes: CHUNK_BYTES, chunk_count: Math.ceil(size / CHUNK_BYTES) });
  }
  if (!["upload_chunk", "complete_file", "cancel_file"].includes(mode)) throw new HttpError(400, "圖面上傳操作不正確。", "UPLOAD_MODE_INVALID");
  const ticket = verifySiteDrawingTicket(config, firstText(form.get("upload_ticket")), expected, authorization);
  const stage = `${config.root}/.erp-upload-${ticket.nonce}`, count = Math.ceil(ticket.size / CHUNK_BYTES);
  if (mode === "cancel_file") {
    const removed = await davRequest(config, "DELETE", stage);
    if (![200, 204, 404].includes(removed.status)) throw statusError(removed.status, "上傳暫存清除", config.root);
    return json({ ok: true });
  }
  if (mode === "upload_chunk") {
    const index = Number(form.get("chunk_index")), chunk = form.get("chunk");
    if (!form.has("chunk_index") || !Number.isInteger(index) || index < 0 || index >= count || !chunk || typeof chunk.arrayBuffer !== "function" || chunk.size !== Math.min(CHUNK_BYTES, ticket.size - index * CHUNK_BYTES)) throw new HttpError(400, "圖面分段大小或順序不正確。", "CHUNK_INVALID");
    const response = await davRequest(config, "PUT", `${stage}/${index}.part`, Buffer.from(await chunk.arrayBuffer()), { "Content-Type": "application/octet-stream", "Content-Length": String(chunk.size) });
    if (![200, 201, 204].includes(response.status)) throw statusError(response.status, "圖面分段傳送", config.root);
    return json({ ok: true, chunk_index: index });
  }
  // 寫入正式檔案前再次確認目前仍有權限（權限可能在上傳期間被移除）。
  await resolveSiteDrawingContext(customerId, serviceId, action, authorization).catch(error => {
    if (error?.code === "SITE_DRAWING_CONTEXT_INVALID") return null; // 跨過午夜：沿用上傳開始時的資料夾，日期由資料庫登記時檢查。
    throw error;
  });
  const parts = await mapWithConcurrency(Array.from({ length: count }, (_, i) => i), NAS_CONCURRENCY, async index => {
    const response = await davRequest(config, "GET", `${stage}/${index}.part`);
    if (response.status === 404) throw new HttpError(409, "圖面尚未傳送完整，請重新上傳。", "CHUNK_MISSING");
    if (!response.ok) throw statusError(response.status, "圖面分段讀取", config.root);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== Math.min(CHUNK_BYTES, ticket.size - index * CHUNK_BYTES)) throw new HttpError(409, "圖面分段不完整，請重新上傳。", "CHUNK_SIZE_MISMATCH");
    return bytes;
  });
  const bytes = Buffer.concat(parts);
  if (bytes.length !== ticket.size || createHash("sha256").update(bytes).digest("hex") !== ticket.sha256) throw new HttpError(409, "圖面內容校驗失敗，請重新上傳。", "FILE_HASH_MISMATCH");
  const targetFolder = await ensureNestedFolder(config, ticket.folder_parts, davRequest, 0);
  const result = await uploadFile(config, targetFolder, new File([bytes], ticket.name, { type: drawingMimeType(ticket.name) }), "rename", davRequest, true);
  try { const removed = await davRequest(config, "DELETE", stage); if (![200, 204, 404].includes(removed.status)) logEvent("warn", "chunk_cleanup_failed"); }
  catch { logEvent("warn", "chunk_cleanup_failed"); }
  logEvent("info", "site_drawing_uploaded", { request_id: requestId, bytes: result.size, chunks: count });
  return json({ ok: true, uploaded: { id: result.id, nas_path: result.nasPath, stored_name: result.storedName, original_name: result.originalName,
    mime_type: drawingMimeType(result.originalName), file_size: result.size, sha256: result.sha256, log_date: ticket.folder_parts[3],
    uploaded_at: new Date().toISOString(), conflict_resolution: result.conflictResolution } }, 201);
}

export default {
  async fetch(request) {
    const requestId = request.headers.get("x-vercel-id") || randomUUID(), requestStartedAt = Date.now();
    try {
      if (!["preview", "production"].includes(process.env.VERCEL_ENV || "")) throw new HttpError(403, "NAS 上傳僅限已部署的 ERP 環境。", "DEPLOYMENT_ONLY");
      if (!["GET", "POST"].includes(request.method)) throw new HttpError(405, "僅支援 GET 與 POST。", "METHOD_NOT_ALLOWED");
      if (process.env.VERCEL_ENV === "preview" && request.method === "POST") throw new HttpError(403, "Preview 環境禁止寫入 NAS；請使用介面安全模擬。", "PREVIEW_NAS_WRITE_BLOCKED");
      // 案場承攬系統的案場圖面（上傳與讀取）：權限由閘道依案場承攬系統判斷，不經過一般附件流程。
      if (new URL(request.url).searchParams.get("target") === "site_drawing") return await handleSiteDrawing(request, requestId);
      // Validate the session before allocating/parsing multipart file contents.
      const readMode = request.method === "GET" ? new URL(request.url).searchParams.get("mode") : "";
      const siteDrawingRead = readMode === "site_drawing";
      const authStartedAt = Date.now();
      const { user, authorization } = siteDrawingRead ? await currentUser(request, "site") : await currentUser(request);
      const authMs = elapsedMs(authStartedAt);
      const formStartedAt = Date.now();
      const form = request.method === "POST" ? await request.formData() : null;
      const formMs = elapsedMs(formStartedAt);
      const constructionPlanId = firstText(form?.get("construction_plan_id"));
      const drawingRead = readMode === "drawing" || siteDrawingRead, attachmentRead = readMode === "work_log_attachment";
      // Drawings use the persisted plan ACL below; ordinary attachments retain their existing gate.
      // 案場承攬系統讀取已同步的工程圖：權限由閘道依同步紀錄與案場承攬權限判斷。
      // 工作日誌附件的檢視權限（上傳者或管理員）由閘道與資料庫判斷。
      if (!constructionPlanId && !drawingRead && !attachmentRead) requireLegacyAttachmentPermission(user);
      const config = nasConfig(Boolean(constructionPlanId) || drawingRead);

      if (request.method === "GET") {
        if (drawingRead) return await readDrawing(request, config, authorization, siteDrawingRead);
        if (attachmentRead) return await readWorkLogAttachment(request, config, authorization);
        const rootStartedAt = Date.now();
        await requireRoot(config);
        const timing = { auth_ms: authMs, root_ms: elapsedMs(rootStartedAt), total_ms: elapsedMs(requestStartedAt) };
        logEvent("info", "health_ok", { request_id: requestId, actor: user.username, timing });
        return json({ ok: true, available: true, root: config.root, message: "NAS WebDAV 已連線", timing });
      }

      const mode = firstText(form.get("mode")) || "upload";
      const customerId = firstText(form.get("customer_id"));
      const contractServiceTypeId = firstText(form.get("contract_service_type_id"));
      const projectId = firstText(form.get("project_id"));
      const workLogId=firstText(form.get("work_log_id"));
      if (constructionPlanId && workLogId) throw new HttpError(400, "工程圖不可同時指定工作日誌。", "DRAWING_CONTEXT_INVALID");
      const maxFiles=workLogId||constructionPlanId?DRAWING_MAX_FILES:MAX_FILES;
      const description = firstText(form.get("description")).slice(0, 1000);
      const assetType = firstText(form.get("attachment_type")) === "document" ? "document" : "photo";
      if (!customerId || !contractServiceTypeId || !projectId) throw new HttpError(400, "缺少客戶、承攬內容或專案資料；附件未上傳。", "UPLOAD_CONTEXT_REQUIRED");
      // Signed upload tickets accelerate file transfer, but never preserve a revoked ACL.
      // Check before any NAS write, including intermediate chunks and ticket reuse.
      const checkedContext = constructionPlanId || (user.private_access?.configured&&!user.private_access.direct)
        ? await resolveUploadContext(customerId,contractServiceTypeId,projectId,authorization,workLogId,constructionPlanId)
        : null;

      if (["begin_file", "upload_chunk", "complete_file", "cancel_file"].includes(mode)) {
        return await handleChunkUpload({ config, form, mode, user, authorization, customerId, contractServiceTypeId, projectId, workLogId, constructionPlanId, requestId, authMs, formMs, checkedContext });
      }

      if (mode === "preflight" || mode === "prepare_batch") {
        let fileNames;
        let metadata;
        if (mode === "prepare_batch") {
          try { metadata = JSON.parse(firstText(form.get("file_metadata")) || "[]"); } catch { throw new HttpError(400, "附件檔案清單格式不正確。", "FILE_NAMES_INVALID"); }
          if (!Array.isArray(metadata) || metadata.some(file => !file || typeof file.name !== "string" || !Number.isInteger(file.size) || file.size < 1)) throw new HttpError(400, "附件檔案清單格式不正確。", "FILE_NAMES_INVALID");
          validateUploadFiles(metadata,maxFiles,workLogId||constructionPlanId?DRAWING_MAX_FILES*MAX_FILE_BYTES:MAX_TOTAL_BYTES,Boolean(constructionPlanId));fileNames = metadata.map(file => file.name);
        } else {
          try { fileNames = JSON.parse(firstText(form.get("file_names")) || "[]"); } catch { throw new HttpError(400, "附件檔名清單格式不正確。", "FILE_NAMES_INVALID"); }
        }
        validateFileNames(fileNames,maxFiles,Boolean(constructionPlanId));
        const rootStartedAt = Date.now();
        await requireRoot(config);
        const rootMs = elapsedMs(rootStartedAt), contextStartedAt = Date.now();
        const context = checkedContext || await resolveUploadContext(customerId, contractServiceTypeId, projectId, authorization,workLogId,constructionPlanId);
        const contextMs = elapsedMs(contextStartedAt), folderParts = context.folderParts || [context.customerName, context.contractServiceName, context.projectName, context.logDate];
        const targetFolder = `${config.root}/${folderParts.join("/")}`, nasPreflightStartedAt = Date.now();
        const [folders, checkedFiles] = await Promise.all([
          inspectNestedFolders(config, folderParts),
          preflightFiles(config, targetFolder, fileNames, davRequest, maxFiles,Boolean(constructionPlanId))
        ]);
        const files = context.canOverwrite === false ? checkedFiles.map(file => ({ ...file, can_overwrite: false })) : checkedFiles;
        const existingFolderDepth = folders.findIndex((folder) => !folder.exists);
        if (mode === "prepare_batch") {
          await ensureNestedFolder(config, folderParts, davRequest, existingFolderDepth < 0 ? folderParts.length : existingFolderDepth);
          const now = Date.now();
          const fileTickets = files.map((file, index) => createPreflightTicket(config, {
            actor: user.username, customer_id: customerId, contract_service_type_id: contractServiceTypeId, project_id: projectId, ...(workLogId?{work_log_id:workLogId}:{}),
            ...(constructionPlanId ? {construction_plan_id: constructionPlanId} : {}),
            file_names: [file.name], expected_size: metadata[index].size, batch_prepared: true,
            folder_parts: folderParts, target_folder: targetFolder, existing_folder_depth: folderParts.length
          }, authorization, now));
          const timing = { auth_ms: authMs, form_ms: formMs, root_ms: rootMs, context_ms: contextMs, nas_preflight_ms: elapsedMs(nasPreflightStartedAt), total_ms: elapsedMs(requestStartedAt) };
          logEvent("info", "batch_prepared", { request_id: requestId, file_count: files.length, timing });
          return json({ ok: true, upload_folder: targetFolder, files, file_tickets: fileTickets, expires_at: now + PREFLIGHT_TICKET_TTL_MS, timing });
        }
        const preflightTicket = createPreflightTicket(config, {
          actor: user.username,
          customer_id: customerId,
          contract_service_type_id: contractServiceTypeId,
          project_id: projectId,
          ...(workLogId?{work_log_id:workLogId}:{}),
          ...(constructionPlanId ? {construction_plan_id: constructionPlanId} : {}),
          file_names: files.map((file) => file.name),
          folder_parts: folderParts,
          target_folder: targetFolder,
          existing_folder_depth: existingFolderDepth === -1 ? folders.length : existingFolderDepth
        }, authorization);
        const timing = { auth_ms: authMs, form_ms: formMs, root_ms: rootMs, context_ms: contextMs, nas_preflight_ms: elapsedMs(nasPreflightStartedAt), total_ms: elapsedMs(requestStartedAt) };
        logEvent("info", "preflight_completed", { request_id: requestId, actor: user.username, folder: targetFolder, file_count: files.length, conflict_count: files.filter((file) => file.exists).length, timing });
        return json({ ok: true, upload_folder: targetFolder, folders, target_folder_exists: folders.at(-1)?.exists === true, files, conflicts: files.filter((file) => file.exists), preflight_ticket: preflightTicket, timing });
      }
      if (mode !== "upload") throw new HttpError(400, "附件操作模式不正確。", "UPLOAD_MODE_INVALID");

      const files = form.getAll("files").filter((file) => file && typeof file.arrayBuffer === "function");
      validateUploadFiles(files, constructionPlanId ? DRAWING_MAX_FILES : MAX_FILES, constructionPlanId ? DRAWING_MAX_FILES*MAX_FILE_BYTES : MAX_TOTAL_BYTES, Boolean(constructionPlanId));
      let conflictActions = {};
      try { conflictActions = JSON.parse(firstText(form.get("conflict_actions")) || "{}"); } catch { throw new HttpError(400, "同名檔案處理選項格式不正確。", "CONFLICT_ACTION_INVALID"); }
      if (!conflictActions || typeof conflictActions !== "object" || Array.isArray(conflictActions)) throw new HttpError(400, "同名檔案處理選項格式不正確。", "CONFLICT_ACTION_INVALID");
      const wantsOverwrite = Object.values(conflictActions).some(action => firstText(action) === "overwrite");
      const ticketStartedAt = Date.now(), preflightTicket = firstText(form.get("preflight_ticket"));
      let folderParts, targetFolder, existingFolderDepth = 0, fallbackValidationMs = 0, ticketReused = false, uploadContext=checkedContext;
      if (preflightTicket) {
        const ticket = verifyPreflightTicket(config, preflightTicket, {
          actor: user.username,
          customer_id: customerId,
          contract_service_type_id: contractServiceTypeId,
          project_id: projectId,
          ...(workLogId?{work_log_id:workLogId}:{}),
          ...(constructionPlanId ? {construction_plan_id: constructionPlanId} : {}),
          file_names: files.map((file) => file.name)
        }, authorization);
        if (ticket.expected_size !== undefined && (files.length !== 1 || ticket.expected_size !== files[0].size)) throw ticketError();
        // Tickets share folder preparation, while final writes still check current business access.
        if (!uploadContext && (ticket.batch_prepared||workLogId||constructionPlanId||wantsOverwrite)) uploadContext=await resolveUploadContext(customerId, contractServiceTypeId, projectId, authorization,workLogId,constructionPlanId);
        folderParts = ticket.folder_parts;
        targetFolder = ticket.target_folder;
        existingFolderDepth = ticket.existing_folder_depth;
        ticketReused = true;
      } else {
        const fallbackStartedAt = Date.now();
        await requireRoot(config);
        uploadContext ||= await resolveUploadContext(customerId, contractServiceTypeId, projectId, authorization,workLogId,constructionPlanId);
        folderParts = uploadContext.folderParts || [uploadContext.customerName, uploadContext.contractServiceName, uploadContext.projectName, uploadContext.logDate];
        targetFolder = `${config.root}/${folderParts.join("/")}`;
        fallbackValidationMs = elapsedMs(fallbackStartedAt);
      }
      if(wantsOverwrite)requireOverwritePermission("overwrite", uploadContext);
      const ticketMs = elapsedMs(ticketStartedAt), folderStartedAt = Date.now();
      await ensureNestedFolder(config, folderParts, davRequest, existingFolderDepth);
      const folderMs = elapsedMs(folderStartedAt);
      logEvent("info", "folder_ready", { request_id: requestId, actor: user.username, folder: targetFolder, file_count: files.length, preflight_ticket_reused: ticketReused, timing: { ticket_ms: ticketMs, fallback_validation_ms: fallbackValidationMs, folder_ms: folderMs } });

      const uploadStartedAt = Date.now();
      const outcomes = await mapWithConcurrency(files, NAS_CONCURRENCY, async (file, index) => {
        try {
          const storedName = constructionPlanId ? drawingFileName(file.name) : safePart(file.name, "附件");
          const action = firstText(conflictActions[storedName]) || firstText(conflictActions[file.name]) || "new";
          if(action==="overwrite"&&uploadContext?.protectedPaths.includes(`${targetFolder}/${storedName}`))throw new HttpError(409,"此檔案已屬於其他工作日誌，請選擇另存新檔。","WORK_LOG_FILE_CONFLICT");
          const result = await uploadFile(config, targetFolder, file, action, davRequest, Boolean(constructionPlanId));
          if (result.skipped) return { failed: { name: safePart(file.name, `附件 ${index + 1}`), error: result.reason, skipped: true } };
          const uploaded = {
            id: result.id,
            customer_id: customerId,
            contract_service_type_id: contractServiceTypeId,
            project_id: projectId,
            ...(constructionPlanId ? {construction_plan_id: constructionPlanId} : {}),
            log_date: folderParts[3],
            title: result.originalName,
            description,
            asset_type: assetType,
            original_name: result.originalName,
            mime_type: constructionPlanId ? drawingMimeType(result.originalName) : file.type || "application/octet-stream",
            file_size: result.size,
            nas_path: result.nasPath,
            stored_name: result.storedName,
            conflict_resolution: result.conflictResolution,
            upload_status: "uploaded",
            uploaded_by: user.username,
            uploaded_at: new Date().toISOString(),
            sha256: result.sha256
          };
          logEvent("info", "file_verified", { request_id: requestId, folder: targetFolder, file_index: index + 1, bytes: result.size, timing: result.timing });
          return { uploaded, timing: result.timing };
        } catch (error) {
          const message = error instanceof HttpError ? error.message : "NAS 寫入失敗，請稍後重試。";
          logEvent("warn", "file_failed", { request_id: requestId, folder: targetFolder, file_index: index + 1, code: error?.code || "NAS_FILE_FAILED" });
          return { failed: { name: safePart(file.name, `附件 ${index + 1}`), error: message, ...(constructionPlanId ? { status: Number(error?.status) || 502 } : {}) } };
        }
      });
      const uploaded = outcomes.flatMap((outcome) => outcome.uploaded ? [outcome.uploaded] : []);
      const failed = outcomes.flatMap((outcome) => outcome.failed ? [outcome.failed] : []);
      const timing = { auth_ms: authMs, form_ms: formMs, ticket_ms: ticketMs, fallback_validation_ms: fallbackValidationMs, folder_ms: folderMs, files_ms: elapsedMs(uploadStartedAt), total_ms: elapsedMs(requestStartedAt), file_timings: outcomes.flatMap((outcome) => outcome.timing ? [outcome.timing] : []) };

      if (!uploaded.length && failed.every((row) => row.skipped)) return json({ ok: false, upload_folder: targetFolder, uploaded, failed, timing }, 200);
      if (!uploaded.length && constructionPlanId) return json({ ok: false, error: failed[0]?.error || "工程圖未能寫入 NAS。", upload_folder: targetFolder, uploaded, failed, timing }, failed[0]?.status || 502);
      if (!uploaded.length) throw new HttpError(502, `附件未能完成寫入與驗證；NAS 資料夾已保留：${targetFolder}`, "ALL_FILES_FAILED");
      logEvent("info", "upload_completed", { request_id: requestId, folder: targetFolder, uploaded: uploaded.length, failed: failed.length, preflight_ticket_reused: ticketReused, timing });
      return json({
        ok: failed.length === 0,
        upload_folder: targetFolder,
        uploaded,
        failed,
        timing
      }, failed.length ? 207 : 201);
    } catch (error) {
      const status = Number(error?.status) || 500;
      logEvent(status >= 500 ? "error" : "warn", "request_failed", { request_id: requestId, code: error?.code || "NAS_REQUEST_FAILED", status });
      return json({ ok: false, error: error?.message || "NAS 附件服務發生錯誤。", request_id: requestId }, status);
    }
  }
};
