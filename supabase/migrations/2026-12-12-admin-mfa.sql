-- ════════════════════════════════════════════════════════════════════
-- 2026-12-12 — Admin access requires two-step verification
--
-- The app now requires admins to enter an authenticator-app code (Supabase
-- MFA, session level "aal2") before the admin area opens. This makes the
-- database agree: is_admin() is only true for an admin whose current
-- session passed two-step verification. A stolen admin password alone can no
-- longer read other clients' records through the public API.
--
-- Run AFTER the app update is deployed. Idempotent: safe to run again.
-- ════════════════════════════════════════════════════════════════════

create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
     and exists (
       select 1 from public.profiles
       where id = auth.uid() and role = 'admin'
     );
$$;

-- ════════════════════════════════════════════════════════════════════
-- If an admin loses their phone, remove their authenticator so they can set
-- up a new one at next sign-in (replace the email):
--   delete from auth.mfa_factors
--    where user_id = (select id from auth.users where email = 'ADMIN_EMAIL');
-- ════════════════════════════════════════════════════════════════════
