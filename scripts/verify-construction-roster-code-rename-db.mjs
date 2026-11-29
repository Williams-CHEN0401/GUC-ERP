// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，已含 20261129170000 同步函式）以單一交易套用
// 「修改設備編號、同步勾選設備」migration，執行同步與改編號驗證，結束一律 ROLLBACK，不留下任何資料或結構變更。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.RENAME_DB_CONTAINER||'guc-test-supabase-db';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const migration=readFileSync(new URL('../supabase/migrations/20261129200000_construction_roster_code_rename_sync_select.sql',import.meta.url),'utf8')
  .replace(/^begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const sync=readFileSync(new URL('./verify-construction-roster-site-sync.sql',import.meta.url),'utf8');
const rename=readFileSync(new URL('./verify-construction-roster-code-rename.sql',import.meta.url),'utf8');
// 兩組驗證各自在儲存點內執行並回到儲存點，避免互相影響。
const script=`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migration}\nsavepoint checks;\n${sync}\nrollback to savepoint checks;\n${rename}\nrollback;\n`;
const run=spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-q','-v','ON_ERROR_STOP=1'],{input:script,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/construction roster site sync checks passed/.test(run.stderr)||!/construction roster code rename checks passed/.test(run.stderr))process.exit(1);
console.log('construction roster code rename / selected sync database verification passed (rolled back).');
