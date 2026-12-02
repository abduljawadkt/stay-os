-- Residents from a spreadsheet. The owner or a warden downloads everyone living in the hostel as a CSV file, changes
-- their details or adds new people (lines without an ID), and uploads it. import_residents first only reports what would
-- change (p_apply false), then makes every change at once (p_apply true): all of it or none of it.
--   A line with an ID changes that resident. A column the file doesn't have is left as it is.
--   A line without an ID checks a new person in: into an empty bed in a block for their gender, with KYC and police
--   verification pending. No check-in or deposit bill is made (they are usually already living here): their rent
--   starts with the next monthly bill.
--   A different bed moves the resident, into an empty bed only. Nobody is checked out by a file.
begin;

-- +91 98765 43210 from any way of writing an Indian mobile number; null when it isn't one
create or replace function app.phone_in(p text) returns text language plpgsql immutable set search_path = '' as $$
declare d text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
begin
  if length(d) = 12 and left(d, 2) = '91' then d := substr(d, 3); end if;
  if length(d) = 11 and left(d, 1) = '0' then d := substr(d, 2); end if;
  if d !~ '^[6-9][0-9]{9}$' then return null; end if;
  return '+91 ' || substr(d, 1, 5) || ' ' || substr(d, 6);
end $$;
revoke all on function app.phone_in(text) from public, anonymous;

-- A date written as 2026-11-28 (the app turns 28/11/2026 into this before sending); null when it isn't a real date
create or replace function app.date_in(p text) returns date language plpgsql immutable set search_path = '' as $$
begin
  if coalesce(p, '') !~ '^\d{4}-\d{2}-\d{2}$' then return null; end if;
  return p::date;
exception when others then
  return null;
end $$;
revoke all on function app.date_in(text) from public, anonymous;

