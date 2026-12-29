-- Revenue Credit AI — security review (read-only; changes nothing)
-- Every row should show ok = true. Anything false needs a look.
with checks as (
  -- 1. Row Level Security is on for every app table
  select 'RLS on: ' || c.relname as check_name,
         c.relrowsecurity as ok
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r'
  union all
  -- 2. Storage buckets are private
  select 'Bucket private: ' || id, not public from storage.buckets
  union all
  -- 3. Upload buckets limit size and file type
  select 'Bucket limits: ' || id,
         file_size_limit is not null and allowed_mime_types is not null
    from storage.buckets
  union all
  -- 4. Clients cannot write protected columns
  select 'Clients cannot change profiles.role',
         not has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE')
  union all
  select 'Clients cannot edit agreements',
         not has_table_privilege('authenticated', 'public.agreements', 'UPDATE')
         and not has_table_privilege('authenticated', 'public.agreements', 'INSERT')
  union all
  select 'Clients cannot approve verification documents',
         not has_column_privilege('authenticated', 'public.verification_documents', 'status', 'UPDATE')
         and not has_column_privilege('authenticated', 'public.verification_documents', 'status', 'INSERT')
  union all
  select 'Clients cannot write orders',
         not has_table_privilege('authenticated', 'public.orders', 'INSERT')
         and not has_table_privilege('authenticated', 'public.orders', 'UPDATE')
  union all
  -- 5. Anonymous visitors cannot write anything
  select 'No anonymous writes: ' || table_name, false
    from information_schema.role_table_grants
   where grantee = 'anon' and table_schema = 'public'
     and privilege_type in ('INSERT', 'UPDATE', 'DELETE')
  union all
  -- 6. Admin checks require two-step verification
  select 'is_admin() requires two-step verification',
         pg_get_functiondef('public.is_admin'::regproc) like '%aal2%'
  union all
  -- 7. Security-definer functions pin their search_path
  select 'search_path pinned: ' || p.proname,
         coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
)
select check_name, ok from checks order by ok, check_name;

-- Admin accounts (should only be people you added on purpose):
select p.email, p.created_at,
       exists (select 1 from auth.mfa_factors f
                where f.user_id = p.id and f.status = 'verified') as has_two_step
  from public.profiles p
 where p.role = 'admin'
 order by p.created_at;
