begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 案場圖面開放電話系統：電話設備管理的「圖面」分頁與其他承攬項目使用同一套上傳、修改、刪除與還原流程。
-- 權限沿用既有的電話設備權限（phone），不新增權限；監控設備仍為 monitoring，其餘仍為 equipment。
-- 只調整共用的 site_drawing_access_v1 兩處，不變更任何資料、其他函式或授權；找不到原本的內容時中止，不覆寫未知版本。
-- site_device_batch_scope_v1 只接受 equipment，電話系統仍不能使用監控以外設備的批次作業。
-- ERP 施工規劃同步到案場的圖面（site_construction_views）不受影響，仍不包含電話系統。
do $do$
declare v_definition text:=pg_get_functiondef('public.site_drawing_access_v1(uuid,uuid,uuid)'::regprocedure); v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    array[$$ and t.code<>'phone_system'$$,''],
    array[$$case when v_service.code='surveillance' then 'monitoring' else 'equipment' end$$,
          $$case v_service.code when 'surveillance' then 'monitoring' when 'phone_system' then 'phone' else 'equipment' end$$]
  ] loop
    if char_length(v_definition)-char_length(replace(v_definition,v_pair[1],''))<>char_length(v_pair[1]) then raise exception 'site_drawing_access_v1 baseline changed; review before replacing'; end if;
    v_definition:=replace(v_definition,v_pair[1],v_pair[2]);
  end loop;
  execute v_definition;
end $do$;

commit;
