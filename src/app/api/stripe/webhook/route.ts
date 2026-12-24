import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { PLANS, type PlanId } from "@/lib/config";
import { notifyPaymentSuccess, notifyAdminPayment } from "@/lib/notifications";
import {
  paymentIntentForInvoice,
  subscriptionIdFromInvoice,
} from "@/lib/billing";
import type { Order } from "@/lib/types";
import { safeError } from "@/lib/log-safe";

export const runtime = "nodejs";

// Events this endpoint handles. In Stripe → Workbench → Webhooks, each
// destination (live + sandbox) must listen for all of them:
//   checkout.session.completed    — first payment; order pending → active
//   invoice.paid                  — monthly renewal; adds a paid order row
//   customer.subscription.deleted — plan ended (canceled or unpaid)
//
// Stripe needs the raw, unparsed body to verify the signature, so we read
// req.text() and never req.json() here.
export async function POST(req: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "Webhook secret not configured" },
      { status: 500 },
    );
  }

  const sig = req.headers.get("stripe-signature");
  if (!sig) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  const body = await req.text();
  const stripe = getStripe();

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, secret);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid signature";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  switch (event.type) {
    case "checkout.session.completed":
      await onCheckoutCompleted(stripe, event.data.object);
      break;
    case "invoice.paid":
      await onInvoicePaid(stripe, event.data.object);
      break;
    case "customer.subscription.deleted":
      await onSubscriptionEnded(event.data.object);
      break;
  }

  return NextResponse.json({ received: true });
}

// First payment (one-time or the first month of a subscription).
async function onCheckoutCompleted(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
) {
  const admin = createAdminClient();
  const planId = session.metadata?.plan_id as PlanId | undefined;
  const planName = (planId && PLANS[planId]?.name) || "your plan";

  const subscriptionId =
    typeof session.subscription === "string"
      ? session.subscription
      : (session.subscription?.id ?? null);

  // Subscription checkouts have no payment_intent on the session; the first
  // month is paid through the subscription's first invoice.
  let paymentIntentId =
    typeof session.payment_intent === "string" ? session.payment_intent : null;
  if (!paymentIntentId && session.invoice) {
    const invoiceId =
      typeof session.invoice === "string" ? session.invoice : session.invoice.id;
    paymentIntentId = await paymentIntentForInvoice(stripe, invoiceId);
  }

  await admin
    .from("orders")
    .update({
      status: "active",
      stripe_customer_id:
        typeof session.customer === "string"
          ? session.customer
          : (session.customer?.id ?? null),
      stripe_subscription_id: subscriptionId,
      stripe_payment_intent_id: paymentIntentId,
      updated_at: new Date().toISOString(),
    })
    .eq("stripe_checkout_session_id", session.id);

  const email = session.customer_details?.email ?? session.customer_email;
  await notifyPaymentSuccess(email ?? null, planName);
  await notifyAdminPayment(email ?? null, planName);
}

// Monthly renewal: record the payment as its own order row so revenue totals
// and refunds stay one row per payment. The first invoice is already covered
// by checkout.session.completed, so only renewal cycles are recorded here.
async function onInvoicePaid(stripe: Stripe, invoice: Stripe.Invoice) {
  if (invoice.billing_reason !== "subscription_cycle") return;
  const subscriptionId = subscriptionIdFromInvoice(invoice);
  if (!subscriptionId) return;

  const admin = createAdminClient();
  const { data } = await admin
    .from("orders")
    .select("*")
    .eq("stripe_subscription_id", subscriptionId)
    .order("created_at", { ascending: true });
  const rows = (data as Order[] | null) ?? [];
  const planRow = rows[0];
  if (!planRow) {
    console.error("[webhook] renewal for unknown subscription", subscriptionId);
    return;
  }

  const paymentIntentId = invoice.id
    ? await paymentIntentForInvoice(stripe, invoice.id)
    : null;
  // Stripe can deliver the same event more than once — record it only once.
  if (paymentIntentId && rows.some((r) => r.stripe_payment_intent_id === paymentIntentId)) {
    return;
  }

  await admin.from("orders").insert({
    user_id: planRow.user_id,
    plan_id: planRow.plan_id,
    status: "completed",
    amount_cents: invoice.amount_paid,
    interval: "monthly",
    stripe_customer_id: planRow.stripe_customer_id,
    stripe_subscription_id: subscriptionId,
    stripe_payment_intent_id: paymentIntentId,
  });

  // Fixed-length plan: once the last installment is paid, end the
  // subscription when this month runs out so there's never another charge.
  const installments = PLANS[planRow.plan_id]?.installments;
  const paidSoFar =
    rows.filter((r) => r.status === "active" || r.status === "completed")
      .length + 1;
  if (installments && paidSoFar >= installments) {
    try {
      await stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true,
      });
    } catch (err) {
      console.error("[webhook] could not schedule end of billing", subscriptionId, safeError(err));
    }
  }

  const planName = PLANS[planRow.plan_id]?.name ?? "your plan";
  const email = invoice.customer_email ?? null;
  await notifyPaymentSuccess(email, planName);
  await notifyAdminPayment(email, planName);
}

// The subscription is over (client canceled and the paid month ran out, or
// Stripe gave up on a failed payment). A plan refunded in the 3-day window is
// already `canceled`, so only a still-active plan row is closed out.
async function onSubscriptionEnded(sub: Stripe.Subscription) {
  const admin = createAdminClient();
  await admin
    .from("orders")
    .update({ status: "completed", updated_at: new Date().toISOString() })
    .eq("stripe_subscription_id", sub.id)
    .eq("status", "active");
}
