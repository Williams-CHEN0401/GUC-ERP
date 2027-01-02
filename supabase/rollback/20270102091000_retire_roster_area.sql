-- 還原 20270102091000_retire_roster_area.sql：由 roster_area_backup 恢復設置區域，以及搬移時寫入的建築物、樓層與備註。
-- 搬移後又被使用者修改過的欄位保留目前內容，只恢復設置區域本身；備份表保留，已還原的資料列會記錄 restored_at。
-- 順序：先將 ERP、案場網站與 Gateway 換回舊版，再執行本檔；要完全回到原狀時，接著執行 20270102090000 的還原。執行前請先備份資料庫。
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';
CREATE OR REPLACE FUNCTION public.apply_plan_drawing_points_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare context jsonb:=nullif(current_setting('app.plan_drawing_points',true),'')::jsonb;
  points jsonb:=context->'points'; renaming text:=nullif(current_setting('app.equipment_rename',true),'');
begin
  if context->>'id' is distinct from new.id::text or points is null then return new; end if;
  if jsonb_typeof(points)<>'array' or jsonb_array_length(points)>1000 then raise exception '每筆施工規劃最多 1000 個設備編號。'; end if;
  if exists(select 1 from jsonb_array_elements(points) p where jsonb_typeof(p->'code') is distinct from 'string'
      or length(btrim(p->>'code')) not between 1 and 80 or p->>'code'<>btrim(p->>'code')
      or (p ? 'location' and (jsonb_typeof(p->'location') is distinct from 'string' or length(p->>'location')>160 or (p->>'location') ~ '[[:cntrl:]]'))
      or (p->>'code') ~ '[[:cntrl:]]' or (p ? 'name_source' and coalesce(p->>'name_source','') not in ('auto','custom'))
      or (p ? 'id' and (jsonb_typeof(p->'id') is distinct from 'string' or not pg_input_is_valid(p->>'id','uuid')))
      or (p ? 'name' and
        (jsonb_typeof(p->'name') is distinct from 'string' or length(p->>'name')>160 or (p->>'name') ~ '[[:cntrl:]]'))
      or exists(select from jsonb_each(p-'code'-'location'-'id'-'name_source') f where f.key not in ('name','type','model','building','floor','note')
        or jsonb_typeof(f.value) is distinct from 'string'
        or length(f.value#>>'{}')>case when f.key='note' then 500 when f.key='floor' then 40 else 160 end
        or (f.value#>>'{}') ~ '[[:cntrl:]]'))
    or exists(select 1 from jsonb_array_elements(points) p group by lower(p->>'code') having count(*)>1)
    then raise exception '設備編號格式錯誤或重複。'; end if;
  if tg_op='UPDATE' and old.drawing_points is distinct from points and exists(
    select 1 from public.construction_progress_cells_v1(new.id) e
    where not exists(select from jsonb_array_elements(points) p where p->>'code'=e->>'code')
  ) then raise exception '已有施工紀錄的設備編號必須保留。'; end if;
  if tg_op='UPDATE' then
    select coalesce(jsonb_agg(point||coalesce((select jsonb_object_agg(k,old_point->k) from unnest(array['id','name','type','model','building','floor','note','location','name_source']) k
      where not point ? k and old_point ? k and (k<>'name_source' or not point ? 'name' or point->'name'=old_point->'name')),'{}'::jsonb) order by ord),'[]')
    into points from jsonb_array_elements(points) with ordinality as p(point,ord)
    left join jsonb_array_elements(old.drawing_points) as prev(old_point) on old_point->>'code'=point->>'code';
  end if;
  -- 新設備取得識別碼：同案其他施工規劃已有同編號設備時沿用，否則新產生。
  select coalesce(jsonb_agg(case when point ? 'id' then point else point||jsonb_build_object('id',coalesce(
      (select s->>'id' from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) s
        where c.project_id=new.project_id and c.id<>new.id and lower(s->>'code')=lower(point->>'code') and s ? 'id' limit 1),
      gen_random_uuid()::text)) end order by ord),'[]')
  into points from jsonb_array_elements(points) with ordinality as p(point,ord);
  if exists(select 1 from jsonb_array_elements(points) p group by p->>'id' having count(*)>1) then raise exception '設備識別碼重複，請重新開啟清冊。'; end if;
  if exists(select 1 from jsonb_array_elements(points) p join public.construction_plans c on c.project_id=new.project_id and c.id<>new.id
      cross join lateral jsonb_array_elements(c.drawing_points) s
      where s->>'id'=p->>'id' and lower(s->>'code')<>lower(p->>'code') and p->>'id' is distinct from renaming)
    then raise exception '同一台設備在各施工規劃的編號不一致，請重新開啟清冊後再儲存。'; end if;
  new.drawing_points:=points;
  return new;
end $function$
;
do $do$
declare v_plan uuid; v_points jsonb; v_previous text:=current_setting('app.actor',true);
begin
  perform set_config('app.actor','system:restore-roster-area',true);
  perform set_config('app.plan_drawing_points','',true); -- 直接還原內容，不經欄位補值
  for v_plan in select distinct source_id from public.roster_area_backup where source_table='construction_plans' and restored_at is null order by 1 loop
    -- 原本沒有的欄位（備份值為 null）還原時移除該欄位。
    select jsonb_agg(case when b.id is null then e else
        (e-coalesce((select array_agg(f.key) from jsonb_each(b.after_values) f where e->f.key=f.value),'{}'::text[]))||jsonb_build_object('location',b.before_values->>'location')
        ||coalesce((select jsonb_object_agg(f.key,b.before_values->f.key) from jsonb_each(b.after_values) f where e->f.key=f.value and b.before_values->f.key<>'null'::jsonb),'{}'::jsonb) end order by ord) into v_points
      from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) with ordinality t(e,ord)
      left join public.roster_area_backup b on b.source_table='construction_plans' and b.source_id=c.id and b.code=e->>'code' and b.restored_at is null where c.id=v_plan;
    update public.construction_plans set drawing_points=v_points,row_version=row_version+1,updated_at=now() where id=v_plan;
  end loop;
  update public.site_devices d set building_name=case when d.building_name is not distinct from b.after_values->>'building_name' then b.before_values->>'building_name' else d.building_name end,
      floor=case when d.floor is not distinct from b.after_values->>'floor' then b.before_values->>'floor' else d.floor end,
      notes=case when d.notes is not distinct from b.after_values->>'notes' then b.before_values->>'notes' else d.notes end,updated_by='system:restore-roster-area'
    from public.roster_area_backup b where b.source_table='site_devices' and b.source_id=d.id and b.restored_at is null;
  -- 範本沒有再改過就恢復原欄位；改過的在最後加回設置區域。
  update public.site_spreadsheet_templates t set columns=case when t.columns=b.after_values then b.before_values
      else t.columns||jsonb_path_query_array(b.before_values,'$[*] ? (@.key=="installation_location")') end
    from public.roster_area_backup b where b.source_table='site_spreadsheet_templates' and b.source_id=t.id and b.restored_at is null and not t.columns @> '[{"key":"installation_location"}]';
  update public.roster_area_backup set restored_at=now() where restored_at is null;
  perform set_config('app.actor',coalesce(v_previous,''),true);
end $do$;
comment on column public.site_devices.installation_location is '設置區域。';
commit;
