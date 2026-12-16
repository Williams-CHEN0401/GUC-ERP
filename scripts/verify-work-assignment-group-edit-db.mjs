// 同次多人工作指派整批修改的資料庫驗證：在測試資料庫（預設 guc-test-supabase-db）以單一交易套用 migration 20261216100000
// 並執行 verify-work-assignment-group-edit.sql，結束一律 ROLLBACK，不留下任何資料或函式。
// GROUP_EDIT_DB_CONTAINER／GROUP_EDIT_DB_NAME 可指向由正式備份還原的隔離資料庫；拒絕正式資料庫容器。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.GROUP_EDIT_DB_CONTAINER||'guc-test-supabase-db',database=process.env.GROUP_EDIT_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const installed=psql("select to_regprocedure('public.update_work_assignment_group_v1(uuid,text,jsonb)') is not null;\n").stdout.trim()==='t';
const definitions="select md5(string_agg(pg_get_functiondef(oid),'' order by oid)) from pg_proc where proname like '%work_assignment%';\n";
const before=psql(definitions).stdout.trim();
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261216100000_work_assignment_group_edit.sql',import.meta.url),'utf8')
  .replace(/^(?:--[^\n]*\n)*begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
if(!installed&&/^\s*begin;/m.test(migration))throw Error('Migration transaction wrapper must be removed for the verification transaction.');
const verify=readFileSync(new URL('./verify-work-assignment-group-edit.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migration}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/work assignment group edit checks passed/.test(run.stderr))process.exit(1);
if(psql(definitions).stdout.trim()!==before)throw Error('Verification changed function definitions.');
if(psql("select count(*) from public.app_roles where code like 'zz_group_%';\n").stdout.trim()!=='0')throw Error('Verification left synthetic rows behind.');
console.log(`work assignment group edit database verification passed (${installed?'installed migration':'migration applied in transaction'}, rolled back).`);
