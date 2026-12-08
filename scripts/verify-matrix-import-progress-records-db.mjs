// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 PROGRESS_DB_CONTAINER／PROGRESS_DB_NAME 指定預演容器）以單一交易
// 套用 Excel 匯入改存設備進度紀錄 migration（尚未套用設備進度紀錄 20261208100000 時一併套用）並執行驗證，結束一律 ROLLBACK。
// 資料庫已套用此 migration 時只執行驗證。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.PROGRESS_DB_CONTAINER||'guc-test-supabase-db',database=process.env.PROGRESS_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:50e6});
const migration=name=>readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8').replace(/^\uFEFF?begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const state=psql(`select (to_regclass('public.construction_equipment_progress') is not null)::text||','||coalesce((select (pg_get_constraintdef(oid) like '%excel%')::text from pg_constraint
  where conrelid=to_regclass('public.construction_equipment_progress') and conname='construction_equipment_progress_source_check'),'false');\n`);
if(state.status!==0)throw Error(state.stderr);
const [records,installed]=state.stdout.trim().split(',').map(v=>v==='true');
const apply=installed?'':(records?'':migration('20261208100000_construction_equipment_progress_records.sql'))+'\n'+migration('20261208110000_matrix_import_progress_records.sql');
const verify=readFileSync(new URL('./verify-matrix-import-progress-records.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${apply}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/matrix import progress records checks passed/.test(run.stderr))process.exit(1);
console.log(`matrix import progress records database verification passed (${installed?'installed migration':records?'migration applied in transaction':'both migrations applied in transaction'}, rolled back).`);
