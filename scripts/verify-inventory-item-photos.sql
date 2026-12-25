-- 品項照片資料庫驗證：權限、新增／修改／刪除、主要照片、張數上限、重複上傳、版本衝突、讀取、連動刪除、稽核、ACL 與儲存桶。
-- 由 verify-inventory-item-photos-db.mjs 在隔離測試庫同一交易執行，結束一律 ROLLBACK；驗證用角色、帳號、品項與照片都不會留下。
create function pg_temp.expect_error(p_sql text, p_pattern text) returns void language plpgsql as $$
begin
 begin
  execute p_sql;
 exception when others then
  if sqlerrm !~ p_pattern then raise exception 'expected error /%/ but got: %', p_pattern, sqlerrm; end if;
  return;
 end;
 raise exception 'expected error /%/ but statement succeeded: %', p_pattern, left(p_sql, 200);
end $$;
create function pg_temp.check(p_ok boolean, p_message text) returns void language plpgsql as $$
begin if p_ok is distinct from true then raise exception 'check failed: %', p_message; end if; end $$;
create function pg_temp.photo(p_item uuid, p_seed text, p_extra jsonb default '{}') returns jsonb language sql volatile as $$
 select jsonb_build_object('id', gen_random_uuid(), 'inventory_item_id', p_item, 'kind', 'box', 'caption', '', 'file_size', 1234, 'width_px', 1600, 'height_px', 1200,
  'sha256', encode(sha256(convert_to(p_seed, 'UTF8')), 'hex'), 'thumb', encode(convert_to('thumb-' || p_seed, 'UTF8'), 'base64')) || p_extra
$$;

do $verify$
declare
 w uuid := gen_random_uuid(); u uuid := gen_random_uuid(); r uuid := gen_random_uuid(); p uuid := gen_random_uuid(); x uuid := gen_random_uuid();
 cat uuid; item_a uuid := gen_random_uuid(); item_b uuid := gen_random_uuid(); res jsonb; p1 uuid; p2 uuid; p3 uuid; payload jsonb; n integer;
