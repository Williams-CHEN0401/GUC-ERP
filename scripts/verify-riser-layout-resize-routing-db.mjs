// 昇位圖版面「拉大小、線路連接方式」的資料庫驗證：在測試資料庫（預設 guc-test-supabase-db）以單一交易套用
// migration 20261221130000 並執行 verify-riser-layout-resize-routing.sql，結束一律 ROLLBACK，不留下任何資料或函式變更。
// RISER_LAYOUT_DB_CONTAINER／RISER_LAYOUT_DB_NAME 可指向由正式備份還原的隔離資料庫；拒絕正式資料庫容器。
// RISER_LAYOUT_SKIP_MIGRATION=1 以目前的函式執行同一份驗證（修改前應在第 1 項失敗：大小與走線被拒）。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.RISER_LAYOUT_DB_CONTAINER||'guc-test-supabase-db',database=process.env.RISER_LAYOUT_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const signature='public.save_construction_riser_layout_v1(uuid,uuid,jsonb)';
const definitionHash=`select md5(replace(pg_get_functiondef('${signature}'::regprocedure),chr(13),''));\n`;
const layouts="select count(*)||':'||coalesce(md5(string_agg(l::text,'|' order by l.project_id)),'') from public.construction_riser_layouts l;\n";
const before=psql(definitionHash).stdout.trim(),layoutsBefore=psql(layouts).stdout.trim();
if(!before||!layoutsBefore)throw Error('Could not read the current riser layout function or rows.');
const installed=psql(`select position($$-'from'-'to'-'s'$$ in pg_get_functiondef('${signature}'::regprocedure))>0;\n`).stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261221130000_riser_layout_resize_routing.sql',import.meta.url),'utf8')
  .replace(/^(?:--[^\n]*\n)*begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
if(!installed&&/^\s*(begin|commit);/m.test(migration))throw Error('Migration transaction wrapper must be removed for the verification transaction.');
const apply=process.env.RISER_LAYOUT_SKIP_MIGRATION==='1'?'':migration;
const verify=readFileSync(new URL('./verify-riser-layout-resize-routing.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${apply}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/riser layout resize and routing checks passed/.test(run.stderr))process.exit(1);
if(psql(definitionHash).stdout.trim()!==before)throw Error('Verification changed function definitions.');
if(psql(layouts).stdout.trim()!==layoutsBefore)throw Error('Verification left riser layout changes behind.');
console.log(`riser layout resize and routing database verification passed (${installed?'installed migration':apply?'migration applied in transaction':'current definition'}, rolled back).`);
