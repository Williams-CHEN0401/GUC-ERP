// 有已停用帳號的工作日誌可修改內容的資料庫驗證：在測試資料庫（預設 guc-test-supabase-db）以單一交易套用
// migration 20261215120000 並執行 verify-maintenance-inactive-workers.sql，結束一律 ROLLBACK，不留下任何資料或函式變更。
// INACTIVE_WORKERS_DB_CONTAINER／INACTIVE_WORKERS_DB_NAME 可指向由正式備份還原的隔離資料庫；拒絕正式資料庫容器。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.INACTIVE_WORKERS_DB_CONTAINER||'guc-test-supabase-db',database=process.env.INACTIVE_WORKERS_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const signature='public.upsert_customer_project_work_log_with_maintenance_v1(uuid,integer,uuid,uuid,text,date,text,text,text,text,uuid[],uuid,jsonb,text)';
const definitionHash=`select md5(replace(pg_get_functiondef('${signature}'::regprocedure),chr(13),''));\n`;
const before=psql(definitionHash).stdout.trim();
const installed=psql(`select position('existing_workers.event_id = v_event_id' in pg_get_functiondef('${signature}'::regprocedure))>0;\n`).stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261215120000_maintenance_event_inactive_workers.sql',import.meta.url),'utf8')
  .replace(/^(?:--[^\n]*\n)*begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
if(!installed&&/^\s*begin;/m.test(migration))throw Error('Migration transaction wrapper must be removed for the verification transaction.');
// INACTIVE_WORKERS_SKIP_MIGRATION=1 runs the same checks against the current definition (expected to fail before the fix).
const apply=process.env.INACTIVE_WORKERS_SKIP_MIGRATION==='1'?'':migration;
const verify=readFileSync(new URL('./verify-maintenance-inactive-workers.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${apply}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/maintenance inactive worker checks passed/.test(run.stderr))process.exit(1);
if(psql(definitionHash).stdout.trim()!==before)throw Error('Verification changed function definitions.');
if(psql("select count(*) from public.app_roles where code like 'zz_inactive_%';\n").stdout.trim()!=='0')throw Error('Verification left synthetic rows behind.');
console.log(`maintenance inactive worker database verification passed (${installed?'installed migration':apply?'migration applied in transaction':'current definition'}, rolled back).`);
