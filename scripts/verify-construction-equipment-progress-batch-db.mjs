// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db）以單一交易套用設備施工進度批次更新 migration
// 並執行驗證，結束一律 ROLLBACK，不留下任何資料或結構變更。資料庫已套用此 migration 時只執行驗證。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.PROGRESS_DB_CONTAINER||'guc-test-supabase-db';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
// 20261208100000 起設備進度批次更新改存設備進度紀錄、不再建立日誌：已套用時改用 verify-construction-equipment-progress-records-db.mjs。
if(psql("select to_regclass('public.construction_equipment_progress') is not null;\n").stdout.trim()==='t'){
  console.log('skipped: superseded by 20261208100000_construction_equipment_progress_records (run scripts/verify-construction-equipment-progress-records-db.mjs).');
  process.exit(0);
}
const installed=psql("select to_regprocedure('public.save_construction_equipment_progress_v1(uuid,uuid,jsonb)') is not null;\n").stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261205120000_construction_equipment_progress_batch.sql',import.meta.url),'utf8')
  .replace(/^begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const verify=readFileSync(new URL('./verify-construction-equipment-progress-batch.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migration}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/construction equipment progress batch checks passed/.test(run.stderr))process.exit(1);
console.log(`construction equipment progress batch database verification passed (${installed?'installed migration':'migration applied in transaction'}, rolled back).`);
