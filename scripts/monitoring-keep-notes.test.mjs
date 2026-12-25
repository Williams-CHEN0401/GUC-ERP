// 監控設備存檔時保留備註：核對 migration 只替換更新時的備註內容。實際存檔行為由 verify-monitoring-keep-notes-db.mjs 在隔離資料庫驗證。
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8').replaceAll('\r\n','\n');
const sql=read('../supabase/migrations/20261224230000_monitoring_keep_notes.sql'),fixture=read('./fixtures/monitoring-existing-functions.sql');
const literal=name=>sql.match(new RegExp(`${name} text:=\\$\\$([\\s\\S]*?)\\$\\$;`))?.[1];
const from=literal('v_from'),to=literal('v_to');
const body=fixture.slice(fixture.indexOf('FUNCTION public.upsert_monitoring_device_v2('),fixture.indexOf('FUNCTION public.upsert_monitoring_device_v3('));

test('the replaced text exists exactly once, inside the update of the existing function',()=>{
  assert.ok(from&&to);assert.equal(body.split(from).length-1,1);
  const update=body.slice(body.indexOf('update public.site_devices'),body.indexOf('returning * into v_device;',body.indexOf('update public.site_devices')));
  assert.ok(update.includes(from));
  // 新增設備時仍由詳細資料帶入備註，不受影響。
  const changed=body.replace(from,to),insert=text=>text.slice(text.indexOf('insert into public.site_devices ('),text.indexOf('update public.site_devices'));
  assert.equal(insert(changed),insert(body));
});
test('a note that differs from the details is kept; a copied note still follows the details',()=>{
  assert.match(to,/^notes = case when .*notes.* is distinct from .*details.* then notes else .*p_details.* end,$/);
});
test('the migration changes one function only and touches no data, table or permission',()=>{
  const statements=sql.replace(/^--.*$/gm,'').replace(/\$\$[\s\S]*?\$\$/g,"''");
  assert.doesNotMatch(statements,/\b(update|insert|delete|alter|drop|create|grant|revoke|truncate)\b/i);
  assert.equal((statements.match(/\bexecute\b/g)||[]).length,1);assert.match(sql,/baseline changed; review before replacing/);
  assert.match(sql,/^begin;/);assert.match(sql.trim(),/commit;$/);
});
