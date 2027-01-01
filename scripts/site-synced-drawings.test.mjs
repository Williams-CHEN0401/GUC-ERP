import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// ERP 同步到案場的圖面可以在案場修改、刪除與還原（20270101150000_site_synced_drawings.sql）；實際流程由 verify-site-synced-drawings-db.mjs 驗證。
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const sql=read('../supabase/migrations/20270101150000_site_synced_drawings.sql'),gateway=read('../supabase/functions/inventory-gateway/index.ts');
const fn=name=>{const start=sql.search(new RegExp(`create (or replace )?function public\\.${name}\\(`));assert.ok(start>=0,name);return sql.slice(start,sql.indexOf('end $$;',start));};

test('deleting on the site only marks the sync record; ERP drawings, versions and NAS files are never written',()=>{
  const manage=fn('manage_site_construction_view_v1');
  assert.match(manage,/set removed_at=now\(\),removed_by=p_actor_user_id/);
  assert.doesNotMatch(manage,/delete from|update public\.site_assets|update public\.construction_/);
  assert.match(sql,/removed_by uuid references public\.app_users\(id\) on delete set null/);
});

test('edits and deletes use the same permissions, version check and field rules as site uploads',()=>{
  const manage=fn('manage_site_construction_view_v1');
  assert.match(manage,/site_drawing_access_v1\(p_actor_user_id,v_site\.customer_id,v_site\.contract_service_type_id\)/);
  assert.match(manage,/v_action='update' and not \(v_access->>'can_update'\)::boolean/);
  assert.match(manage,/v_action<>'update' and not \(v_access->>'can_delete'\)::boolean/);
  assert.match(manage,/v_view\.row_version<>\(p_payload->>'row_version'\)::integer/);
  assert.match(manage,/site_drawing_fields_v1\(p_payload\)/);
  assert.match(manage,/where f\.value is distinct from v_base->f\.key/,'only fields that differ from ERP are kept');
  assert.match(manage,/register_site_drawings_v1\(/,'a replaced file becomes a site upload');
});

test('deleted views are hidden from the list, the file reader and the ERP preselection, and come back only when ticked again',()=>{
  assert.match(fn('site_construction_views_v1'),/x\.removed_at is null or v_removed/);
  assert.match(fn('site_construction_views_v1'),/v_removed:=\(public\.site_drawing_access_v1\([^;]*'can_delete'\)::boolean/);
  assert.match(fn('site_construction_view_content_v1'),/if v_view\.removed_at is not null then raise exception/);
  const sync=fn('sync_construction_site_views_v1');
  assert.match(sync,/x\.removed_at is null and x\.drawing_asset_id<>all\(v_drawings\)/);
  assert.match(sync,/removed_at is not null and x\.drawing_asset_id=any\(v_drawings\)/);
  assert.match(fn('construction_site_views_v1'),/x\.removed_at is null\),'\[\]'::jsonb\),\s*'removed'/);
});

test('functions are service-role only and the gateway exposes the operation to the site system only after login and scope checks',()=>{
  assert.match(sql,/revoke all on function public\.site_construction_view_fields_v1[\s\S]*manage_site_construction_view_v1\(uuid,uuid,jsonb\) from public,anon,authenticated;/);
  assert.match(gateway,/'manage_site_drawing','manage_site_construction_view'\]\.includes\(operation\)/);
  assert.match(gateway,/operation==="manage_site_construction_view"\)\{\s*if\(!user\)[^\n]*\n\s*if\(user\.project_scoped\)[^\n]*\n\s*requirePermission\(user,"site"\);/);
  assert.match(gateway,/rpc\("manage_site_construction_view_v1",\{p_actor_user_id:user\.id,p_view_id:payload\.id,p_payload:payload\}\)/);
});
