// PDF 工程圖可放置設備的資料庫驗證：在測試資料庫（預設 guc-test-supabase-db）以單一交易套用
// migration 20261221100000 並執行 verify-construction-drawing-pdf-markers.sql，結束一律 ROLLBACK，不留下任何資料或函式變更。
// PDF_MARKERS_DB_CONTAINER／PDF_MARKERS_DB_NAME 可指向由正式備份還原的隔離資料庫；拒絕正式資料庫容器。
// PDF_MARKERS_SKIP_MIGRATION=1 以目前的函式執行同一份驗證（修正前應在第 1 項失敗）。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.PDF_MARKERS_DB_CONTAINER||'guc-test-supabase-db',database=process.env.PDF_MARKERS_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const signature='public.save_construction_drawing_marker_v1(uuid,uuid,text,text,jsonb,jsonb)';
const definitionHash=`select md5(replace(pg_get_functiondef('${signature}'::regprocedure),chr(13),''));\n`;
const assetCount="select count(*) from public.site_assets;\n";
const before=psql(definitionHash).stdout.trim(),assetsBefore=psql(assetCount).stdout.trim();
const installed=psql(`select position('webp|pdf)$' in pg_get_functiondef('${signature}'::regprocedure))>0;\n`).stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261221100000_construction_drawing_pdf_markers.sql',import.meta.url),'utf8')
  .replace(/^(?:--[^\n]*\n)*begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
if(!installed&&/^\s*(begin|commit);/m.test(migration))throw Error('Migration transaction wrapper must be removed for the verification transaction.');
const apply=process.env.PDF_MARKERS_SKIP_MIGRATION==='1'?'':migration;
const verify=readFileSync(new URL('./verify-construction-drawing-pdf-markers.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${apply}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/construction drawing pdf marker checks passed/.test(run.stderr))process.exit(1);
if(psql(definitionHash).stdout.trim()!==before)throw Error('Verification changed function definitions.');
if(psql(assetCount).stdout.trim()!==assetsBefore)throw Error('Verification left drawing rows behind.');
console.log(`construction drawing pdf marker database verification passed (${installed?'installed migration':apply?'migration applied in transaction':'current definition'}, rolled back).`);
