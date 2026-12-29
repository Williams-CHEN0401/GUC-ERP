import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import nasApi, { formatTaipeiDate, validSiteDrawingFolderParts, validateSiteDrawingFile } from '../api/nas.mjs';
import { createNasMemoryFixture } from './nas-memory-fixture.mjs';

// 案場圖面：案場承攬系統上傳的歷史工程圖／昇位圖／系統拓樸（ERP NAS 服務、閘道與資料庫函式）。
const customerId = '44444444-4444-4444-8444-444444444444', serviceId = '55555555-5555-4555-8555-555555555555';
const assetId = '66666666-6666-4666-8666-666666666666';
const root = '/施工規劃圖', folder = () => ['測試客戶', '監視系統', '案場圖面', formatTaipeiDate()];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pdf = (size = 64) => { const body = Buffer.alloc(size, 0x20); Buffer.from('%PDF-1.7\n').copy(body); return body; };
const CHUNK = 3 * 1024 * 1024;

async function fixture(run) {
  const previousFetch = globalThis.fetch, savedEnv = { ...process.env };
  Object.assign(process.env, { VERCEL_ENV: 'production', NAS_WEBDAV_URL: 'https://nas.invalid', NAS_WEBDAV_USERNAME: 'fixture', NAS_WEBDAV_PASSWORD: 'isolated-test-password', NAS_WEBDAV_ROOT: '/GUC-ERP' });
  const nas = createNasMemoryFixture(), state = { allowContext: true, contextCalls: 0, asset: null, allowRead: true, systems: [], folderParts: null };
  nas.folders.add(root);
  nas.setRole('operator', [{ module: 'site', can_view: true }, { module: 'monitoring', can_view: true, can_create: true, can_update: true }]);
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url)), scope = parsed.searchParams.get('scope');
    if (scope) state.systems.push(`${scope}:${new Headers(init.headers).get('x-guc-system') || ''}`);
    if (scope === 'site_drawing_upload_context') {
      state.contextCalls++;
      if (!state.allowContext) return Response.json({ error: '沒有新增案場圖面的權限。' }, { status: 403 });
      if (parsed.searchParams.get('customer_id') !== customerId || parsed.searchParams.get('contract_service_type_id') !== serviceId) return Response.json({ error: '承攬內容不屬於此客戶或已停用。' }, { status: 400 });
      return Response.json({ customer_id: customerId, contract_service_type_id: serviceId, action: parsed.searchParams.get('action'), upload_root: root, folder_parts: state.folderParts || folder() });
    }
    if (scope === 'site_drawing_file') {
      if (!state.allowRead) return Response.json({ error: '沒有案場承攬系統的查看權限。' }, { status: 403 });
      return Response.json({ asset: state.asset });
    }
    return nas.fetch(url, init);
  };
  const post = body => nasApi.fetch(new Request('https://erp.invalid/api/nas?target=site_drawing', { method: 'POST', headers: { Authorization: 'Bearer synthetic-session' }, body }));
  const get = (id, extra = '') => nasApi.fetch(new Request(`https://erp.invalid/api/nas?target=site_drawing&asset_id=${id}${extra}`, { headers: { Authorization: 'Bearer synthetic-session' } }));
  const form = (mode, fields = {}) => { const body = new FormData(); for (const [key, value] of Object.entries({ customer_id: customerId, contract_service_type_id: serviceId, action: 'create', mode, ...fields })) body.set(key, value instanceof Blob ? value : String(value)); return body; };
  const upload = async (name, bytes, fields = {}) => {
    const begin = await post(form('begin_file', { file_name: name, file_size: bytes.length, sha256: sha(bytes), ...fields }));
    const started = await begin.json();
    if (begin.status !== 200) return { status: begin.status, body: started };
    for (let index = 0; index < started.chunk_count; index++) {
      const chunk = await post(form('upload_chunk', { upload_ticket: started.upload_ticket, chunk_index: index, chunk: new Blob([bytes.subarray(index * CHUNK, (index + 1) * CHUNK)]), ...fields }));
      assert.equal(chunk.status, 200, await chunk.clone().text());
    }
    const done = await post(form('complete_file', { upload_ticket: started.upload_ticket, ...fields }));
    return { status: done.status, body: await done.json(), ticket: started.upload_ticket };
  };
  try { await run({ nas, state, post, get, form, upload }); }
  finally { globalThis.fetch = previousFetch; for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]; Object.assign(process.env, savedEnv); }
}

