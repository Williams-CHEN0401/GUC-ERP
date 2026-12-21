// PDF 工程圖可放置設備：前端（pdf.js 轉第 1 頁）、靜態檔服務（只開放 assets/pdfjs 的 .mjs／.bcmap）與 migration 範圍。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const sha=path=>createHash('sha256').update(readFileSync(new URL('../'+path,import.meta.url))).digest('hex');

test('PDF drawings are placeable and rendered with the vendored pdf.js without eval or WebAssembly',()=>{
  const js=read('construction-drawings.js');
  assert.match(js,/const DRAWING_PLACEABLE=\/\\\.\(jpe\?g\|png\|webp\|pdf\)\$\/i;/);
  assert.match(js,/function drawingImageRows\(\)\{\n  return \(constructionDrawingContext\?\.drawings\|\|\[\]\)\.filter\(row=>DRAWING_PLACEABLE\.test\(constructionDrawingStoredName\(row\)\)\);/);
  assert.match(js,/\$\{DRAWING_PLACEABLE\.test\(name\) \? `<button type="button" class="outline" data-drawing-default=/);
  assert.match(js,/\['image\/jpeg','image\/png','image\/webp','application\/pdf'\]\.includes\(type\)/);
  assert.match(js,/import\('\/assets\/pdfjs\/pdf\.min\.mjs'\)/);
  assert.match(js,/workerSrc=new URL\('\/assets\/pdfjs\/pdf\.worker\.min\.mjs',location\.href\)\.href/);
  assert.match(js,/isEvalSupported:false,useWasm:false,enableXfa:false/);
  assert.match(js,/cMapUrl:new URL\('\/assets\/pdfjs\/cmaps\/',location\.href\)\.href,cMapPacked:true/);
  assert.match(js,/await page\.render\(\{canvas,viewport\}\)\.promise;/);
  assert.match(js,/PDF_DRAWING_MAX_EDGE=4096,PDF_DRAWING_MAX_PIXELS=16e6/);
  // 上傳仍接受的其他格式（HEIC、DWG、DXF）不會出現在可放置清單。
  for(const name of ['a.dwg','a.dxf','a.heic'])assert.equal(/\.(jpe?g|png|webp|pdf)$/i.test(name),false);
});

test('vendored pdf.js files match the documented version and checksums',()=>{
  const readme=read('assets/pdfjs/README.md');
  assert.match(readme,/pdfjs-dist 5\.6\.205/);
  for(const file of ['pdf.min.mjs','pdf.worker.min.mjs']){
    const digest=sha('assets/pdfjs/'+file);
    assert(readme.includes(file+' '+digest),file+' checksum not documented');
    assert.match(read('assets/pdfjs/'+file).slice(0,1200),/pdfjsVersion = 5\.6\.205/);
  }
  assert.match(read('assets/pdfjs/LICENSE'),/Apache License/);
  const cmaps=readdirSync(new URL('../assets/pdfjs/cmaps/',import.meta.url));
  assert(cmaps.includes('UniCNS-UCS2-H.bcmap')&&cmaps.includes('ETen-B5-H.bcmap')&&cmaps.includes('LICENSE'));
  assert(cmaps.every(name=>name==='LICENSE'||name.endsWith('.bcmap')));
});

test('ERP server serves only pdf.js modules and cMaps from assets/pdfjs',async()=>{
  const env={VERCEL_ENV:process.env.VERCEL_ENV,GUC_LOCAL_DOCKER:process.env.GUC_LOCAL_DOCKER};
  process.env.VERCEL_ENV='preview';process.env.GUC_LOCAL_DOCKER='true';
  const {createERPServer}=await import('../docker/server.mjs');
  const server=await createERPServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  try{
    const get=path=>fetch(base+path);
    for(const [path,type] of [['/assets/pdfjs/pdf.min.mjs','text/javascript; charset=utf-8'],['/assets/pdfjs/pdf.worker.min.mjs','text/javascript; charset=utf-8'],['/assets/pdfjs/cmaps/UniCNS-UCS2-H.bcmap','application/octet-stream']]){
      const response=await get(path);
      assert.equal(response.status,200,path);assert.equal(response.headers.get('content-type'),type);
      assert.match(response.headers.get('content-security-policy'),/script-src 'self'/);
      await response.arrayBuffer();
    }
    for(const path of ['/assets/pdfjs/..%2F..%2Fapi%2Fnas.mjs','/assets/pdfjs/%2e%2e/%2e%2e/docker/server.mjs','/assets/pdfjs/..%2f..%2fdocker%2fserver.mjs','/assets/pdfjs/README.md','/assets/pdfjs/LICENSE','/assets/pdfjs/cmaps/LICENSE','/api/nas.mjs','/docker/server.mjs','/assets/pdfjs/missing.mjs']){
      const response=await get(path);assert.equal(response.status,404,path);await response.arrayBuffer();
    }
  }finally{
    await new Promise(resolve=>server.close(resolve));
    for(const [key,value] of Object.entries(env))value===undefined?delete process.env[key]:process.env[key]=value;
  }
});

test('marker migration only widens the drawing file-type check to PDF',()=>{
  const body=sql=>{sql=sql.replaceAll('\r\n','\n');const start=sql.indexOf('returns jsonb language plpgsql');return sql.slice(start,sql.indexOf('end $$;',start)+7);};
  const before=body(read('supabase/migrations/20261124151410_construction_drawing_markers.sql'));
  const migration=read('supabase/migrations/20261221100000_construction_drawing_pdf_markers.sql'),after=body(migration);
  assert.notEqual(before,after);
  assert.equal(after,before.replace("'\\.(jpeg|jpg|png|webp)$'",()=>"'\\.(jpeg|jpg|png|webp|pdf)$'"));
  assert.match(migration,/'347098ce80efbca21c314260cc09ad7b'/);
  assert.match(migration,/create or replace function public\.save_construction_drawing_marker_v1\(p_actor_user_id uuid,p_asset_id uuid,p_sha256 text,p_code text,p_expected jsonb,p_position jsonb\)/);
  assert.doesNotMatch(migration,/\b(grant|revoke|alter table|create table|drop )\b/i);
});
