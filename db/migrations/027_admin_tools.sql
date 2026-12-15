-- StayOS admin tools on /admin:
-- - a record of what admins do (approve, extend a trial, suspend, add or remove an admin), and by whom
-- - what a hostel paid, entered when approving it (payments still happen outside the app)
-- - the admin list, managed from /admin instead of by hand in the database
-- - when each hostel was last used, so a quiet trial can be called before it ends
-- Everything here is for StayOS admins only (app.is_platform_admin), through functions; the table itself is closed.

create table if not exists public.admin_actions (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  admin_email text not null,
  org_id uuid references public.orgs (id) on delete set null,
  action text not null check (action in ('approve', 'extend_trial', 'suspend', 'add_admin', 'remove_admin')),
  months integer,
  days integer,
  amount integer check (amount is null or amount >= 0),
  reference text,
  note text,
  target_email text
);
create index if not exists admin_actions_org_at on public.admin_actions (org_id, at desc);
alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from public, authenticated, anonymous;

/** StayOS admins only: refuses without a sign-in (the app asks again) and for everyone else. Returns the admin's email. */
create or replace function app.require_platform_admin() returns text
language plpgsql stable security definer set search_path = '' as $$
declare who text;
begin
  perform app.require_user();
  if not app.is_platform_admin() then raise exception 'not allowed'; end if;
  select u.email into who from neon_auth."user" u where u.id::text = auth.user_id();
  return lower(who);
end $$;
revoke all on function app.require_platform_admin() from public, anonymous;
grant execute on function app.require_platform_admin() to authenticated;

-- approve / extend the trial / suspend, as before, now with what was paid and a note, and recorded
drop function if exists public.admin_set_access(uuid, text, int, int);
create function public.admin_set_access(p_org uuid, p_action text, p_months int default 1, p_days int default 7,
  p_amount int default null, p_reference text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare who text := app.require_platform_admin(); n int;
begin
  if p_amount is not null and (p_amount < 0 or p_amount > 10000000) then raise exception 'the amount paid must be between ₹0 and ₹1,00,00,000'; end if;
  p_reference := nullif(btrim(p_reference), '');
  p_note := nullif(btrim(p_note), '');
  if length(p_reference) > 120 then raise exception 'keep the payment reference under 120 characters'; end if;
  if length(p_note) > 500 then raise exception 'keep the note under 500 characters'; end if;
  if p_action = 'approve' then
    if p_months not in (1, 3, 6, 12) then raise exception 'pick 1, 3, 6 or 12 months'; end if;
    -- a new period starts today, or where a still-running one ends
    update public.orgs set subscription_status = 'active',
      plan = coalesce(requested_plan, plan), billing_cycle = coalesce(requested_cycle, billing_cycle),
      current_period_end = greatest(now(), case when subscription_status = 'active' then coalesce(current_period_end, now()) else now() end) + make_interval(months => p_months),
      approval_requested_at = null, approved_at = now(), approved_by = who
    where id = p_org and not is_demo and not is_template;
  elsif p_action = 'extend_trial' then
    if p_days < 1 or p_days > 60 then raise exception 'extend by 1 to 60 days'; end if;
    update public.orgs set subscription_status = 'trialing', trial_ends_at = greatest(now(), coalesce(trial_ends_at, now())) + make_interval(days => p_days)
    where id = p_org and not is_demo and not is_template;
  elsif p_action = 'suspend' then
    update public.orgs set subscription_status = 'canceled', current_period_end = now(), trial_ends_at = least(coalesce(trial_ends_at, now()), now())
    where id = p_org and not is_demo and not is_template;
  else
    raise exception 'unknown action';
  end if;
  get diagnostics n = row_count;
  if n > 0 then
    insert into public.admin_actions (admin_email, org_id, action, months, days, amount, reference, note)
    values (who, p_org, p_action,
      case when p_action = 'approve' then p_months end, case when p_action = 'extend_trial' then p_days end,
      case when p_action = 'approve' then p_amount end, case when p_action = 'approve' then p_reference end, p_note);
  end if;
  return (select to_jsonb(o) - 'settings' from public.orgs o where o.id = p_org);
end $$;
revoke all on function public.admin_set_access(uuid, text, int, int, int, text, text) from public, anonymous;
grant execute on function public.admin_set_access(uuid, text, int, int, int, text, text) to authenticated;

/** What admins did, newest first: for one hostel, or everything. */
create or replace function public.admin_history(p_org uuid default null, p_limit int default 100) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  return coalesce((select jsonb_agg(to_jsonb(h) order by h.at desc, h.id desc) from (
    select a.id, a.at, a.admin_email, a.org_id, o.name as org_name, a.action, a.months, a.days, a.amount, a.reference, a.note, a.target_email
    from public.admin_actions a left join public.orgs o on o.id = a.org_id
    where p_org is null or a.org_id = p_org
    order by a.at desc, a.id desc
    limit least(greatest(coalesce(p_limit, 100), 1), 500)) h), '[]'::jsonb);
end $$;

/** The StayOS admins: whether each has an account yet (signed up and verified), and which one is you. */
create or replace function public.admin_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me text := app.require_platform_admin();
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
      'email', pa.email, 'added_at', pa.added_at, 'you', lower(pa.email) = me,
      'has_account', u.id is not null, 'verified', coalesce(u."emailVerified", false)) order by pa.added_at, pa.email)
    from public.platform_admins pa left join neon_auth."user" u on lower(u.email) = lower(pa.email)), '[]'::jsonb);
