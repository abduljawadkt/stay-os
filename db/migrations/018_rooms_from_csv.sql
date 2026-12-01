-- Rooms from a spreadsheet. The owner downloads the hostel's rooms as a CSV file, changes it in Excel and uploads it.
-- import_rooms first only reports what would change (p_apply false), then makes every change at once (p_apply true):
-- all of it or none of it. The app reads the file and sends one object per line:
--   {row, block, floor, number, beds, bath, tags}
-- block is the block's letter or its name; beds is 1, 2, 3 or 6 (or single, double, triple, six); a missing or empty
-- bath keeps the room's bathroom, and a missing tags keeps its tags. Rooms that aren't in the file are only removed
-- when p_remove is true, and never while someone lives in them. The same rules as one room at a time (016, 017).
begin;

-- One place that tidies a room's tags: spaces trimmed and collapsed, each tag once (ignoring capitals), up to 8 of up
-- to 24 characters. It reports the first problem instead of raising, so a file can show every line's problem at once.
create or replace function app.clean_tags(p_tags jsonb, out tags text[], out problem text, out detail text)
language plpgsql immutable set search_path = '' as $$
declare v jsonb; tag text;
begin
  tags := '{}';
  if p_tags is null or jsonb_typeof(p_tags) <> 'array' then problem := 'list'; return; end if;
  for v in select value from jsonb_array_elements(p_tags) loop
    if jsonb_typeof(v) <> 'string' then problem := 'text'; return; end if;
    tag := btrim(regexp_replace(v #>> '{}', '\s+', ' ', 'g'));
    if tag = '' then continue; end if;
    if tag ~ '[[:cntrl:]]' then problem := 'hidden'; detail := tag; return; end if;
    if char_length(tag) > 24 then problem := 'long'; detail := tag; return; end if;
    if exists (select 1 from unnest(tags) x where lower(x) = lower(tag)) then continue; end if;
    tags := tags || tag;
  end loop;
  if cardinality(tags) > 8 then problem := 'many'; detail := cardinality(tags)::text; end if;
end $$;
revoke all on function app.clean_tags(jsonb) from public, anonymous;

-- set_room_tags (017) now tidies through clean_tags; what it accepts and refuses is unchanged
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
  if found then perform app.touch_layout(p_org); end if;
  return c.tags;
end $$;

-- The checked lines of a file, as rows
create or replace function app.import_rows(p jsonb)
returns table (id text, row_no integer, block text, floor integer, number text, type text, bath text, tags text[])
language sql immutable set search_path = '' as $$
  select x ->> 'id', (x ->> 'row')::integer, x ->> 'block', (x ->> 'floor')::integer, x ->> 'number', x ->> 'type', x ->> 'bath',
         case when jsonb_typeof(x -> 'tags') = 'array' then array(select jsonb_array_elements_text(x -> 'tags')) end
  from jsonb_array_elements(p) x
$$;
revoke all on function app.import_rows(jsonb) from public, anonymous;

-- A bed someone sleeps in, has reserved, or is still checked in to
create or replace function app.bed_taken(p_org uuid, b public.beds) returns boolean
language sql stable security definer set search_path = '' as $$
  select b.status in ('occupied', 'reserved') or b.resident_id is not null
    or exists (select 1 from public.residents x where x.org_id = p_org and x.bed_id = b.id and x.status <> 'checked_out')
$$;
revoke all on function app.bed_taken(uuid, public.beds) from public, anonymous;

create or replace function public.import_rooms(p_org uuid, p_rows jsonb, p_remove boolean default false, p_apply boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_blocks jsonb; e jsonb; i integer := 0; v_row integer; raw text; c record;
  v_block text; v_floor integer; v_number text; v_type text; v_bath text; v_tags text[];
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

    raw := lower(btrim(coalesce(e ->> 'beds', '')));
    v_type := case raw when '1' then 'single' when '2' then 'double' when '3' then 'triple' when '6' then 'six'
                when 'single' then 'single' when 'double' then 'double' when 'triple' then 'triple' when 'six' then 'six' end;
    if v_type is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'beds', 'detail', raw)); continue; end if;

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
      'number', v_number, 'type', v_type, 'bath', v_bath, 'tags', to_jsonb(v_tags)));
  end loop;

  -- 2. a room listed twice: the first line counts, the others are problems
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', (g ->> 'row')::integer, 'code', 'twice', 'detail', g ->> 'id'))
    from (select g, row_number() over (partition by g ->> 'id' order by (g ->> 'row')::integer) k from unnest(good) g) x where k > 1), '{}');
  select coalesce(jsonb_agg(g), '[]') into want
    from (select g, row_number() over (partition by g ->> 'id' order by (g ->> 'row')::integer) k from unnest(good) g) x where k = 1;

  -- 3. against the hostel as it is now
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'row', w.row_no, 'floor', w.floor, 'type', w.type,
           'bath', coalesce(w.bath, case when w.type = 'six' then 'common' else 'attached' end), 'tags', to_jsonb(coalesce(w.tags, '{}')))
         order by w.block, w.floor, w.number), '[]')
    into v_add
    from app.import_rows(want) w
    where not exists (select 1 from public.rooms r where r.org_id = p_org and r.id = w.id);

  select coalesce(jsonb_agg(d order by d ->> 'id'), '[]') into v_change from (
    select jsonb_strip_nulls(jsonb_build_object('id', r.id, 'row', w.row_no,
             'floor', case when w.floor <> r.floor then jsonb_build_array(r.floor, w.floor) end,
             'type', case when w.type <> r.type then jsonb_build_array(r.type, w.type) end,
             'bath', case when w.bath is not null and w.bath <> r.bath then jsonb_build_array(r.bath, w.bath) end,
             'tags', case when w.tags is not null and w.tags is distinct from r.tags then jsonb_build_array(to_jsonb(r.tags), to_jsonb(w.tags)) end)) d
    from app.import_rows(want) w join public.rooms r on r.org_id = p_org and r.id = w.id
    where w.floor <> r.floor or w.type <> r.type or (w.bath is not null and w.bath <> r.bath) or (w.tags is not null and w.tags is distinct from r.tags)
  ) z;

  select count(*) - jsonb_array_length(v_change) into v_unchanged
    from app.import_rows(want) w join public.rooms r on r.org_id = p_org and r.id = w.id;

  -- fewer beds in a room only where the beds that go are free
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', w.row_no, 'code', 'taken', 'detail', s.beds))
    from app.import_rows(want) w
    join lateral (
      select string_agg(b.id, ', ' order by b.id) beds from public.beds b
      where b.org_id = p_org and b.room_id = w.id and case when b.label ~ '^[0-9]+$' then b.label::integer end > app.capacity_of(w.type)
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
    where b.org_id = p_org and b.room_id = w.id and case when b.label ~ '^[0-9]+$' then b.label::integer end > app.capacity_of(w.type);

  update public.rooms r set
      floor = w.floor,
      type = w.type,
      capacity = app.capacity_of(w.type),
      rent = case when w.type <> r.type then coalesce((select (o.rent_by_type ->> w.type)::integer from public.orgs o where o.id = p_org), r.rent) else r.rent end,
      bath = coalesce(w.bath, r.bath),
      tags = coalesce(w.tags, r.tags),
      updated_at = now()
    from app.import_rows(want) w
    where r.org_id = p_org and r.id = w.id
      and (w.floor <> r.floor or w.type <> r.type or (w.bath is not null and w.bath <> r.bath) or (w.tags is not null and w.tags is distinct from r.tags));
  get diagnostics n_change = row_count;

  insert into public.rooms (org_id, id, block, floor, number, type, rent, capacity, bath, tags)
    select p_org, w.id, w.block, w.floor, w.number, w.type,
           coalesce((select (o.rent_by_type ->> w.type)::integer from public.orgs o where o.id = p_org), 0),
           app.capacity_of(w.type), coalesce(w.bath, case when w.type = 'six' then 'common' else 'attached' end), coalesce(w.tags, '{}')
    from app.import_rows(want) w
    where not exists (select 1 from public.rooms r where r.org_id = p_org and r.id = w.id);
  get diagnostics n_add = row_count;

  -- beds follow their room: its floor, and as many as it has room for
  update public.beds b set floor = r.floor, updated_at = now()
    from public.rooms r where r.org_id = p_org and b.org_id = p_org and b.room_id = r.id and b.floor <> r.floor;
  insert into public.beds (org_id, id, room_id, block, floor, label, status)
    select p_org, w.id || '-' || g, w.id, w.block, w.floor, g::text, 'vacant'
    from app.import_rows(want) w, generate_series(1, app.capacity_of(w.type)) g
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

  if n_add + n_change + n_remove > 0 then perform app.touch_layout(p_org); end if;
  return v_plan || jsonb_build_object('applied', true, 'added', n_add, 'changed', n_change, 'removed', n_remove);
end $$;
revoke all on function public.import_rooms(uuid, jsonb, boolean, boolean) from public, anonymous;
grant execute on function public.import_rooms(uuid, jsonb, boolean, boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
