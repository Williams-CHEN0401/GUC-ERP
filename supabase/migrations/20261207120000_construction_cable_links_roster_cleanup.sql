begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 施工規劃清冊與昇位圖同步（第二階段）：清冊刪除設備時，一併移除昇位圖上以該設備為起點或終點的線路。
-- 判斷依據：設備識別碼（drawing_points.id）已不在此案任何施工規劃；仍在其他主項目的設備不受影響。
-- 以延遲觸發在交易結束時判斷，轉移設備等「先移出再加入」的操作不會誤刪；刪除施工規劃也適用。
-- 線路沿用既有的軟刪除（deleted_at），並從其他線路的「經過節點」移除；異動紀錄由線路既有的稽核觸發器記錄。
-- 只新增函式與觸發器，不變更既有函式、資料表或資料（正式資料目前沒有失去設備的線路）。
create function public.cleanup_construction_cable_links_v1()
returns trigger
language plpgsql
set search_path=''
as $$
declare v_project uuid; v_ids uuid[];
begin
  if tg_op='DELETE' then v_project:=old.project_id; else v_project:=new.project_id; end if;
  v_ids:=public.construction_project_equipment_ids_v1(v_project);
  update public.construction_cable_links set deleted_at=now(),updated_at=now(),row_version=row_version+1
    where project_id=v_project and deleted_at is null and not (from_equipment_id=any(v_ids) and to_equipment_id=any(v_ids));
  update public.construction_cable_links set via_equipment_ids=array(select x from unnest(via_equipment_ids) x where x=any(v_ids)),updated_at=now(),row_version=row_version+1
    where project_id=v_project and deleted_at is null and not (via_equipment_ids<@v_ids);
  return null;
end $$;

create constraint trigger construction_plans_cable_links_cleanup after update on public.construction_plans
  deferrable initially deferred for each row
  when (old.drawing_points is distinct from new.drawing_points or old.deleted_at is distinct from new.deleted_at)
  execute function public.cleanup_construction_cable_links_v1();
create constraint trigger construction_plans_cable_links_cleanup_delete after delete on public.construction_plans
  deferrable initially deferred for each row
  execute function public.cleanup_construction_cable_links_v1();

revoke all on function public.cleanup_construction_cable_links_v1() from public,anon,authenticated;

commit;
