-- 「多筆新增品項」Excel 匯入上限（200 筆）的資料庫驗證。由 verify-inventory-item-batch-limit-db.mjs 在單一交易內
-- 套用 migration 20261223170000 後執行，結束一律 ROLLBACK，不留下品項或編號。
do $verify$
declare
  plain public.product_categories; wire public.product_categories; rows jsonb; result jsonb; before_count bigint; started timestamptz; failed text; bad jsonb;
  tag constant text:='匯入驗證 '||gen_random_uuid();
begin
  -- 目前編號最少的一般種類（避免三位數編號用完），以及可使用散料米數的線材種類。
  select c.* into plain from public.product_categories c where c.is_active and replace(c.name,'＆','&') not in ('弱電線材','電線&電纜類')
    order by (select coalesce(max(substring(i.inventory_code from '[0-9]+$')::integer),0) from public.inventory_items i where i.inventory_code like c.code_prefix||'%'),c.id limit 1;
  select c.* into wire from public.product_categories c where c.is_active and c.name='弱電線材' limit 1;
  if plain.id is null or wire.id is null then raise exception 'Verification needs one ordinary category and 弱電線材.'; end if;
  select count(*) into before_count from public.inventory_items;

  -- 1. 一次 200 筆（含 1 筆線材的期初散料與預設長度）全部建立，回傳順序與筆數正確。
  select jsonb_agg(jsonb_build_object('category_id',plain.id,'item_name',tag||' '||n,'brand','驗證','model','M-'||n,'unit','台','opening_quantity',n,'opening_meters',0,'meters_per_unit',null) order by n)
    into rows from generate_series(1,199) n;
  rows:=rows||jsonb_build_array(jsonb_build_object('category_id',wire.id,'item_name',tag||' 線材','brand','驗證','model',null,'unit','箱','opening_quantity',2,'opening_meters',12.5,'meters_per_unit',305));
  started:=clock_timestamp();
  result:=public.create_inventory_items_batch_v1(rows,'verify-item-import');
  set constraints all immediate;
  raise notice '200 rows created in % ms',round(extract(epoch from clock_timestamp()-started)*1000);
  if jsonb_array_length(result)<>200 or (select count(*) from public.inventory_items)<>before_count+200 then raise exception 'Expected 200 new items: %',jsonb_array_length(result); end if;
  if exists(select from jsonb_array_elements(result) with ordinality r(value,n) join public.inventory_items i on i.id=(r.value->>'id')::uuid
            where i.item_name is distinct from rows->(r.n::integer-1)->>'item_name' or i.inventory_code<>r.value->>'inventory_code' or i.updated_by<>'verify-item-import')
    then raise exception 'Returned items do not match the submitted order.'; end if;
  if not exists(select from public.inventory_items where item_name=tag||' 線材' and category_id=wire.id and opening_quantity=2 and opening_meters=12.5 and meters_per_unit=305 and unit='箱')
    then raise exception 'Cable opening meters or default length was not saved.'; end if;
  if not exists(select from public.inventory_items where item_name=tag||' 199' and opening_quantity=199 and opening_meters=0 and meters_per_unit is null and model='M-199')
    then raise exception 'Ordinary item was not saved as submitted.'; end if;
  set constraints all deferred;

  -- 2. 201 筆、0 筆、最後一筆有錯、與既有品項重複、同批重複：全部拒絕，且一筆都不寫入。
  before_count:=before_count+200;
  for bad,failed in
    select b.rows,b.expected from (values
      ((select jsonb_agg(jsonb_build_object('category_id',plain.id,'item_name',tag||' 超量 '||n,'brand','驗證','unit','台','opening_quantity',0)) from generate_series(1,201) n),'每次必須建立 1 至 200 筆品項。'),
      ('[]'::jsonb,'每次必須建立 1 至 200 筆品項。'),
      ((select jsonb_agg(jsonb_build_object('category_id',plain.id,'item_name',tag||' 半途 '||n,'brand',case when n=50 then '' else '驗證' end,'unit','台','opening_quantity',0) order by n) from generate_series(1,50) n),'第 50 筆品項資料不完整，期初庫存須為 0 以上整數。'),
      (jsonb_build_array(jsonb_build_object('category_id',plain.id,'item_name',tag||' 新品','brand','驗證','unit','台','opening_quantity',0),rows->0),'第 2 筆與既有品項 % 重複。'),
      (jsonb_build_array(jsonb_build_object('category_id',plain.id,'item_name',tag||' 同批','brand','驗證','unit','台','opening_quantity',0),jsonb_build_object('category_id',plain.id,'item_name',tag||' 同批','brand','驗證','unit','個','opening_quantity',1)),'第 2 筆與同批其他品項重複。')
    ) b(rows,expected) loop
    begin
      perform public.create_inventory_items_batch_v1(bad,'verify-item-import');
      raise exception 'accepted';
    exception when others then
      if sqlerrm='accepted' or sqlerrm not like failed then raise exception 'Expected "%", got "%"',failed,sqlerrm; end if;
    end;
    if (select count(*) from public.inventory_items)<>before_count then raise exception 'A rejected batch left items behind: %',failed; end if;
  end loop;

  -- 3. 權限維持只有後端可執行。
  if has_function_privilege('anon','public.create_inventory_items_batch_v1(jsonb,text)','execute') or has_function_privilege('authenticated','public.create_inventory_items_batch_v1(jsonb,text)','execute')
     or not has_function_privilege('service_role','public.create_inventory_items_batch_v1(jsonb,text)','execute') then raise exception 'Function privileges changed.'; end if;
  raise notice 'inventory item batch limit checks passed';
end $verify$;
