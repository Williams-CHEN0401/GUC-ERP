// 在隔離 PostgreSQL 容器（PROGRESS_DB_CONTAINER／PROGRESS_DB_NAME，預設測試站）以單一交易：記錄轉換前的設備進度、日誌與統計報表，
// 套用設備進度紀錄 migration 與既有自動產生日誌轉換 migration，再執行兩份驗證；結束一律 ROLLBACK，不留下任何變更。
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const docker=process.env.DOCKER_EXE||'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const container=process.env.PROGRESS_DB_CONTAINER||'guc-test-supabase-db',database=process.env.PROGRESS_DB_NAME||'postgres';
if(/^supabase-db$/.test(container))throw Error('Refusing to run verification against the production database container.');
const psql=input=>spawnSync(docker,['exec','-i',container,'psql','-U','supabase_admin','-d',database,'-X','-q','-At','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8',windowsHide:true,maxBuffer:50e6});
if(psql("select to_regclass('public.construction_equipment_progress') is not null;\n").stdout.trim()==='t')throw Error('Run on a database without 20261208100000 (fresh rehearsal clone).');
const migration=name=>readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8').replace(/^\uFEFF?begin;\s*/,'').replace(/notify pgrst,'reload schema';\s*commit;\s*$/,'');
const before=`create temp table progress_state_actor as select id as actor from public.app_users where is_active and role='admin' order by created_at,id limit 1;
create temp table progress_state_before as select (p->>'id')::uuid as plan_id,e->>'code' as code,e->>'item' as item,e->>'status' as status,e->>'log_id' as log_id
  from jsonb_array_elements(public.construction_scope_v1((select actor from progress_state_actor),null)->'construction_plans') p cross join lateral jsonb_array_elements(p->'equipment_state') e;
create temp table convert_state_before as select plan_id,code,item,status from progress_state_before;
create temp table convert_logs_before as select l.id,l.deleted_at,l.created_at,l.updated_at,to_jsonb(l) as row from public.site_work_logs l;
create temp table convert_report_before as select p.id as project_id,public.work_content_report_v1((select actor from progress_state_actor),p.id,null,null,null,false)->'report' as report
  from public.projects p where exists(select from public.site_work_logs l where l.project_id=p.id and l.deleted_at is null and l.equipment_progress<>'[]'::jsonb
    and (l.summary like '於工程圖填報設備施工進度%' or l.summary like '依 % 工作日誌%填報設備施工進度%'));`;
const verify=name=>readFileSync(new URL('./'+name,import.meta.url),'utf8');
const run=psql(`\\set ON_ERROR_STOP on\nbegin;\nset local lock_timeout='5s';\n${before}\n${migration('20261208100000_construction_equipment_progress_records.sql')}\n`+
  `${migration('20261208100100_convert_generated_equipment_progress_logs.sql')}\n${verify('verify-convert-generated-equipment-progress-logs.sql')}\nrollback;\n`);
process.stdout.write(run.stdout||'');process.stderr.write(run.stderr||'');
if(run.status!==0||!/generated equipment progress log conversion checks passed/.test(run.stderr))process.exit(1);
console.log('generated equipment progress log conversion verification passed (both migrations applied in transaction, rolled back).');
