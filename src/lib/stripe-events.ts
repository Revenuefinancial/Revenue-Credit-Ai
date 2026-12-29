// Stripe event handlers shared by the webhook (/api/stripe/webhook) and the
// admin "Sync with Stripe" action, so a missed webhook can be replayed safely.
// Every handler is idempotent: running it twice records nothing twice.

import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { PLANS, type PlanId } from "@/lib/config";
import {
  notifyPaymentSuccess,
  notifyAdminPayment,
  notifyPaymentReminder,
  notifyPaymentFailed,
  notifyAdminPaymentFailed,
  notifyAdminDuplicateCharge,
} from "@/lib/notifications";
import {
  paymentIntentForInvoice,
  subscriptionIdFromInvoice,
  isPaid,
} from "@/lib/billing";
import type { Order } from "@/lib/types";
import { safeError } from "@/lib/log-safe";

const nowIso = () => new Date().toISOString();

function invoiceIdOf(session: Stripe.Checkout.Session): string | null {
  if (!session.invoice) return null;
  return typeof session.invoice === "string" ? session.invoice : session.invoice.id;
}

/** All orders for one subscription, oldest first; the first is the plan row. */
async function subscriptionOrders(subscriptionId: string): Promise<Order[]> {
  const { data } = await createAdminClient()
    .from("orders")
    .select("*")
    .eq("stripe_subscription_id", subscriptionId)
    .order("created_at", { ascending: true });
  return (data as Order[] | null) ?? [];
}

// First payment (one-time or the first month of a subscription).
export interface HandlerOptions {
  /** Send client/admin emails (off when the admin re-syncs past payments). */
  notify?: boolean;
}

export async function onCheckoutCompleted(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  { notify = true }: HandlerOptions = {},
) {
  const admin = createAdminClient();
  const planId = session.metadata?.plan_id as PlanId | undefined;
  const plan = planId ? PLANS[planId] : undefined;
  const planName = plan?.name || "your plan";

  const subscriptionId =
    typeof session.subscription === "string"
      ? session.subscription
      : (session.subscription?.id ?? null);
  const invoiceId = invoiceIdOf(session);

  // Subscription checkouts have no payment_intent on the session; the first
  // month is paid through the subscription's first invoice.
  let paymentIntentId =
    typeof session.payment_intent === "string" ? session.payment_intent : null;
  if (!paymentIntentId && invoiceId) {
    paymentIntentId = await paymentIntentForInvoice(stripe, invoiceId);
  }

  // Only a still-pending order is activated, so a repeated delivery of this
  // event doesn't update or email twice.
  const { data: updated } = await admin
    .from("orders")
    .update({
      status: "active",
      payment_method: "stripe",
      paid_at: nowIso(),
      stripe_customer_id:
        typeof session.customer === "string"
          ? session.customer
          : (session.customer?.id ?? null),
      stripe_subscription_id: subscriptionId,
      stripe_payment_intent_id: paymentIntentId,
      stripe_invoice_id: invoiceId,
      updated_at: nowIso(),
    })
    .eq("stripe_checkout_session_id", session.id)
    .eq("status", "pending")
    .select("*");
  const order = ((updated as Order[] | null) ?? [])[0];
  if (!order) return;

  const email = session.customer_details?.email ?? session.customer_email ?? null;

  // Duplicate-charge guard: if this client already had a running monthly
  // plan (two checkouts finished in parallel tabs), cancel the new
  // subscription and refund it right away.
  if (subscriptionId) {
    const { data: others } = await admin
      .from("orders")
      .select("*")
      .eq("user_id", order.user_id)
      .eq("interval", "monthly")
      .eq("status", "active")
      .neq("id", order.id);
    const otherPlans = ((others as Order[] | null) ?? []).filter((o) => !o.parent_order_id);
    if (otherPlans.length > 0) {
      await reverseDuplicate(stripe, order, subscriptionId, paymentIntentId);
      if (notify) await notifyAdminDuplicateCharge(email);
      return;
    }
  }

  const progress = plan?.installments
    ? { number: 1, total: plan.installments, amountCents: plan.amountCents }
    : undefined;
  if (!notify) return;
  await notifyPaymentSuccess(email, planName, progress);
  await notifyAdminPayment(email, planName);
}

async function reverseDuplicate(
  stripe: Stripe,
  order: Order,
  subscriptionId: string,
  paymentIntentId: string | null,
) {
  try {
    await stripe.subscriptions.cancel(subscriptionId);
  } catch (err) {
    console.error("[webhook] could not cancel duplicate subscription", safeError(err));
  }
  if (paymentIntentId) {
    try {
      await stripe.refunds.create(
        { payment_intent: paymentIntentId },
        { idempotencyKey: `duplicate-refund-${paymentIntentId}` },
      );
    } catch (err) {
      console.error("[webhook] could not refund duplicate charge", safeError(err));
    }
  }
  await createAdminClient()
    .from("orders")
    .update({ status: "canceled", payment_note: "Duplicate plan — refunded automatically", updated_at: nowIso() })
    .eq("id", order.id);
}

