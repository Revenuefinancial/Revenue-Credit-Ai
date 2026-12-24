import type Stripe from "stripe";
import type { Order } from "@/lib/types";
import { safeError } from "@/lib/log-safe";

// Billing helpers shared by checkout, the Stripe webhook, the cancel flows and
// the dashboards. Done-For-You is a $99/month Stripe subscription (Dec 2026);
// older orders are one-time ("one_time" DIY, "per_round" DFY) payments.
//
// Order rows for a subscription:
//   • the row created at checkout is the subscription's "plan" row — status
//     `active` while the subscription runs, `completed` once it ends,
//     `canceled` if refunded inside the 3-day window;
//   • every monthly renewal adds one more row with status `completed`, so each
//     payment has its own amount + payment intent (revenue totals and refunds
//     keep working one row per payment).

/** True when this order means the client currently has a live plan. */
export function isPlanLive(order: Order): boolean {
  if (order.status === "active") return true;
  // Old one-time purchases stay "your plan" after they complete; a monthly
  // plan only counts while its subscription is active.
  return order.status === "completed" && order.interval !== "monthly";
}

/** True when this order is a running monthly subscription. */
export function hasLiveSubscription(order: Order): boolean {
  return order.status === "active" && order.interval === "monthly";
}

/** Payments collected so far on one subscription (refunded ones don't count). */
export function paymentsMade(orders: Order[], subscriptionId: string): number {
  return orders.filter(
    (o) => o.stripe_subscription_id === subscriptionId && isPaid(o),
  ).length;
}

/** True for any order that represents money actually collected. */
export function isPaid(order: Order): boolean {
  return order.status === "active" || order.status === "completed";
}

/**
 * The subscription id an invoice belongs to. Webhook payloads use the
 * destination's API version (ours: 2024-10-28), where it's the top-level
 * `invoice.subscription`; API 2025+ moved it to `parent.subscription_details`.
 * Read both so a later version upgrade doesn't silently break renewals.
 */
export function subscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const legacy = (invoice as unknown as {
    subscription?: string | { id: string } | null;
  }).subscription;
  const sub =
    invoice.parent?.subscription_details?.subscription ?? legacy ?? null;
  if (!sub) return null;
  return typeof sub === "string" ? sub : sub.id;
}

/** The PaymentIntent that paid an invoice, so it can be refunded later. */
export async function paymentIntentForInvoice(
  stripe: Stripe,
  invoiceId: string,
): Promise<string | null> {
  try {
    const payments = await stripe.invoicePayments.list({
      invoice: invoiceId,
      status: "paid",
      limit: 5,
    });
    for (const p of payments.data) {
      const pi = p.payment?.payment_intent;
      if (pi) return typeof pi === "string" ? pi : pi.id;
    }
  } catch (err) {
    console.error("[billing] could not look up invoice payment", invoiceId, safeError(err));
  }
  return null;
}

/** When the subscription's current paid month ends (Unix seconds → ISO). */
export function currentPeriodEnd(sub: Stripe.Subscription): string | null {
  const ends = sub.items?.data
    ?.map((i) => i.current_period_end)
    .filter((n): n is number => typeof n === "number");
  if (!ends || ends.length === 0) return null;
  return new Date(Math.min(...ends) * 1000).toISOString();
}
