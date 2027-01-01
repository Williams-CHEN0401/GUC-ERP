import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// 工程圖、昇位圖、系統拓樸同步到案場承攬系統：資料庫、閘道與 ERP 同步視窗。
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const sql=read('../supabase/migrations/20261214130000_construction_site_views.sql');
const gateway=read('../supabase/functions/inventory-gateway/index.ts');
const ui=read('../construction-site-views.js');
const fn=name=>{const start=sql.indexOf(`create function public.${name}(`);assert.ok(start>=0,name);const end=sql.indexOf('end $$;',start);return sql.slice(start,end);};

test('sync records reference the existing drawing and riser version instead of copying files; table is service-role only and audited',()=>{
  assert.match(sql,/create table public\.site_construction_views\(/);
  assert.match(sql,/drawing_asset_id uuid references public\.site_assets\(id\) on delete cascade/);
  assert.match(sql,/riser_version_id uuid references public\.construction_riser_versions\(id\) on delete restrict/);
  const table=sql.slice(sql.indexOf('create table public.site_construction_views('),sql.indexOf(');',sql.indexOf('create table public.site_construction_views(')));
  assert.doesNotMatch(table,/svg|bytea|nas_path|file_name|content/,'no copied file contents');
  assert.match(sql,/site_construction_views_drawing_uidx on public\.site_construction_views\(site_id,drawing_asset_id\) where view_type='drawing'/);
  assert.match(sql,/site_construction_views_version_uidx on public\.site_construction_views\(site_id,project_id,view_type\) where view_type<>'drawing'/);
  assert.match(sql,/alter table public\.site_construction_views enable row level security;/);
  assert.match(sql,/revoke all on table public\.site_construction_views from public,anon,authenticated;/);
  assert.match(sql,/grant select,insert,update,delete on table public\.site_construction_views to service_role;/);
  assert.match(sql,/site_construction_views_form_audit after insert or delete or update[\s\S]*audit_internal\.capture_form\('id'\)/);
  for(const name of ['construction_site_views_v1(uuid,uuid)','sync_construction_site_views_v1(uuid,uuid,jsonb)','site_construction_views_v1(uuid,uuid,uuid)','site_construction_view_content_v1(uuid,uuid)']){
    assert.ok(sql.includes(`public.${name}`),name);
  }
  assert.match(sql,/revoke all on function public\.construction_site_views_v1[\s\S]*from public,anon,authenticated;/);
  assert.match(sql,/grant execute on function public\.construction_site_views_v1[\s\S]*to service_role;/);
});

test('writes need roster management plus site access, private customer scope, an active non-phone service and an open site',()=>{
  const sync=fn('sync_construction_site_views_v1');
  assert.match(sync,/erp_private_assert_v1\(jsonb_build_object\('customer_id',v_customer\.id\)\)/);
  assert.match(sync,/if not v_manage then raise exception '沒有管理此案設備清冊的權限。'/);
  assert.match(sync,/has_app_permission_v1\(p_actor_user_id,'site','VIEW'\)/);
  assert.match(sync,/t\.code<>'phone_system'/);
  assert.match(sync,/v_site\.status='closed'/);
  assert.match(sync,/pg_advisory_xact_lock/);
  // 只接受此案、使用者看得到且未封存的工程圖，與此案種類相符的圖面版本。
  assert.match(sync,/a\.upload_status='uploaded' and c\.project_id=p_project_id and c\.deleted_at is null and a\.construction_plan_id=any\(v_plans\)/);
  assert.match(sync,/v\.project_id=p_project_id[\s\S]*then 'topology' else 'riser' end\)=v_kind/);
  // 沒有勾選任何項目又尚無案場時，不建立案場。
  assert.match(sync,/if v_site\.id is null then\s+if cardinality\(v_drawings\)=0/);
  assert.match(sync,/ensure_customer_contract_site_v1\(v_customer\.id,v_service\.id,v_actor\)/);
});

