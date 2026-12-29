-- ════════════════════════════════════════════════════════════════════
-- 2026-12-29 — Payment tracking + encrypted identity documents
--
-- orders:
--   payment_method   how a payment was collected (stripe, cash_app, zelle…)
--   payment_note     admin note on a manually recorded payment
--   recorded_by      admin who recorded a manual payment
--   paid_at          when the money was received (defaults to now)
--   stripe_invoice_id  the Stripe invoice a payment came from — unique, so a
--                    webhook delivered twice or a re-sync can't record the
--                    same payment twice
--   parent_order_id  monthly payments point at their plan row (the first
--                    payment); the plan row itself has none
--   past_due_at      set on a plan row while Stripe is retrying a failed charge
--
-- verification_documents:
--   encrypted / mime_type  files are now encrypted by the app before storage
--
-- document_access_log: who viewed or downloaded an identity document, when.
--
-- Run AFTER the app update is deployed. Idempotent: safe to run again.
-- ════════════════════════════════════════════════════════════════════

begin;

-- ── orders ──────────────────────────────────────────────────────────
alter table public.orders
  add column if not exists payment_method    text not null default 'stripe',
  add column if not exists payment_note      text,
  add column if not exists recorded_by       uuid references public.profiles (id),
  add column if not exists paid_at           timestamptz,
  add column if not exists stripe_invoice_id text,
  add column if not exists parent_order_id   uuid references public.orders (id) on delete set null,
  add column if not exists past_due_at       timestamptz;

alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders add constraint orders_payment_method_check
  check (payment_method in ('stripe', 'cash_app', 'zelle', 'check', 'cash', 'other'));

create unique index if not exists orders_stripe_invoice_id_key
  on public.orders (stripe_invoice_id) where stripe_invoice_id is not null;
create unique index if not exists orders_checkout_session_key
  on public.orders (stripe_checkout_session_id) where stripe_checkout_session_id is not null;
create index if not exists orders_parent_order_id_idx on public.orders (parent_order_id);

-- Backfill: existing monthly renewals point at their subscription's plan row
-- (the earliest order for that subscription); paid_at = when it was recorded.
update public.orders o
   set parent_order_id = p.id
  from (
    select distinct on (stripe_subscription_id) id, stripe_subscription_id
      from public.orders
     where stripe_subscription_id is not null
     order by stripe_subscription_id, created_at asc
  ) p
 where o.stripe_subscription_id = p.stripe_subscription_id
   and o.id <> p.id
   and o.parent_order_id is null;

update public.orders
   set paid_at = created_at
 where paid_at is null and status in ('active', 'completed', 'canceled');

-- ── verification_documents ─────────────────────────────────────────
alter table public.verification_documents
  add column if not exists encrypted boolean not null default false,
  add column if not exists mime_type text;

-- Clients may set these two on their own uploads (see 2026-12-09 lockdown).
grant insert (encrypted, mime_type) on public.verification_documents to authenticated;

-- ── document_access_log ────────────────────────────────────────────
create table if not exists public.document_access_log (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.verification_documents (id) on delete cascade,
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  actor_id     uuid references public.profiles (id) on delete set null,
  actor_role   text not null check (actor_role in ('client', 'admin')),
  action       text not null check (action in ('view', 'download')),
  created_at   timestamptz not null default now()
);
create index if not exists document_access_log_document_idx
  on public.document_access_log (document_id, created_at desc);

-- Server-only: RLS on with no policies, and no client privileges.
alter table public.document_access_log enable row level security;
revoke all on public.document_access_log from anon, authenticated;

commit;
