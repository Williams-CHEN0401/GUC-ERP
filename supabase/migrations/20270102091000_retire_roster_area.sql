begin;
set local lock_timeout='5s';
set local statement_timeout='120s';

-- 刪除施工規劃清冊的「設置區域」（需求文件中的「所屬區域」）：內容由建築物與樓層取代，不能取代的搬到備註，全部先備份。
-- 須先套用 20270102090000。還原方式：supabase/rollback/20270102091000_retire_roster_area.sql（只還原搬移後沒有再被修改的欄位）。
-- 1. 每台受影響的設備先把設置區域、建築物、樓層、備註的原值與新值寫入 roster_area_backup。
-- 2. 樓層空白時，由設置區域辨識樓層（與昇位圖原本的判斷相同，例如「2F 走廊」為 2F），昇位圖的樓層不變。
-- 3. 建築物空白且設置區域是「名稱＋樓層」時（例如「社福大樓6F」），樓層前的名稱填入建築物。
-- 4. 去除建築物、樓層與符號後仍有內容的（例如「1F西側壁掛式機櫃」），原文附加到備註「原設置區域：…」。
-- 5. 只有樓層數字與所屬樓層不同的，以所屬樓層為準，原值留在備份表供核對（outcome＝floor_conflict）。
-- 6. 案場設備比照處理，已儲存的案場設備範本移除此欄；site_devices.installation_location 欄位與原值保留但不再使用，確認無誤後另案移除。

create table if not exists public.roster_area_backup(
  id uuid primary key default gen_random_uuid(),
  source_table text not null check (source_table in ('construction_plans','site_devices','site_spreadsheet_templates')),
  source_id uuid not null,
  code text,
  area text not null default '',
  before_values jsonb not null,
  after_values jsonb not null,
  outcome text not null check (outcome in ('replaced','moved_to_note','floor_conflict','backup_only','template')),
  created_at timestamptz not null default now(),
  restored_at timestamptz
);
comment on table public.roster_area_backup is '「設置區域」停用前的原值與搬移後的新值；outcome：replaced 已由建築物／樓層取代、moved_to_note 移到備註、floor_conflict 與所屬樓層不同待核對、backup_only 備註已滿只留備份、template 範本欄位。';
alter table public.roster_area_backup enable row level security;
revoke all on table public.roster_area_backup from public,anon,authenticated;
grant select,insert,update on table public.roster_area_backup to service_role;

-- 設置區域拆解：回傳補齊後的建築物、樓層與處理結果。
create function pg_temp.area_parts(p_area text,p_building text,p_floor text) returns table(building text,floor text,outcome text)
language plpgsql immutable as $$
declare v_area text:=btrim(regexp_replace(normalize(coalesce(p_area,''),NFKC),'\s+',' ','g')); v_found text; v_token text; v_before text; v_rest text;
  v_separators constant text:='[\s\-_/、,，.()（）：:~～]+';
begin
  building:=btrim(coalesce(p_building,'')); floor:=btrim(coalesce(p_floor,'')); outcome:='replaced';
  v_found:=substring(upper(v_area) from '(B\d{1,2}F?|\d{1,3}F|RF|屋頂)');
  v_token:=case when v_found='屋頂' then 'RF' when v_found ~ '^B\d+$' then v_found||'F' else v_found end;
  if v_found is not null then
    v_before:=regexp_replace(regexp_replace(left(v_area,position(v_found in upper(v_area))-1),'^'||v_separators,''),v_separators||'$','');
    if floor='' then floor:=v_token; end if;
    if building='' then building:=v_before; end if;
    v_rest:=overlay(v_area placing ' ' from position(v_found in upper(v_area)) for char_length(v_found));
  else v_rest:=v_area;
  end if;
  if building<>'' then v_rest:=replace(v_rest,btrim(regexp_replace(normalize(building,NFKC),'\s+',' ','g')),' '); end if;
  v_rest:=regexp_replace(v_rest,v_separators,'','g');
  if v_rest<>'' then outcome:='moved_to_note';
  elsif v_token is not null and v_token<>upper(normalize(floor,NFKC)) then outcome:='floor_conflict';
  end if;
  return next;
end $$;

