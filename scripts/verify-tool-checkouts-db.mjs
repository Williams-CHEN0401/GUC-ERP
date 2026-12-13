// 工具領用單資料庫驗證：在測試資料庫（預設 guc-test-supabase-db）以單一交易套用 migration 並執行驗證，
// 結束一律 ROLLBACK，不留下任何資料或結構。若資料庫已套用此 migration，則直接驗證既有函式。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.TOOL_DB_CONTAINER||'guc-test-supabase-db';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const installed=psql("select to_regclass('public.tool_checkout_documents') is not null;\n").stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261213110000_tool_checkouts.sql',import.meta.url),'utf8')
  .replace(/^begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const verify=readFileSync(new URL('./verify-tool-checkouts.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migration}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/tool checkout checks passed/.test(run.stderr))process.exit(1);
const left=psql("select to_regclass('public.tool_checkout_documents') is null or "+(installed?'true':'false')+";\n").stdout.trim();
if(left!=='t')throw Error('Verification left tool checkout tables behind.');
console.log(`tool checkout database verification passed (${installed?'installed migration':'migration applied in transaction'}, rolled back).`);
