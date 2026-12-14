-- The StayOS admin page asks am_platform_admin() as it opens. A request that reaches the database before the
-- caller's sign-in is applied has no identity, and the answer used to be "no", so a real admin was told
-- "StayOS admins only". Now it refuses to answer without an identity (auth_not_ready), like my_memberships and
-- org_snapshot, and the app asks again.

create or replace function public.am_platform_admin() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_user();
  return app.is_platform_admin();
end $$;
revoke all on function public.am_platform_admin() from public, anonymous;
grant execute on function public.am_platform_admin() to authenticated;