do $do$
declare d record; p record; v_area text; v_parts record; v_building text; v_floor text; v_note text; v_kept text[]; v_seen text[]; v_outcome text;
  v_before jsonb; v_after jsonb; v_points jsonb; v_plan uuid; v_previous text:=current_setting('app.actor',true);
begin
  perform set_config('app.actor','system:retire-roster-area',true);
  perform set_config('app.plan_drawing_points','',true);
  perform 1 from public.construction_plans where deleted_at is null order by id for update;
  -- 清冊：同一案同編號是同一台設備，各施工規劃的建築物、樓層、備註保持一致。
  for d in
    select c.project_id,lower(e->>'code') k,
      array_agg(btrim(e->>'location') order by c.construction_date,c.created_at,c.id) filter (where btrim(coalesce(e->>'location',''))<>'') areas,
      coalesce((array_agg(btrim(e->>'building') order by c.construction_date,c.created_at,c.id) filter (where btrim(coalesce(e->>'building',''))<>''))[1],'') building,
      coalesce((array_agg(btrim(e->>'floor') order by c.construction_date,c.created_at,c.id) filter (where btrim(coalesce(e->>'floor',''))<>''))[1],'') floor,
      coalesce((array_agg(e->>'note' order by c.construction_date,c.created_at,c.id) filter (where btrim(coalesce(e->>'note',''))<>''))[1],'') note
    from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.deleted_at is null group by 1,2 having bool_or(btrim(coalesce(e->>'location',''))<>'')
  loop
    v_building:=d.building;v_floor:=d.floor;v_kept:='{}';v_seen:='{}';v_outcome:='replaced';
    -- 依施工規劃順序處理（與昇位圖合併設備資料的順序相同），樓層空白時取第一個可辨識的樓層。
    foreach v_area in array d.areas loop
      continue when v_area=any(v_seen);v_seen:=v_seen||v_area;
      select * into v_parts from pg_temp.area_parts(v_area,v_building,v_floor);
      v_building:=v_parts.building;v_floor:=v_parts.floor;
      if v_parts.outcome='moved_to_note' then v_outcome:='moved_to_note'; if position(v_area in d.note)=0 then v_kept:=v_kept||v_area; end if;
      elsif v_parts.outcome='floor_conflict' and v_outcome='replaced' then v_outcome:='floor_conflict'; end if;
    end loop;
    v_note:=d.note;
    if cardinality(v_kept)>0 then
      v_note:=case when btrim(d.note)='' then '' else d.note||'；' end||'原設置區域：'||array_to_string(v_kept,'、');
      if char_length(v_note)>500 then v_note:=d.note;v_outcome:='backup_only'; end if;
    end if;
    for p in select c.id plan_id,e point from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
      where c.project_id=d.project_id and c.deleted_at is null and lower(e->>'code')=d.k loop
      v_before:=jsonb_build_object('location',coalesce(p.point->>'location',''),'building',p.point->'building','floor',p.point->'floor','note',p.point->'note','name',p.point->'name');
      v_after:='{}'::jsonb;
      if btrim(coalesce(p.point->>'building',''))='' and v_building<>'' then v_after:=v_after||jsonb_build_object('building',v_building); end if;
      if btrim(coalesce(p.point->>'floor',''))='' and v_floor<>'' then v_after:=v_after||jsonb_build_object('floor',v_floor); end if;
      if coalesce(p.point->>'note','')<>v_note then v_after:=v_after||jsonb_build_object('note',v_note); end if;
      if p.point->>'name_source'='auto' then v_after:=v_after||jsonb_build_object('name',public.construction_temp_name_v1(v_building,v_floor,p.point->>'code')); end if;
      insert into public.roster_area_backup(source_table,source_id,code,area,before_values,after_values,outcome)
        values('construction_plans',p.plan_id,p.point->>'code',coalesce(p.point->>'location',''),v_before,v_after,v_outcome);
    end loop;
  end loop;
  for v_plan in select distinct source_id from public.roster_area_backup where source_table='construction_plans' and restored_at is null order by 1 loop
    select jsonb_agg((e-'location')||coalesce(b.after_values,'{}'::jsonb) order by ord) into v_points
      from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) with ordinality t(e,ord)
      left join public.roster_area_backup b on b.source_table='construction_plans' and b.source_id=c.id and b.code=e->>'code' and b.restored_at is null where c.id=v_plan;
    update public.construction_plans set drawing_points=v_points,row_version=row_version+1,updated_at=now() where id=v_plan;
  end loop;
  -- 案場設備：比照處理；設置區域欄位的原值不動。
  for p in select * from public.site_devices where deleted_at is null and btrim(coalesce(installation_location,''))<>'' order by id for update loop
    select * into v_parts from pg_temp.area_parts(p.installation_location,p.building_name,p.floor);
    v_outcome:=v_parts.outcome;v_note:=coalesce(p.notes,'');
    if v_outcome='moved_to_note' and position(btrim(p.installation_location) in v_note)=0 then
      v_note:=case when btrim(v_note)='' then '' else v_note||'；' end||'原設置區域：'||btrim(p.installation_location);
      if char_length(v_note)>4000 then v_note:=coalesce(p.notes,'');v_outcome:='backup_only'; end if;
    end if;
    insert into public.roster_area_backup(source_table,source_id,code,area,before_values,after_values,outcome) values('site_devices',p.id,p.device_no,p.installation_location,
      jsonb_build_object('building_name',p.building_name,'floor',p.floor,'notes',p.notes),jsonb_build_object('building_name',nullif(v_parts.building,''),'floor',nullif(v_parts.floor,''),'notes',nullif(v_note,'')),v_outcome);
    update public.site_devices set building_name=nullif(v_parts.building,''),floor=nullif(v_parts.floor,''),notes=nullif(v_note,''),updated_by='system:retire-roster-area'
      where id=p.id and (coalesce(building_name,''),coalesce(floor,''),coalesce(notes,'')) is distinct from (v_parts.building,v_parts.floor,v_note);
  end loop;
  -- 已儲存的案場設備範本：移除設置區域欄。
  insert into public.roster_area_backup(source_table,source_id,before_values,after_values,outcome)
    select 'site_spreadsheet_templates',t.id,t.columns,(select jsonb_agg(c order by ord) from jsonb_array_elements(t.columns) with ordinality x(c,ord) where c->>'key'<>'installation_location'),'template'
    from public.site_spreadsheet_templates t where t.kind='devices' and t.columns @> '[{"key":"installation_location"}]' and jsonb_array_length(t.columns)>1;
  update public.site_spreadsheet_templates t set columns=b.after_values from public.roster_area_backup b
    where b.source_table='site_spreadsheet_templates' and b.source_id=t.id and b.restored_at is null;
  perform set_config('app.actor',coalesce(v_previous,''),true);
