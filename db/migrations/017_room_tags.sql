-- Room tags: short labels the owner or a warden puts on a room (AC, Balcony, Window…), shown on the Rooms screen,
-- in the check-in bed picker, and usable as a filter. Up to 8 per room, each up to 24 characters; the same tag twice
-- (ignoring capitals) is kept once. A change stamps settings.layout_at so every open device loads the hostel again.
begin;

alter table public.rooms add column if not exists tags text[] not null default '{}';

create or replace function public.set_room_tags(p_org uuid, p_room text, p_tags jsonb) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v jsonb; tag text; out text[] := '{}';
begin
  perform app.require_user();
  if not app.is_staff(p_org) then raise exception 'only the owner or a warden can tag rooms'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where org_id = p_org and id = p_room) then
    raise exception 'room % not found', p_room;
  end if;
  if p_tags is null or jsonb_typeof(p_tags) <> 'array' then raise exception 'tags must be a list'; end if;
  for v in select value from jsonb_array_elements(p_tags) loop
    if jsonb_typeof(v) <> 'string' then raise exception 'each tag must be text'; end if;
    tag := regexp_replace(btrim(v #>> '{}'), '\s+', ' ', 'g');
    if tag = '' then continue; end if;
    if tag ~ '[[:cntrl:]]' then raise exception 'a tag can''t contain hidden characters'; end if;
    if char_length(tag) > 24 then raise exception 'a tag can be up to 24 characters: %', tag; end if;
    if exists (select 1 from unnest(out) x where lower(x) = lower(tag)) then continue; end if;
    out := out || tag;
  end loop;
  if cardinality(out) > 8 then raise exception 'a room can have up to 8 tags'; end if;
  update public.rooms set tags = out where org_id = p_org and id = p_room and tags is distinct from out;
  if found then perform app.touch_layout(p_org); end if;
  return out;
end $$;
revoke all on function public.set_room_tags(uuid, text, jsonb) from public, anonymous;
grant execute on function public.set_room_tags(uuid, text, jsonb) to authenticated;

-- The live demo shows a few, so visitors see what tags look like: single rooms have AC, corner rooms a balcony.
update public.rooms r set tags = array_remove(array[
    case when r.type = 'single' then 'AC' end,
    case when r.number like '%01' or r.number like '%10' then 'Balcony' end
  ], null)
  from public.orgs o
  where o.id = r.org_id and o.is_demo and r.tags = '{}';

notify pgrst, 'reload schema';
commit;
