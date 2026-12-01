-- A new empty hostel's rooms can have any number of beds (1 to 20), like every other room since 019; 0 still means
-- the mixed layout (1, 1, 2, 2, 2, 2, 3, 3, 3, 6 beds along each floor). Rent comes from the hostel's rate card, which
-- the sign-up form fills with the owner's own rents straight after (set_rates).
begin;

create or replace function app.build_layout(target uuid, blocks integer, floors integer, rooms integer default 10, beds integer default 0)
returns void language plpgsql security definer set search_path = '' as $$
declare
  b integer; f integer; i integer; letter text; rid text; cap integer;
  mixed integer[] := array[1, 1, 2, 2, 2, 2, 3, 3, 3, 6];
begin
  for b in 1..greatest(1, least(blocks, 6)) loop
    letter := chr(64 + b);
    for f in 1..greatest(1, least(floors, 8)) loop
      for i in 1..greatest(1, least(rooms, 30)) loop
        rid := letter || '-' || f || lpad(i::text, 2, '0');
        cap := case when beds between 1 and 20 then beds else mixed[((i - 1) % 10) + 1] end;
        insert into public.rooms (org_id, id, block, floor, number, type, rent, capacity, bath)
          values (target, rid, letter, f, f || lpad(i::text, 2, '0'), app.type_of(cap), 0, cap, case when cap >= 6 then 'common' else 'attached' end);
        insert into public.beds (org_id, id, room_id, block, floor, label, status)
          select target, rid || '-' || g, rid, letter, f, g::text, 'vacant' from generate_series(1, cap) g;
      end loop;
    end loop;
  end loop;
  perform app.reprice(target);
end $$;

commit;
