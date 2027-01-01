begin;
set local lock_timeout='5s';
set local statement_timeout='120s';

-- 施工規劃清冊：設備自動編號、系統暫時名稱，以及同步到案場承攬系統。
-- 設備仍只存在施工規劃清冊（construction_plans.drawing_points）與案場設備（site_devices），不建立第二份設備資料。
-- 1. 設備類型縮寫表：編號開頭（例如 CAM）與依據，由畫面維護；新增設備類型不需要改程式。
-- 2. 流水號：同一客戶案場內、相同開頭連續編號（預設兩位，例如 CAM01；超過 99 為 CAM100）。已產生的編號不重排，新設備接在最大號之後。
-- 3. 名稱來源（name_source）：auto＝系統暫時名稱「建築物＋樓層-編號」，建築物、樓層或編號變更時自動更新；custom＝使用者自訂，不會被覆蓋。
--    沒有標記的既有設備視為自訂，名稱不變。
-- 4. 案場設備新增名稱來源與清冊帶入值；同步時只更新暫時名稱，以及案場沒有改過的建築物、樓層。
-- 5. 案場 Excel 匯入與監控設備新增：沒有填設備編號時，改用相同的縮寫與流水號（縮寫表沒有的類型維持原本的編號方式）。
-- 本檔只新增資料表、欄位與函式，既有資料不變；設置區域由下一支 migration 處理。還原方式：supabase/rollback/20270102090000_equipment_type_codes_name_source.sql。

/* ---------- 1. 設備類型縮寫表 ---------- */
-- 類型名稱比對忽略空白、全形／半形與大小寫（「PoE 交換器」＝「poe交換器」）。
create function public.construction_equipment_type_key_v1(p_name text) returns text
language sql immutable security invoker set search_path='' as $$
  select lower(regexp_replace(normalize(coalesce(p_name,''),NFKC),'\s+','','g'));
$$;
create table public.construction_equipment_types(
  id uuid primary key default gen_random_uuid(),
  name text not null check (name=btrim(name) and char_length(name) between 1 and 160 and name !~ '[[:cntrl:]]'),
  code_prefix text not null check (code_prefix ~ '^[A-Z][A-Z0-9-]{0,19}$' and code_prefix !~ '[0-9]$'),
  is_standard boolean not null default false,
  basis text not null default '' check (char_length(basis)<=300 and basis !~ '[[:cntrl:]]'),
  sort_order integer not null default 1000,
  is_active boolean not null default true,
  row_version integer not null default 1,
  updated_by uuid references public.app_users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index construction_equipment_types_name_key on public.construction_equipment_types(public.construction_equipment_type_key_v1(name));
comment on table public.construction_equipment_types is '設備類型與設備編號開頭（縮寫）；同一個開頭可供多種類型共用，流水號依開頭計算。';
comment on column public.construction_equipment_types.is_standard is 'true＝有公開來源的常見縮寫；false＝沒有公認縮寫，為建議值。';
comment on column public.construction_equipment_types.basis is '縮寫的依據或參考來源。';
alter table public.construction_equipment_types enable row level security;
revoke all on table public.construction_equipment_types from public,anon,authenticated;
grant select,insert,update on table public.construction_equipment_types to service_role;
create trigger construction_equipment_types_form_audit after insert or delete or update on public.construction_equipment_types
  for each row execute function audit_internal.capture_form('id');

insert into public.construction_equipment_types(sort_order,name,code_prefix,is_standard,basis) values
  (10,'監視攝影機','CAM',true,'Camera；滑鐵盧大學網路設備命名標準：cam＝Security Camera'),
  (20,'網路攝影機','CAM',true,'Camera；與監視攝影機共用流水號'),
  (30,'監控攝影機','CAM',true,'Camera；案場承攬系統的監控設備種類，與監視攝影機共用流水號'),
  (40,'錄影主機','NVR',true,'Network Video Recorder（Kintronics 安防縮寫表）；類比錄影主機可改用 DVR'),
  (50,'監控主機','NVR',true,'Network Video Recorder；案場承攬系統的監控設備種類，與錄影主機共用流水號'),
  (60,'網路交換器','SW',true,'Switch；滑鐵盧大學網路設備命名標準：sw＝Switch'),
  (70,'PoE 交換器','SW',true,'Switch；與網路交換器共用流水號'),
  (80,'集線器','SW',false,'建議值：系統內的集線器即網路交換器，與交換器共用流水號（英文 Hub）'),
  (90,'無線基地台','AP',true,'Wireless Access Point；滑鐵盧大學網路設備命名標準：ap'),
  (100,'網路設備','NET',false,'建議值：Network，未指定種類的網路設備'),
  (110,'廣播喇叭','SPK',true,'Speaker；紐卡索大學 AV 標準圖以 SPK 標示喇叭'),
  (120,'閃光喇叭','HS',false,'建議值：Horn／Strobe，各家圖例寫法不一'),
  (130,'擴大機','AMP',false,'建議值：Amplifier，業界慣用，未找到單一標準'),
  (140,'廣播控制主機','PA',true,'Public Address；美國退伍軍人事務部（VA）標準圖縮寫表'),
  (150,'門禁讀卡機','ACS',false,'建議值：Access Control System，沿用系統既有編號；也可改用 CR（Card Reader）'),
  (160,'門禁控制器','ACP',false,'建議值：Access Control Panel'),
  (170,'緊急求救按鈕','SOS',false,'建議值：SOS，國際通用求救訊號，沿用系統既有編號'),
  (180,'緊急求救系統','ECS',false,'建議值：Emergency Call System'),
  (190,'對講設備','ICM',false,'建議值：Intercom'),
  (200,'電話','TEL',true,'Telephone；VA 標準圖縮寫表'),
  (210,'柵欄機','GATE',false,'建議值：Barrier Gate'),
  (220,'筆記型電腦','NB',false,'建議值：Notebook，台灣慣用'),
  (230,'螢幕','DISP',false,'建議值：Display'),
  (240,'投影機','PROJ',false,'建議值：Projector，業界慣用，未找到單一標準'),
  (250,'影像分配器','SPL',false,'建議值：Splitter'),
  (260,'影像接收器','RX',true,'Receiver；紐卡索大學 AV 標準圖以 RX 標示接收端'),
  (270,'主機房','ER',true,'Equipment Room；TLC 結構化佈線縮寫表'),
  (280,'電信室','TR',true,'Telecommunications Room；滑鐵盧大學網路設備命名標準：TR'),
  (290,'弱電機房','ELV',false,'建議值：Extra-Low Voltage Room'),
  (300,'MDF 主配線架','MDF',true,'Main Distribution Frame；美國光纖協會（FOA）佈線詞彙'),
  (310,'IDF 中間配線架','IDF',true,'Intermediate Distribution Frame；FOA 佈線詞彙'),
  (320,'網路機櫃','CAB',true,'Cabinet；VA 標準圖縮寫表'),
  (330,'壁掛式機櫃','CAB',true,'Cabinet；與網路機櫃共用流水號'),
  (340,'弱電箱','LVB',false,'建議值：Low-Voltage Box'),
  (350,'接線箱','JB',true,'Junction Box；VA 標準圖縮寫為 J-BOX，取 JB'),
  (360,'光纖收容箱','FTB',true,'Fiber Termination Box；光纖廠商 Spring Optical 產品指南（同一來源也稱 OTB）'),
  (370,'光纖配線架','ODF',true,'Optical Distribution Frame；VertiGIS 電信設備詞彙'),
  (380,'網路配線架','PP',true,'Patch Panel；TLC 結構化佈線縮寫表');

/* ---------- 2. 流水號與暫時名稱 ---------- */
-- 系統暫時名稱：建築物＋樓層-編號（采菊樓1F-CAM01）。缺建築物或樓層時省略該段，兩者都沒有時只用編號；超過 160 字時縮短建築物。
create function public.construction_temp_name_v1(p_building text,p_floor text,p_code text) returns text
language sql immutable security invoker set search_path='' as $$
  select case when v.b||v.f='' then v.c else left(v.b,greatest(0,159-char_length(v.f)-char_length(v.c)))||v.f||'-'||v.c end
  from (select btrim(regexp_replace(coalesce(p_building,''),'\s+',' ','g')) b,
    upper(normalize(btrim(regexp_replace(coalesce(p_floor,''),'\s+',' ','g')),NFKC)) f,btrim(coalesce(p_code,'')) c) v;
$$;
-- 編號＝開頭＋流水號：至少兩位並沿用該開頭目前的位數，超過時自然進位（CAM99 之後是 CAM100）。
create function public.construction_equipment_code_v1(p_prefix text,p_number integer,p_width integer default 2) returns text
language sql immutable security invoker set search_path='' as $$
  select p_prefix||lpad(p_number::text,greatest(coalesce(p_width,2),2,char_length(p_number::text)),'0');
$$;
-- 各編號開頭目前的最大號、位數與來源：此案清冊（roster）、同客戶其他工作內容（project）、修改過的舊編號（history）、案場承攬系統（site，含已刪除的設備）。
-- 這些都會同步到同一個案場，因此一起計算，避免新編號對應到別台設備。開頭比對不分大小寫並忽略結尾的「-」；流水號超過 5 位的視為其他編碼，不列入。
create function public.construction_code_sequences_v1(p_customer_id uuid,p_project_id uuid,p_prefix text default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  with projects as (
    select p.id from public.projects p where p.id=p_project_id or (p.customer_id=p_customer_id and p.deleted_at is null)
  ), codes as (
    select btrim(e->>'code') code,case when c.project_id=p_project_id then 'roster' else 'project' end source
      from public.construction_plans c join projects p on p.id=c.project_id cross join lateral jsonb_array_elements(c.drawing_points) e where c.deleted_at is null
    union all
    select btrim(x.code),'history' from public.construction_equipment_code_changes h join projects p on p.id=h.project_id cross join lateral (values (h.old_code),(h.new_code)) x(code)
    union all
    select btrim(d.device_no),'site' from public.site_devices d join public.sites s on s.id=d.site_id where s.customer_id=p_customer_id
  ), parsed as (
    select upper(m[1]) prefix,m[2] digits,m[2]::integer number,source
    from codes cross join lateral regexp_match(code,'^(.*[^0-9-]|.*[0-9](?=-))-*([0-9]{1,5})$') m
    where m is not null and (p_prefix is null or upper(m[1])=upper(regexp_replace(btrim(p_prefix),'-+$','')))
  ), ranked as (
    select distinct on (prefix) prefix,number,char_length(digits) width,source from parsed
    order by prefix,number desc,array_position(array['roster','project','history','site'],source),char_length(digits) desc
  )
  select coalesce(jsonb_object_agg(prefix,jsonb_build_object('number',number,'width',greatest(width,2),'source',source)),'{}'::jsonb) from ranked;
$$;
-- 案場承攬系統自動編號：依設備類型縮寫與同一案場的流水號；縮寫表沒有的類型沿用原本的開頭與全站流水號。
create function public.next_site_device_no_v1(p_site_id uuid,p_type text,p_fallback text) returns text
language plpgsql volatile security invoker set search_path='' as $$
declare v_prefix text; v_customer uuid; v_last jsonb;
begin
  select t.code_prefix into v_prefix from public.construction_equipment_types t
    where t.is_active and public.construction_equipment_type_key_v1(t.name)=public.construction_equipment_type_key_v1(p_type);
  if v_prefix is null then return p_fallback||lpad(nextval('public.site_device_monitoring_no_seq')::text,6,'0'); end if;
  select s.customer_id into v_customer from public.sites s where s.id=p_site_id;
  perform pg_advisory_xact_lock(hashtextextended('site-device-values:'||p_site_id,0));
  v_last:=public.construction_code_sequences_v1(v_customer,null,v_prefix)->upper(regexp_replace(v_prefix,'-+$',''));
  return public.construction_equipment_code_v1(v_prefix,coalesce((v_last->>'number')::integer,0)+1,coalesce((v_last->>'width')::integer,2));
end $$;

/* ---------- 3. 縮寫表的讀取與維護 ---------- */
-- 讀取：能查看施工規劃的人都可使用；有指定工作內容時一併回傳各開頭目前的最大號。
create function public.construction_equipment_types_v1(p_actor_user_id uuid,p_project_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare v_scope jsonb; v_customer uuid;
begin
  if p_project_id is not null then
    v_scope:=public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id);
    select customer_id into v_customer from public.projects where id=p_project_id;
  elsif not public.construction_permission_v1(p_actor_user_id,'construction_plans','VIEW') then raise exception '沒有施工規劃查看權限。';
  end if;
  return jsonb_build_object(
    'types',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'code_prefix',t.code_prefix,'is_standard',t.is_standard,'basis',t.basis,
      'is_active',t.is_active,'row_version',t.row_version) order by t.sort_order,t.name) from public.construction_equipment_types t),'[]'::jsonb),
    'can_manage',public.construction_equipment_types_manage_v1(p_actor_user_id),
    'sequences',case when p_project_id is null then '{}'::jsonb else public.construction_code_sequences_v1(v_customer,p_project_id) end);
