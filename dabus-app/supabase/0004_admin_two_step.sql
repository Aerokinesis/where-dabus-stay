-- Two-step sign-in for the admin: admin powers only work in a session that
-- has also entered a code from an authenticator app.
--
-- Run this once in the Supabase SQL editor AFTER 0003_storage_owner_policies.sql
-- (Dashboard -> SQL Editor -> New query -> paste -> Run). Safe to re-run.
--
-- BEFORE running it: deploy the /admin version that asks for the code, so you
-- can set up your authenticator app. Until you have, the database treats your
-- account as having no access at all (you can still sign in and set it up).
--
-- How it works: Supabase marks every session with an assurance level in its
-- login token — "aal1" after a password, "aal2" after a password AND a valid
-- authenticator code. The admin role now counts only at aal2, so a stolen
-- password alone can't delete posts, change roles or touch photos. At aal1 the
-- admin account gets nothing (not even editor powers).
--
-- Editors are unchanged: password only.
--
-- Lost your phone? Remove your authenticator in the SQL editor, then sign in
-- and set up a new one:
--   delete from auth.mfa_factors
--   where user_id = (select id from auth.users where email = 'you@example.com');

-- True when this session has passed two-step sign-in.
create or replace function public.session_is_aal2()
returns boolean
language sql
stable
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

create or replace function public.is_admin()
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select public.session_is_aal2() and exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- Editors as before; the admin only once two-step sign-in is done.
create or replace function public.is_editor()
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and (role = 'editor' or (role = 'admin' and public.session_is_aal2()))
  );
$$;
