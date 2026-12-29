import type Stripe from "stripe";
import type { Order, PaymentMethod } from "@/lib/types";
import { PLANS } from "@/lib/config";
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

// ── Payment tracking (admin billing view + client payment history) ─────

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  stripe: "Card (website)",
  cash_app: "Cash App",
  zelle: "Zelle",
  check: "Check",
  cash: "Cash",
  other: "Other",
};

export const MANUAL_PAYMENT_METHODS: PaymentMethod[] = [
  "cash_app",
  "zelle",
  "check",
  "cash",
  "other",
];

export type PlanState =
  | "not_enrolled" // no monthly plan yet
  | "active" // being paid
  | "past_due" // Stripe is retrying a failed charge
  | "paid_in_full" // all installments collected
  | "ended" // stopped before all installments (canceled or unpaid)
  | "refunded"; // canceled inside the 3-day window

export interface PlanSummary {
  state: PlanState;
  plan: Order | null;
  /** Paid payments on the current plan, oldest first (plan row included). */
  payments: Order[];
  paymentsMade: number;
  installments: number | null;
  totalPaidCents: number;
  /** What's left of the plan total; null when not enrolled or refunded. */
  balanceCents: number | null;
  /** True when payments are collected outside Stripe (recorded by an admin). */
  manual: boolean;
  enrolledAt: string | null;
}

/** When a payment was received (falls back to when it was recorded). */
export function paidDate(o: Order): string {
  return o.paid_at ?? o.created_at;
}

/**
 * Summarizes a client's current monthly plan from their orders: status,
 * payments made, total paid and remaining balance. A plan row is a monthly
 * order with no parent; its payments are the plan row plus its children.
 */
export function planSummary(orders: Order[]): PlanSummary {
  const monthly = orders
    .filter((o) => o.interval === "monthly" && o.status !== "pending")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const planRows = monthly.filter((o) => !o.parent_order_id);
  const plan = planRows[planRows.length - 1] ?? null;

  if (!plan) {
    return {
      state: "not_enrolled",
      plan: null,
      payments: [],
      paymentsMade: 0,
      installments: PLANS.dfy.installments ?? null,
      totalPaidCents: 0,
      balanceCents: null,
      manual: false,
      enrolledAt: null,
    };
  }

  const installments = PLANS[plan.plan_id]?.installments ?? null;
  const payments = monthly
    .filter((o) => (o.id === plan.id || o.parent_order_id === plan.id) && isPaid(o))
    .sort((a, b) => paidDate(a).localeCompare(paidDate(b)));
  const totalPaidCents = payments.reduce((sum, o) => sum + (o.amount_cents ?? 0), 0);
  const planTotal =
    installments !== null ? installments * PLANS[plan.plan_id].amountCents : null;

  let state: PlanState;
  if (plan.status === "canceled") state = "refunded";
  else if (installments !== null && payments.length >= installments) state = "paid_in_full";
  else if (plan.status === "active") state = plan.past_due_at ? "past_due" : "active";
  else state = "ended";

  return {
    state,
    plan,
    payments,
    paymentsMade: payments.length,
    installments,
    totalPaidCents,
    balanceCents:
      state === "refunded" || planTotal === null
        ? null
        : Math.max(0, planTotal - totalPaidCents),
    manual: plan.payment_method !== "stripe",
    enrolledAt: plan.paid_at ?? plan.created_at,
  };
}

export const PLAN_STATE_LABELS: Record<PlanState, string> = {
  not_enrolled: "Not enrolled",
  active: "Active",
  past_due: "Past due",
  paid_in_full: "Paid in full",
  ended: "Ended early",
  refunded: "Refunded",
};

export function formatCents(cents: number | null | undefined): string {
  return `$${((cents ?? 0) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
