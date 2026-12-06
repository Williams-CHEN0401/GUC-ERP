-- 測試站示範資料：倉儲配置 1F、2F 兩個倉庫，各 A／B／C 排 × 每排 3 組 × 每組 3 層（層由下往上編號）。
-- 只建立結構，不放品項、不設規劃種類（使用者決定既有品項逐一指定）。
-- 只能在測試站資料庫執行（資料庫註解須以 GUC TEST ENVIRONMENT 開頭）；可重複執行，快速建立只補缺少的位置。
-- 測試站重置時接在倉儲配置 migration 之後套用：
--   reset.mjs --migration <erp>\supabase\migrations\20261206100000_inventory_storage_locations.sql --migration <erp>\scripts\test-env-inventory-storage-demo.sql
-- 稽核紀錄的操作者為測試站第一位啟用中的管理員（快速建立必須以有權限的帳號執行）。
do $demo$
declare v_actor uuid; v_result jsonb; v_code text;
begin
 if coalesce(pg_catalog.shobj_description((select d.oid from pg_catalog.pg_database d where d.datname = current_database()), 'pg_database'), '')
    not like 'GUC TEST ENVIRONMENT%' then
  raise exception '倉儲配置示範資料只能建立在測試站資料庫。';
 end if;
 select u.id into v_actor from public.app_users u where u.is_active and u.role = 'admin' order by u.created_at, u.id limit 1;
 if v_actor is null then raise exception '找不到可建立倉儲配置示範資料的管理員帳號。'; end if;
 foreach v_code in array array['1F', '2F'] loop
  v_result := public.generate_storage_layout_v1(v_actor, jsonb_build_object('warehouse_code', v_code, 'warehouse_name', v_code || ' 倉庫',
   'row_codes', jsonb_build_array('A', 'B', 'C'), 'bays_per_row', 3, 'tiers_per_bay', 3));
  raise notice '倉儲配置示範資料 %：%', v_code, v_result->'created';
 end loop;
end $demo$;
