-- 昇位圖／系統拓樸「調整版面」：使用者可拖曳方框右下角調整大小，並調整線路的連接方式（接在方框哪一邊、拖曳各轉折段的位置）。
-- 版面仍存於 construction_riser_layouts.overrides（整份覆寫並檢查版本），鍵值格式不變：
--   方框「識別碼」（系統拓樸為「topo:識別碼」）：{dx,dy} 位移，可另加 w、h（使用者設定的寬、高，40～4000）；
--   線路「edge:線路識別碼」（系統拓樸為「topo:edge:線路識別碼」）：{dx:0,dy:0}，可另加 from、to（起點／終點接在 top、right、bottom、left 哪一邊）
--   與 s（各轉折段依序的拖曳位移，1～20 個數字，±50000）。
-- 本 migration 只放寬 save_construction_riser_layout_v1 對每個值的格式檢查（原本只允許 dx、dy）；dx、dy 仍為必填數字（±50000），
-- 鍵數（2000）、鍵長（1～600）、整份大小（Gateway 200 KB）、登入、管理權限、工作內容與版本檢查完全不變。
-- 不新增資料表、欄位、權限或角色，不改任何資料列；函式簽章、擁有者、ACL、security invoker 與 search_path 不變。
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $baseline$ begin
 if md5(replace(pg_get_functiondef('public.save_construction_riser_layout_v1(uuid,uuid,jsonb)'::regprocedure),chr(13),''))<>'317c73bdd0ae1c22d9c5159672c7efc4'
 then raise exception 'Unexpected riser layout baseline'; end if;
end $baseline$;

create or replace function public.save_construction_riser_layout_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
set search_path=''
as $$
declare v_actor text; v_overrides jsonb:=p_payload->'overrides'; v_row public.construction_riser_layouts;
begin
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  -- 依序檢查（避免對非物件值取鍵）：整體為物件、每個值為物件、欄位只有 dx／dy／w／h／from／to／s，且型別與範圍正確。
  if jsonb_typeof(v_overrides) is distinct from 'object' or coalesce(p_payload->>'row_version','') !~ '^[0-9]*$' then raise exception '版面調整資料格式不正確。'; end if;
  if (select count(*) from jsonb_object_keys(v_overrides))>2000 or exists(select from jsonb_each(v_overrides) o where char_length(o.key) not between 1 and 600 or jsonb_typeof(o.value)<>'object')
    then raise exception '版面調整資料格式不正確。'; end if;
  -- 位移 dx、dy 必填（數字，±50000）；大小 w、h 選填（數字 40～4000）；線路接點邊 from、to 選填（top、right、bottom、left）；
  -- 轉折段位移 s 選填（陣列，1～20 個數字，±50000）。數值先確認型別再轉換（case），不會因格式錯誤的值出現轉換錯誤。
  if exists(select from jsonb_each(v_overrides) o where (o.value-'dx'-'dy'-'w'-'h'-'from'-'to'-'s')<>'{}'::jsonb
      or case when jsonb_typeof(o.value->'dx')='number' then abs((o.value->>'dx')::numeric)>50000 else true end
      or case when jsonb_typeof(o.value->'dy')='number' then abs((o.value->>'dy')::numeric)>50000 else true end
      or (o.value ? 'w' and case when jsonb_typeof(o.value->'w')='number' then (o.value->>'w')::numeric not between 40 and 4000 else true end)
      or (o.value ? 'h' and case when jsonb_typeof(o.value->'h')='number' then (o.value->>'h')::numeric not between 40 and 4000 else true end)
      or (o.value ? 'from' and (jsonb_typeof(o.value->'from') is distinct from 'string' or o.value->>'from' not in ('top','right','bottom','left')))
      or (o.value ? 'to' and (jsonb_typeof(o.value->'to') is distinct from 'string' or o.value->>'to' not in ('top','right','bottom','left')))
      or (o.value ? 's' and case when jsonb_typeof(o.value->'s')='array' then jsonb_array_length(o.value->'s') not between 1 and 20
            or exists(select from jsonb_array_elements(o.value->'s') v where case when jsonb_typeof(v)='number' then abs((v#>>'{}')::numeric)>50000 else true end)
          else true end))
    then raise exception '版面調整資料格式不正確。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  if not public.construction_project_can_manage_v1(p_actor_user_id,p_project_id) then raise exception '沒有管理此案設備清冊的權限。'; end if;
  perform set_config('app.actor',v_actor,true);
  select * into v_row from public.construction_riser_layouts where project_id=p_project_id for update;
  if found then
    if v_row.row_version is distinct from nullif(p_payload->>'row_version','')::integer then raise exception '版面已被其他使用者調整，請重新整理。'; end if;
    update public.construction_riser_layouts set overrides=v_overrides,row_version=row_version+1,updated_by=p_actor_user_id,updated_at=now() where project_id=p_project_id returning * into v_row;
  else
    if nullif(p_payload->>'row_version','') is not null then raise exception '版面已被其他使用者調整，請重新整理。'; end if;
    insert into public.construction_riser_layouts(project_id,overrides,updated_by) values(p_project_id,v_overrides,p_actor_user_id) returning * into v_row;
  end if;
  return jsonb_build_object('overrides',v_row.overrides,'row_version',v_row.row_version,'updated_at',v_row.updated_at);
end $$;

notify pgrst,'reload schema';
commit;