begin
 insert into public.app_roles(code, name) values ('zz_photo_writer','照片驗證寫入'),('zz_photo_updater','照片驗證修改'),('zz_photo_reader','照片驗證查看'),('zz_photo_picker','照片驗證取貨'),('zz_photo_none','照片驗證無權限');
 insert into public.role_permissions(role_code, module, can_view, can_create, can_update, can_delete) values
  ('zz_photo_writer','inventory',true,true,true,true),('zz_photo_updater','inventory',true,false,true,false),
  ('zz_photo_reader','inventory',true,false,false,false),('zz_photo_picker','pickups',true,true,true,true),('zz_photo_none','customers',true,true,true,true);
 insert into auth.users(id, email) select a, 'photo-' || left(a::text, 8) || '@verify.invalid' from unnest(array[w, u, r, p, x]) a;
 insert into public.app_users(id, auth_user_id, username, display_name, role) values
  (w, w, 'zz-photo-writer', '照片驗證寫入員', 'zz_photo_writer'), (u, u, 'zz-photo-updater', '照片驗證修改員', 'zz_photo_updater'),
  (r, r, 'zz-photo-reader', '照片驗證查看員', 'zz_photo_reader'), (p, p, 'zz-photo-picker', '照片驗證取貨員', 'zz_photo_picker'),
  (x, x, 'zz-photo-none', '照片驗證無權限員', 'zz_photo_none');
 select id into cat from public.product_categories order by created_at limit 1;
 insert into public.inventory_items(id, inventory_code, category_id, item_name, brand, model, unit)
 values (item_a, 'ZZP-001', cat, '照片驗證品項甲', '驗證', 'A', '台'), (item_b, 'ZZP-002', cat, '照片驗證品項乙', '驗證', 'B', '台');

 -- 1. 權限：查看者、只能取貨的人（即使有取貨的全部權限）與只能修改的人都不能新增；沒有庫存／進貨／取貨權限的人不能查看。
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', r, pg_temp.photo(item_a, 'a')), '沒有品項照片新增權限');
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', p, pg_temp.photo(item_a, 'a')), '沒有品項照片新增權限');
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', u, pg_temp.photo(item_a, 'a')), '沒有品項照片新增權限');
 perform pg_temp.expect_error(format('select public.inventory_item_photos_read_v1(%L, ''{}'')', x), '沒有品項照片查看權限');
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', gen_random_uuid(), pg_temp.photo(item_a, 'a')), '沒有品項照片新增權限');

 -- 2. 新增：第一張自動為主要照片，之後的不是；說明去除前後空白；同一品項不能重複上傳同一張，不同品項可以。
 payload := pg_temp.photo(item_a, 'a', '{"caption":" 外箱正面 "}'); p1 := (payload->>'id')::uuid; res := public.add_inventory_item_photo_v1(w, payload);
 perform pg_temp.check((res->>'is_primary')::boolean and (res->>'count')::int = 1, 'first photo is primary ' || res::text);
 payload := pg_temp.photo(item_a, 'b', '{"kind":"label"}'); p2 := (payload->>'id')::uuid; res := public.add_inventory_item_photo_v1(w, payload);
 perform pg_temp.check(not (res->>'is_primary')::boolean and (res->>'count')::int = 2, 'second photo is not primary ' || res::text);
 payload := pg_temp.photo(item_a, 'c', '{"kind":"product"}'); p3 := (payload->>'id')::uuid; res := public.add_inventory_item_photo_v1(w, payload);
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', w, pg_temp.photo(item_a, 'a')), '這張照片已經上傳過');
 res := public.add_inventory_item_photo_v1(w, pg_temp.photo(item_b, 'a'));
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', w, pg_temp.photo(gen_random_uuid(), 'd')), '找不到品項');
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', w, pg_temp.photo(item_a, 'd', '{"kind":"selfie"}')), '照片內容種類不正確');
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', w, pg_temp.photo(item_a, 'd', jsonb_build_object('caption', repeat('字', 101)))), '照片說明最多 100 字');
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', w, pg_temp.photo(item_a, 'd', '{"file_size":1000001}')), 'inventory_item_photos_file_size_check');
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', w, pg_temp.photo(item_a, 'd', jsonb_build_object('thumb', encode(convert_to(repeat('x', 40001), 'UTF8'), 'base64')))), 'inventory_item_photo_thumbs_data_check');

 -- 3. 讀取：摘要、單一品項、縮圖、原圖路徑；取貨人員也能看。
 res := public.inventory_item_photos_read_v1(p, '{}');
 perform pg_temp.check(exists (select 1 from jsonb_array_elements(res->'summary') s where s->>'inventory_item_id' = item_a::text and s->>'photo_id' = p1::text and (s->>'count')::int = 3), 'summary lists the primary photo and count');
 res := public.inventory_item_photos_read_v1(r, jsonb_build_object('inventory_item_id', item_a));
 perform pg_temp.check(jsonb_array_length(res->'photos') = 3 and res->'photos'->0->>'id' = p1::text and res->'photos'->0->>'caption' = '外箱正面'
  and res->'photos'->0->>'created_by_name' = '照片驗證寫入員' and not (res->'photos'->0 ? 'storage_path'), 'item photos listed without storage path ' || res::text);
 res := public.inventory_item_photos_read_v1(r, jsonb_build_object('photo_ids', jsonb_build_array(p1, p2)));
 perform pg_temp.check(jsonb_array_length(res->'thumbs') = 2 and exists (select 1 from jsonb_array_elements(res->'thumbs') t where t->>'id' = p2::text and convert_from(decode(t->>'data','base64'),'UTF8') = 'thumb-b'), 'thumbnails returned');
 perform pg_temp.expect_error(format('select public.inventory_item_photos_read_v1(%L, %L)', r, jsonb_build_object('photo_ids', (select jsonb_agg(gen_random_uuid()) from generate_series(1, 61)))), '每次最多讀取 60 張');
 res := public.inventory_item_photos_read_v1(r, jsonb_build_object('photo_id', p2));
 perform pg_temp.check(res->'photo'->>'storage_path' = item_a::text || '/' || p2::text || '.jpg', 'storage path for the gateway');
 perform pg_temp.expect_error(format('select public.inventory_item_photos_read_v1(%L, %L)', r, jsonb_build_object('photo_id', gen_random_uuid())), '找不到照片');

 -- 4. 修改：種類、說明、設為主要（原主要自動取消）、版本衝突、權限。
 perform pg_temp.expect_error(format('select public.update_inventory_item_photo_v1(%L, %L)', r, jsonb_build_object('id', p2, 'row_version', 1, 'is_primary', true)), '沒有品項照片修改權限');
 res := public.update_inventory_item_photo_v1(u, jsonb_build_object('id', p2, 'row_version', 1, 'is_primary', true));
 perform pg_temp.check((res->>'is_primary')::boolean and (res->>'row_version')::int = 2, 'set primary ' || res::text);
 perform pg_temp.check((select count(*) from public.inventory_item_photos where inventory_item_id = item_a and is_primary) = 1 and not (select is_primary from public.inventory_item_photos where id = p1), 'only one primary photo');
 perform pg_temp.expect_error(format('select public.update_inventory_item_photo_v1(%L, %L)', u, jsonb_build_object('id', p2, 'row_version', 1, 'caption', '舊版本')), '已被其他使用者更新');
 res := public.update_inventory_item_photo_v1(u, jsonb_build_object('id', p2, 'row_version', 2, 'kind', 'other', 'caption', ' 側面 ', 'is_primary', false));
 perform pg_temp.check((select kind = 'other' and caption = '側面' and is_primary from public.inventory_item_photos where id = p2), 'details updated, primary kept');
 perform pg_temp.expect_error(format('select public.update_inventory_item_photo_v1(%L, %L)', u, jsonb_build_object('id', gen_random_uuid(), 'row_version', 1)), '已被其他使用者更新或刪除');

 -- 5. 刪除：權限、版本；刪除主要照片時由最早的一張接手；縮圖一併移除。
 --  同一交易內 now() 固定，三張照片的建立時間相同；先把第三張改晚，才能確認接手的是最早的一張（實際上傳各自是獨立交易）。
 update public.inventory_item_photos set created_at = created_at + interval '1 second' where id = p3;
 perform pg_temp.expect_error(format('select public.delete_inventory_item_photo_v1(%L, %L, 3)', u, p2), '沒有品項照片刪除權限');
 perform pg_temp.expect_error(format('select public.delete_inventory_item_photo_v1(%L, %L, 1)', w, p2), '已被其他使用者更新或刪除');
 res := public.delete_inventory_item_photo_v1(w, p2, 3);
 perform pg_temp.check(res->>'primary_id' = p1::text and res->>'storage_path' = item_a::text || '/' || p2::text || '.jpg', 'primary promoted ' || res::text);
 perform pg_temp.check((select is_primary from public.inventory_item_photos where id = p1) and not exists (select 1 from public.inventory_item_photo_thumbs where photo_id = p2), 'promoted photo is primary and thumbnail removed');

 -- 6. 每個品項最多 8 張。
 for n in 3..8 loop res := public.add_inventory_item_photo_v1(w, pg_temp.photo(item_a, 'fill-' || n)); end loop;
 perform pg_temp.check((res->>'count')::int = 8, 'eight photos ' || res::text);
 perform pg_temp.expect_error(format('select public.add_inventory_item_photo_v1(%L, %L)', w, pg_temp.photo(item_a, 'too-many')), '每個品項最多 8 張');

 -- 7. 刪除品項時照片資料一併移除，其他品項不受影響。
 delete from public.inventory_items where id = item_a;
 perform pg_temp.check(not exists (select 1 from public.inventory_item_photos where inventory_item_id = item_a) and (select count(*) from public.inventory_item_photos where inventory_item_id = item_b) = 1, 'photos follow the item');

 -- 8. 稽核、ACL、RLS、私有儲存桶。
 select count(*) into n from public.audit_logs where entity_type = 'inventory_item_photos' and created_at >= now() and actor in ('zz-photo-writer','zz-photo-updater');
 perform pg_temp.check(n >= 13, 'audit rows recorded: ' || n);
 perform pg_temp.check(not exists (select 1 from public.audit_logs where created_at >= now() and entity_type = 'inventory_item_photo_thumbs'), 'thumbnail bytes are not written to the audit log');
 perform pg_temp.check(not has_table_privilege('authenticated', 'public.inventory_item_photos', 'SELECT') and not has_table_privilege('anon', 'public.inventory_item_photo_thumbs', 'SELECT')
  and has_table_privilege('service_role', 'public.inventory_item_photos', 'INSERT'), 'table privileges');
 perform pg_temp.check(not has_function_privilege('anon', 'public.add_inventory_item_photo_v1(uuid,jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.inventory_item_photos_read_v1(uuid,jsonb)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.delete_inventory_item_photo_v1(uuid,uuid,integer)', 'EXECUTE'), 'function privileges');
 perform pg_temp.check((select bool_and(relrowsecurity) from pg_class where oid in ('public.inventory_item_photos'::regclass, 'public.inventory_item_photo_thumbs'::regclass)), 'row level security enabled');
 perform pg_temp.check((select not public and file_size_limit = 1000000 and allowed_mime_types = array['image/jpeg'] from storage.buckets where id = 'inventory-item-photos'), 'private bucket');

 raise notice 'inventory item photo checks passed';
end $verify$;
