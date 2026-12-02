-- ID documents instead of KYC and police verification. Each resident's ID proofs (Aadhaar, passport, driving licence,
-- voter ID, college or company ID…) are kept as files: a photo (made smaller in the browser) or a PDF of up to 1.5 MB.
-- The hostel's owner and wardens, a StayOS admin, and the resident themselves can see and add them; staff can delete
-- them. A file is only sent when someone opens it; lists use counts. The shared live demo keeps none.
-- residents.kyc and residents.police stay in the table, but the app no longer uses them.
begin;

create table if not exists public.resident_documents (
  org_id uuid not null references public.orgs (id) on delete cascade,
  id text not null,
  resident_id text not null,
  kind text not null check (kind in ('aadhaar', 'passport', 'driving', 'voter', 'college', 'other')),
  file_name text not null,
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size integer not null check (size between 1 and 1600000),
  data text not null,
  uploaded_at timestamptz not null default now(),
  uploaded_by text,
  primary key (org_id, id)
);
create index if not exists resident_documents_resident_idx on public.resident_documents (org_id, resident_id);
alter table public.resident_documents enable row level security;
-- only through the functions below
revoke all on public.resident_documents from public, authenticated, anonymous;

-- Who may see and add a resident's documents: the hostel's staff, a StayOS admin, or the resident themselves
create or replace function app.can_see_documents(p_org uuid, p_resident text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_staff(p_org) or app.is_platform_admin()
    or exists (select 1 from public.members m where m.org_id = p_org and m.user_id = auth.user_id() and m.role = 'resident' and m.resident_id = p_resident)
$$;
revoke all on function app.can_see_documents(uuid, text) from public, anonymous;

create or replace function public.resident_documents_list(p_org uuid, p_resident text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_user();
  if not app.can_see_documents(p_org, p_resident) then raise exception 'only the hostel''s staff or the resident can see these documents'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'fileName', d.file_name, 'mime', d.mime, 'size', d.size, 'uploadedAt', d.uploaded_at)
                     order by d.uploaded_at)
    from public.resident_documents d where d.org_id = p_org and d.resident_id = p_resident), '[]');
end $$;

create or replace function public.resident_document_file(p_org uuid, p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d public.resident_documents;
begin
  perform app.require_user();
  select * into d from public.resident_documents where org_id = p_org and id = p_id;
  if d.id is null then raise exception 'document % isn''t there', coalesce(p_id, ''); end if;
  if not app.can_see_documents(p_org, d.resident_id) then raise exception 'only the hostel''s staff or the resident can see this document'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  return jsonb_build_object('id', d.id, 'kind', d.kind, 'fileName', d.file_name, 'mime', d.mime, 'data', d.data);
end $$;

create or replace function public.add_resident_document(p_org uuid, p_resident text, p_kind text, p_file_name text, p_mime text, p_data text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_id text; v_size integer; v_name text;
begin
  perform app.require_user();
  if not app.can_see_documents(p_org, p_resident) then raise exception 'only the hostel''s staff or the resident can add documents'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  if (select is_demo from public.orgs where id = p_org) then
    raise exception 'the live demo is shared by everyone, so documents can''t be added there. Your own hostel can.';
  end if;
  if p_kind is null or p_kind not in ('aadhaar', 'passport', 'driving', 'voter', 'college', 'other') then raise exception 'unknown kind of document'; end if;
  if p_mime is null or p_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'a document must be a photo (JPEG, PNG or WebP) or a PDF';
  end if;
  if p_data is null or left(p_data, length('data:' || p_mime || ';base64,')) <> 'data:' || p_mime || ';base64,' then
    raise exception 'the file couldn''t be read';
  end if;
  v_size := ((length(p_data) - length('data:' || p_mime || ';base64,')) * 3) / 4;
  if v_size < 1 or v_size > 1600000 then raise exception 'a document can be up to 1.5 MB'; end if;
  if (select count(*) from public.resident_documents where org_id = p_org and resident_id = p_resident) >= 12 then
    raise exception 'a resident can have up to 12 documents';
  end if;
  v_name := left(btrim(regexp_replace(coalesce(p_file_name, ''), '[[:cntrl:]/\\]', '', 'g')), 120);
  if v_name = '' then v_name := 'document'; end if;
  loop
    v_id := 'DOC-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    exit when not exists (select 1 from public.resident_documents where org_id = p_org and id = v_id);
  end loop;
  insert into public.resident_documents (org_id, id, resident_id, kind, file_name, mime, size, data, uploaded_by)
    values (p_org, v_id, p_resident, p_kind, v_name, p_mime, v_size, p_data, auth.user_id());
  return v_id;
end $$;

create or replace function public.delete_resident_document(p_org uuid, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_user();
  if not (app.is_staff(p_org) or app.is_platform_admin()) then raise exception 'only the owner or a warden can remove documents'; end if;
  if not app.org_active(p_org) then raise exception 'hostel_locked' using errcode = 'P0001'; end if;
  delete from public.resident_documents where org_id = p_org and id = p_id;
  if not found then raise exception 'document % isn''t there', coalesce(p_id, ''); end if;
end $$;

-- How many documents each resident has: everyone's for staff, the resident's own for a resident
create or replace function public.resident_document_counts(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_user();
  if not app.is_member(p_org) and not app.is_platform_admin() then raise exception 'not a member of this hostel'; end if;
  return coalesce((
    select jsonb_object_agg(d.resident_id, d.n) from (
      select resident_id, count(*)::integer n from public.resident_documents
      where org_id = p_org and app.can_see_documents(p_org, resident_id)
      group by resident_id) d), '{}');
end $$;

revoke all on function public.resident_documents_list(uuid, text), public.resident_document_file(uuid, text),
  public.add_resident_document(uuid, text, text, text, text, text), public.delete_resident_document(uuid, text),
  public.resident_document_counts(uuid) from public, anonymous;
grant execute on function public.resident_documents_list(uuid, text), public.resident_document_file(uuid, text),
  public.add_resident_document(uuid, text, text, text, text, text), public.delete_resident_document(uuid, text),
  public.resident_document_counts(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