end $$;

create or replace function public.admin_add(p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare who text := app.require_platform_admin(); e text := lower(btrim(coalesce(p_email, '')));
begin
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 254 then raise exception 'enter a valid email address'; end if;
  if exists (select 1 from public.platform_admins where lower(email) = e) then raise exception '% is already an admin', e; end if;
  insert into public.platform_admins (email) values (e);
  insert into public.admin_actions (admin_email, action, target_email) values (who, 'add_admin', e);
  return public.admin_list();
end $$;

create or replace function public.admin_remove(p_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare who text := app.require_platform_admin(); e text := lower(btrim(coalesce(p_email, '')));
begin
  -- an admin can't remove themselves, so there is always at least one admin left
  if e = who then raise exception 'you can''t remove yourself; ask another admin'; end if;
  delete from public.platform_admins where lower(email) = e;
  if not found then raise exception '% isn''t an admin', e; end if;
  insert into public.admin_actions (admin_email, action, target_email) values (who, 'remove_admin', e);
  return public.admin_list();
end $$;

-- every hostel, as before, plus when it was last used and what it has paid
create or replace function public.admin_hostels() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_platform_admin();
  return coalesce((select jsonb_agg(to_jsonb(h) order by (h.approval_requested_at is null), h.approval_requested_at desc, h.created_at desc) from (
    select o.id, o.name, o.city, o.phone, o.owner_name, o.owner_phone, o.plan, o.billing_cycle, o.subscription_status,
      o.trial_ends_at, o.current_period_end, o.approval_requested_at, o.requested_plan, o.requested_cycle, o.approved_at, o.approved_by,
      o.created_at, app.org_active(o.id) as active, coalesce(o.settings -> 'clock' ->> 'mode', 'real') = 'demo' as sample,
      (select m.email from public.members m where m.org_id = o.id and m.role = 'owner' order by m.created_at limit 1) as owner_email,
      (select count(*) from public.members m where m.org_id = o.id)::int as members,
      (select count(*) from public.residents r where r.org_id = o.id and r.status <> 'checked_out')::int as residents,
      (select count(*) from public.beds b where b.org_id = o.id)::int as beds,
      -- the latest sign-in session of anyone in the hostel (sessions end on sign-out, so this is a lower bound)
      (select max(greatest(s."createdAt", s."updatedAt")) from neon_auth.session s join public.members m on m.user_id = s."userId"::text where m.org_id = o.id) as last_seen,
      (select max(a.at) from public.activity a where a.org_id = o.id and a.at <= now()) as last_activity,
      (select jsonb_build_object('amount', x.amount, 'reference', x.reference, 'at', x.at) from public.admin_actions x
        where x.org_id = o.id and x.action = 'approve' and x.amount is not null order by x.at desc limit 1) as last_payment,
      coalesce((select sum(x.amount) from public.admin_actions x where x.org_id = o.id and x.action = 'approve'), 0)::int as paid_total
    from public.orgs o where not o.is_demo and not o.is_template) h), '[]'::jsonb);
end $$;

revoke all on function public.admin_history(uuid, int), public.admin_list(), public.admin_add(text), public.admin_remove(text), public.admin_hostels() from public, anonymous;
grant execute on function public.admin_history(uuid, int), public.admin_list(), public.admin_add(text), public.admin_remove(text), public.admin_hostels() to authenticated;