create or replace function public.import_residents(p_org uuid, p_rows jsonb, p_apply boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e jsonb; i integer := 0; v_row integer; raw text; r_old public.residents; v_new boolean; v_id text; bd public.beds; g_block text;
  v_name text; v_gender text; v_phone text; v_bed text; v_in date; v_dob date; v_blood text; v_home text; v_occ text; v_inst text;
  v_parent jsonb; v_pname text; v_prel text; v_pphone text; v_mess boolean; v_dep integer;
  ch jsonb; today date := (now() at time zone 'Asia/Kolkata')::date; v_blocks jsonb; v_deposit integer;
  probs jsonb[] := '{}'; good jsonb[] := '{}'; ln jsonb; v_problems jsonb; v_add jsonb; v_change jsonb; v_unchanged integer;
  n_add integer := 0; n_change integer := 0;
begin
  perform app.require_user();
  if not (app.is_staff(p_org) or app.is_platform_admin()) then raise exception 'only the owner or a warden can update residents'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  if (select is_demo from public.orgs where id = p_org) then
    raise exception 'the live demo is shared by everyone, so its residents can''t be changed from a file. Your own hostel''s can.';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'residents must be a list'; end if;
  if jsonb_array_length(p_rows) = 0 then raise exception 'the file has no residents'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'a file can have up to 2000 residents'; end if;
  select coalesce(settings -> 'blocks', '[]'::jsonb), deposit into v_blocks, v_deposit from public.orgs where id = p_org;

  -- 1. each line on its own: the first thing wrong with it, or what it would make of the resident
  for e in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_row := case when jsonb_typeof(e) = 'object' and (e ->> 'row') ~ '^\d{1,6}$' then (e ->> 'row')::integer else i end;
    if jsonb_typeof(e) <> 'object' then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'line')); continue; end if;

    raw := upper(btrim(coalesce(e ->> 'id', '')));
    r_old := null;
    if raw <> '' then
      select * into r_old from public.residents where org_id = p_org and id = raw;
      if r_old.id is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'unknown_id', 'detail', raw)); continue; end if;
      if r_old.status = 'checked_out' then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'checked_out', 'detail', raw)); continue; end if;
      v_new := false; v_id := raw;
    else
      v_new := true; v_id := null;
    end if;

    -- name
    if e ? 'name' then
      v_name := btrim(regexp_replace(coalesce(e ->> 'name', ''), '\s+', ' ', 'g'));
      if v_name = '' or char_length(v_name) > 80 or v_name ~ '[[:cntrl:]]' then
        probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'name', 'detail', left(v_name, 40))); continue;
      end if;
    elsif v_new then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'name', 'detail', '')); continue;
    else v_name := r_old.name; end if;

    -- gender
    if e ? 'gender' then
      raw := lower(btrim(coalesce(e ->> 'gender', '')));
      v_gender := case when raw in ('m', 'male', 'man', 'boy') then 'M' when raw in ('f', 'female', 'woman', 'girl', 'w') then 'F' end;
      if v_gender is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'gender', 'detail', raw)); continue; end if;
    elsif v_new then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'gender', 'detail', '')); continue;
    else v_gender := r_old.gender; end if;

    -- phone
    if e ? 'phone' then
      v_phone := app.phone_in(e ->> 'phone');
      if v_phone is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'phone', 'detail', btrim(coalesce(e ->> 'phone', '')))); continue; end if;
    elsif v_new then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'phone', 'detail', '')); continue;
    else v_phone := r_old.phone; end if;
    if v_new and exists (select 1 from public.residents x where x.org_id = p_org and x.status <> 'checked_out' and x.phone = v_phone) then
      probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'phone_exists',
        'detail', (select x.name || ' (' || x.bed_id || ')' from public.residents x where x.org_id = p_org and x.status <> 'checked_out' and x.phone = v_phone limit 1)));
      continue;
    end if;

    -- bed: a new person, or a resident moving, needs an empty bed in a block for their gender
    if e ? 'bed' then
      v_bed := upper(btrim(coalesce(e ->> 'bed', '')));
    elsif v_new then v_bed := '';
    else v_bed := r_old.bed_id; end if;
    if v_bed = '' then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'bed', 'detail', '')); continue; end if;
    if v_new or v_bed is distinct from r_old.bed_id then
      select * into bd from public.beds where org_id = p_org and id = v_bed;
      if bd.id is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'bed', 'detail', v_bed)); continue; end if;
      if bd.status in ('maintenance', 'reserved') then
        probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'bed_' || bd.status, 'detail', v_bed)); continue;
      end if;
      if app.bed_taken(p_org, bd) then
        probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'bed_taken',
          'detail', coalesce((select x.name from public.residents x where x.org_id = p_org and x.bed_id = v_bed and x.status <> 'checked_out' limit 1), v_bed)));
        continue;
      end if;
      g_block := null;
      select b ->> 'gender' into g_block from jsonb_array_elements(v_blocks) b where b ->> 'id' = bd.block;
      if g_block in ('M', 'F') and g_block <> v_gender then
        probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'gender_block', 'detail', v_bed)); continue;
      end if;
    end if;

    -- check-in date
    if e ? 'check_in' and btrim(coalesce(e ->> 'check_in', '')) <> '' then
      v_in := app.date_in(btrim(e ->> 'check_in'));
      if v_in is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'check_in', 'detail', btrim(e ->> 'check_in'))); continue; end if;
      if v_in > today then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'future', 'detail', v_in::text)); continue; end if;
    elsif v_new then v_in := today;
    else v_in := r_old.check_in_date; end if;

    -- date of birth
    if e ? 'dob' then
      if btrim(coalesce(e ->> 'dob', '')) = '' then v_dob := null;
      else
        v_dob := app.date_in(btrim(e ->> 'dob'));
        if v_dob is null or v_dob >= today or v_dob < date '1930-01-01' then
          probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'dob', 'detail', btrim(e ->> 'dob'))); continue;
        end if;
      end if;
    else v_dob := r_old.dob; end if;

    -- blood group
    if e ? 'blood' then
      v_blood := upper(regexp_replace(coalesce(e ->> 'blood', ''), '\s', '', 'g'));
      v_blood := replace(replace(replace(v_blood, 'POSITIVE', '+'), 'NEGATIVE', '-'), 'VE', '');
      if v_blood <> '' and v_blood !~ '^(A|B|AB|O)[+-]$' then
        probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'blood', 'detail', btrim(e ->> 'blood'))); continue;
      end if;
    else v_blood := coalesce(r_old.blood_group, ''); end if;

    -- hometown and institution: any short text
    v_home := case when e ? 'hometown' then left(btrim(regexp_replace(coalesce(e ->> 'hometown', ''), '\s+', ' ', 'g')), 80) else coalesce(r_old.hometown, '') end;
    v_inst := case when e ? 'institution' then left(btrim(regexp_replace(coalesce(e ->> 'institution', ''), '\s+', ' ', 'g')), 80) else coalesce(r_old.institution, '') end;

    -- student or working
    if e ? 'occupation' and btrim(coalesce(e ->> 'occupation', '')) <> '' then
      raw := lower(btrim(e ->> 'occupation'));
      v_occ := case when raw in ('student', 'studying', 'study') then 'student'
                    when raw in ('professional', 'working', 'work', 'job', 'employee', 'employed', 'staff') then 'professional' end;
      if v_occ is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'occupation', 'detail', raw)); continue; end if;
    elsif v_new then v_occ := 'student';
    else v_occ := r_old.occupation; end if;

    -- parent or guardian
    v_pname := case when e ? 'parent_name' then left(btrim(regexp_replace(coalesce(e ->> 'parent_name', ''), '\s+', ' ', 'g')), 80) else coalesce(r_old.parent ->> 'name', '') end;
    if e ? 'parent_relation' and btrim(coalesce(e ->> 'parent_relation', '')) <> '' then
      raw := lower(btrim(e ->> 'parent_relation'));
      v_prel := case raw when 'father' then 'Father' when 'mother' then 'Mother' when 'guardian' then 'Guardian' end;
      if v_prel is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'relation', 'detail', raw)); continue; end if;
    elsif v_new then v_prel := 'Guardian';
    else v_prel := coalesce(r_old.parent ->> 'relation', ''); end if;
    if e ? 'parent_phone' then
      if btrim(coalesce(e ->> 'parent_phone', '')) = '' then v_pphone := '';
      else
        v_pphone := app.phone_in(e ->> 'parent_phone');
        if v_pphone is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'parent_phone', 'detail', btrim(e ->> 'parent_phone'))); continue; end if;
      end if;
    else v_pphone := coalesce(r_old.parent ->> 'phone', ''); end if;
    v_parent := jsonb_build_object('name', v_pname, 'relation', v_prel, 'phone', v_pphone);

    -- mess plan
    if e ? 'mess' and btrim(coalesce(e ->> 'mess', '')) <> '' then
      raw := lower(btrim(e ->> 'mess'));
      v_mess := case when raw in ('yes', 'y', 'true', '1', 'mess') then true when raw in ('no', 'n', 'false', '0', 'none') then false end;
      if v_mess is null then probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'mess', 'detail', raw)); continue; end if;
    elsif v_new then v_mess := true;
    else v_mess := r_old.mess_plan; end if;

    -- deposit
    if e ? 'deposit' and btrim(coalesce(e ->> 'deposit', '')) <> '' then
      raw := regexp_replace(e ->> 'deposit', '[,\s₹]', '', 'g');
      if raw !~ '^\d{1,7}$' or raw::integer > 1000000 then
        probs := array_append(probs, jsonb_build_object('row', v_row, 'code', 'deposit', 'detail', btrim(e ->> 'deposit'))); continue;
      end if;
      v_dep := raw::integer;
    elsif v_new then v_dep := coalesce(v_deposit, 0);
    else v_dep := r_old.deposit; end if;

    -- what changes for someone already here
    ch := '{}';
    if not v_new then
      if v_name is distinct from r_old.name then ch := ch || jsonb_build_object('name', jsonb_build_array(r_old.name, v_name)); end if;
      if v_gender is distinct from r_old.gender then ch := ch || jsonb_build_object('gender', jsonb_build_array(r_old.gender, v_gender)); end if;
      if v_phone is distinct from r_old.phone then ch := ch || jsonb_build_object('phone', jsonb_build_array(r_old.phone, v_phone)); end if;
      if v_bed is distinct from r_old.bed_id then ch := ch || jsonb_build_object('bed', jsonb_build_array(r_old.bed_id, v_bed)); end if;
      if v_in is distinct from r_old.check_in_date then ch := ch || jsonb_build_object('check_in', jsonb_build_array(r_old.check_in_date, v_in)); end if;
      if v_dob is distinct from r_old.dob then ch := ch || jsonb_build_object('dob', jsonb_build_array(r_old.dob, v_dob)); end if;
      if v_blood is distinct from coalesce(r_old.blood_group, '') then ch := ch || jsonb_build_object('blood', jsonb_build_array(r_old.blood_group, v_blood)); end if;
      if v_home is distinct from coalesce(r_old.hometown, '') then ch := ch || jsonb_build_object('hometown', jsonb_build_array(r_old.hometown, v_home)); end if;
      if v_occ is distinct from r_old.occupation then ch := ch || jsonb_build_object('occupation', jsonb_build_array(r_old.occupation, v_occ)); end if;
      if v_inst is distinct from coalesce(r_old.institution, '') then ch := ch || jsonb_build_object('institution', jsonb_build_array(r_old.institution, v_inst)); end if;
      if v_pname <> coalesce(r_old.parent ->> 'name', '') or v_prel <> coalesce(r_old.parent ->> 'relation', '') or v_pphone <> coalesce(r_old.parent ->> 'phone', '') then
        ch := ch || jsonb_build_object('parent', jsonb_build_array(r_old.parent, v_parent));
      end if;
      if v_mess is distinct from r_old.mess_plan then ch := ch || jsonb_build_object('mess', jsonb_build_array(r_old.mess_plan, v_mess)); end if;
      if v_dep is distinct from r_old.deposit then ch := ch || jsonb_build_object('deposit', jsonb_build_array(r_old.deposit, v_dep)); end if;
    end if;

    good := array_append(good, jsonb_build_object('row', v_row, 'id', v_id, 'new', v_new, 'name', v_name, 'gender', v_gender, 'phone', v_phone,
      'bed', v_bed, 'moves', v_new or v_bed is distinct from r_old.bed_id, 'check_in', v_in, 'dob', v_dob, 'blood', v_blood, 'hometown', v_home,
      'occupation', v_occ, 'institution', v_inst, 'parent', v_parent, 'mess', v_mess, 'deposit', v_dep, 'changes', ch));
  end loop;

  -- 2. across lines: the same resident twice, two people for one bed, one phone for two new people
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', (x.g ->> 'row')::integer, 'code', 'twice', 'detail', x.g ->> 'id'))
    from (select g, row_number() over (partition by g ->> 'id' order by (g ->> 'row')::integer) k from unnest(good) g where g ->> 'id' is not null) x where x.k > 1), '{}');
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', (x.g ->> 'row')::integer, 'code', 'bed_twice', 'detail', x.g ->> 'bed'))
    from (select g, row_number() over (partition by g ->> 'bed' order by (g ->> 'row')::integer) k from unnest(good) g where (g ->> 'moves')::boolean) x where x.k > 1), '{}');
  probs := probs || coalesce((
    select array_agg(jsonb_build_object('row', (x.g ->> 'row')::integer, 'code', 'phone_twice', 'detail', x.g ->> 'phone'))
    from (select g, row_number() over (partition by g ->> 'phone' order by (g ->> 'row')::integer) k from unnest(good) g where (g ->> 'new')::boolean) x where x.k > 1), '{}');

  -- a line with a problem isn't counted among the changes
  good := array(select g from unnest(good) g
                where (g ->> 'row')::integer not in (select (p ->> 'row')::integer from unnest(probs) p where p ->> 'row' is not null));
  select coalesce(jsonb_agg(p order by (p ->> 'row')::integer nulls last), '[]') into v_problems from unnest(probs) p;
  select coalesce(jsonb_agg(jsonb_build_object('row', (g ->> 'row')::integer, 'name', g ->> 'name', 'bed', g ->> 'bed', 'phone', g ->> 'phone')
                  order by g ->> 'bed'), '[]') into v_add from unnest(good) g where (g ->> 'new')::boolean;
  select coalesce(jsonb_agg(jsonb_build_object('row', (g ->> 'row')::integer, 'id', g ->> 'id', 'name', g ->> 'name', 'changes', g -> 'changes')
                  order by (g ->> 'row')::integer), '[]') into v_change from unnest(good) g where not (g ->> 'new')::boolean and g -> 'changes' <> '{}'::jsonb;
  select count(*) into v_unchanged from unnest(good) g where not (g ->> 'new')::boolean and g -> 'changes' = '{}'::jsonb;
  if not p_apply then
    return jsonb_build_object('add', v_add, 'change', v_change, 'unchanged', v_unchanged, 'problems', v_problems);
  end if;

  -- 3. make the changes, all together
  if jsonb_array_length(v_problems) > 0 then raise exception 'the file has problems: fix them and upload it again'; end if;

  -- beds people move out of come free first, so a bed one resident leaves can't be counted twice
  for ln in select x from unnest(good) x where not (x ->> 'new')::boolean and x -> 'changes' ? 'bed' loop
    update public.beds set status = 'vacant', resident_id = null, updated_at = now()
      where org_id = p_org and id = (ln -> 'changes' -> 'bed' ->> 0) and resident_id = ln ->> 'id';
  end loop;

  for ln in select x from unnest(good) x loop
    if (ln ->> 'new')::boolean then
      loop
        v_id := 'R-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 7));
        exit when not exists (select 1 from public.residents where org_id = p_org and id = v_id);
      end loop;
      insert into public.residents (org_id, id, name, gender, phone, dob, blood_group, hometown, occupation, institution, parent, bed_id,
                                    check_in_date, status, kyc, police, mess_plan, deposit)
        values (p_org, v_id, ln ->> 'name', ln ->> 'gender', ln ->> 'phone', (ln ->> 'dob')::date, ln ->> 'blood', ln ->> 'hometown', ln ->> 'occupation',
                ln ->> 'institution', ln -> 'parent', ln ->> 'bed', (ln ->> 'check_in')::date, 'active',
                '{"status": "pending", "method": "offline", "aadhaarLast4": "", "verifiedOn": null}'::jsonb,
                '{"status": "pending", "refNo": null, "submittedOn": null}'::jsonb, (ln ->> 'mess')::boolean, (ln ->> 'deposit')::integer);
      update public.beds set status = 'occupied', resident_id = v_id, reservation = null, updated_at = now() where org_id = p_org and id = ln ->> 'bed';
      n_add := n_add + 1;
    elsif ln -> 'changes' <> '{}'::jsonb then
      update public.residents set
          name = ln ->> 'name', gender = ln ->> 'gender', phone = ln ->> 'phone', bed_id = ln ->> 'bed', check_in_date = (ln ->> 'check_in')::date,
          dob = (ln ->> 'dob')::date, blood_group = ln ->> 'blood', hometown = ln ->> 'hometown', occupation = ln ->> 'occupation',
          institution = ln ->> 'institution', parent = parent || (ln -> 'parent'), mess_plan = (ln ->> 'mess')::boolean, deposit = (ln ->> 'deposit')::integer,
          updated_at = now()
        where org_id = p_org and id = ln ->> 'id';
      if ln -> 'changes' ? 'bed' then
        update public.beds set status = 'occupied', resident_id = ln ->> 'id', reservation = null, updated_at = now() where org_id = p_org and id = ln ->> 'bed';
      end if;
      n_change := n_change + 1;
    end if;
  end loop;

  return jsonb_build_object('add', v_add, 'change', v_change, 'unchanged', v_unchanged, 'problems', v_problems,
                            'applied', true, 'added', n_add, 'changed', n_change);
end $$;
revoke all on function public.import_residents(uuid, jsonb, boolean) from public, anonymous;
grant execute on function public.import_residents(uuid, jsonb, boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
