-- ════════════════════════════════════════════════════════════════════
-- Migration: Done-For-You monthly subscription (2026-12-05)
-- Allows orders.interval = 'monthly' and indexes the Stripe subscription id
-- (used by the webhook to record each monthly renewal and cancellation).
-- Idempotent — safe to run once in the Supabase SQL Editor.
-- ════════════════════════════════════════════════════════════════════

alter table public.orders drop constraint if exists orders_interval_check;
alter table public.orders
  add constraint orders_interval_check
  check (interval in ('one_time', 'per_round', 'monthly'));

create index if not exists orders_stripe_subscription_id_idx
  on public.orders (stripe_subscription_id);
