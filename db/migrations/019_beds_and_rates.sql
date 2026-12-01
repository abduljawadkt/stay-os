-- Any number of beds in a room, and rent per bed from the hostel's rate card.
--
-- A room has 1 to 20 beds. Rent is per bed: everyone in a room pays their bed's rent. The rate card is orgs.rates:
--   {"beds":    {"1": 9000, "2": 7000, "3": 6000, "4": 5500, "6": 4500},      rent per bed, by how many share the room
--    "options": [{"tag": "AC", "beds": {"1": 12000, "2": 8500, "3": 7000}}]}  rent per bed in a room with that tag
-- A room tagged AC pays the AC rate for its size; a size the option leaves out pays the plain rate. A room with two
-- priced tags pays the plain rate plus both differences. A size the card doesn't have yet takes the nearest size's
-- rate, written into the card so the owner sees it and can change it.
-- rooms.rent stays each bed's monthly rent, so bills work as before. It is worked out again whenever the card, a
-- room's beds or its tags change; bills already raised don't change. rooms.type follows the bed count (single,
-- double, triple, six, or shared for any other count) for older screens; rent_by_type mirrors 1, 2, 3 and 6 beds.
begin;

alter table public.rooms drop constraint if exists rooms_type_check;
alter table public.rooms add constraint rooms_type_check check (type in ('single', 'double', 'triple', 'six', 'shared'));
alter table public.rooms drop constraint if exists rooms_capacity_check;
alter table public.rooms add constraint rooms_capacity_check check (capacity between 1 and 20);

alter table public.orgs add column if not exists rates jsonb;
update public.orgs set rates = jsonb_build_object(
    'beds', jsonb_build_object('1', coalesce((rent_by_type ->> 'single')::integer, 9000), '2', coalesce((rent_by_type ->> 'double')::integer, 7000),
                               '3', coalesce((rent_by_type ->> 'triple')::integer, 6000), '6', coalesce((rent_by_type ->> 'six')::integer, 4500)),
    'options', '[]'::jsonb)
  where rates is null;
alter table public.orgs alter column rates set default '{"beds": {"1": 9000, "2": 7000, "3": 6000, "6": 4500}, "options": []}';
alter table public.orgs alter column rates set not null;

-- How many beds: a number from 1 to 20, or the old names (single, double, triple, six)
create or replace function app.capacity_of(typ text) returns integer language plpgsql immutable set search_path = '' as $$
begin
  typ := lower(btrim(coalesce(typ, '')));
  if typ ~ '^\d{1,2}$' then
    return case when typ::integer between 1 and 20 then typ::integer end;
  end if;
  return case typ when 'single' then 1 when 'double' then 2 when 'triple' then 3 when 'six' then 6 end;
end $$;
grant execute on function app.capacity_of(text) to authenticated;

create or replace function app.type_of(cap integer) returns text language sql immutable set search_path = '' as $$
  select case cap when 1 then 'single' when 2 then 'double' when 3 then 'triple' when 6 then 'six' else 'shared' end
$$;
grant execute on function app.type_of(integer) to authenticated;

-- The card's rent per bed for a room size, or the nearest size's (the smaller one on a tie)
create or replace function app.rate_for(p_beds jsonb, p_n integer) returns integer language plpgsql immutable set search_path = '' as $$
declare v integer;
begin
  if jsonb_typeof(p_beds) <> 'object' then return 0; end if;
  if (p_beds ->> p_n::text) ~ '^\d{1,7}$' then return (p_beds ->> p_n::text)::integer; end if;
  select x.value::integer into v
    from jsonb_each_text(p_beds) x
    where x.key ~ '^\d{1,2}$' and x.value ~ '^\d{1,7}$'
    order by abs(x.key::integer - p_n), x.key::integer
    limit 1;
  return coalesce(v, 0);
end $$;
revoke all on function app.rate_for(jsonb, integer) from public, anonymous;

