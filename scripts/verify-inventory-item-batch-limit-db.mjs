// 「多筆新增品項」Excel 匯入上限的資料庫驗證：在測試資料庫（預設 guc-test-supabase-db）以單一交易套用
// migration 20261223170000 並執行 verify-inventory-item-batch-limit.sql，結束一律 ROLLBACK，不留下任何資料或函式變更。
// ITEM_BATCH_DB_CONTAINER／ITEM_BATCH_DB_NAME 可指向由正式備份還原的隔離資料庫；拒絕正式資料庫容器。
// ITEM_BATCH_SKIP_MIGRATION=1 以目前的函式執行同一份驗證（修改前應在 200 筆那一項失敗）。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.ITEM_BATCH_DB_CONTAINER||'guc-test-supabase-db',database=process.env.ITEM_BATCH_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
const signature='public.create_inventory_items_batch_v1(jsonb,text)';
const snapshot=`select md5(replace(pg_get_functiondef('${signature}'::regprocedure),chr(13),''))||':'||(select count(*)||':'||coalesce(md5(string_agg(i::text,'|' order by i.id)),'') from public.inventory_items i);\n`;
const before=psql(snapshot).stdout.trim();
if(!before)throw Error('Could not read the current item batch function or items.');
const installed=psql(`select position('jsonb_array_length(p_rows) > 200' in pg_get_functiondef('${signature}'::regprocedure))>0;\n`).stdout.trim()==='t';
const migration=installed?'':readFileSync(new URL('../supabase/migrations/20261223170000_inventory_item_batch_limit.sql',import.meta.url),'utf8')
  .replace(/^(?:--[^\n]*\n)*begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
if(!installed&&/^\s*(begin|commit);/m.test(migration))throw Error('Migration transaction wrapper must be removed for the verification transaction.');
const apply=process.env.ITEM_BATCH_SKIP_MIGRATION==='1'?'':migration;
const verify=readFileSync(new URL('./verify-inventory-item-batch-limit.sql',import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${apply}\n${verify}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
const passed=run.status===0&&/inventory item batch limit checks passed/.test(run.stderr);
if(psql(snapshot).stdout.trim()!==before)throw Error('Verification left item or function changes behind.');
if(!passed)process.exit(1);
console.log(`inventory item batch limit database verification passed (${installed?'installed migration':apply?'migration applied in transaction':'current definition'}, rolled back).`);
