// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db）以單一交易套用工作日誌附件檢視／刪除 migration 並執行驗證，
// 結束一律 ROLLBACK，不留下任何資料或結構變更。資料庫已套用此 migration 時只執行驗證。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.STORAGE_DB_CONTAINER||'guc-test-supabase-db';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const marker=psql("select shobj_description(oid,'pg_database') from pg_database where datname='postgres';\n").stdout.trim();
if(!/^GUC TEST ENVIRONMENT/.test(marker))throw Error('Target database is not marked as the test environment.');
const installed=psql("select to_regprocedure('public.delete_work_log_attachment_v1(uuid,uuid,integer)') is not null;\n").stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261229100000_work_log_attachment_review.sql',import.meta.url),'utf8').replace(/\r\n/g,'\n')
  .replace(/^begin;\s*/m,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const verify=readFileSync(new URL('./verify-work-log-attachment-review.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migration}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/work log attachment review checks passed/.test(run.stderr))process.exit(1);
console.log(`work log attachment review database verification passed (${installed?'installed migration':'migration applied in transaction'}, rolled back).`);