test('site drawing folder and file rules', () => {
  assert.equal(validSiteDrawingFolderParts(folder()), true);
  assert.equal(validSiteDrawingFolderParts(['測試客戶', '監視系統', '測試工程', '2026-12-15']), false);
  assert.equal(validSiteDrawingFolderParts(['測試客戶', '..', '案場圖面', '2026-12-15']), false);
  assert.equal(validSiteDrawingFolderParts(['測試客戶', '監視系統', '案場圖面', '2026-12-15', 'x']), false);
  assert.equal(validateSiteDrawingFile('昇位圖.dwg', 50 * 1024 * 1024), '昇位圖.dwg');
  assert.throws(() => validateSiteDrawingFile('plan.pdf', 50 * 1024 * 1024 + 1), /50 MB/);
  assert.throws(() => validateSiteDrawingFile('plan.docx', 10), /不支援/);
  assert.throws(() => validateSiteDrawingFile('plan.pdf', 0), /空白/);
});

test('multi-chunk upload writes the verified original under 案場圖面 and never overwrites', async () => fixture(async ({ nas, state, upload }) => {
  const bytes = pdf(7 * 1024 * 1024 + 123);
  const first = await upload('A棟 昇位圖.pdf', bytes);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const expectedPath = `${root}/${folder().join('/')}/A棟 昇位圖.pdf`;
  assert.equal(first.body.uploaded.nas_path, expectedPath);
  assert.equal(first.body.uploaded.sha256, sha(bytes));
  assert.equal(first.body.uploaded.file_size, bytes.length);
  assert.equal(first.body.uploaded.mime_type, 'application/pdf');
  assert.equal(first.body.uploaded.log_date, formatTaipeiDate());
  assert.ok(nas.files.get(expectedPath).equals(bytes));
  assert.equal([...nas.files.keys()].some(key => key.includes('.erp-upload-')), false, '暫存分段應清除');
  const other = pdf(200);
  const second = await upload('A棟 昇位圖.pdf', other);
  assert.equal(second.status, 201);
  assert.equal(second.body.uploaded.nas_path, `${root}/${folder().join('/')}/A棟 昇位圖 (2).pdf`);
  assert.ok(nas.files.get(expectedPath).equals(bytes), '既有檔案不可被覆寫');
  assert.ok(state.systems.every(entry => entry.endsWith(':site')), '閘道查詢都以案場承攬系統身分進行');
  assert.ok(state.contextCalls >= 4, '開始與完成都重新確認權限');
}));