test('site reads need site access and private customer scope; lists hide archived drawings and never expose NAS paths',()=>{
  const list=fn('site_construction_views_v1'),content=fn('site_construction_view_content_v1');
  for(const body of [list,content]){
    assert.match(body,/has_app_permission_v1\(p_actor_user_id,'site','VIEW'\)/);
    assert.match(body,/erp_private_assert_v1\(jsonb_build_object\('customer_id',/);
  }
  assert.match(list,/x\.view_type<>'drawing' or a\.upload_status='uploaded'/);
  assert.doesNotMatch(list,/nas_path|to_jsonb\(a\)/);
  assert.match(content,/upload_status='uploaded'[\s\S]*'這份工程圖已在 ERP 封存。'/);
  assert.doesNotMatch(content,/to_jsonb\(v_asset\)/,'only the fields the NAS reader needs');
  assert.match(content,/'asset',jsonb_build_object\('id',v_asset\.id,'project_id',v_asset\.project_id,\s*'construction_plan_id',v_asset\.construction_plan_id,'nas_path',v_asset\.nas_path/);
  assert.match(content,/construction_riser_version_snapshots where version_id=v_version\.id/);
});

test('gateway routes the ERP dialog, the sync operation and the site reads with the matching permissions',()=>{
  assert.match(gateway,/"construction_riser_version","construction_site_views"\]\.includes\(scope\)/);
  assert.match(gateway,/\["site_construction_views","site_construction_view"\]\.includes\(scope\)\)\{if\(entity\)throw Error\("不支援其他資料查詢。"\);requirePermission\(user,"site"\);return;\}/);
  assert.match(gateway,/const siteScopes=\[[^\]]*'site_construction_views','site_construction_view'[,\]]/);
  assert.match(gateway,/operation==="sync_construction_site_views"[\s\S]{0,200}hasConstructionPermission\(user,'construction_plans','UPDATE'\)/);
  assert.match(gateway,/drawings\.length>500\|\|!drawings\.every\(\(id:unknown\)=>!!uuid\(id\)\)/);
  assert.match(gateway,/rpc\("sync_construction_site_views_v1"/);
  assert.match(gateway,/scopeName==="site_construction_views"[\s\S]{0,300}rpc\("site_construction_views_v1",\{p_actor_user_id:user\.id,p_customer_id:customerId,p_service_id:serviceId,p_include_removed:params\.get\("include_archived"\)==="1"\}\)/);
  assert.match(gateway,/scopeName==="site_construction_view"[\s\S]{0,200}rpc\("site_construction_view_content_v1"/);
});

function load(){
  const listeners=[];
  const c=vm.createContext({document:{addEventListener:(type,fn)=>listeners.push([type,fn])},esc:v=>String(v??''),byId:(l,id)=>l.find(x=>x.id===id),state:{projects:[]},formatBytes:v=>`${v} B`});
  vm.runInContext(ui,c);c.listeners=listeners;return c;
}
const data={services:[{id:'cam',name:'監控系統'},{id:'pa',name:'廣播系統'}],
  drawings:[{id:'d1',contract_service_type_id:'cam'},{id:'d2',contract_service_type_id:'cam'},{id:'d3',contract_service_type_id:'pa'}],
  versions:[{id:'r2',view:'riser',version_no:2,status:'draft'},{id:'r1',view:'riser',version_no:1,status:'approved'},{id:'t1',view:'topology',version_no:3,status:'draft'}],published:[]};

test('first sync preselects the service drawings and the newest approved (else newest) versions; later syncs keep what is on the site',()=>{
  const c=load();
  const first=c.siteViewsDefaults(data,'cam');
  assert.deepEqual([...first.drawings],['d1','d2']);assert.equal(first.riser,'r1');assert.equal(first.topology,'t1');assert.equal(first.first,true);
  const synced={...data,published:[{service_id:'cam',view_type:'drawing',drawing_asset_id:'d2'},{service_id:'cam',view_type:'drawing',drawing_asset_id:'archived'},{service_id:'cam',view_type:'topology',riser_version_id:'t1'}]};
  const again=c.siteViewsDefaults(synced,'cam');
  assert.deepEqual([...again.drawings],['d2'],'unknown (archived) drawings are not re-sent');assert.equal(again.riser,'','riser stays unsynced');assert.equal(again.topology,'t1');assert.equal(again.first,false);
  const change=c.siteViewsChanges(synced,'cam',again);
  assert.equal(change.removed,1,'an archived drawing on the site is removed on the next sync');assert.equal(change.changed,true);
  const pa=c.siteViewsDefaults(synced,'pa');assert.deepEqual([...pa.drawings],['d3']);
});

test('drawings deleted on the site stay unticked, even when all of them were deleted; ticking one counts as an addition',()=>{
  const c=load(),gone=id=>({service_id:'cam',view_type:'drawing',drawing_asset_id:id,removed_at:'2027-01-01T06:00:00Z',removed_by:'Williams'});
  const all={...data,removed:[gone('d1'),gone('d2')]},draft=c.siteViewsDefaults(all,'cam');
  assert.equal(draft.first,false);assert.deepEqual([...draft.drawings],[]);assert.equal(draft.riser,'');assert.equal(draft.topology,'');
  assert.equal(c.siteViewsChanges(all,'cam',draft).changed,false,'opening the dialog does not propose bringing them back');
  const some={...data,published:[{service_id:'cam',view_type:'drawing',drawing_asset_id:'d2'}],removed:[gone('d1')]},next=c.siteViewsDefaults(some,'cam');
  assert.deepEqual([...next.drawings],['d2']);next.drawings.add('d1');assert.equal(c.siteViewsChanges(some,'cam',next).added,1);
  assert.deepEqual([...c.siteViewsDefaults(all,'pa').drawings],['d3'],'other services are not affected');
  assert.match(ui,/已在案場刪除/);
});

test('change summary counts additions, removals and version changes against the site',()=>{
  const c=load(),synced={...data,published:[{service_id:'cam',view_type:'drawing',drawing_asset_id:'d1'},{service_id:'cam',view_type:'riser',riser_version_id:'r1'}]};
  const same=c.siteViewsDefaults(synced,'cam');
  assert.equal(c.siteViewsChanges(synced,'cam',same).changed,false);
  assert.match(c.siteViewsSummaryText(synced,'cam',same),/目前同步的內容相同/);
  const draft={drawings:new Set(['d2']),riser:'r2',topology:'t1'};
  const change=c.siteViewsChanges(synced,'cam',draft);
  assert.equal(change.added,1);assert.equal(change.removed,1);assert.equal(change.riser,'updated');assert.equal(change.topology,'added');
  assert.match(c.siteViewsSummaryText(synced,'cam',draft),/工程圖 1 張（新增 1、移除 1）；昇位圖 v2（更換版本）；系統拓樸 v3（新增）/);
  assert.match(c.siteViewsSummaryText(synced,'cam',{drawings:new Set(['d1']),riser:'',topology:''}),/昇位圖 已從案場移除/);
  assert.equal(c.listeners.filter(([type])=>type==='click').length,1,'one delegated opener');
});

test('riser and topology SVG snapshots are well-formed XML so they open as images, downloads and PNG exports',()=>{
  const riser=read('../construction-riser.js');
  assert.match(riser,/data-riser-legend="">/);
  assert.doesNotMatch(riser,/data-riser-legend>/,'attributes in exported SVG must have values');
});

test('the dialog is reachable from the roster sync panel, the riser versions tab and the drawing window, and is loaded by the page',()=>{
  assert.match(read('../index.html'),/<script src="\/construction-riser\.js" defer><\/script>\s*<script src="\/construction-site-views\.js" defer><\/script>/);
  assert.match(read('../construction-roster.js'),/data-site-views-project="\$\{esc\(projectId\)\}">同步圖面（工程圖、昇位圖、系統拓樸）/);
  assert.match(read('../construction-riser.js'),/data-site-views-project="\$\{esc\(projectId\)\}">同步到案場承攬系統/);
  assert.match(read('../construction-drawings.js'),/data-site-views-project="\$\{esc\(context\.project_id\)\}">同步到案場承攬系統/);
  assert.match(ui,/apiRequest\(\{operation:'sync_construction_site_views',payload:\{project_id:projectId,service_id:service,drawings:\[\.\.\.draft\.drawings\]/);
  assert.match(ui,/if\(removals\.length&&!confirm\(/,'removing items from the site asks first');
  assert.doesNotMatch(ui,/ style="/,'no inline styles (CSP)');
});