end $$;
-- 維護：縮寫表由所有工作內容共用，須有施工規劃修改權限，且不是限定工作內容的角色。
create function public.construction_equipment_types_manage_v1(p_actor_user_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select public.construction_permission_v1(p_actor_user_id,'construction_plans','UPDATE')
    and exists(select from public.app_users u join public.app_roles r on r.code=u.role where u.id=p_actor_user_id and u.is_active and not coalesce(r.project_scoped,false));
$$;
create function public.save_construction_equipment_type_v1(p_actor_user_id uuid,p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare v_id uuid; v_name text; v_prefix text; v_basis text; v_active boolean; v_standard boolean; v_row public.construction_equipment_types; v_actor text;
begin
  if not public.construction_equipment_types_manage_v1(p_actor_user_id) then raise exception '沒有維護設備類型縮寫的權限。'; end if;
  if jsonb_typeof(p_payload) is distinct from 'object' or exists(select from jsonb_each(p_payload) e where e.key in ('name','code_prefix','basis') and jsonb_typeof(e.value)<>'string')
    or exists(select from jsonb_each(p_payload) e where e.key in ('is_active','is_standard') and jsonb_typeof(e.value)<>'boolean')
    then raise exception '設備類型縮寫格式不正確。'; end if;
  select username into strict v_actor from public.app_users where id=p_actor_user_id;
  v_name:=btrim(regexp_replace(coalesce(p_payload->>'name',''),'\s+',' ','g'));
  v_prefix:=upper(normalize(btrim(coalesce(p_payload->>'code_prefix','')),NFKC));
  v_basis:=btrim(regexp_replace(coalesce(p_payload->>'basis',''),'\s+',' ','g'));
  v_active:=coalesce((p_payload->>'is_active')::boolean,true); v_standard:=coalesce((p_payload->>'is_standard')::boolean,false);
  if char_length(v_name) not between 1 and 160 or v_name ~ '[[:cntrl:]]' then raise exception '設備類型須為 1 至 160 字。'; end if;
  if v_prefix !~ '^[A-Z][A-Z0-9-]{0,19}$' or v_prefix ~ '[0-9]$' then raise exception '編號縮寫須以英文字母開頭，只能使用英文、數字與「-」，最多 20 字，且不可用數字結尾。'; end if;
  if char_length(v_basis)>300 then raise exception '依據最多 300 字。'; end if;
  if nullif(p_payload->>'id','') is not null then
    if not pg_input_is_valid(p_payload->>'id','uuid') then raise exception '設備類型縮寫格式不正確。'; end if;
    select * into v_row from public.construction_equipment_types where id=(p_payload->>'id')::uuid for update;
    if not found then raise exception '找不到設備類型，請重新讀取。'; end if;
    if v_row.row_version is distinct from (p_payload->>'row_version')::integer then raise exception '「%」已被其他使用者更新，請重新讀取。',v_row.name; end if;
    v_id:=v_row.id;
  end if;
  if exists(select from public.construction_equipment_types t where t.id is distinct from v_id and public.construction_equipment_type_key_v1(t.name)=public.construction_equipment_type_key_v1(v_name))
    then raise exception '設備類型「%」已存在。',v_name; end if;
  perform set_config('app.actor',v_actor,true);
  if v_id is null then
    insert into public.construction_equipment_types(name,code_prefix,basis,is_standard,is_active,sort_order,updated_by)
      values(v_name,v_prefix,v_basis,v_standard,v_active,(select coalesce(max(sort_order),0)+10 from public.construction_equipment_types),p_actor_user_id) returning * into v_row;
  else
    update public.construction_equipment_types set name=v_name,code_prefix=v_prefix,basis=v_basis,is_standard=v_standard,is_active=v_active,
      row_version=row_version+1,updated_by=p_actor_user_id,updated_at=now() where id=v_id returning * into v_row;
  end if;
  return to_jsonb(v_row)-'updated_by'-'created_at'-'updated_at'-'sort_order';
end $$;

/* ---------- 4. 清冊：名稱來源、新編號檢查 ---------- */
-- 儲存前整理新增或變更的設備名稱：空白、或標記為暫時名稱且使用者沒有改寫時，由系統產生暫時名稱；使用者輸入的名稱一律標記為自訂。
-- 加入其他主項目已有的設備時，名稱空白或相同就沿用該設備的名稱與來源，不以暫時名稱覆蓋。
-- 沒有變更的設備維持原樣（既有沒有標記的名稱不會因為儲存其他設備而改變）。建築物、樓層在本主項目空白時，採用同一台設備在其他主項目的值。
create function public.construction_roster_points_v1(p_project_id uuid,p_plan_id uuid,p_old jsonb,p_points jsonb) returns jsonb
language sql stable security invoker set search_path='' as $$
  with incoming as (select p,ord from jsonb_array_elements(p_points) with ordinality x(p,ord)),
  previous as (select distinct on (e->>'code') e->>'code' code,e o from jsonb_array_elements(p_old) e),
  siblings as (
    select e->>'code' code,
      (array_agg(btrim(e->>'building') order by c.construction_date,c.id) filter (where btrim(coalesce(e->>'building',''))<>''))[1] building,
      (array_agg(btrim(e->>'floor') order by c.construction_date,c.id) filter (where btrim(coalesce(e->>'floor',''))<>''))[1] floor,
      (array_agg(e order by c.construction_date,c.id) filter (where btrim(coalesce(e->>'name',''))<>''))[1] named
    from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.project_id=p_project_id and c.id<>p_plan_id and c.deleted_at is null group by 1
  ), compared as (
    select i.ord,i.p,o.o,btrim(coalesce(i.p->>'name','')) name,btrim(coalesce(o.o->>'name','')) old_name,
      o.o is null or exists(select from unnest(array['name','building','floor','name_source']) k where i.p ? k and coalesce(i.p->>k,'')<>coalesce(o.o->>k,'')) changed,
      public.construction_temp_name_v1(
        case when o.o is not null and i.p ? 'building' and coalesce(i.p->>'building','')<>coalesce(o.o->>'building','') then i.p->>'building' else coalesce(nullif(btrim(i.p->>'building'),''),s.building) end,
        case when o.o is not null and i.p ? 'floor' and coalesce(i.p->>'floor','')<>coalesce(o.o->>'floor','') then i.p->>'floor' else coalesce(nullif(btrim(i.p->>'floor'),''),s.floor) end,
        i.p->>'code') temp,s.named
    from incoming i left join previous o on o.code=i.p->>'code' left join siblings s on s.code=i.p->>'code'
  ), resolved as (
    select ord,p,temp,named,case
      when not changed or (p ? 'name_source' and coalesce(p->>'name_source','') not in ('auto','custom')) then null
      when o is null and named is not null and name in ('',btrim(named->>'name')) then 'existing'
      when name='' then 'auto'
      when p->>'name_source'='auto' then case when o is null or name=old_name or name=temp then 'auto' else 'custom' end
      when p->>'name_source'='custom' then 'custom'
      when o->>'name_source'='auto' and name=old_name then 'auto'
      when o is null or name<>old_name then 'custom'
      else null end source
    from compared
  )
  select coalesce(jsonb_agg(case source when 'existing' then (p-'name_source')||jsonb_build_object('name',named->>'name')||case when named ? 'name_source' then jsonb_build_object('name_source',named->>'name_source') else '{}'::jsonb end when 'auto' then p||jsonb_build_object('name',temp,'name_source','auto') when 'custom' then p||'{"name_source":"custom"}'::jsonb else p end order by ord),'[]'::jsonb) from resolved;
$$;
-- 新產生的編號不可已經屬於此案的任何設備（同編號會被視為同一台）；由其他人先使用時請使用者重新產生。
create function public.construction_roster_assert_new_codes_v1(p_project_id uuid,p_codes jsonb) returns void
language plpgsql stable security invoker set search_path='' as $$
declare v_used text;
begin
  if p_codes is null or jsonb_typeof(p_codes)='null' then return; end if;
  if jsonb_typeof(p_codes)<>'array' or jsonb_array_length(p_codes)>1000 or exists(select from jsonb_array_elements(p_codes) c where jsonb_typeof(c)<>'string')
    then raise exception '新設備編號格式不正確。'; end if;
  select string_agg(distinct e->>'code','、') into v_used from public.construction_plans c cross join lateral jsonb_array_elements(c.drawing_points) e
    where c.project_id=p_project_id and c.deleted_at is null and lower(e->>'code') in (select lower(btrim(x)) from jsonb_array_elements_text(p_codes) x);
  if v_used is not null then raise exception '設備編號 % 已被使用，請重新開啟清冊後再產生編號。',left(v_used,300); end if;
end $$;
-- 修改編號：暫時名稱以原編號結尾，換成新編號；自訂名稱不變。
create function public.construction_roster_renamed_point_v1(p_point jsonb,p_code text) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_set(p_point,'{code}',to_jsonb(p_code))||case when p_point->>'name_source'='auto' and right(p_point->>'name',char_length(p_point->>'code'))=p_point->>'code'
    then jsonb_build_object('name',left(left(p_point->>'name',-char_length(p_point->>'code')),160-char_length(p_code))||p_code) else '{}'::jsonb end;
$$;

-- 清冊欄位檢查：新增名稱來源；設置區域改為可省略（省略時保留原值，由下一支 migration 搬移）。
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
;;
-- 清冊儲存：先檢查新編號並整理名稱，再同步各施工規劃的同一台設備。
CREATE OR REPLACE FUNCTION public.save_construction_roster_v1(p_actor_user_id uuid, p_plan_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  project_key uuid; selected public.construction_plans; sibling public.construction_plans;
  scope jsonb; permissions jsonb; points jsonb:=p_payload->'points'; renames jsonb; revised jsonb;
  previous_context text:=current_setting('app.plan_drawing_points',true); actor_name text; affected integer:=0;
  previous_delete text:=current_setting('app.equipment_progress_delete',true); removing text[]:='{}'; blocked text;
  v_log record; v_count integer; v_records integer:=0; v_logs integer:=0; v_cells integer:=0; deleted jsonb:='{}'::jsonb;
begin
  select project_id into strict project_key from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if not exists(select from jsonb_array_elements(scope) v where v->>'id'=p_plan_id::text and (v->>'can_manage')::boolean)
    then raise exception '沒有管理設備清冊的權限。'; end if;
  if jsonb_typeof(points) is distinct from 'array' or jsonb_array_length(points)>1000
    then raise exception '清冊格式錯誤或超過 1000 筆。'; end if;
  if p_payload ? 'delete_records' and p_payload->'delete_records' is distinct from 'null'::jsonb then
    if jsonb_typeof(p_payload->'delete_records') is distinct from 'array' or jsonb_array_length(p_payload->'delete_records')>1000
      or exists(select from jsonb_array_elements(p_payload->'delete_records') c where jsonb_typeof(c) is distinct from 'string')
      then raise exception '要連同施工紀錄刪除的設備格式錯誤。'; end if;
    removing:=array(select distinct c from jsonb_array_elements_text(p_payload->'delete_records') c);
  end if;
  perform 1 from public.projects where id=project_key for update;
  perform 1 from public.construction_plans where project_id=project_key and deleted_at is null order by id for update;
  select * into strict selected from public.construction_plans where id=p_plan_id and deleted_at is null;
  scope:=public.construction_scope_v1(p_actor_user_id,project_key)->'construction_plans';
  if selected.row_version is distinct from (p_payload->'versions'->>p_plan_id::text)::integer
    then raise exception '清冊已變更，請重新開啟後核對。'; end if;
  perform public.construction_roster_assert_new_codes_v1(project_key,p_payload->'new_codes');
  points:=public.construction_roster_points_v1(project_key,p_plan_id,selected.drawing_points,points);
  -- 連同施工紀錄刪除：只能是這次從本清冊移除的設備（仍在清冊或不在清冊的編號都拒絕）。
  select string_agg(c,'、') into blocked from unnest(removing) c
    where not exists(select from jsonb_array_elements(selected.drawing_points) o where o->>'code'=c)
      or exists(select from jsonb_array_elements(points) p where p->>'code'=c);
  if blocked is not null then raise exception '只能連同施工紀錄刪除這次從清冊移除的設備：%',left(blocked,300); end if;
  select coalesce(jsonb_object_agg(x.code,x.changes),'{}') into renames from (
    select p->>'code' code,(select jsonb_object_agg(k,p->k) from unnest(array['name','name_source','type','model','building','floor','note']) k
      where p ? k and p->k is distinct from oldp->k) changes
    from jsonb_array_elements(points) p left join jsonb_array_elements(selected.drawing_points) oldp on oldp->>'code'=p->>'code'
    where p->>'code' is not null) x where x.changes is not null;
  if exists(select from public.site_assets a cross join lateral jsonb_object_keys(a.drawing_markers) as k(code)
    where a.construction_plan_id=p_plan_id and a.upload_status='uploaded'
    and exists(select from jsonb_array_elements(selected.drawing_points) oldp where oldp->>'code'=k.code)
    and not exists(select from jsonb_array_elements(points) p where p->>'code'=k.code))
    then raise exception '請先移除工程圖上的定位，再刪除該設備。'; end if;
  select username into strict actor_name from public.app_users where id=p_actor_user_id and is_active;
  if cardinality(removing)>0 then
    perform set_config('app.actor',actor_name,true);
    perform set_config('app.equipment_progress_delete',jsonb_build_object('plan',p_plan_id,'codes',to_jsonb(removing))::text,true);
    delete from public.construction_equipment_progress r where r.construction_plan_id=p_plan_id and r.code=any(removing);
    get diagnostics v_records=row_count;
    perform set_config('app.equipment_progress_delete',coalesce(previous_delete,''),true);
    for v_log in select l.id,l.equipment_progress from public.site_work_logs l where l.construction_plan_id=p_plan_id
      and exists(select from jsonb_array_elements(coalesce(l.equipment_progress,'[]'::jsonb)) e where e->>'code'=any(removing)) order by l.id loop
      select count(*) into v_count from jsonb_array_elements(v_log.equipment_progress) e where e->>'code'=any(removing);
      update public.site_work_logs set equipment_progress=coalesce((select jsonb_agg(e order by ord)
          from jsonb_array_elements(v_log.equipment_progress) with ordinality t(e,ord) where not (e->>'code'=any(removing))),'[]'::jsonb)
        where id=v_log.id;
      v_logs:=v_logs+1; v_cells:=v_cells+v_count;
    end loop;
    deleted:=jsonb_build_object('deleted_progress',jsonb_build_object('codes',to_jsonb(removing),'record_count',v_records,'log_count',v_logs,'log_cell_count',v_cells));
  end if;
  for sibling in select * from public.construction_plans where project_id=project_key and deleted_at is null order by id loop
    if sibling.id=p_plan_id then revised:=points;
    else
      if not exists(select from jsonb_array_elements(sibling.drawing_points) p where renames ? (p->>'code')) then continue; end if;
      select jsonb_agg(case when renames ? (p->>'code') then p||(renames->(p->>'code')) else p end order by ord)
        into revised from jsonb_array_elements(sibling.drawing_points) with ordinality t(p,ord);
    end if;
    if revised=sibling.drawing_points then continue; end if;
    select v into permissions from jsonb_array_elements(scope) v where v->>'id'=sibling.id::text;
    if not coalesce((permissions->>'can_manage')::boolean,false) then raise exception '此變更需要相關施工規劃的管理權限。'; end if;
    if sibling.row_version is distinct from (p_payload->'versions'->>sibling.id::text)::integer then raise exception '相關規劃已變更，請重新開啟後核對。'; end if;
    perform set_config('app.plan_drawing_points',jsonb_build_object('id',sibling.id,'points',revised)::text,true);
    update public.construction_plans set drawing_points=revised,row_version=row_version+1,updated_at=now() where id=sibling.id;
    insert into public.audit_logs(entity_type,entity_id,action,before_data,after_data,source,actor)
      values ('construction_plans',sibling.id,'update',jsonb_build_object('drawing_points',sibling.drawing_points),
        jsonb_build_object('drawing_points',revised)||case when sibling.id=p_plan_id then deleted else '{}'::jsonb end,'web',actor_name);
    affected:=affected+1;
  end loop;
  perform set_config('app.plan_drawing_points',coalesce(previous_context,''),true);
  return jsonb_build_object('plan_count',affected,'deleted_record_count',v_records,'updated_log_count',v_logs,'deleted_log_cell_count',v_cells);
end $function$
;;
-- 批次建立：同一批新編號在此案只能建立一次。
CREATE OR REPLACE FUNCTION public.batch_construction_roster_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare plan_key uuid; target public.construction_plans; versions jsonb; duplicate text; plan_count integer:=0;
  incoming jsonb:=p_payload->'points'; item public.construction_plan_items; assigned jsonb;
begin
  if jsonb_typeof(p_payload->'plans') is distinct from 'array' or jsonb_array_length(p_payload->'plans') not between 1 and 50
    then raise exception '請選擇要加入的施工規劃。'; end if;
  if jsonb_typeof(incoming) is distinct from 'array' or jsonb_array_length(incoming) not between 1 and 1000
    then raise exception '每次可建立 1 至 1000 筆設備。'; end if;
  if exists(select from jsonb_array_elements(incoming) n group by lower(n->>'code') having count(*)>1)
    then raise exception '批次設備編號重複。'; end if;
  perform 1 from public.projects where id=p_project_id and deleted_at is null for update;
  if not found then raise exception '找不到施工工作內容。'; end if;
  perform public.construction_roster_assert_new_codes_v1(p_project_id,p_payload->'new_codes');
  for plan_key in select distinct (value#>>'{}')::uuid from jsonb_array_elements(p_payload->'plans') loop
    select * into target from public.construction_plans where id=plan_key and project_id=p_project_id and deleted_at is null for update;
    if not found then raise exception '施工規劃不屬於此案或已刪除。'; end if;
    if target.row_version is distinct from (p_payload->'versions'->>plan_key::text)::integer
      then raise exception '「%」已變更，請重新開啟後再建立。',target.content; end if;
    select string_agg(o->>'code','、') into duplicate from jsonb_array_elements(target.drawing_points) o
      where exists(select from jsonb_array_elements(incoming) n where lower(n->>'code')=lower(o->>'code'));
    if duplicate is not null then raise exception '「%」已有相同設備編號：%',target.content,left(duplicate,300); end if;
  end loop;
  for plan_key in select distinct (value#>>'{}')::uuid from jsonb_array_elements(p_payload->'plans') loop
    select * into strict target from public.construction_plans where id=plan_key;
    select jsonb_object_agg(id::text,row_version) into versions from public.construction_plans where project_id=p_project_id and deleted_at is null;
    perform public.save_construction_roster_v1(p_actor_user_id,plan_key,jsonb_build_object('points',target.drawing_points||incoming,'versions',versions));
    plan_count:=plan_count+1;
  end loop;
  if p_payload ? 'assign_item_id' and nullif(p_payload->>'assign_item_id','') is not null then
    select * into item from public.construction_plan_items where id=(p_payload->>'assign_item_id')::uuid and deleted_at is null;
    if not found or not exists(select from jsonb_array_elements_text(p_payload->'plans') p where p=item.construction_plan_id::text)
      then raise exception '指派的子項目須屬於所選施工規劃。'; end if;
    -- 由「適用全部」改為指定設備時，保留已有施工紀錄（含設備進度紀錄）的設備，避免歷史進度失去對應。
    assigned:=to_jsonb(coalesce(item.equipment_codes,array(select distinct e->>'code' from public.construction_progress_cells_v1(item.construction_plan_id) e
      where e->>'item'=item.id::text)))
      ||(select jsonb_agg(n->'code') from jsonb_array_elements(incoming) n);
    perform public.assign_construction_item_equipment_v1(p_actor_user_id,item.id,jsonb_build_object('row_version',item.row_version,'codes',assigned));
  end if;
  return jsonb_build_object('plan_count',plan_count,'point_count',jsonb_array_length(incoming));
end $function$
;;
-- 修改設備編號：暫時名稱跟著新編號更新；找不到原本的寫法時中止，不覆寫未知版本。
do $do$
declare v_definition text:=pg_get_functiondef('public.rename_construction_equipment_v1(uuid,uuid,jsonb)'::regprocedure); v_pair text[];
begin
  foreach v_pair slice 1 in array array[array[$from$then jsonb_set(p,'{code}',to_jsonb(v_to)) else p end$from$,$to$then public.construction_roster_renamed_point_v1(p,v_to) else p end$to$]] loop
    if char_length(v_definition)-char_length(replace(v_definition,v_pair[1],''))<>char_length(v_pair[1]) then raise exception 'rename_construction_equipment_v1 baseline changed; review before replacing'; end if;
    v_definition:=replace(v_definition,v_pair[1],v_pair[2]);
  end loop;
  execute v_definition;
end $do$;

/* ---------- 5. 案場設備：名稱來源與清冊帶入值 ---------- */
alter table public.site_devices
  add column device_name_source text constraint site_devices_device_name_source_check check(device_name_source in ('auto','custom')),
  add column roster_synced_values jsonb not null default '{}'::jsonb constraint site_devices_roster_synced_values_check check(jsonb_typeof(roster_synced_values)='object');
comment on column public.site_devices.device_name_source is '設備名稱來源：auto＝系統暫時名稱（建築物＋樓層-編號），custom＝使用者自訂；空白為既有資料，視為自訂。';
comment on column public.site_devices.roster_synced_values is '最近一次由 ERP 清冊帶入的建築物、樓層，用來判斷案場是否改過。';
-- 暫時名稱隨建築物、樓層、編號更新；使用者改寫名稱時改為自訂；沒有名稱時產生暫時名稱。適用所有寫入方式（單筆、批次、Excel、同步、修改編號）。
create function public.site_device_auto_name_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
declare v_name text;
begin
  v_name:=public.construction_temp_name_v1(new.building_name,new.floor,new.device_no);
  -- 新增時名稱與系統暫時名稱完全相同（例如重新匯入匯出的 Excel），視為暫時名稱。
  -- 使用者自己取的名稱標為自訂；既有資料沒有標記，改名前維持空白（視為自訂）。
  if new.device_name_source is null and btrim(coalesce(new.device_name,''))<>'' then
    if tg_op='INSERT' then new.device_name_source:=case when new.device_name=v_name then 'auto' else 'custom' end;
    elsif new.device_name is distinct from old.device_name then new.device_name_source:='custom'; end if;
  end if;
  if btrim(coalesce(new.device_name,''))<>'' and new.device_name_source is distinct from 'auto' then return new; end if;
  if btrim(coalesce(new.device_name,''))='' then new.device_name:=v_name;new.device_name_source:='auto';
  elsif tg_op='UPDATE' and new.device_name is distinct from old.device_name and new.device_name<>v_name then new.device_name_source:='custom';
  else new.device_name:=v_name;
  end if;
  return new;
end $$;
create trigger site_devices_auto_name before insert or update of device_name,device_name_source,building_name,floor,device_no on public.site_devices
  for each row execute function public.site_device_auto_name_v1();
-- 私人資料範圍的設備檢視表：欄位清單固定，新欄位加在最後。
create or replace view public.erp_private_site_devices with (security_invoker=true) as
 select id,site_id,project_id,inventory_item_id,floor_id,location_id,device_no,device_name,serial_number,ip_address,installed_on,warranty_end_on,
  status,notes,source,updated_by,row_version,created_at,updated_at,device_type,network_cable_no,cabinet,device_brand,device_model,details,manual_url,
  credential_configured,created_by,deleted_at,http_port,supports_audio,resolution_width,resolution_height,fps,building_name,floor,installation_location,device_name_source
 from public.site_devices r where public.erp_private_json_visible_v1(to_jsonb(r.*));
-- 案場 Excel 匯入、監控設備新增：沒有編號時使用相同的縮寫與流水號。
do $do$
declare v_definition text:=pg_get_functiondef('public.import_site_spreadsheet_v1(uuid,uuid,text,uuid,text,text,text,uuid,jsonb,uuid)'::regprocedure); v_pair text[];
begin
  foreach v_pair slice 1 in array array[array[$from$(case when v_service.code='surveillance' then 'MON-' when v_service.equipment_import_template='access_control' then 'ACS-' else 'DEV-' end)||lpad(nextval('public.site_device_monitoring_no_seq')::text,6,'0')$from$,$to$public.next_site_device_no_v1(v_site_id,coalesce((select m.name from public.monitoring_device_types m where m.code=v_type),nullif(btrim(v_row->>'equipment_type'),'')),
      case when v_service.code='surveillance' then 'MON-' when v_service.equipment_import_template='access_control' then 'ACS-' else 'DEV-' end)$to$]] loop
    if char_length(v_definition)-char_length(replace(v_definition,v_pair[1],''))<>char_length(v_pair[1]) then raise exception 'import_site_spreadsheet_v1 baseline changed; review before replacing'; end if;
    v_definition:=replace(v_definition,v_pair[1],v_pair[2]);
  end loop;
  execute v_definition;
end $do$;
do $do$
declare v_definition text:=pg_get_functiondef('public.upsert_monitoring_device_v2(uuid,integer,uuid,text,text,text,text,text,text,text,text,integer,boolean,integer,integer,integer,text,text,jsonb,text)'::regprocedure); v_pair text[];
begin
  foreach v_pair slice 1 in array array[array[$from$v_device_no := concat('MON-', lpad(nextval('public.site_device_monitoring_no_seq')::text, 6, '0'));$from$,$to$v_device_no := public.next_site_device_no_v1(v_site_id, (select m.name from public.monitoring_device_types m where m.code = p_device_type), 'MON-');$to$]] loop
    if char_length(v_definition)-char_length(replace(v_definition,v_pair[1],''))<>char_length(v_pair[1]) then raise exception 'upsert_monitoring_device_v2 baseline changed; review before replacing'; end if;
    v_definition:=replace(v_definition,v_pair[1],v_pair[2]);
  end loop;
  execute v_definition;
end $do$;

/* ---------- 6. 清冊同步到案場承攬系統 ---------- */
CREATE OR REPLACE FUNCTION public.sync_construction_roster_site_v1(p_actor_user_id uuid, p_project_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_actor text; v_project public.projects; v_customer public.customers; v_scope jsonb;
  v_mapping jsonb:=coalesce(p_payload->'mapping','{}'::jsonb); v_dry boolean; v_services jsonb; v_service jsonb;
  v_sites jsonb:='{}'::jsonb; v_rows jsonb:='[]'::jsonb; v_types jsonb; v_key text; v_value jsonb;
  d record; v_service_id uuid; v_site_id uuid; v_existing public.site_devices; v_matches integer;
  v_action text; v_reason text; v_fields text[]; v_device_type text; v_name text; v_notes text; v_surveillance boolean;
  v_codes text[]; v_place text; v_conflict boolean; v_location jsonb; v_auto boolean; v_target text; v_updates text[]; v_insert integer:=0; v_fill integer:=0; v_unchanged integer:=0; v_skipped integer:=0;
begin
  if jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(v_mapping) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(v_mapping))>200
    or coalesce(jsonb_typeof(p_payload->'dry_run'),'boolean')<>'boolean'
    then raise exception '同步設定格式不正確。'; end if;
  v_dry:=coalesce((p_payload->>'dry_run')::boolean,true);
  -- codes：只同步使用者勾選的設備（不分大小寫）；未提供時處理全部設備。
  if p_payload ? 'codes' and jsonb_typeof(p_payload->'codes')<>'null' then
    if jsonb_typeof(p_payload->'codes')<>'array' or jsonb_array_length(p_payload->'codes')>5000
      or exists(select from jsonb_array_elements(p_payload->'codes') c where jsonb_typeof(c)<>'string' or char_length(c#>>'{}') not between 1 and 80)
      then raise exception '同步設定格式不正確。'; end if;
    v_codes:=array(select distinct lower(btrim(c#>>'{}')) from jsonb_array_elements(p_payload->'codes') c);
  end if;
  select username into v_actor from public.app_users where id=p_actor_user_id and is_active;
  if v_actor is null then raise exception '請先登入。'; end if;
  select * into v_project from public.projects where id=p_project_id and deleted_at is null;
  if not found then raise exception '找不到施工工作內容。'; end if;
  select * into v_customer from public.customers where id=v_project.customer_id and deleted_at is null;
  if not found then raise exception '此工作內容沒有有效的客戶，無法同步到案場承攬系統。'; end if;
  perform public.erp_private_prepare_v1(p_actor_user_id);
  perform public.erp_private_assert_v1(jsonb_build_object('customer_id',v_customer.id));
  -- 只讀取使用者看得到的施工規劃，且至少要能管理其中一筆清冊。
  v_scope:=coalesce(public.construction_scope_without_progress_v1(p_actor_user_id,p_project_id)->'construction_plans','[]'::jsonb);
  if not exists(select from jsonb_array_elements(v_scope) p where p->>'project_id'=p_project_id::text and (p->>'can_manage')::boolean)
    then raise exception '沒有管理此案設備清冊的權限。'; end if;
  if not v_dry then
    -- 與清冊儲存（projects for update）互斥，確保寫入時讀到的是同一份清冊。
    perform 1 from public.projects where id=p_project_id for share;
    perform pg_advisory_xact_lock(hashtextextended('construction-roster-site-sync:'||p_project_id,0));
  end if;

  -- 此客戶可同步的承攬項目與使用者在案場系統的權限（與 import_site_spreadsheet_v1 相同的判斷）。
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',t.id,'code',t.code,'name',t.name,'equipment_import_template',t.equipment_import_template,
      'site_id',(select s.id from public.sites s where s.customer_id=v_customer.id and s.contract_service_type_id=t.id limit 1),
      'site_closed',coalesce((select s.status='closed' from public.sites s where s.customer_id=v_customer.id and s.contract_service_type_id=t.id limit 1),false),
      'can_create',public.has_app_permission_v1(p_actor_user_id,'site','VIEW')
        and public.has_app_permission_v1(p_actor_user_id,case when t.code='surveillance' then 'monitoring' else 'equipment' end,'VIEW')
        and public.has_app_permission_v1(p_actor_user_id,case when t.code='surveillance' then 'monitoring_import' else 'equipment' end,'CREATE'),
      'can_update',public.has_app_permission_v1(p_actor_user_id,'site','VIEW')
        and public.has_app_permission_v1(p_actor_user_id,case when t.code='surveillance' then 'monitoring' else 'equipment' end,'UPDATE')
    ) order by t.sort_order,t.name),'[]'::jsonb) into v_services
  from public.customer_contract_services c join public.contract_service_types t on t.id=c.service_type_id
  where c.customer_id=v_customer.id and c.is_active and t.is_active and t.code<>'phone_system';

  for v_key,v_value in select * from jsonb_each(v_mapping) loop
    if char_length(v_key)>160 or jsonb_typeof(v_value) not in ('string','null')
      or (jsonb_typeof(v_value)='string' and not exists(select from jsonb_array_elements(v_services) s where s->>'id'=v_value#>>'{}'))
      then raise exception '「%」選擇的承攬項目不屬於此客戶或已停用。',left(v_key,40); end if;
  end loop;

  for d in
    with plans as (
      select c.id,c.construction_date,c.drawing_points from public.construction_plans c
      join jsonb_array_elements(v_scope) p on (p->>'id')::uuid=c.id
      where c.project_id=p_project_id and c.deleted_at is null
    ), all_points as (
      select lower(btrim(e->>'code')) k,btrim(e->>'code') code,
        nullif(btrim(e->>'name'),'') name,case when e->>'name_source'='auto' then 'auto' else 'custom' end name_source,nullif(btrim(e->>'type'),'') type,nullif(btrim(e->>'model'),'') model,
        nullif(btrim(e->>'building'),'') building,nullif(btrim(e->>'note'),'') note,
        nullif(btrim(e->>'floor'),'') floor,case when pg_input_is_valid(e->>'id','uuid') then (e->>'id')::uuid end eid,
        p.construction_date,p.id plan_id,x.ord
      from plans p cross join lateral jsonb_array_elements(p.drawing_points) with ordinality x(e,ord)
      where nullif(btrim(e->>'code'),'') is not null
    ), points as (
      select * from all_points where v_codes is null or k=any(v_codes)
    ), devices as (
      -- 同編號在各主項目的值，取第一個非空白值（依施工日期與清冊順序）；名稱來源與名稱取自同一筆。
      select k,
        (array_agg(code order by construction_date,plan_id,ord))[1] code,
        (array_agg(name order by construction_date,plan_id,ord) filter (where name is not null))[1] name,
        (array_agg(name_source order by construction_date,plan_id,ord) filter (where name is not null))[1] name_source,
        (array_agg(type order by construction_date,plan_id,ord) filter (where type is not null))[1] type,
        (array_agg(model order by construction_date,plan_id,ord) filter (where model is not null))[1] model,
        (array_agg(building order by construction_date,plan_id,ord) filter (where building is not null))[1] building,
        (array_agg(note order by construction_date,plan_id,ord) filter (where note is not null))[1] note,
        (array_agg(floor order by construction_date,plan_id,ord) filter (where floor is not null))[1] floor,
        (array_agg(eid order by construction_date,plan_id,ord) filter (where eid is not null))[1] eid,
        min(construction_date) first_date,min(ord) first_ord
      from points group by k
    ), equipment as (
      -- 設備識別碼 → 編號、類型（機櫃與上游設備的編號；只用使用者看得到的施工規劃）。
      select distinct on (eid) eid,code,type from all_points where eid is not null order by eid,construction_date,plan_id,ord
    ), specs as (
      select s.equipment_id,s.rack_equipment_id,s.rack_units from public.construction_equipment_specs s where s.project_id=p_project_id
    ), links as (
      select l.id,l.cable_no,l.from_equipment_id,l.to_equipment_id,l.created_at from public.construction_cable_links l
      where l.project_id=p_project_id and l.deleted_at is null
    ), code_keys as (
      -- 設備目前與過去的編號（與昇位圖相同：線路編號等於這些編號時依清冊編號）。
      select h.equipment_id eid,lower(btrim(x.code)) code from public.construction_equipment_code_changes h
        cross join lateral (values (h.old_code),(h.new_code)) x(code) where h.project_id=p_project_id
    )
    select g.*,
      left(cable.no,120) cable_no,left(cabinet.no,160) cabinet
    from devices g
    left join lateral (
      select string_agg(n.no,'、' order by n.grp,n.seq) no from (
        select r.grp,r.seq,case when r.grp=0 and r.total>1 then g.code||'-'||r.seq when r.grp=0 then g.code else r.cable_no end no
        from (
          select l.cable_no,case when roster.yes then 0 else 1 end grp,
            row_number() over (partition by roster.yes order by case when roster.yes then null else lower(l.cable_no) end,l.created_at,l.id) seq,
            count(*) over (partition by roster.yes) total
          from links l
          cross join lateral (select nullif(btrim(coalesce(l.cable_no,'')),'') is null or exists(
              select from (select lower(g.code) code union select c.code from code_keys c where c.eid=g.eid) ck
              where ck.code<>'' and (lower(l.cable_no)=ck.code or (left(lower(l.cable_no),char_length(ck.code)+1)=ck.code||'-'
                and substr(lower(l.cable_no),char_length(ck.code)+2) ~ '^[0-9]+$'))) yes) roster
          where g.eid is not null and l.from_equipment_id=g.eid
        ) r
      ) n
    ) cable on true
    left join lateral (
      select coalesce(
        (select r.code from specs s join equipment r on r.eid=s.rack_equipment_id where s.equipment_id=g.eid),
        (select string_agg(distinct x.code,'、' order by x.code) from (
          select case when coalesce(ts.rack_units,0)>0 or coalesce(t.type,'') ~* '(機櫃|rack)' then t.code
            -- 終端設備（不是配線節點）才沿用所接設備的安裝機櫃；配線節點的判斷與昇位圖相同：類型屬於機房／機櫃／交換器等，或有其他設備接到它。
            when not (coalesce(g.type,'') ~* '(機房|電信室|配線架|機櫃|rack|\ymdf\y|\yidf\y|弱電箱|接線箱|收容箱|交換器|switch|集線器|控制器|控制主機|錄影主機|\ynvr\y|主機|擴大機)'
              or exists(select from links i where i.to_equipment_id=g.eid)) then tr.code end code
          from links l join equipment t on t.eid=l.to_equipment_id
          left join specs ts on ts.equipment_id=l.to_equipment_id
          left join equipment tr on tr.eid=ts.rack_equipment_id
          where g.eid is not null and l.from_equipment_id=g.eid
        ) x where x.code is not null)
      ) no
    ) cabinet on true
    order by g.first_date,g.first_ord,g.k
  loop
    v_action:=null;v_reason:=null;v_fields:='{}';v_updates:='{}';v_existing:=null;v_service:=null;v_site_id:=null;v_matches:=0;v_conflict:=false;
    v_service_id:=nullif(v_mapping->>coalesce(d.type,''),'')::uuid;
    select e into v_service from jsonb_array_elements(v_services) as t(e) where e->>'id'=v_service_id::text;
    v_surveillance:=v_service->>'code'='surveillance';
    -- 案場系統的監控設備分主機、攝影機、集線器；其他承攬項目不分種類。
    v_device_type:=case when not coalesce(v_surveillance,false) then null
      when coalesce(d.type,'')||' '||coalesce(d.name,'') ~* '(主機|NVR|DVR|錄影)' then 'monitoring_host'
      when coalesce(d.type,'')||' '||coalesce(d.name,'') ~* '(集線器|交換器|hub|switch|poe)' then 'hub'
      else 'camera' end;
    -- 名稱來源：清冊沒有名稱或標記為暫時名稱時，使用「建築物＋樓層-編號」；其餘為使用者自訂。
    v_auto:=d.name is null or d.name_source='auto';
    v_name:=case when v_auto then public.construction_temp_name_v1(d.building,d.floor,d.code) else left(d.name,160) end;
    v_target:=v_name;
    v_place:=nullif(concat_ws(' ',d.building,d.floor),'');
    v_location:=public.site_device_location_v1(jsonb_build_object('building_name',left(d.building,160),'floor',left(d.floor,40)));
    v_notes:=left(d.note,1000);
    if v_service_id is null then
      v_action:='skipped';v_reason:='未選擇承攬項目';
    elsif not (v_service->>'can_create')::boolean and not (v_service->>'can_update')::boolean then
      v_action:='skipped';v_reason:='沒有此承攬項目的案場設備權限';
    elsif (v_service->>'site_closed')::boolean then
      v_action:='skipped';v_reason:='此承攬案場已結案';
    else
      v_site_id:=coalesce((v_sites->>v_service_id::text)::uuid,(v_service->>'site_id')::uuid);
      if v_site_id is not null then
        -- 先以設備識別碼找已同步的同一台設備（修改編號後仍能對應），找不到才以編號比對既有資料並建立關聯。
        select * into v_existing from public.site_devices x where x.site_id=v_site_id and x.construction_equipment_id=d.eid
          order by x.deleted_at is not null,x.created_at limit 1;
        if v_existing.id is not null then v_matches:=1;
        else
          -- 已刪除的設備不算重複：案場重新建立相同編號的設備時，對應到現有的那一台。
          select count(*) into v_matches from public.site_devices x where x.site_id=v_site_id and lower(btrim(x.device_no))=d.k and x.deleted_at is null;
          select * into v_existing from public.site_devices x where x.site_id=v_site_id and lower(btrim(x.device_no))=d.k
            order by x.deleted_at is not null,x.created_at limit 1;
        end if;
      end if;
      if v_matches>1 then
        v_action:='skipped';v_reason:='案場系統有多筆相同編號的設備，請先在案場系統整理';
      elsif v_existing.id is not null and v_existing.deleted_at is not null then
        v_action:='skipped';v_reason:='案場系統已刪除此編號的設備，不會重新建立';
      elsif v_existing.id is not null and v_existing.construction_equipment_id is not null and v_existing.construction_equipment_id is distinct from d.eid then
        v_action:='skipped';v_reason:='案場系統已有相同編號的其他設備（來自其他工作內容），請修改設備編號後再同步';
      elsif v_existing.id is not null then
        -- 設備基本資料由清冊管理：建立關聯、設備編號與設備類型；型號、備註、網路線號、機櫃只補空白；其餘詳細欄位由案場承攬系統管理，同步不碰。
        -- 建築物、樓層：補空白；案場的值仍是上次由清冊帶入（沒有在案場改過）時，跟著清冊更新。名稱：補空白，並只更新系統暫時名稱，案場自訂的名稱不變。
        if v_existing.construction_equipment_id is null and d.eid is not null then v_fields:=array_append(v_fields,'link'); end if;
        if v_existing.device_no is distinct from d.code then
          if exists(select from public.site_devices x where x.site_id=v_site_id and x.id<>v_existing.id and x.deleted_at is null and lower(btrim(x.device_no))=d.k) then v_conflict:=true;
          else v_fields:=array_append(v_fields,'device_no'); end if;
        end if;
        if btrim(coalesce(v_existing.equipment_type,''))='' and d.type is not null then v_fields:=array_append(v_fields,'equipment_type'); end if;
        if btrim(coalesce(v_existing.device_model,''))='' and d.model is not null then v_fields:=array_append(v_fields,'device_model'); end if;
        if btrim(coalesce(v_existing.notes,''))='' and v_notes is not null then v_fields:=array_append(v_fields,'notes'); end if;
        if v_existing.device_type is null and v_device_type is not null then v_fields:=array_append(v_fields,'device_type'); end if;
        if btrim(coalesce(v_existing.network_cable_no,''))='' and d.cable_no is not null then v_fields:=array_append(v_fields,'network_cable_no'); end if;
        if btrim(coalesce(v_existing.cabinet,''))='' and d.cabinet is not null then v_fields:=array_append(v_fields,'cabinet'); end if;
        if v_location->>'building_name' is not null then
          if btrim(coalesce(v_existing.building_name,''))='' then v_fields:=array_append(v_fields,'building_name');
          elsif v_existing.building_name<>v_location->>'building_name' and v_existing.building_name=v_existing.roster_synced_values->>'building_name'
            then v_fields:=array_append(v_fields,'building_name');v_updates:=array_append(v_updates,'building_name'); end if;
        end if;
        if v_location->>'floor' is not null then
          if btrim(coalesce(v_existing.floor,''))='' then v_fields:=array_append(v_fields,'floor');
          elsif v_existing.floor<>v_location->>'floor' and v_existing.floor=v_existing.roster_synced_values->>'floor'
            then v_fields:=array_append(v_fields,'floor');v_updates:=array_append(v_updates,'floor'); end if;
        end if;
        -- 暫時名稱依案場同步後的建築物、樓層與編號產生；早期同步以編號當名稱的設備，清冊已改用暫時名稱時也一併更新。
        if v_auto then v_target:=public.construction_temp_name_v1(
          case when 'building_name'=any(v_fields) then v_location->>'building_name' else v_existing.building_name end,
          case when 'floor'=any(v_fields) then v_location->>'floor' else v_existing.floor end,
          case when 'device_no'=any(v_fields) then d.code else v_existing.device_no end); end if;
        if btrim(coalesce(v_existing.device_name,''))='' then v_fields:=array_append(v_fields,'device_name');
        elsif v_existing.device_name<>v_target and (v_existing.device_name_source='auto'
          or (v_auto and v_existing.device_name_source is null and v_existing.source='construction_roster' and v_existing.device_name=v_existing.device_no))
          then v_fields:=array_append(v_fields,'device_name');v_updates:=array_append(v_updates,'device_name'); end if;
        if v_conflict then v_action:='skipped';v_reason:='案場系統已有設備編號 '||d.code||'，請先在案場系統處理';
        elsif cardinality(v_fields)=0 then v_action:='unchanged';
        elsif not (v_service->>'can_update')::boolean then v_action:='skipped';v_reason:='沒有修改此承攬項目案場設備的權限';
        else v_action:='fill';
        end if;
      elsif not (v_service->>'can_create')::boolean then
        v_action:='skipped';v_reason:='沒有新增此承攬項目案場設備的權限';
      else v_action:='insert';
      end if;
    end if;

    if not v_dry and v_action='insert' then
      if v_site_id is null then
        perform public.ensure_customer_contract_site_v1(v_customer.id,v_service_id,v_actor);
        select s.id into strict v_site_id from public.sites s where s.customer_id=v_customer.id and s.contract_service_type_id=v_service_id;
        v_sites:=v_sites||jsonb_build_object(v_service_id::text,v_site_id);
      end if;
      insert into public.site_devices(site_id,project_id,construction_equipment_id,equipment_type,device_no,device_name,device_type,device_model,notes,network_cable_no,cabinet,building_name,floor,device_name_source,roster_synced_values,status,source,created_by,updated_by)
      values(v_site_id,p_project_id,d.eid,d.type,d.code,v_name,v_device_type,d.model,v_notes,d.cable_no,d.cabinet,
        v_location->>'building_name',v_location->>'floor',case when v_auto then 'auto' else 'custom' end,jsonb_strip_nulls(v_location),'planned','construction_roster',v_actor,v_actor);
    elsif not v_dry and v_action='fill' then
      update public.site_devices x set
        device_name=case when 'device_name'=any(v_fields) then v_target else x.device_name end,
        device_name_source=case when 'device_name'=any(v_fields) then case when v_auto then 'auto' else 'custom' end else x.device_name_source end,
        device_model=case when 'device_model'=any(v_fields) then d.model else x.device_model end,
        notes=case when 'notes'=any(v_fields) then v_notes else x.notes end,
        device_type=case when 'device_type'=any(v_fields) then v_device_type else x.device_type end,
        device_no=case when 'device_no'=any(v_fields) then d.code else x.device_no end,
        construction_equipment_id=case when 'link'=any(v_fields) then d.eid else x.construction_equipment_id end,
        equipment_type=case when 'equipment_type'=any(v_fields) then d.type else x.equipment_type end,
        network_cable_no=case when 'network_cable_no'=any(v_fields) then d.cable_no else x.network_cable_no end,
        cabinet=case when 'cabinet'=any(v_fields) then d.cabinet else x.cabinet end,
        building_name=case when 'building_name'=any(v_fields) then v_location->>'building_name' else x.building_name end,
        floor=case when 'floor'=any(v_fields) then v_location->>'floor' else x.floor end,
        roster_synced_values=x.roster_synced_values||case when 'building_name'=any(v_fields) then jsonb_build_object('building_name',v_location->>'building_name') else '{}'::jsonb end
          ||case when 'floor'=any(v_fields) then jsonb_build_object('floor',v_location->>'floor') else '{}'::jsonb end,
        project_id=coalesce(x.project_id,p_project_id),updated_by=v_actor
      where x.id=v_existing.id;
    end if;
    case v_action when 'insert' then v_insert:=v_insert+1; when 'fill' then v_fill:=v_fill+1; when 'unchanged' then v_unchanged:=v_unchanged+1; else v_skipped:=v_skipped+1; end case;
    v_rows:=v_rows||jsonb_build_object('code',d.code,'name',case when 'device_name'=any(v_fields) then v_target else v_name end,'name_source',case when v_auto then 'auto' else 'custom' end,'type',d.type,'model',d.model,'location',v_place,'equipment_id',d.eid,
      'network_cable_no',d.cable_no,'cabinet',d.cabinet,
      'building_name',v_location->>'building_name','floor',v_location->>'floor',
      'service_id',v_service_id,'device_type',v_device_type,'action',v_action,'reason',v_reason,'fields',to_jsonb(v_fields),'updates',to_jsonb(v_updates));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('type',t.type,'count',t.n,'service_id',v_mapping->>t.type) order by t.n desc,t.type),'[]'::jsonb) into v_types
  from (select coalesce(r->>'type','') type,count(*) n from jsonb_array_elements(v_rows) r group by 1) t;
  return jsonb_build_object('committed',not v_dry,'project_id',p_project_id,'customer',jsonb_build_object('id',v_customer.id,'name',v_customer.name),
    'services',v_services,'types',v_types,'rows',v_rows,
    'summary',jsonb_build_object('insert',v_insert,'fill',v_fill,'unchanged',v_unchanged,'skipped',v_skipped,'total',jsonb_array_length(v_rows)));
end $function$
;;

/* ---------- 7. 執行權限：只供 Gateway（service_role）使用 ---------- */
revoke all on function public.construction_equipment_type_key_v1(text) from public,anon,authenticated;
grant execute on function public.construction_equipment_type_key_v1(text) to service_role;
revoke all on function public.construction_temp_name_v1(text,text,text) from public,anon,authenticated;
grant execute on function public.construction_temp_name_v1(text,text,text) to service_role;
revoke all on function public.construction_equipment_code_v1(text,integer,integer) from public,anon,authenticated;
grant execute on function public.construction_equipment_code_v1(text,integer,integer) to service_role;
revoke all on function public.construction_code_sequences_v1(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.construction_code_sequences_v1(uuid,uuid,text) to service_role;
revoke all on function public.next_site_device_no_v1(uuid,text,text) from public,anon,authenticated;
grant execute on function public.next_site_device_no_v1(uuid,text,text) to service_role;
revoke all on function public.construction_equipment_types_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.construction_equipment_types_v1(uuid,uuid) to service_role;
revoke all on function public.construction_equipment_types_manage_v1(uuid) from public,anon,authenticated;
grant execute on function public.construction_equipment_types_manage_v1(uuid) to service_role;
revoke all on function public.save_construction_equipment_type_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.save_construction_equipment_type_v1(uuid,jsonb) to service_role;
revoke all on function public.construction_roster_points_v1(uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.construction_roster_points_v1(uuid,uuid,jsonb,jsonb) to service_role;
revoke all on function public.construction_roster_assert_new_codes_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.construction_roster_assert_new_codes_v1(uuid,jsonb) to service_role;
revoke all on function public.construction_roster_renamed_point_v1(jsonb,text) from public,anon,authenticated;
grant execute on function public.construction_roster_renamed_point_v1(jsonb,text) to service_role;
revoke all on function public.site_device_auto_name_v1() from public,anon,authenticated;
grant execute on function public.site_device_auto_name_v1() to service_role;
commit;
