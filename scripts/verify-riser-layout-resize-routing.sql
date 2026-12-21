-- 昇位圖版面「拉大小、線路連接方式」的資料庫驗證。由 verify-riser-layout-resize-routing-db.mjs 在單一交易內
-- 套用 migration 20261221130000 後執行，結束一律 ROLLBACK；只在同一交易內改寫版面資料列。
-- 使用有施工規劃的未刪除工作內容（有楠梓國小時優先使用），以及第一位可管理它的啟用中管理員。
do $verify$
declare
  actor uuid; proj uuid; rv integer; result jsonb; bad jsonb; good jsonb; layout record; resaved integer:=0; skipped integer:=0; outsider uuid; fails integer:=0;
  fmt constant text:='版面調整資料格式不正確。';
begin
  select x.project_id,x.actor into proj,actor from (
    select p.id project_id,(select u.id from public.app_users u where u.is_active and u.role='admin' and public.construction_project_can_manage_v1(u.id,p.id) order by u.created_at,u.id limit 1) actor,
           p.id='a49d49f8-120f-40f0-b92d-fe4cc8bdad42' preferred,p.created_at
    from public.projects p where p.deleted_at is null and exists(select from public.construction_plans c where c.project_id=p.id and c.deleted_at is null)
  ) x where x.actor is not null order by x.preferred desc,x.created_at,x.project_id limit 1;
  if proj is null then raise exception 'Verification needs a project with a construction plan and an admin who can manage it.'; end if;
  select row_version into rv from public.construction_riser_layouts where project_id=proj;

  -- 1. 方框大小（w、h）、線路接點邊（from、to）與轉折段位移（s）可儲存並原樣讀回；舊格式（只有 dx、dy）照舊。
  good:='{"sw":{"dx":8,"dy":0,"w":240,"h":96},"topo:sw":{"dx":0,"dy":0,"w":200},"g:1F|cam":{"dx":-16,"dy":24,"h":40},
          "edge:l:11111111-1111-1111-1111-111111111111":{"dx":0,"dy":0,"from":"top","to":"right","s":[16,-8.5]},
          "topo:edge:g:1F|cam":{"dx":0,"dy":0,"s":[24]},"edge:g:2F|cam":{"dx":0,"dy":0,"to":"bottom"},
          "max":{"dx":50000,"dy":-50000,"w":4000,"h":4000,"s":[50000,-50000,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]},"old":{"dx":8,"dy":-16}}'::jsonb;
  result:=public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides',good,'row_version',rv));
  if result->'overrides' is distinct from good or (result->>'row_version')::integer is distinct from coalesce(rv+1,1) then raise exception 'Layout with sizes and routes was not saved: %',result; end if;
  rv:=(result->>'row_version')::integer;
  if (select overrides from public.construction_riser_layouts where project_id=proj) is distinct from good then raise exception 'Stored layout differs.'; end if;
  result:=public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides','{"old":{"dx":8,"dy":-16}}'::jsonb,'row_version',rv));
  rv:=(result->>'row_version')::integer;
  raise notice 'PASS box sizes, line sides and segment shifts are saved and read back; position-only layouts unchanged';

  -- 2. 格式錯誤的值一律拒絕，版面不變。
  foreach bad in array array[
    '{"a":{"dx":0,"dy":0,"x":1}}','{"a":{"dx":0}}','{"a":{"dy":0}}','{"a":{"dx":"8","dy":0}}','{"a":{"dx":50001,"dy":0}}','{"a":{"dx":0,"dy":-50001}}',
    '{"a":{"dx":0,"dy":0,"w":"240"}}','{"a":{"dx":0,"dy":0,"w":39}}','{"a":{"dx":0,"dy":0,"w":4001}}','{"a":{"dx":0,"dy":0,"h":-1}}','{"a":{"dx":0,"dy":0,"h":null}}',
    '{"a":{"dx":0,"dy":0,"from":"middle"}}','{"a":{"dx":0,"dy":0,"from":1}}','{"a":{"dx":0,"dy":0,"to":"TOP"}}','{"a":{"dx":0,"dy":0,"to":null}}',
    '{"a":{"dx":0,"dy":0,"s":5}}','{"a":{"dx":0,"dy":0,"s":[]}}','{"a":{"dx":0,"dy":0,"s":["8"]}}','{"a":{"dx":0,"dy":0,"s":[50001]}}','{"a":{"dx":0,"dy":0,"s":[null]}}',
    '{"a":{"dx":0,"dy":0,"s":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]}}','{"a":{"dx":0,"dy":0,"s":{"0":8}}}','{"a":[8,8]}','{"a":8}','[]','{"":{"dx":0,"dy":0}}'
  ]::jsonb[] loop
    begin perform public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides',bad,'row_version',rv)); raise exception 'accepted: %',bad;
    exception when others then if sqlerrm<>fmt then raise exception 'Unexpected result for %: %',bad,sqlerrm; end if; fails:=fails+1; end;
  end loop;
  begin perform public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides',jsonb_build_object(repeat('k',601),'{"dx":8,"dy":0}'::jsonb),'row_version',rv)); raise exception 'long key accepted';
  exception when others then if sqlerrm<>fmt then raise; end if; fails:=fails+1; end;
  begin perform public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides',(select jsonb_object_agg('k'||i,'{"dx":8,"dy":0}'::jsonb) from generate_series(1,2001) i),'row_version',rv)); raise exception '2001 keys accepted';
  exception when others then if sqlerrm<>fmt then raise; end if; fails:=fails+1; end;
  begin perform public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides','{}'::jsonb,'row_version','1.5')); raise exception 'bad row_version accepted';
  exception when others then if sqlerrm<>fmt then raise; end if; fails:=fails+1; end;
  if (select row_version from public.construction_riser_layouts where project_id=proj) is distinct from rv then raise exception 'Rejected saves changed the layout.'; end if;
  raise notice 'PASS % malformed layouts rejected (unknown fields, types, ranges, sides, segment lists, key length and count); layout unchanged',fails;

  -- 3. 其他既有檢查不變：版本衝突、未登入或停用帳號、沒有管理權限、找不到工作內容。
  begin perform public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides','{}'::jsonb,'row_version',rv-1)); raise exception 'stale version accepted';
  exception when others then if sqlerrm<>'版面已被其他使用者調整，請重新整理。' then raise; end if; end;
  begin perform public.save_construction_riser_layout_v1(actor,proj,jsonb_build_object('overrides','{}'::jsonb,'row_version',null)); raise exception 'missing version accepted';
  exception when others then if sqlerrm<>'版面已被其他使用者調整，請重新整理。' then raise; end if; end;
  begin perform public.save_construction_riser_layout_v1(gen_random_uuid(),proj,jsonb_build_object('overrides','{}'::jsonb,'row_version',rv)); raise exception 'unknown actor accepted';
  exception when others then if sqlerrm<>'請先登入。' then raise; end if; end;
  begin perform public.save_construction_riser_layout_v1(actor,gen_random_uuid(),jsonb_build_object('overrides','{}'::jsonb,'row_version',null)); raise exception 'unknown project accepted';
  exception when others then if sqlerrm<>'找不到施工工作內容。' then raise; end if; end;
  select u.id into outsider from public.app_users u where u.is_active and not public.construction_project_can_manage_v1(u.id,proj) order by u.created_at,u.id limit 1;
  if outsider is not null then
    begin perform public.save_construction_riser_layout_v1(outsider,proj,jsonb_build_object('overrides','{"sw":{"dx":0,"dy":0,"w":240}}'::jsonb,'row_version',rv)); raise exception 'outsider accepted';
    exception when others then if sqlerrm<>'沒有管理此案設備清冊的權限。' then raise; end if; end;
  end if;
  raise notice 'PASS version conflict, sign-in, project and permission checks unchanged%',case when outsider is null then ' (no active user without manage rights to test)' else '' end;

  -- 4. 既有的所有版面（舊格式）以新函式重新儲存一次都通過，內容不變。
  for layout in select l.project_id,l.overrides,l.row_version from public.construction_riser_layouts l join public.projects p on p.id=l.project_id
                 where p.deleted_at is null and l.project_id<>proj loop
    if not public.construction_project_can_manage_v1(actor,layout.project_id) then skipped:=skipped+1; continue; end if;
    result:=public.save_construction_riser_layout_v1(actor,layout.project_id,jsonb_build_object('overrides',layout.overrides,'row_version',layout.row_version));
    if result->'overrides' is distinct from layout.overrides then raise exception 'Existing layout of % changed on re-save.',layout.project_id; end if;
    resaved:=resaved+1;
  end loop;
  raise notice 'PASS % existing layouts re-saved unchanged with the new validation (% not manageable by the verification admin)',resaved,skipped;

  -- 5. 權限與函式設定不變。
  if has_function_privilege('authenticated','public.save_construction_riser_layout_v1(uuid,uuid,jsonb)','execute')
     or has_function_privilege('anon','public.save_construction_riser_layout_v1(uuid,uuid,jsonb)','execute')
     or not has_function_privilege('service_role','public.save_construction_riser_layout_v1(uuid,uuid,jsonb)','execute')
     or (select prosecdef from pg_proc where oid='public.save_construction_riser_layout_v1(uuid,uuid,jsonb)'::regprocedure)
     or (select proconfig from pg_proc where oid='public.save_construction_riser_layout_v1(uuid,uuid,jsonb)'::regprocedure) is distinct from array['search_path=""']
     or (select proowner::regrole::text from pg_proc where oid='public.save_construction_riser_layout_v1(uuid,uuid,jsonb)'::regprocedure)<>'supabase_admin'
  then raise exception 'Function privileges or settings changed.'; end if;
  raise notice 'PASS function privileges, owner and settings unchanged';
  raise notice 'riser layout resize and routing checks passed';
end $verify$;
