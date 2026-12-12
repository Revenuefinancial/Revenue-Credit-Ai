-- ════════════════════════════════════════════════════════════════════
-- 2026-12-09 — Database access lockdown
--
-- Problem: signed-in clients could write protected fields on their own
-- rows straight through the public API (the anon key ships in every page):
--   • profiles.role          → make themselves an admin (sees all PII)
--   • agreements.*           → push back their own cancellation deadline
--   • verification_documents → mark their own ID documents "approved"
--   • credit_reports.status  → mark their own report "reviewed"
--
-- Fix:
--   1. Remove every write privilege from the anon/authenticated roles.
--   2. Grant back ONLY the exact columns the app lets a client write.
--   3. Tighten RLS so client inserts must belong to them (row + file path).
--   4. Agreements are written by the server only (service role).
--   5. Upload buckets reject wrong file types and files over 10 MB.
--
-- Admin screens, the Stripe webhook and other server code use the
-- service-role key, which is not affected by any of this.
-- Idempotent: safe to run more than once.
-- ════════════════════════════════════════════════════════════════════

begin;

-- ── 1. No client writes anywhere by default ─────────────────────────
revoke insert, update, delete, truncate on
  public.profiles,
  public.orders,
  public.credit_reports,
  public.dispute_letters,
  public.letter_drafts,
  public.dispute_items,
  public.score_history,
  public.agreements,
  public.verification_documents
from anon, authenticated;

-- ── 2. profiles: a client may edit only their name, phone, address ──
grant update (full_name, phone, mailing_address) on public.profiles to authenticated;

drop policy if exists "profiles: update own or admin" on public.profiles;
drop policy if exists "profiles: insert own"          on public.profiles;
drop policy if exists "profiles: update own"          on public.profiles;
create policy "profiles: update own" on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());
-- Profile rows are created by the handle_new_user() trigger (security definer).

-- ── 3. credit_reports: client uploads a new report, nothing else ────
grant insert (user_id, file_path, file_name, file_size) on public.credit_reports to authenticated;

drop policy if exists "credit_reports: insert own"          on public.credit_reports;
drop policy if exists "credit_reports: update own or admin" on public.credit_reports;
create policy "credit_reports: insert own" on public.credit_reports
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and file_path like auth.uid()::text || '/%'
  );

-- ── 4. verification_documents: upload only; review is admin-only ───
grant insert (user_id, category, doc_type, file_path, file_name, file_size)
  on public.verification_documents to authenticated;

drop policy if exists "verification_documents: insert own"          on public.verification_documents;
drop policy if exists "verification_documents: update own or admin" on public.verification_documents;
create policy "verification_documents: insert own" on public.verification_documents
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and file_path like auth.uid()::text || '/%'
  );

-- ── 5. score_history: client logs a score for themselves ────────────
grant insert (user_id, bureau, score, source) on public.score_history to authenticated;

drop policy if exists "score_history: insert own"  on public.score_history;
drop policy if exists "score_history: admin write" on public.score_history;
create policy "score_history: insert own" on public.score_history
  for insert to authenticated
  with check (user_id = auth.uid() and source = 'smartcredit');

-- ── 6. agreements: server-only writes (signing and cancelling) ──────
drop policy if exists "agreements: insert own"          on public.agreements;
drop policy if exists "agreements: update own or admin" on public.agreements;

-- ── 7. Admin-only tables: the old "admin write" policies are no longer
--       needed (admin code uses the service role) and the table grants are
--       revoked above, so drop them to keep the rules easy to read.
drop policy if exists "dispute_letters: admin write" on public.dispute_letters;
drop policy if exists "letter_drafts: admin write"   on public.letter_drafts;
drop policy if exists "dispute_items: admin write"   on public.dispute_items;

-- ── 8. Upload buckets: enforce type and size at the storage layer ───
update storage.buckets
   set file_size_limit    = 10485760,  -- 10 MB
       allowed_mime_types = array['application/pdf', 'image/png', 'image/jpeg', 'image/jpg']
 where id in ('credit-reports', 'verification-documents', 'dispute-letters');

commit;

-- ════════════════════════════════════════════════════════════════════
-- AFTER RUNNING — check the results (read-only):
--
-- a) Admin accounts. Anyone listed here who is NOT Joseph (or another
--    staff member you set up) should be set back to 'client':
--      select id, email, role, created_at from public.profiles where role = 'admin';
--
-- b) Client write privileges that remain (expect only the columns above):
--      select table_name, column_name, privilege_type
--        from information_schema.column_privileges
--       where grantee = 'authenticated' and table_schema = 'public'
--         and privilege_type in ('INSERT', 'UPDATE')
--       order by 1, 3, 2;
--
-- c) Any agreement deadline more than 7 days after signing (should be none):
--      select user_id, accepted_at, cancellation_deadline from public.agreements
--       where cancellation_deadline > accepted_at + interval '7 days';
--
-- d) Documents marked approved without an admin reviewer (should be none):
--      select id, user_id, category, status from public.verification_documents
--       where status <> 'pending' and reviewed_by is null;
-- ════════════════════════════════════════════════════════════════════
