-- 刪除使用者（有紀錄改為停用並隱藏）：資料庫驗證（測試站正式資料快照，由執行腳本 ROLLBACK）。
do $verify$
declare
  admin uuid:=(select id from public.app_users where username='williams' and is_active);
  used uuid; fresh uuid; fresh_auth uuid; result jsonb; failed boolean; message text; row public.app_users; audits integer;
begin
  -- 1. 有紀錄的帳號：停用並標記刪除，帳號列保留（歷史仍可顯示姓名）。
  select u.id into used from public.app_users u where u.is_active and u.role<>'admin' and exists(select from public.construction_plan_assignees a where a.user_id=u.id) order by u.username limit 1;
  if used is null then raise exception '0 fixture: no referenced user'; end if;
  select count(*) into audits from public.audit_logs where entity_id=used;
  result:=public.retire_app_user_v1(admin,used);
  select * into row from public.app_users where id=used;
  if not (result->>'retired')::boolean or row.is_active or row.deleted_at is null then raise exception '1 retire % %',result,to_jsonb(row); end if;
  if not exists(select from public.construction_plan_assignees where user_id=used) then raise exception '1 history lost'; end if;
  if (select count(*) from public.audit_logs where entity_id=used)<=audits or not exists(select from public.audit_logs where entity_id=used and actor='williams' and after_data->>'deleted_at' is not null) then raise exception '1 audit missing'; end if;
  -- 2. 已刪除的帳號不可再次刪除、不可重新啟用。
  failed:=false; begin perform public.retire_app_user_v1(admin,used); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message<>'找不到帳號資料。' then raise exception '2 double retire: %',message; end if;
  failed:=false; begin update public.app_users set is_active=true where id=used; exception when check_violation then failed:=true; end;
  if not failed then raise exception '2 deleted account reactivated'; end if;
  -- 3. 沒有任何紀錄的新帳號：不變更，交由 Gateway 刪除登入帳號（試刪已回滾）。
  insert into auth.users(id) values(gen_random_uuid()) returning id into fresh_auth;
  insert into public.app_users(auth_user_id,username,display_name,role,can_work_on_site,payroll_excluded) values(fresh_auth,'qa-retire-fresh','驗證用（暫時）','operator',false,true) returning id into fresh;
  result:=public.retire_app_user_v1(admin,fresh);
  select * into row from public.app_users where id=fresh;
  if (result->>'retired')::boolean or not row.is_active or row.deleted_at is not null then raise exception '3 fresh account changed % %',result,to_jsonb(row); end if;
  -- 4. 不可刪除自己；沒有刪除權限者被拒。
  failed:=false; begin perform public.retire_app_user_v1(admin,admin); exception when others then failed:=true; message:=sqlerrm; end;
  if not failed or message !~ '目前登入' then raise exception '4 self delete: %',message; end if;
  if not public.has_app_permission_v1(fresh,'users','DELETE') then
    failed:=false; begin perform public.retire_app_user_v1(fresh,admin); exception when others then failed:=true; message:=sqlerrm; end;
    if not failed or message !~ '權限' then raise exception '4 unauthorized: %',message; end if;
  end if;
  raise notice 'app user retire checks passed';
end $verify$;
