// 修改工作日誌時改選另一個工作內容並指定其施工規劃的資料庫驗證：在測試資料庫（預設 guc-test-supabase-db）以單一交易套用
// migration 20261214120000 並執行 verify-construction-log-move.sql，結束一律 ROLLBACK，不留下任何資料或函式變更。
// LOG_MOVE_DB_CONTAINER／LOG_MOVE_DB_NAME 可指向由正式備份還原的隔離資料庫；拒絕正式資料庫容器。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.LOG_MOVE_DB_CONTAINER||'guc-test-supabase-db',database=process.env.LOG_MOVE_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const definitionHash="select md5(replace(pg_get_functiondef('public.assert_construction_log_access_v1(uuid,uuid,uuid,text)'::regprocedure),chr(13),''))||md5(replace(pg_get_functiondef('public.assert_work_log_access_v1(uuid,uuid,uuid,text)'::regprocedure),chr(13),''));\n";
const before=psql(definitionHash).stdout.trim();
const installed=psql("select position('日誌工作內容已被其他使用者變更' in pg_get_functiondef('public.assert_construction_log_access_v1(uuid,uuid,uuid,text)'::regprocedure))>0;\n").stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261214120000_construction_log_move_work_content.sql',import.meta.url),'utf8')
  .replace(/^(?:--[^\n]*\n)*begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
if(!installed&&/^\s*begin;/m.test(migration))throw Error('Migration transaction wrapper must be removed for the verification transaction.');
const verify=readFileSync(new URL('./verify-construction-log-move.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migration}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/construction log move checks passed/.test(run.stderr))process.exit(1);
if(psql(definitionHash).stdout.trim()!==before)throw Error('Verification changed function definitions.');
if(psql("select count(*) from public.app_roles where code like 'zz_move_%';\n").stdout.trim()!=='0')throw Error('Verification left synthetic rows behind.');
console.log(`construction log move database verification passed (${installed?'installed migration':'migration applied in transaction'}, rolled back).`);