end $do$;
drop function pg_temp.area_parts(text,text,text);
comment on column public.site_devices.installation_location is '設置區域（已停用：改用建築物、樓層與備註；欄位保留原值，確認無誤後另案移除）。';

-- 清冊欄位檢查：不再接受設置區域。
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
  -- 設置區域已停用：空白值直接移除；仍送出內容時（更新前開啟的舊畫面）拒絕儲存，避免內容無聲消失。
  if exists(select from jsonb_array_elements(points) p where btrim(coalesce(p->>'location',''))<>'') then raise exception '「設置區域」已停用，請重新整理頁面，改填所屬建築物、所屬樓層或備註。'; end if;
  select coalesce(jsonb_agg(p-'location' order by ord),'[]'::jsonb) into points from jsonb_array_elements(points) with ordinality x(p,ord);
  if exists(select 1 from jsonb_array_elements(points) p where jsonb_typeof(p->'code') is distinct from 'string'
      or length(btrim(p->>'code')) not between 1 and 80 or p->>'code'<>btrim(p->>'code')
      or (p->>'code') ~ '[[:cntrl:]]' or (p ? 'name_source' and coalesce(p->>'name_source','') not in ('auto','custom'))
      or (p ? 'id' and (jsonb_typeof(p->'id') is distinct from 'string' or not pg_input_is_valid(p->>'id','uuid')))
      or (p ? 'name' and
        (jsonb_typeof(p->'name') is distinct from 'string' or length(p->>'name')>160 or (p->>'name') ~ '[[:cntrl:]]'))
      or exists(select from jsonb_each(p-'code'-'id'-'name_source') f where f.key not in ('name','type','model','building','floor','note')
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
    select coalesce(jsonb_agg(point||coalesce((select jsonb_object_agg(k,old_point->k) from unnest(array['id','name','type','model','building','floor','note','name_source']) k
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
commit;