// A paid subscription invoice. The first one is recorded by
// checkout.session.completed; each monthly renewal becomes its own order row
// (one row per payment keeps revenue totals and refunds simple).
export async function onInvoicePaid(
  stripe: Stripe,
  invoice: Stripe.Invoice,
  { notify = true }: HandlerOptions = {},
) {
  const subscriptionId = subscriptionIdFromInvoice(invoice);
  if (!subscriptionId) return;
  const admin = createAdminClient();
  const rows = await subscriptionOrders(subscriptionId);
  const planRow = rows[0];
  if (!planRow) {
    console.error("[webhook] payment for unknown subscription", subscriptionId);
    return;
  }

  // Any successful payment clears a past-due flag.
  if (planRow.past_due_at) {
    await admin.from("orders").update({ past_due_at: null, updated_at: nowIso() }).eq("id", planRow.id);
  }

  if (invoice.billing_reason !== "subscription_cycle") {
    // First invoice: make sure the plan row knows which invoice paid it.
    if (invoice.id && !planRow.stripe_invoice_id) {
      await admin.from("orders").update({ stripe_invoice_id: invoice.id }).eq("id", planRow.id);
    }
    return;
  }
  if (!invoice.id || rows.some((r) => r.stripe_invoice_id === invoice.id)) return;

  const paymentIntentId = await paymentIntentForInvoice(stripe, invoice.id);
  const samePayment = paymentIntentId
    ? rows.find((r) => r.stripe_payment_intent_id === paymentIntentId)
    : undefined;
  if (samePayment) {
    // Recorded before invoice ids were stored — remember it now.
    if (!samePayment.stripe_invoice_id) {
      await admin.from("orders").update({ stripe_invoice_id: invoice.id }).eq("id", samePayment.id);
    }
    return;
  }

  // The unique index on stripe_invoice_id stops a parallel delivery from
  // inserting the same payment twice; that insert fails and we stop here.
  const { error } = await admin.from("orders").insert({
    user_id: planRow.user_id,
    plan_id: planRow.plan_id,
    status: "completed",
    amount_cents: invoice.amount_paid,
    interval: "monthly",
    payment_method: "stripe",
    paid_at: nowIso(),
    stripe_customer_id: planRow.stripe_customer_id,
    stripe_subscription_id: subscriptionId,
    stripe_payment_intent_id: paymentIntentId,
    stripe_invoice_id: invoice.id,
    parent_order_id: planRow.id,
  });
  if (error) return;

  // Fixed-length plan: once the last installment is paid, end the
  // subscription when this month runs out so there's never another charge.
  const installments = PLANS[planRow.plan_id]?.installments;
  const paidSoFar = rows.filter(isPaid).length + 1;
  if (installments && paidSoFar >= installments) {
    try {
      await stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true,
      });
    } catch (err) {
      console.error("[webhook] could not schedule end of billing", subscriptionId, safeError(err));
    }
  }

  if (!notify) return;
  const planName = PLANS[planRow.plan_id]?.name ?? "your plan";
  const email = invoice.customer_email ?? null;
  await notifyPaymentSuccess(email, planName, {
    number: paidSoFar,
    total: installments ?? null,
    amountCents: invoice.amount_paid,
  });
  await notifyAdminPayment(email, planName);
}

// A monthly charge failed. Stripe retries on its own schedule; the plan is
// flagged past due and both the client and admin are told once (not on every
// retry).
export async function onInvoiceFailed(invoice: Stripe.Invoice) {
  const subscriptionId = subscriptionIdFromInvoice(invoice);
  if (!subscriptionId) return;
  const planRow = (await subscriptionOrders(subscriptionId))[0];
  if (!planRow || planRow.status !== "active" || planRow.past_due_at) return;

  await createAdminClient()
    .from("orders")
    .update({ past_due_at: nowIso(), updated_at: nowIso() })
    .eq("id", planRow.id);

  const planName = PLANS[planRow.plan_id]?.name ?? "your plan";
  const email = invoice.customer_email ?? null;
  await notifyPaymentFailed(email, planName);
  await notifyAdminPaymentFailed(email, planName);
}

// A few days before each renewal (the number of days is set in Stripe →
// Billing settings → "Upcoming renewal events"), remind the client.
export async function onInvoiceUpcoming(invoice: Stripe.Invoice) {
  const subscriptionId = subscriptionIdFromInvoice(invoice);
  if (!subscriptionId) return;
  const rows = await subscriptionOrders(subscriptionId);
  const planRow = rows[0];
  if (!planRow || planRow.status !== "active") return;

  const installments = PLANS[planRow.plan_id]?.installments ?? null;
  const paid = rows.filter(isPaid).length;
  if (installments && paid >= installments) return; // nothing more to charge

  const chargeAt = invoice.next_payment_attempt ?? invoice.period_end ?? null;
  await notifyPaymentReminder(
    invoice.customer_email ?? null,
    PLANS[planRow.plan_id]?.name ?? "your plan",
    { number: paid + 1, total: installments, amountCents: invoice.amount_due },
    chargeAt ? new Date(chargeAt * 1000).toISOString() : null,
  );
}

// The subscription is over (client canceled and the paid month ran out, or
// Stripe gave up on a failed payment). A plan refunded in the 3-day window is
// already `canceled`, so only a still-active plan row is closed out.
export async function onSubscriptionEnded(sub: Stripe.Subscription) {
  await createAdminClient()
    .from("orders")
    .update({ status: "completed", past_due_at: null, updated_at: nowIso() })
    .eq("stripe_subscription_id", sub.id)
    .eq("status", "active");
}
