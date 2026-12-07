begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 既有資料轉換（使用者已於 2026-12-08 同意與 20261208100000 一併發布）：先前在工程圖或儲存工作日誌後填報設備進度時，系統自動建立的「設備施工進度」日誌，
-- 若建立後未被任何人修改，轉為設備進度紀錄並封存該日誌（軟刪除，保留原文與稽核紀錄）。
-- 判斷為自動產生且未修改：摘要為系統格式（「於工程圖填報設備施工進度（…），共 N 格。」或「依 YYYY-MM-DD 工作日誌「…」填報設備施工進度（…），共 N 格。」）、
--   工程施工、未封存、建立後未修改（updated_at=created_at）、施工人員只有填報人或沒有、沒有代工、時段與未完成事項空白、
--   沒有附件、維修事件或領料，且格數與摘要相同。被修改過的日誌（例如補上代工人數或更多設備）視為實際工作日誌，保留不動。
-- 轉換後目前設備進度不變：每格一筆紀錄，施工日期與建立時間沿用原日誌；修改前進度取同一格前一筆紀錄（依施工日期、建立時間）；
--   同一次儲存（同填報人、同建立時間、同來源）共用一個 request_id；「依工作日誌填報」者關聯同案同日、標題相符的唯一日誌。
do $guard$ begin
 if to_regclass('public.construction_equipment_progress') is null then raise exception 'Requires 20261208100000_construction_equipment_progress_records'; end if;
end $guard$;

create temp table converted_progress_logs on commit drop as
select l.id,l.project_id,l.construction_plan_id,l.log_date,l.created_at,l.reporter_user_id,l.title,
  case when l.summary like '於工程圖填報設備施工進度（%' then 'drawing' else 'work_log' end as source,
  substring(l.summary from '^依 \d{4}-\d{2}-\d{2} 工作日誌「(.*)」填報設備施工進度（') as source_title
from public.site_work_logs l
where l.deleted_at is null and l.work_type='工程施工' and l.construction_plan_id is not null and l.equipment_progress<>'[]'::jsonb
  and (l.summary ~ '^於工程圖填報設備施工進度（.*），共 \d+ 格。' or l.summary ~ '^依 \d{4}-\d{2}-\d{2} 工作日誌「.*」填報設備施工進度（.*），共 \d+ 格。')
  and substring(l.summary from '，共 (\d+) 格。')::integer=jsonb_array_length(l.equipment_progress)
  and l.updated_at=l.created_at and l.reporter_user_id is not null
  and coalesce(l.subcontractor_count,0)=0 and coalesce(l.time_period,'')='' and coalesce(btrim(l.pending_content),'')=''
  and l.pending_completions='[]'::jsonb and l.pending_sources='[]'::jsonb
  and not exists(select from public.site_work_log_workers w where w.work_log_id=l.id and w.user_id<>l.reporter_user_id)
  and not exists(select from public.site_assets a where a.work_log_id=l.id)
  and not exists(select from public.maintenance_events m where m.work_log_id=l.id)
  and not exists(select from public.pickup_records p where p.work_log_id=l.id);

-- 修改前進度：同一格在所有有效施工日誌中的前一筆（與目前進度相同的排序），只在轉換的日誌上取用。
with cells as (
  select l.id as log_id,l.construction_plan_id,e->>'code' as code,(e->>'item')::uuid as item_id,e->>'status' as status,l.log_date,l.created_at,
    lag(e->>'status') over (partition by l.construction_plan_id,e->>'code',e->>'item' order by l.log_date,l.created_at,l.id) as previous_status
  from public.site_work_logs l cross join lateral jsonb_array_elements(l.equipment_progress) e
  where l.deleted_at is null and l.work_type='工程施工' and l.status in ('in_progress','completed') and l.construction_plan_id is not null
)
insert into public.construction_equipment_progress(request_id,project_id,construction_plan_id,item_id,code,status,previous_status,record_date,source,source_log_id,actor_user_id,created_at)
select md5(c.reporter_user_id::text||'|'||c.created_at::text||'|'||c.source)::uuid,c.project_id,c.construction_plan_id,x.item_id,x.code,x.status,x.previous_status,c.log_date,c.source,
  case when c.source='work_log' then (select s.id from public.site_work_logs s where s.project_id=c.project_id and s.log_date=c.log_date and s.deleted_at is null
      and s.summary !~ '^(於工程圖填報|依 \d{4}-\d{2}-\d{2} 工作日誌「.*」填報)設備施工進度（'
      and left(coalesce(nullif(btrim(s.title),''),(select name from public.projects where id=s.project_id)),60)=c.source_title
      and s.created_at<=c.created_at and (select count(*) from public.site_work_logs t where t.project_id=c.project_id and t.log_date=c.log_date and t.deleted_at is null
        and t.summary !~ '^(於工程圖填報|依 \d{4}-\d{2}-\d{2} 工作日誌「.*」填報)設備施工進度（'
        and left(coalesce(nullif(btrim(t.title),''),(select name from public.projects where id=t.project_id)),60)=c.source_title and t.created_at<=c.created_at)=1) end,
  c.reporter_user_id,c.created_at
from converted_progress_logs c join cells x on x.log_id=c.id
where exists(select from public.construction_plan_items i where i.id=x.item_id and i.construction_plan_id=c.construction_plan_id);

do $check$ begin
  if (select count(*) from public.construction_equipment_progress r where exists(select from converted_progress_logs c where c.construction_plan_id=r.construction_plan_id
      and md5(c.reporter_user_id::text||'|'||c.created_at::text||'|'||c.source)::uuid=r.request_id))
    <>(select coalesce(sum(jsonb_array_length(l.equipment_progress)),0) from public.site_work_logs l where l.id in (select id from converted_progress_logs))
    then raise exception 'Every converted log cell must become exactly one progress record'; end if;
end $check$;

select set_config('app.actor','system:設備進度紀錄轉換',true);
update public.site_work_logs l set deleted_at=now(),deleted_by=l.reporter_user_id,delete_reason='系統自動產生的設備進度日誌，已改存於工程圖「設備進度紀錄」',
  updated_by=coalesce((select username from public.app_users where id=l.reporter_user_id),'system')
where l.id in (select id from converted_progress_logs);

notify pgrst,'reload schema';
commit;
