-- 工作內容結案連動會計系統請款：
-- 1. 工作內容改為「已結案」時，對應且客戶已確認、尚未請款的報價單自動轉為「請款中」；一張報價含多個工作內容時，全部結案才轉。
-- 2. 工作內容重新開啟時，由結案自動轉入、且沒有發票或收款紀錄的報價單自動退回「客戶確認（尚未請款）」。
-- 3. 尚未按「客戶確認」的報價單不自動更改，列入會計的結案請款追蹤，由會計一次完成客戶確認與請款。
-- 4. 報價單的問題不會擋住工作內容結案：無法自動轉換時保留原狀，仍列在追蹤清單。
-- 套用時不更改任何既有報價單的狀態。
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $guard$ begin
 if to_regclass('public.quotation_work_links') is null
  or to_regclass('public.erp_private_quotation_work_content_rows_v1') is null
  or to_regprocedure('public.quotation_has_financial_document_v1(uuid)') is null
  or to_regprocedure('public.update_quotation_status_v1(uuid,uuid,integer,text,text)') is null
  or to_regprocedure('public.update_quotation_billing_status_v1(uuid,uuid,integer,text,text)') is null
  or to_regprocedure('public.quotation_feature_permission_v1(uuid,text,text)') is null
 then raise exception 'Unexpected baseline: quotation billing dependencies missing'; end if;
 if to_regprocedure('public.sync_closed_work_billing_v1()') is not null then raise exception 'Closed work billing already installed'; end if;
end $guard$;

alter table public.quotation_billing_history add column triggered_by_project_id uuid references public.projects(id) on delete set null;
comment on column public.quotation_billing_history.triggered_by_project_id is '由工作內容結案或重新開啟自動產生的紀錄，記下觸發的工作內容；人工更新為空白。';
create index quotation_billing_history_triggered_by_idx on public.quotation_billing_history(triggered_by_project_id) where triggered_by_project_id is not null;

create function public.sync_closed_work_billing_v1() returns trigger
language plpgsql security definer set search_path='' as $function$
declare
 v_closing boolean:=new.status='completed';
 v_to text:=case when new.status='completed' then 'in_progress' else 'unbilled' end;
 v_note text:=case when new.status='completed' then '關聯的工作內容已結案，系統自動轉為請款中。' else '關聯的工作內容重新開啟，系統自動退回客戶確認。' end;
 v_actor uuid; v_quote public.quotations; v_last public.quotation_billing_history;
begin
 if new.deleted_at is not null then return null; end if;
 -- 同一交易已確認的操作者優先；結案路徑都會寫入操作帳號。
 select id into v_actor from public.app_users where id::text=nullif(current_setting('app.private_actor',true),'');
 if v_actor is null then select id into v_actor from public.app_users where username=new.updated_by; end if;
 if v_actor is null then return null; end if;
 -- 會計正在編輯的報價單直接略過，避免互相等待；仍會列在追蹤清單。
 for v_quote in select q.* from public.quotations q
  where q.id in (select l.quotation_id from public.quotation_work_links l where l.project_id=new.id)
   and q.archived_at is null and q.quote_status='confirmed' and q.billing_status=case when v_closing then 'unbilled' else 'in_progress' end
  order by q.id for update skip locked
 loop
  begin
   if v_closing then
    continue when exists(select 1 from public.quotation_work_links l join public.projects p on p.id=l.project_id
     where l.quotation_id=v_quote.id and p.deleted_at is null and p.status is distinct from 'completed');
   else
    select * into v_last from public.quotation_billing_history where quotation_id=v_quote.id order by changed_at desc,id desc limit 1;
    continue when v_last.triggered_by_project_id is null or v_last.to_status<>'in_progress' or public.quotation_has_financial_document_v1(v_quote.id);
   end if;
   update public.quotations set billing_status=v_to,billing_status_updated_at=now(),updated_by_user_id=v_actor where id=v_quote.id;
   insert into public.quotation_billing_history(quotation_id,from_status,to_status,note,changed_by_user_id,triggered_by_project_id)
    values(v_quote.id,v_quote.billing_status,v_to,v_note,v_actor,new.id);
   -- 結案的人不一定有會計系統權限，因此直接寫入稽核，不經過要求會計登入權限的共用函式。
   insert into public.quotation_audit_log(quotation_id,quotation_version_id,action,before_data,after_data,actor_user_id)
    values(v_quote.id,v_quote.current_version_id,'billing_status',
     jsonb_build_object('billing_status',v_quote.billing_status,'project_id',v_quote.project_id),
     jsonb_build_object('billing_status',v_to,'project_id',v_quote.project_id,'triggered_by_project_id',new.id),v_actor);
  exception when others then
   raise warning 'closed work billing skipped quotation %: %',v_quote.id,sqlerrm;
  end;
 end loop;
 return null;
