begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- 監控設備存檔時保留備註。
-- 原因：upsert_monitoring_device_v2 每次更新都把備註（notes）換成詳細資料（details）；監控設備的表單沒有備註欄位，
-- 所以由 ERP 清冊同步或 Excel 匯入的備註，會在單筆修改、或批次修改位置以外的欄位時被清掉。
-- 修正：備註與詳細資料的內容不同時，保留原本的備註。
--       兩者內容相同（新增設備時由詳細資料複製而來）時維持原本的行為，一起更新，避免留下過期的文字。
-- 只替換更新時的這一行，不變更任何設備資料、權限或其他函式；找不到原本的內容時中止，不覆寫未知版本。
do $do$
declare v_definition text:=pg_get_functiondef('public.upsert_monitoring_device_v2(uuid,integer,uuid,text,text,text,text,text,text,text,text,integer,boolean,integer,integer,integer,text,text,jsonb,text)'::regprocedure);
  v_from text:=$$notes = nullif(btrim(coalesce(p_details, '')), ''),$$;
  v_to text:=$$notes = case when nullif(btrim(coalesce(notes, '')), '') is distinct from nullif(btrim(coalesce(details, '')), '') then notes else nullif(btrim(coalesce(p_details, '')), '') end,$$;
begin
  if char_length(v_definition)-char_length(replace(v_definition,v_from,''))<>char_length(v_from) then raise exception 'upsert_monitoring_device_v2 baseline changed; review before replacing'; end if;
  execute replace(v_definition,v_from,v_to);
end $do$;

commit;
