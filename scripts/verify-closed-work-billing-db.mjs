// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db）以單一交易套用「工作內容結案連動請款」migration 並執行驗證，
// 結束一律 ROLLBACK，不留下任何資料或結構變更。已套用的 migration 不重複套用。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.STORAGE_DB_CONTAINER||'guc-test-supabase-db',database=process.env.STORAGE_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const marker=psql("select shobj_description(oid,'pg_database') from pg_database where datname='postgres';\n").stdout.trim();
if(!/^GUC TEST ENVIRONMENT/.test(marker))throw Error('Target database is not marked as the test environment.');
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const pending=[['20261231180000_closed_work_billing.sql','sync_closed_work_billing_v1()']]
  .filter(([,marker])=>psql(`select to_regprocedure('public.${marker}') is null;\n`).stdout.trim()==='t').map(([file])=>file);
const migration=pending.map(file=>read('../supabase/migrations/'+file).replace(/^begin;\s*/m,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'')).join('\n');
const verify=read('./verify-closed-work-billing.sql');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migration}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/closed work billing checks passed/.test(run.stderr))process.exit(1);
console.log(`closed work billing database verification passed (${pending.length?'applied in transaction: '+pending.join(', '):'installed migrations'}, rolled back).`);