test('permission, ticket, chunk and content checks block bad uploads', async () => fixture(async ({ nas, state, post, form, upload }) => {
  state.allowContext = false;
  const denied = await upload('plan.pdf', pdf());
  assert.equal(denied.status, 403);
  state.allowContext = true;
  const fake = await upload('plan.pdf', Buffer.from('<script>alert(1)</script>'.padEnd(64, ' ')));
  assert.equal(fake.status, 415, '內容與副檔名不符');
  const tooBig = await post(form('begin_file', { file_name: 'plan.pdf', file_size: 50 * 1024 * 1024 + 1, sha256: 'a'.repeat(64) }));
  assert.equal(tooBig.status, 413);
  const bytes = pdf(100);
  const begin = await (await post(form('begin_file', { file_name: 'plan.pdf', file_size: bytes.length, sha256: sha(bytes) }))).json();
  const wrongSize = await post(form('upload_chunk', { upload_ticket: begin.upload_ticket, chunk_index: 0, chunk: new Blob([bytes.subarray(0, 50)]) }));
  assert.equal(wrongSize.status, 400);
  const otherCustomer = await post(form('upload_chunk', { upload_ticket: begin.upload_ticket, chunk_index: 0, chunk: new Blob([bytes]), customer_id: '77777777-7777-4777-8777-777777777777' }));
  assert.equal(otherCustomer.status, 409, '票證不可用於其他客戶');
  const otherAction = await post(form('complete_file', { upload_ticket: begin.upload_ticket, action: 'update' }));
  assert.equal(otherAction.status, 409, '票證不可用於其他操作');
  const tampered = begin.upload_ticket.replace(/.$/, c => (c === 'A' ? 'B' : 'A'));
  assert.equal((await post(form('complete_file', { upload_ticket: tampered }))).status, 409);
  const altered = Buffer.from(bytes); altered.fill(0x41, 20);
  assert.equal((await post(form('upload_chunk', { upload_ticket: begin.upload_ticket, chunk_index: 0, chunk: new Blob([altered]) }))).status, 200);
  const mismatch = await post(form('complete_file', { upload_ticket: begin.upload_ticket }));
  assert.equal(mismatch.status, 409, '分段內容雜湊不同時不可寫入');
  assert.equal([...nas.files.keys()].some(key => key.endsWith('/plan.pdf')), false);
  state.allowContext = false;
  const revoked = await upload('later.pdf', pdf(80));
  assert.equal(revoked.status, 403);
  nas.setRole('operator', [{ module: 'site', can_view: true }], true);
  state.allowContext = true;
  assert.equal((await upload('scoped.pdf', pdf(80))).status, 403, '專案限定帳號不可操作案場圖面');
}));

test('permission revoked between begin and complete stops the final write', async () => fixture(async ({ nas, state, post, form }) => {
  const bytes = pdf(90);
  const begin = await (await post(form('begin_file', { file_name: 'revoke.pdf', file_size: bytes.length, sha256: sha(bytes) }))).json();
  assert.equal((await post(form('upload_chunk', { upload_ticket: begin.upload_ticket, chunk_index: 0, chunk: new Blob([bytes]) }))).status, 200);
  state.allowContext = false;
  assert.equal((await post(form('complete_file', { upload_ticket: begin.upload_ticket }))).status, 403);
  assert.equal([...nas.files.keys()].some(key => key.endsWith('/revoke.pdf')), false);
}));

test('reading a site drawing checks the gateway record, folder shape and file integrity', async () => fixture(async ({ nas, state, get, upload }) => {
  const bytes = pdf(5000);
  const done = await upload('1F 工程圖.pdf', bytes);
  const path = done.body.uploaded.nas_path;
  state.asset = { id: assetId, nas_path: path, original_name: '1F 工程圖.pdf', mime_type: 'application/pdf', file_size: bytes.length, sha256: sha(bytes), storage_provider: 'nas' };
  const ok = await get(assetId);
  assert.equal(ok.status, 200);
  assert.ok(Buffer.from(await ok.arrayBuffer()).equals(bytes));
  assert.match(ok.headers.get('content-disposition'), /^inline/);
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.match((await get(assetId, '&download=1')).headers.get('content-disposition'), /^attachment/);
  assert.equal((await get('not-a-uuid')).status, 400);
  state.asset = { ...state.asset, id: '88888888-8888-4888-8888-888888888888' };
  assert.equal((await get(assetId)).status, 404, '閘道回傳的紀錄必須是同一份圖面');
  state.asset = { ...state.asset, id: assetId, nas_path: `${root}/測試客戶/監視系統/測試工程/2026-12-01/11111111-1111-4111-8111-111111111111/x.pdf` };
  assert.equal((await get(assetId)).status, 409, '不可讀取案場圖面資料夾以外的檔案');
  state.asset = { ...state.asset, nas_path: path, sha256: 'f'.repeat(64) };
  assert.equal((await get(assetId)).status, 409, '雜湊不符時不回傳');
  state.asset = { ...state.asset, sha256: sha(bytes) };
  state.allowRead = false;
  assert.equal((await get(assetId)).status, 403);
  nas.files.delete(path); state.allowRead = true;
  assert.equal((await get(assetId)).status, 404);
}));

