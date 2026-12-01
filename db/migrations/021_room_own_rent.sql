-- A room can have its own rent per bed. Hostels often price room by room: the same 8-bed room costs one amount in the
-- boys' block and another in the girls', and a common bathroom matters in some rooms and not in others. The rate card
-- stays the rent for every room without its own (and for new rooms); rooms.own_rent, when set, is that room's rent
-- per bed and the card no longer changes it. Bills already raised never change.
-- StayOS's own admins (platform_admins) can now do what an owner does in Hostel setup, to set a hostel up for them.
begin;

alter table public.rooms add column if not exists own_rent integer;
alter table public.rooms drop constraint if exists rooms_own_rent_check;
alter table public.rooms add constraint rooms_own_rent_check check (own_rent between 0 and 1000000);

-- Hostel setup: the owner, or a StayOS admin setting the hostel up for them
create or replace function app.setup_guard(p_org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_user();
  if not (app.is_owner(p_org) or app.is_platform_admin()) then raise exception 'only the owner can change the hostel setup'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  if (select is_demo from public.orgs where id = p_org) then
    raise exception 'the live demo is shared by everyone, so its setup can''t be changed. Your own hostel can.';
  end if;
end $$;

-- A room's own rent wins over the card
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
  update public.rooms r set rent = coalesce(r.own_rent, app.bed_rent(o.rates, r.capacity, r.tags)), updated_at = now()
    from public.orgs o
    where o.id = p_org and r.org_id = p_org and r.rent is distinct from coalesce(r.own_rent, app.bed_rent(o.rates, r.capacity, r.tags));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function app.reprice(uuid) from public, anonymous, authenticated;

-- Give one room its own rent per bed, or (null) let it follow the rate card again
create or replace function public.set_room_rent(p_org uuid, p_room text, p_rent integer) returns integer
language plpgsql security definer set search_path = '' as $$
begin
  perform app.setup_guard(p_org);
  if not exists (select 1 from public.rooms where org_id = p_org and id = p_room) then raise exception 'room % isn''t there', coalesce(p_room, ''); end if;
  if p_rent is not null and p_rent not between 0 and 1000000 then raise exception 'rent per bed must be a whole number of rupees, up to 10,00,000'; end if;
  update public.rooms set own_rent = p_rent where org_id = p_org and id = p_room and own_rent is distinct from p_rent;
  if found then
    perform app.reprice(p_org);
    perform app.touch_layout(p_org);
  end if;
  return (select rent from public.rooms where org_id = p_org and id = p_room);
end $$;
revoke all on function public.set_room_rent(uuid, text, integer) from public, anonymous;
grant execute on function public.set_room_rent(uuid, text, integer) to authenticated;

-- Rooms from a spreadsheet (018, 019), now with a Rent column: a line may carry "rent", the room's own rent per bed
-- ("" when the room follows the rate card); lines without it keep the room's rent as it is
drop function if exists app.import_rows(jsonb);
create function app.import_rows(p jsonb)
returns table (id text, row_no integer, block text, floor integer, number text, beds integer, bath text, tags text[], rent_set boolean, rent integer)
language sql immutable set search_path = '' as $$
  select x ->> 'id', (x ->> 'row')::integer, x ->> 'block', (x ->> 'floor')::integer, x ->> 'number', (x ->> 'beds')::integer, x ->> 'bath',
         case when jsonb_typeof(x -> 'tags') = 'array' then array(select jsonb_array_elements_text(x -> 'tags')) end,
         coalesce((x ->> 'rent_set')::boolean, false), (x ->> 'rent')::integer
  from jsonb_array_elements(p) x
$$;
revoke all on function app.import_rows(jsonb) from public, anonymous;

create or replace function public.import_rooms(p_org uuid, p_rows jsonb, p_remove boolean default false, p_apply boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_blocks jsonb; e jsonb; i integer := 0; v_row integer; raw text; c record;
  v_block text; v_floor integer; v_number text; v_beds integer; v_bath text; v_tags text[]; v_rent_set boolean; v_rent integer;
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

    v_rent_set := e ? 'rent' and jsonb_typeof(e -> 'rent') <> 'null';
    v_rent := null;
    if v_rent_set then
      raw := regexp_replace(btrim(e ->> 'rent'), '[,\s₹]', '', 'g');
      if raw <> '' then
        if raw !~ '^\d{1,7}$' then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'rent', 'detail', btrim(e ->> 'rent'))); continue; end if;
        v_rent := raw::integer;
        if v_rent > 1000000 then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'rent', 'detail', btrim(e ->> 'rent'))); continue; end if;
      end if;
    end if;

    good := array_append(good, jsonb_build_object('row', v_row, 'id', v_block || '-' || v_number, 'block', v_block, 'floor', v_floor,
      'number', v_number, 'beds', v_beds, 'bath', v_bath, 'tags', to_jsonb(v_tags), 'rent_set', v_rent_set, 'rent', v_rent));
  end loop;

  -- 2. a room listed twice: the first line counts, the others are problems
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', (g ->> 'row')::integer, 'code', 'twice', 'detail', g ->> 'id'))
    from (select g, row_number() over (partition by g ->> 'id' order by (g ->> 'row')::integer) k from unnest(good) g) x where k > 1), '{}');
  select coalesce(jsonb_agg(g), '[]') into want
    from (select g, row_number() over (partition by g ->> 'id' order by (g ->> 'row')::integer) k from unnest(good) g) x where k = 1;

  -- 3. against the hostel as it is now
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'row', w.row_no, 'floor', w.floor, 'beds', w.beds,
           'bath', coalesce(w.bath, case when w.beds >= 6 then 'common' else 'attached' end), 'tags', to_jsonb(coalesce(w.tags, '{}')), 'rent', w.rent)
         order by w.block, w.floor, w.number), '[]')
    into v_add
    from app.import_rows(want) w
    where not exists (select 1 from public.rooms r where r.org_id = p_org and r.id = w.id);

  select coalesce(jsonb_agg(d order by d ->> 'id'), '[]') into v_change from (
    select jsonb_strip_nulls(jsonb_build_object('id', r.id, 'row', w.row_no,
             'floor', case when w.floor <> r.floor then jsonb_build_array(r.floor, w.floor) end,
             'beds', case when w.beds <> r.capacity then jsonb_build_array(r.capacity, w.beds) end,
             'bath', case when w.bath is not null and w.bath <> r.bath then jsonb_build_array(r.bath, w.bath) end,
             'tags', case when w.tags is not null and w.tags is distinct from r.tags then jsonb_build_array(to_jsonb(r.tags), to_jsonb(w.tags)) end,
             'rent', case when w.rent_set and w.rent is distinct from r.own_rent then jsonb_build_array(r.own_rent, w.rent) end)) d
    from app.import_rows(want) w join public.rooms r on r.org_id = p_org and r.id = w.id
    where w.floor <> r.floor or w.beds <> r.capacity or (w.bath is not null and w.bath <> r.bath) or (w.tags is not null and w.tags is distinct from r.tags)
          or (w.rent_set and w.rent is distinct from r.own_rent)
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
      own_rent = case when w.rent_set then w.rent else r.own_rent end,
      updated_at = now()
    from app.import_rows(want) w
    where r.org_id = p_org and r.id = w.id
      and (w.floor <> r.floor or w.beds <> r.capacity or (w.bath is not null and w.bath <> r.bath) or (w.tags is not null and w.tags is distinct from r.tags)
          or (w.rent_set and w.rent is distinct from r.own_rent));
  get diagnostics n_change = row_count;

  insert into public.rooms (org_id, id, block, floor, number, type, rent, capacity, bath, tags, own_rent)
    select p_org, w.id, w.block, w.floor, w.number, app.type_of(w.beds), 0, w.beds,
           coalesce(w.bath, case when w.beds >= 6 then 'common' else 'attached' end), coalesce(w.tags, '{}'), case when w.rent_set then w.rent end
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

notify pgrst, 'reload schema';
commit;
