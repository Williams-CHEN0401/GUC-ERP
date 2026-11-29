// 在隔離 PostgreSQL 容器（預設測試站 guc-test-supabase-db，已含 20261129200000）以單一交易依序套用第二階段 migration，
// 執行同步、改編號、設備識別碼與線路驗證，結束一律 ROLLBACK，不留下任何資料或結構變更。
// 用法：node scripts/verify-device-identity-db.mjs [只套用的 migration 數量（預設全部）]
import {readFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.IDENTITY_DB_CONTAINER||'guc-test-supabase-db';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const strip=text=>text.replace(/^\uFEFF/,'').replace(/^begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const migrations=['20261130100000_device_identity_code_history_sync_mapping.sql','20261130110000_construction_cable_links.sql']
  .filter(name=>existsSync(new URL('../supabase/migrations/'+name,import.meta.url))).slice(0,Number(process.argv[2])||undefined)
  .map(name=>strip(readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8')));
const checks=['verify-construction-roster-site-sync.sql','verify-construction-roster-code-rename.sql','verify-device-identity.sql','verify-construction-cables.sql']
  .filter(name=>existsSync(new URL('./'+name,import.meta.url))&&(name!=='verify-construction-cables.sql'||migrations.length>1))
  .map(name=>readFileSync(new URL('./'+name,import.meta.url),'utf8'));
// 每組驗證在儲存點內執行並回到儲存點，避免互相影響。
const script=`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${migrations.join('\n')}\n${checks.map(c=>`savepoint checks;\n${c}\nrollback to savepoint checks;`).join('\n')}\nrollback;\n`;
const run=spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-q','-v','ON_ERROR_STOP=1'],{input:script,encoding:'utf8',windowsHide:true,maxBuffer:20e6});
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
const passed=(run.stderr.match(/checks passed/g)||[]).length;
if(run.status!==0||passed!==checks.length)process.exit(1);
console.log(`device identity verification passed: ${migrations.length} migration(s), ${passed} check group(s) (rolled back).`);