-- Rent for one bed in a room of this size with these tags
create or replace function app.bed_rent(p_rates jsonb, p_beds integer, p_tags text[]) returns integer
language plpgsql immutable set search_path = '' as $$
declare base integer; extra integer := 0; o jsonb; v text;
begin
  base := app.rate_for(p_rates -> 'beds', p_beds);
  for o in select value from jsonb_array_elements(coalesce(p_rates -> 'options', '[]'::jsonb)) loop
    if exists (select 1 from unnest(coalesce(p_tags, '{}')) t where lower(t) = lower(o ->> 'tag')) then
      v := o -> 'beds' ->> p_beds::text;
      if v ~ '^\d{1,7}$' then extra := extra + (v::integer - base); end if;
    end if;
  end loop;
  return greatest(base + extra, 0);
end $$;
revoke all on function app.bed_rent(jsonb, integer, text[]) from public, anonymous;

-- Every room size the hostel has gets a line on the card, and every room the rent the card gives it
create or replace function app.reprice(p_org uuid) returns integer language plpgsql security definer set search_path = '' as $$
declare n integer; c integer;
begin
  for c in select distinct capacity from public.rooms where org_id = p_org loop
    update public.orgs set rates = jsonb_set(rates, array['beds', c::text], to_jsonb(app.rate_for(rates -> 'beds', c)))
      where id = p_org and not (coalesce(rates -> 'beds', '{}'::jsonb) ? c::text);
  end loop;
  update public.orgs set rent_by_type = jsonb_build_object(
      'single', app.rate_for(rates -> 'beds', 1), 'double', app.rate_for(rates -> 'beds', 2),
      'triple', app.rate_for(rates -> 'beds', 3), 'six', app.rate_for(rates -> 'beds', 6))
    where id = p_org;
  update public.rooms r set rent = app.bed_rent(o.rates, r.capacity, r.tags), updated_at = now()
    from public.orgs o
    where o.id = p_org and r.org_id = p_org and r.rent is distinct from app.bed_rent(o.rates, r.capacity, r.tags);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function app.reprice(uuid) from public, anonymous, authenticated;

