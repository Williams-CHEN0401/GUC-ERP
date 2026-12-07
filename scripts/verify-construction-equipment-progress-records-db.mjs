// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，可用 PROGRESS_DB_CONTAINER／PROGRESS_DB_NAME 指定預演容器）以單一交易
// 記錄 migration 前的設備進度、套用設備進度紀錄 migration 並執行驗證，結束一律 ROLLBACK，不留下任何資料或結構變更。
// 資料庫已套用此 migration 時只執行驗證。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.PROGRESS_DB_CONTAINER||'guc-test-supabase-db',database=process.env.PROGRESS_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:50e6});
const installed=psql("select to_regclass('public.construction_equipment_progress') is not null;\n").stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261208100000_construction_equipment_progress_records.sql',import.meta.url),'utf8')
  .replace(/^\uFEFF?begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const before=`create temp table progress_state_actor as select id as actor from public.app_users where is_active and role='admin' order by created_at,id limit 1;
create temp table progress_state_before as select (p->>'id')::uuid as plan_id,e->>'code' as code,e->>'item' as item,e->>'status' as status,e->>'log_id' as log_id
  from jsonb_array_elements(public.construction_scope_v1((select actor from progress_state_actor),null)->'construction_plans') p cross join lateral jsonb_array_elements(p->'equipment_state') e;`;
const verify=readFileSync(new URL('./verify-construction-equipment-progress-records.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${before}\n${migration}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/construction equipment progress records checks passed/.test(run.stderr))process.exit(1);
console.log(`construction equipment progress records database verification passed (${installed?'installed migration':'migration applied in transaction'}, rolled back).`);