test('gateway routes site drawing scopes and operations through the site website and database checks', () => {
  const gateway = readFileSync(new URL('../supabase/functions/inventory-gateway/index.ts', import.meta.url), 'utf8');
  for (const scope of ['site_drawings', 'site_drawing_file', 'site_drawing_upload_context']) {
    assert.ok(gateway.includes(`'${scope}'`), `${scope} 必須列在案場網站範圍`);
    assert.ok(gateway.includes(`scopeName==="${scope}"`), `${scope} 必須有讀取處理`);
  }
  assert.match(gateway, /'create_site_drawing_batch','manage_site_drawing'\]\.includes\(operation\)/);
  assert.match(gateway, /rpc\("register_site_drawings_v1"/);
  assert.match(gateway, /rpc\("manage_site_drawing_v1"/);
  assert.match(gateway, /filter\(asset=>!asset\.construction_plan_id&&!asset\.drawing_kind\)/, '案場圖面不可出現在一般附件快照');
  assert.match(gateway, /operation==="create_site_drawing_batch"\|\|operation==="manage_site_drawing"\)\{\s*if\(!user\)[^\n]*\n\s*if\(user\.project_scoped\)/);
});

test('migration keeps one attachment index, guards site drawings and grants only service_role', () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261215090000_site_drawings.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(sql, /create table/i, '沿用 site_assets，不建立新的資料表');
  assert.match(sql, /add column drawing_kind text, add column drawing_year smallint/);
  assert.match(sql, /create trigger guard_site_drawing before insert or update or delete on public\.site_assets/);
  assert.match(sql, /app\.site_drawing_site_id/);
  assert.match(sql, /'\/案場圖面\/'/);
  assert.match(sql, /52428800/);
  assert.match(sql, /upload_status=case v_action when 'archive' then 'archived' else 'uploaded' end/, '刪除只封存');
  assert.doesNotMatch(sql, /delete from public\.site_assets/i, '不提供永久刪除');
  for (const fn of ['site_drawings_v1', 'site_drawing_upload_context_v1', 'register_site_drawings_v1', 'manage_site_drawing_v1', 'site_drawing_file_v1']) {
    assert.match(sql, new RegExp(`create function public\\.${fn}\\(`));
  }
  assert.match(sql, /from public,anon,authenticated;/);
  assert.match(sql, /to service_role;/);
  assert.match(sql, /when v_service\.code='surveillance' then 'monitoring' else 'equipment'/);
});

test('phone contracts share the same drawing flow under the phone permission', () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261229130000_site_phone_drawings.sql', import.meta.url), 'utf8');
  assert.match(sql, /'public\.site_drawing_access_v1\(uuid,uuid,uuid\)'::regprocedure/);
  assert.match(sql, /case v_service\.code when 'surveillance' then 'monitoring' when 'phone_system' then 'phone' else 'equipment' end/);
  assert.match(sql, /baseline changed; review before replacing/, '找不到原本內容時必須中止');
  assert.doesNotMatch(sql, /\b(?:insert into|update public|delete from|grant|alter table|create table)\b/i, '只調整共用權限函式，不變更資料或授權');
  // 批次作業只接受 equipment，電話系統仍使用自己的批次流程。
  const batch = readFileSync(new URL('../supabase/migrations/20261224180000_site_device_location.sql', import.meta.url), 'utf8');
  assert.match(batch, /if v_access->>'module'<>'equipment' then raise exception/);
});
