begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 刪除使用者：沒有任何紀錄參照的帳號照常真正刪除；已有紀錄（施工規劃指派、績效考核、會計歷程等）的帳號
-- 改為停用並標記刪除（從使用者清單隱藏、不能登入），保留帳號列讓歷史紀錄仍顯示原姓名。既有資料不變。
alter table public.app_users add column deleted_at timestamptz;
alter table public.app_users add constraint app_users_deleted_inactive_check check (deleted_at is null or not is_active);
comment on column public.app_users.deleted_at is 'Set when an account with historical references is deleted: kept inactive and hidden so history keeps its author.';

-- 判斷是否有紀錄參照：在子交易中試刪帳號列，外鍵拒絕即表示有紀錄（試刪一律回滾）。
-- 有紀錄時停用並標記刪除，回傳 retired=true；沒有紀錄時不變更，回傳 retired=false，由 Gateway 刪除登入帳號（連帶刪除帳號列）。
create function public.retire_app_user_v1(p_actor_user_id uuid, p_user_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare v_actor text; v_target public.app_users; v_referenced boolean:=false; v_constraint text;
begin
 if not public.has_app_permission_v1(p_actor_user_id,'users','DELETE') then raise exception '沒有刪除使用者的權限。';end if;
 if p_user_id is null or p_user_id=p_actor_user_id then raise exception '不可刪除目前登入的帳號。';end if;
 select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
 if v_actor is null then raise exception '請先登入。';end if;
 select * into v_target from public.app_users where id=p_user_id for update;
 if not found or v_target.deleted_at is not null then raise exception '找不到帳號資料。';end if;
 begin
  delete from public.app_users where id=p_user_id;
  raise exception using errcode='P0001',message='guc-app-user-reference-probe';
 exception
  when foreign_key_violation then v_referenced:=true;get stacked diagnostics v_constraint=constraint_name;
  when raise_exception then if sqlerrm<>'guc-app-user-reference-probe' then raise;end if;
 end;
 if not v_referenced then return jsonb_build_object('retired',false);end if;
 perform set_config('app.actor',v_actor,true);
 update public.app_users set is_active=false,deleted_at=now(),updated_at=now(),row_version=row_version+1 where id=p_user_id;
 return jsonb_build_object('retired',true,'first_reference',v_constraint);
end $$;
revoke all on function public.retire_app_user_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.retire_app_user_v1(uuid,uuid) to service_role;
notify pgrst,'reload schema';
commit;