end $function$;
comment on function public.sync_closed_work_billing_v1() is '工作內容結案／重新開啟時同步報價單的請款狀態；失敗時不影響結案。';
create trigger projects_closed_work_billing after update of status on public.projects
 for each row when (old.status is distinct from new.status and (new.status='completed' or old.status='completed'))
 execute function public.sync_closed_work_billing_v1();

-- 會計核對客戶已同意後，一次完成「客戶確認」與「請款中」；沿用既有的兩個狀態函式，任一步失敗就全部取消。
create function public.confirm_and_bill_quotation_v1(p_actor_user_id uuid,p_quotation_id uuid,p_expected_row_version integer) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare v_detail jsonb;
begin
 if not public.quotation_feature_permission_v1(p_actor_user_id,'quotations','UPDATE') or not public.quotation_feature_permission_v1(p_actor_user_id,'quotation_billing','UPDATE') then
  raise exception '沒有同時更新報價狀態與請款進度的權限。';
 end if;
 v_detail:=public.update_quotation_status_v1(p_actor_user_id,p_quotation_id,p_expected_row_version,'confirmed','工作內容已結案，會計核對後確認客戶已同意報價。');
 return public.update_quotation_billing_status_v1(p_actor_user_id,p_quotation_id,(v_detail#>>'{quotation,row_version}')::integer,'in_progress','工作內容已結案，開始請款。');
end $function$;
comment on function public.confirm_and_bill_quotation_v1(uuid,uuid,integer) is '一次完成報價單的客戶確認與請款中。';

-- 結案請款追蹤：每張未完成請款的報價目前卡在哪一步、等了幾天；以及已結案但沒有報價單的工作內容。
-- confirm 待客戶確認／bill 待請款／invoice 請款中待開發票／collect 已開發票待收款／partial 部分工作未結案／unquoted 已結案沒有報價單
create function public.quotation_closing_tracking_v1(p_actor_user_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare v_result jsonb; v_today date:=(now() at time zone 'Asia/Taipei')::date;
begin
 perform public.quotation_require_access_v1(p_actor_user_id);
 if not public.quotation_feature_permission_v1(p_actor_user_id,'quotation_billing','VIEW') then raise exception '沒有請款進度的查看權限。'; end if;
 perform public.erp_private_prepare_v1(p_actor_user_id);
 with works as (
  select l.quotation_id,count(*) total,count(*) filter(where p.status is distinct from 'completed') open,max(p.completed_on) closed_on
  from public.quotation_work_links l join public.projects p on p.id=l.project_id and p.deleted_at is null group by l.quotation_id
 ), quotes as (
  select q.id quotation_id,q.row_version,coalesce(w.total,0) work_count,coalesce(w.open,0) open_count,case when w.open=0 then w.closed_on end closed_on,
   case when q.billing_status in ('in_progress','partial') then case when nullif(btrim(q.invoice_number),'') is null then 'invoice' else 'collect' end
    when w.total>0 and w.open=0 then case q.quote_status when 'confirmed' then 'bill' else 'confirm' end
    when w.total>w.open then 'partial' end stage,
   (q.billing_status_updated_at at time zone 'Asia/Taipei')::date billing_on,q.invoice_date
  from public.erp_private_quotations q left join works w on w.quotation_id=q.id
  where q.archived_at is null and q.quote_status in ('completed','confirmed') and q.billing_status<>'completed'
 ), staged as (
  select quotation_id,row_version,work_count,open_count,closed_on,stage,
   case stage when 'confirm' then closed_on when 'bill' then closed_on when 'invoice' then billing_on when 'collect' then coalesce(invoice_date,billing_on) end since
  from quotes where stage is not null
 )
 select jsonb_build_object(
  'quotations',coalesce((select jsonb_agg(to_jsonb(s)||jsonb_build_object('waiting_days',greatest(v_today-s.since,0)) order by s.since nulls last,s.quotation_id) from staged s),'[]'::jsonb),
  'unquoted_works',coalesce((select jsonb_agg(jsonb_build_object('project_id',p.id,'closed_on',p.completed_on,'waiting_days',greatest(v_today-p.completed_on,0)) order by p.completed_on nulls last,p.id)
   from public.erp_private_quotation_work_content_rows_v1 r join public.projects p on p.id=r.work_content_id where r.quotation_id is null and p.status='completed'),'[]'::jsonb)
 ) into v_result;
 return v_result;
end $function$;
comment on function public.quotation_closing_tracking_v1(uuid) is '會計結案請款追蹤清單。';

revoke all on function public.sync_closed_work_billing_v1(), public.confirm_and_bill_quotation_v1(uuid,uuid,integer), public.quotation_closing_tracking_v1(uuid) from public, anon, authenticated;
grant execute on function public.confirm_and_bill_quotation_v1(uuid,uuid,integer), public.quotation_closing_tracking_v1(uuid) to service_role;

notify pgrst,'reload schema';
commit;