-- A whole number of rupees from 0 to 10,00,000, or null
create or replace function app.rupees(v jsonb) returns integer language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(v) <> 'number' or (v #>> '{}') !~ '^\d{1,7}$' then return null; end if;
  if (v #>> '{}')::integer > 1000000 then return null; end if;
  return (v #>> '{}')::integer;
end $$;
revoke all on function app.rupees(jsonb) from public, anonymous;

-- ---------------------------------------------------------------------------
-- The owner's rate card
create or replace function public.set_rates(p_org uuid, p_rates jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; n integer; beds jsonb := '{}'; opts jsonb := '[]'; o jsonb; ob jsonb; c record; seen text[] := '{}';
begin
  perform app.setup_guard(p_org);
  if jsonb_typeof(p_rates) <> 'object' or jsonb_typeof(p_rates -> 'beds') <> 'object' then
    raise exception 'the rate card needs a rent per bed for each room size';
  end if;
  for k, v in select key, value from jsonb_each(p_rates -> 'beds') loop
    n := app.capacity_of(k);
    if n is null or k !~ '^\d{1,2}$' then raise exception 'a room has 1 to 20 beds, not %', k; end if;
    if app.rupees(v) is null then raise exception 'rent per bed for % beds must be a whole number of rupees, up to 10,00,000', n; end if;
    beds := beds || jsonb_build_object(n::text, app.rupees(v));
  end loop;
  if beds = '{}'::jsonb then raise exception 'the rate card needs a rent per bed for each room size'; end if;

  if p_rates ? 'options' and jsonb_typeof(p_rates -> 'options') <> 'array' then raise exception 'options must be a list'; end if;
  for o in select value from jsonb_array_elements(coalesce(p_rates -> 'options', '[]'::jsonb)) loop
    select * into c from app.clean_tags(jsonb_build_array(coalesce(o -> 'tag', 'null'::jsonb)));
    if c.problem is not null or cardinality(c.tags) <> 1 then raise exception 'each option is a room tag of up to 24 characters, like AC'; end if;
    if lower(c.tags[1]) = any (select lower(x) from unnest(seen) x) then raise exception 'the option % is on the card twice', c.tags[1]; end if;
    seen := seen || c.tags[1];
    ob := '{}';
    for k, v in select key, value from jsonb_each(coalesce(o -> 'beds', '{}'::jsonb)) loop
      if jsonb_typeof(v) = 'null' then continue; end if;
      n := app.capacity_of(k);
      if n is null or k !~ '^\d{1,2}$' then raise exception 'a room has 1 to 20 beds, not %', k; end if;
      if app.rupees(v) is null then raise exception '% rent per bed for % beds must be a whole number of rupees, up to 10,00,000', c.tags[1], n; end if;
      ob := ob || jsonb_build_object(n::text, app.rupees(v));
    end loop;
    opts := opts || jsonb_build_array(jsonb_build_object('tag', c.tags[1], 'beds', ob));
  end loop;
  if jsonb_array_length(opts) > 6 then raise exception 'the rate card can have up to 6 options'; end if;

  update public.orgs set rates = jsonb_build_object('beds', beds, 'options', opts) where id = p_org;
  perform app.reprice(p_org);
  perform app.touch_layout(p_org);
  return (select rates from public.orgs where id = p_org);
end $$;
revoke all on function public.set_rates(uuid, jsonb) from public, anonymous;
grant execute on function public.set_rates(uuid, jsonb) to authenticated;

-- The older screen's four rents (single, double, triple, six) go onto the card; everything else on it stays
create or replace function public.set_rents(p_org uuid, p_rents jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; out jsonb := '{}'::jsonb;
begin
  perform app.setup_guard(p_org);
  foreach k in array array['single', 'double', 'triple', 'six'] loop
    v := p_rents -> k;
    if app.rupees(v) is null then raise exception 'rent for % rooms must be a whole number of rupees, up to 10,00,000', k; end if;
    out := out || jsonb_build_object(k, app.rupees(v));
  end loop;
  update public.orgs set rates = jsonb_set(rates, '{beds}', coalesce(rates -> 'beds', '{}'::jsonb)
      || jsonb_build_object('1', out -> 'single', '2', out -> 'double', '3', out -> 'triple', '6', out -> 'six'))
    where id = p_org;
  perform app.reprice(p_org);
  perform app.touch_layout(p_org);
  return out;
end $$;

-- ---------------------------------------------------------------------------
-- Rooms with any number of beds. p_type is the number of beds ("4") or an old name ("double").
create or replace function public.add_room(p_org uuid, p_block text, p_floor integer, p_number text, p_type text, p_bath text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare rid text; cap integer; v_bath text;
begin
  perform app.setup_guard(p_org);
  if not exists (select 1 from public.orgs o, jsonb_array_elements(coalesce(o.settings -> 'blocks', '[]'::jsonb)) b
                 where o.id = p_org and b ->> 'id' = p_block)
     and not exists (select 1 from public.rooms where org_id = p_org and block = p_block) then
    raise exception 'add block % first', coalesce(p_block, '');
  end if;
  if p_floor is null or p_floor not between 1 and 20 then raise exception 'floor must be between 1 and 20'; end if;
  p_number := upper(trim(coalesce(p_number, '')));
  if p_number !~ '^[A-Z0-9]{1,6}$' then raise exception 'room numbers are up to 6 letters or digits, like 105'; end if;
  cap := app.capacity_of(p_type);
  if cap is null then raise exception 'a room has 1 to 20 beds'; end if;
  v_bath := coalesce(p_bath, case when cap >= 6 then 'common' else 'attached' end);
  if v_bath not in ('attached', 'common') then raise exception 'bathroom is attached or common'; end if;
  rid := p_block || '-' || p_number;
  if exists (select 1 from public.rooms where org_id = p_org and id = rid) then raise exception 'room % is already there', rid; end if;
  insert into public.rooms (org_id, id, block, floor, number, type, rent, capacity, bath)
    values (p_org, rid, p_block, p_floor, p_number, app.type_of(cap), 0, cap, v_bath);
  insert into public.beds (org_id, id, room_id, block, floor, label, status)
    select p_org, rid || '-' || g, rid, p_block, p_floor, g::text, 'vacant' from generate_series(1, cap) g;
  -- the block's floor count grows with its highest room
  update public.orgs o set settings = jsonb_set(o.settings, '{blocks}', (
    select jsonb_agg(case when b ->> 'id' = p_block then b || jsonb_build_object('floors', greatest(coalesce((b ->> 'floors')::integer, 1), p_floor)) else b end)
    from jsonb_array_elements(o.settings -> 'blocks') b))
  where o.id = p_org and jsonb_typeof(o.settings -> 'blocks') = 'array' and jsonb_array_length(o.settings -> 'blocks') > 0;
  perform app.reprice(p_org);
  perform app.touch_layout(p_org);
  return rid;
end $$;

-- Change how many beds a room has (and its bathroom). Beds that go away must be free.
create or replace function public.set_room(p_org uuid, p_room text, p_type text, p_bath text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rooms; cap integer; taken text; v_bath text;
begin
  perform app.setup_guard(p_org);
  select * into r from public.rooms where org_id = p_org and id = p_room;
  if r.id is null then raise exception 'room % isn''t there', coalesce(p_room, ''); end if;
  cap := app.capacity_of(p_type);
  if cap is null then raise exception 'a room has 1 to 20 beds'; end if;
  v_bath := coalesce(p_bath, r.bath);
  if v_bath not in ('attached', 'common') then raise exception 'bathroom is attached or common'; end if;
  select string_agg(b.id, ', ' order by b.id) into taken from public.beds b
    where b.org_id = p_org and b.room_id = p_room and case when b.label ~ '^[0-9]+$' then b.label::integer end > cap and app.bed_taken(p_org, b);
  if taken is not null then raise exception 'bed % is taken. Move its resident first.', taken; end if;
  delete from public.beds b where b.org_id = p_org and b.room_id = p_room and case when b.label ~ '^[0-9]+$' then b.label::integer end > cap;
  insert into public.beds (org_id, id, room_id, block, floor, label, status)
    select p_org, p_room || '-' || g, p_room, r.block, r.floor, g::text, 'vacant' from generate_series(1, cap) g
    where not exists (select 1 from public.beds x where x.org_id = p_org and x.id = p_room || '-' || g);
  update public.rooms set type = app.type_of(cap), capacity = cap, bath = v_bath, updated_at = now() where org_id = p_org and id = p_room;
  perform app.reprice(p_org);
  perform app.touch_layout(p_org);
end $$;

-- Tags can carry a price (AC on the rate card), so a tag change works the rent out again
create or replace function public.set_room_tags(p_org uuid, p_room text, p_tags jsonb) returns text[]
language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  perform app.require_user();
  if not app.is_staff(p_org) then raise exception 'only the owner or a warden can tag rooms'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where org_id = p_org and id = p_room) then raise exception 'room % not found', p_room; end if;
  select * into c from app.clean_tags(p_tags);
  case c.problem
    when 'list' then raise exception 'tags must be a list';
    when 'text' then raise exception 'each tag must be text';
    when 'hidden' then raise exception 'a tag can''t contain hidden characters';
    when 'long' then raise exception 'a tag can be up to 24 characters: %', c.detail;
    when 'many' then raise exception 'a room can have up to 8 tags';
    else null;
  end case;
  update public.rooms set tags = c.tags where org_id = p_org and id = p_room and tags is distinct from c.tags;
  if found then
    perform app.reprice(p_org);
    perform app.touch_layout(p_org);
  end if;
  return c.tags;
end $$;

-- ---------------------------------------------------------------------------
-- Rooms from a spreadsheet (018), now with any number of beds: the lines carry "beds" as a count
drop function if exists app.import_rows(jsonb);
create function app.import_rows(p jsonb)
returns table (id text, row_no integer, block text, floor integer, number text, beds integer, bath text, tags text[])
language sql immutable set search_path = '' as $$
  select x ->> 'id', (x ->> 'row')::integer, x ->> 'block', (x ->> 'floor')::integer, x ->> 'number', (x ->> 'beds')::integer, x ->> 'bath',
         case when jsonb_typeof(x -> 'tags') = 'array' then array(select jsonb_array_elements_text(x -> 'tags')) end
  from jsonb_array_elements(p) x
$$;
revoke all on function app.import_rows(jsonb) from public, anonymous;

create or replace function public.import_rooms(p_org uuid, p_rows jsonb, p_remove boolean default false, p_apply boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_blocks jsonb; e jsonb; i integer := 0; v_row integer; raw text; c record;
  v_block text; v_floor integer; v_number text; v_beds integer; v_bath text; v_tags text[];
  good jsonb[] := '{}'; probs jsonb[] := '{}'; want jsonb;
  v_add jsonb; v_change jsonb; v_missing jsonb; v_unchanged integer; v_problems jsonb; v_plan jsonb;
  n_add integer := 0; n_change integer := 0; n_remove integer := 0;
begin
  perform app.setup_guard(p_org);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'rooms must be a list'; end if;
  if jsonb_array_length(p_rows) = 0 then raise exception 'the file has no rooms'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'a file can have up to 2000 rooms'; end if;
  select coalesce(settings -> 'blocks', '[]'::jsonb) into v_blocks from public.orgs where id = p_org;

  -- 1. each line on its own: the first thing wrong with it, or the room it describes
  for e in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_row := case when jsonb_typeof(e) = 'object' and (e ->> 'row') ~ '^\d{1,6}$' then (e ->> 'row')::integer else i end;
    if jsonb_typeof(e) <> 'object' then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'line')); continue; end if;

    raw := btrim(coalesce(e ->> 'block', ''));
    v_block := null;
    select b ->> 'id' into v_block from jsonb_array_elements(v_blocks) b
      where b ->> 'id' = upper(raw) or lower(btrim(b ->> 'name')) = lower(raw)
      order by (b ->> 'id' = upper(raw)) desc limit 1;
    if v_block is null and upper(raw) ~ '^[A-Z]$' and exists (select 1 from public.rooms r where r.org_id = p_org and r.block = upper(raw)) then
      v_block := upper(raw);
    end if;
    if v_block is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'block', 'detail', raw)); continue; end if;

    raw := btrim(coalesce(e ->> 'floor', ''));
    if raw !~ '^\d{1,2}$' then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'floor', 'detail', raw)); continue; end if;
    v_floor := raw::integer;
    if v_floor not between 1 and 20 then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'floor', 'detail', raw)); continue; end if;

    raw := upper(regexp_replace(coalesce(e ->> 'number', ''), '\s', '', 'g'));
    if left(raw, length(v_block) + 1) = v_block || '-' then raw := substr(raw, length(v_block) + 2); end if;
    if raw !~ '^[A-Z0-9]{1,6}$' then
      probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'number', 'detail', btrim(coalesce(e ->> 'number', '')))); continue;
    end if;
    v_number := raw;

    v_beds := app.capacity_of(e ->> 'beds');
    if v_beds is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'beds', 'detail', btrim(coalesce(e ->> 'beds', '')))); continue; end if;

    v_bath := lower(nullif(btrim(coalesce(e ->> 'bath', '')), ''));
    if v_bath is not null and v_bath not in ('attached', 'common') then
      probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'bath', 'detail', v_bath)); continue;
    end if;

    v_tags := null;
    if coalesce(jsonb_typeof(e -> 'tags'), 'null') <> 'null' then
      select * into c from app.clean_tags(e -> 'tags');
      if c.problem is not null then
        probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'tags_' || c.problem, 'detail', c.detail)); continue;
      end if;
      v_tags := c.tags;
    end if;

    good := array_append(good, jsonb_build_object('row', v_row, 'id', v_block || '-' || v_number, 'block', v_block, 'floor', v_floor,
      'number', v_number, 'beds', v_beds, 'bath', v_bath, 'tags', to_jsonb(v_tags)));
  end loop;

  -- 2. a room listed twice: the first line counts, the others are problems
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', (g ->> 'row')::integer, 'code', 'twice', 'detail', g ->> 'id'))
    from (select g, row_number() over (partition by g ->> 'id' order by (g ->> 'row')::integer) k from unnest(good) g) x where k > 1), '{}');
  select coalesce(jsonb_agg(g), '[]') into want
    from (select g, row_number() over (partition by g ->> 'id' order by (g ->> 'row')::integer) k from unnest(good) g) x where k = 1;

  -- 3. against the hostel as it is now
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'row', w.row_no, 'floor', w.floor, 'beds', w.beds,
           'bath', coalesce(w.bath, case when w.beds >= 6 then 'common' else 'attached' end), 'tags', to_jsonb(coalesce(w.tags, '{}')))
         order by w.block, w.floor, w.number), '[]')
    into v_add
    from app.import_rows(want) w
    where not exists (select 1 from public.rooms r where r.org_id = p_org and r.id = w.id);

  select coalesce(jsonb_agg(d order by d ->> 'id'), '[]') into v_change from (
    select jsonb_strip_nulls(jsonb_build_object('id', r.id, 'row', w.row_no,
             'floor', case when w.floor <> r.floor then jsonb_build_array(r.floor, w.floor) end,
             'beds', case when w.beds <> r.capacity then jsonb_build_array(r.capacity, w.beds) end,
             'bath', case when w.bath is not null and w.bath <> r.bath then jsonb_build_array(r.bath, w.bath) end,
             'tags', case when w.tags is not null and w.tags is distinct from r.tags then jsonb_build_array(to_jsonb(r.tags), to_jsonb(w.tags)) end)) d
    from app.import_rows(want) w join public.rooms r on r.org_id = p_org and r.id = w.id
    where w.floor <> r.floor or w.beds <> r.capacity or (w.bath is not null and w.bath <> r.bath) or (w.tags is not null and w.tags is distinct from r.tags)
  ) z;

  select count(*) - jsonb_array_length(v_change) into v_unchanged
    from app.import_rows(want) w join public.rooms r on r.org_id = p_org and r.id = w.id;

  -- fewer beds in a room only where the beds that go are free
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', w.row_no, 'code', 'taken', 'detail', s.beds))
    from app.import_rows(want) w
    join lateral (
      select string_agg(b.id, ', ' order by b.id) beds from public.beds b
      where b.org_id = p_org and b.room_id = w.id and case when b.label ~ '^[0-9]+$' then b.label::integer end > w.beds
        and app.bed_taken(p_org, b)
    ) s on s.beds is not null), '{}');

  -- rooms that aren't in the file, and how many of their beds are taken
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'taken',
           (select count(*) from public.beds b where b.org_id = p_org and b.room_id = r.id and app.bed_taken(p_org, b)))
         order by r.block, r.floor, r.number), '[]')
    into v_missing
    from public.rooms r left join app.import_rows(want) w on w.id = r.id
    where r.org_id = p_org and w.id is null;
  if p_remove then
    probs := probs || coalesce((select array_agg(jsonb_build_object('row', null, 'code', 'remove_taken', 'detail', m ->> 'id'))
                                from jsonb_array_elements(v_missing) m where (m ->> 'taken')::integer > 0), '{}');
  end if;

  select coalesce(jsonb_agg(p order by (p ->> 'row')::integer nulls last, p ->> 'detail'), '[]') into v_problems from unnest(probs) p;
  v_plan := jsonb_build_object('add', v_add, 'change', v_change, 'missing', v_missing, 'remove', p_remove,
                               'unchanged', v_unchanged, 'problems', v_problems);
  if not p_apply then return v_plan; end if;

  -- 4. make the changes, all together
  if jsonb_array_length(v_problems) > 0 then raise exception 'the file has problems: fix them and upload it again'; end if;

  delete from public.beds b using app.import_rows(want) w
    where b.org_id = p_org and b.room_id = w.id and case when b.label ~ '^[0-9]+$' then b.label::integer end > w.beds;

  update public.rooms r set
      floor = w.floor,
      type = app.type_of(w.beds),
      capacity = w.beds,
      bath = coalesce(w.bath, r.bath),
      tags = coalesce(w.tags, r.tags),
      updated_at = now()
    from app.import_rows(want) w
    where r.org_id = p_org and r.id = w.id
      and (w.floor <> r.floor or w.beds <> r.capacity or (w.bath is not null and w.bath <> r.bath) or (w.tags is not null and w.tags is distinct from r.tags));
  get diagnostics n_change = row_count;

  insert into public.rooms (org_id, id, block, floor, number, type, rent, capacity, bath, tags)
    select p_org, w.id, w.block, w.floor, w.number, app.type_of(w.beds), 0, w.beds,
           coalesce(w.bath, case when w.beds >= 6 then 'common' else 'attached' end), coalesce(w.tags, '{}')
    from app.import_rows(want) w
    where not exists (select 1 from public.rooms r where r.org_id = p_org and r.id = w.id);
  get diagnostics n_add = row_count;

  -- beds follow their room: its floor, and as many as it has
  update public.beds b set floor = r.floor, updated_at = now()
    from public.rooms r where r.org_id = p_org and b.org_id = p_org and b.room_id = r.id and b.floor <> r.floor;
  insert into public.beds (org_id, id, room_id, block, floor, label, status)
    select p_org, w.id || '-' || g, w.id, w.block, w.floor, g::text, 'vacant'
    from app.import_rows(want) w, generate_series(1, w.beds) g
    where not exists (select 1 from public.beds x where x.org_id = p_org and x.id = w.id || '-' || g);

  if p_remove then
    delete from public.beds b where b.org_id = p_org
      and b.room_id in (select r.id from public.rooms r left join app.import_rows(want) w on w.id = r.id where r.org_id = p_org and w.id is null);
    delete from public.rooms r where r.org_id = p_org and r.id not in (select w.id from app.import_rows(want) w);
    get diagnostics n_remove = row_count;
  end if;

  -- a block has as many floors as its highest room
  update public.orgs o set settings = jsonb_set(o.settings, '{blocks}', (
      select jsonb_agg(case when m.top is not null then b || jsonb_build_object('floors', greatest(coalesce((b ->> 'floors')::integer, 1), m.top)) else b end order by k)
      from jsonb_array_elements(o.settings -> 'blocks') with ordinality t(b, k)
      left join lateral (select max(r.floor) top from public.rooms r where r.org_id = p_org and r.block = t.b ->> 'id') m on true))
    where o.id = p_org and jsonb_typeof(o.settings -> 'blocks') = 'array' and jsonb_array_length(o.settings -> 'blocks') > 0;

  perform app.reprice(p_org);
  if n_add + n_change + n_remove > 0 then perform app.touch_layout(p_org); end if;
  return v_plan || jsonb_build_object('applied', true, 'added', n_add, 'changed', n_change, 'removed', n_remove);
end $$;

-- Every hostel's rooms get their rent from the card; it was made from the same rents, so nothing changes today
do $$ declare o uuid; begin for o in select id from public.orgs loop perform app.reprice(o); end loop; end $$;

notify pgrst, 'reload schema';
commit;
