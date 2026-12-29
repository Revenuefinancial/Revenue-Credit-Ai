"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe, stripeConfigured } from "@/lib/stripe";
import { PLANS } from "@/lib/config";
import {
  MANUAL_PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  isPaid,
  planSummary,
} from "@/lib/billing";
import { onCheckoutCompleted, onInvoicePaid, onSubscriptionEnded } from "@/lib/stripe-events";
import { notifyPaymentSuccess } from "@/lib/notifications";
import { safeError } from "@/lib/log-safe";
import type { Order, PaymentMethod } from "@/lib/types";

export interface BillingActionState {
  error?: string;
  message?: string;
}

async function ordersFor(userId: string): Promise<Order[]> {
  const { data } = await createAdminClient()
    .from("orders")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  return (data as Order[] | null) ?? [];
}

function refresh(userId: string) {
  revalidatePath(`/admin/${userId}`);
  revalidatePath("/admin");
}

// Records a payment collected outside the website (Cash App, Zelle, check,
// cash). Only for clients who aren't paying by card through Stripe, so a
// client is never billed twice for the same month. The first manual payment
// starts the client's plan; each later one counts toward its installments.
export async function recordManualPayment(
  userId: string,
  _prev: BillingActionState,
  formData: FormData,
): Promise<BillingActionState> {
  const admin = await requireAdmin();

  const method = String(formData.get("method") ?? "") as PaymentMethod;
  if (!MANUAL_PAYMENT_METHODS.includes(method)) {
    return { error: "Choose how the payment was made." };
  }
  const dollars = Number(String(formData.get("amount") ?? "").replace(/[$,\s]/g, ""));
  if (!Number.isFinite(dollars) || dollars <= 0 || dollars > 10000) {
    return { error: "Enter the amount received, for example 99.00." };
  }
  const amountCents = Math.round(dollars * 100);
  const dateRaw = String(formData.get("paid_on") ?? "");
  const paidOn = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? new Date(`${dateRaw}T12:00:00`) : null;
  if (!paidOn || Number.isNaN(paidOn.getTime()) || paidOn.getTime() > Date.now() + 86400000) {
    return { error: "Enter the date the payment was received (not in the future)." };
  }
  const note = String(formData.get("note") ?? "").trim().slice(0, 300) || null;

  const orders = await ordersFor(userId);
  const summary = planSummary(orders);
  if (summary.plan && !summary.manual && (summary.state === "active" || summary.state === "past_due")) {
    return {
      error:
        "This client pays by card through the website, so Stripe already collects their monthly payments. Manual payments are only for clients paying outside the website.",
    };
  }
  if (summary.state === "paid_in_full") {
    return { error: "This client's plan is already paid in full." };
  }

  const db = createAdminClient();
  const plan = PLANS.dfy;
  const startNewPlan = !summary.plan || summary.state === "refunded";
  const base = {
    user_id: userId,
    plan_id: plan.id,
    amount_cents: amountCents,
    interval: "monthly" as const,
    payment_method: method,
    payment_note: note,
    recorded_by: admin.id,
    paid_at: paidOn.toISOString(),
  };

  let planRowId: string;
  if (startNewPlan) {
    const { data, error } = await db
      .from("orders")
      .insert({ ...base, status: "active" })
      .select("id")
      .single();
    if (error || !data) {
      console.error("[billing] could not record manual payment", safeError(error));
      return { error: "Couldn't record the payment. Please try again." };
    }
    planRowId = data.id as string;
  } else {
    planRowId = summary.plan!.id;
    const { error } = await db
      .from("orders")
      .insert({ ...base, status: "completed", parent_order_id: planRowId });
    if (error) {
      console.error("[billing] could not record manual payment", safeError(error));
      return { error: "Couldn't record the payment. Please try again." };
    }
    // A manual plan that had lapsed is active again once payments resume.
    if (summary.manual && summary.plan!.status === "completed") {
      await db.from("orders").update({ status: "active", updated_at: new Date().toISOString() }).eq("id", planRowId);
    }
  }

  // Close the plan out once every installment has been collected.
  const after = planSummary(await ordersFor(userId));
  if (after.state === "paid_in_full" && after.plan?.status === "active") {
    await db.from("orders").update({ status: "completed", updated_at: new Date().toISOString() }).eq("id", planRowId);
  }

  const { data: profile } = await db.from("profiles").select("email").eq("id", userId).single();
  await notifyPaymentSuccess((profile?.email as string | null) ?? null, plan.name, {
    number: after.paymentsMade,
    total: after.installments,
    amountCents,
  });

  refresh(userId);
  return {
    message: `Recorded ${PAYMENT_METHOD_LABELS[method]} payment of $${(amountCents / 100).toFixed(2)} (payment ${after.paymentsMade}${after.installments ? ` of ${after.installments}` : ""}). The client was emailed a confirmation.`,
  };
}

// Removes a manually recorded payment entered by mistake. The row is kept
// (marked canceled with a note) so there's a record of the correction.
export async function voidManualPayment(
  userId: string,
  orderId: string,
): Promise<BillingActionState> {
  await requireAdmin();
  const orders = await ordersFor(userId);
  const order = orders.find((o) => o.id === orderId);
  if (!order || order.payment_method === "stripe" || !isPaid(order)) {
    return { error: "Only manually recorded payments can be removed here." };
  }
  if (!order.parent_order_id && orders.some((o) => o.parent_order_id === order.id && isPaid(o))) {
    return { error: "Remove this plan's later payments first, then this one." };
  }
  const db = createAdminClient();
  await db
    .from("orders")
    .update({
      status: "canceled",
      payment_note: `Removed by admin${order.payment_note ? ` (was: ${order.payment_note})` : ""}`,
      updated_at: new Date().toISOString(),
    })
    .eq("id", orderId);

  // A completed manual plan reopens if it's no longer paid in full.
  if (order.parent_order_id) {
    const after = planSummary(await ordersFor(userId));
    if (after.plan && after.manual && after.plan.status === "completed" && after.state !== "paid_in_full") {
      await db.from("orders").update({ status: "active" }).eq("id", after.plan.id);
    }
  }
  refresh(userId);
  return { message: "Payment removed." };
}

// Re-checks this client's payments with Stripe and records anything the
// website missed (for example, if a webhook didn't arrive). Safe to run any
// time: nothing is recorded twice and no emails are sent.
export async function syncWithStripe(userId: string): Promise<BillingActionState> {
  await requireAdmin();
  if (!stripeConfigured()) return { error: "Stripe isn't configured." };
  const stripe = getStripe();
  const db = createAdminClient();
  const before = await ordersFor(userId);
  const paidBefore = before.filter(isPaid).length;
  let statusChanges = 0;

  try {
    // Checkouts that were paid but never confirmed.
    for (const o of before.filter((o) => o.status === "pending" && o.stripe_checkout_session_id)) {
      const session = await stripe.checkout.sessions.retrieve(o.stripe_checkout_session_id!);
      if (session.status === "complete" && session.payment_status !== "unpaid") {
        await onCheckoutCompleted(stripe, session, { notify: false });
      }
    }

    const current = await ordersFor(userId);
    const subscriptionIds = [
      ...new Set(current.map((o) => o.stripe_subscription_id).filter((id): id is string => !!id)),
    ];
    for (const subId of subscriptionIds) {
      const invoices = await stripe.invoices.list({ subscription: subId, status: "paid", limit: 24 });
      for (const invoice of [...invoices.data].reverse()) {
        await onInvoicePaid(stripe, invoice, { notify: false });
      }

      const sub = await stripe.subscriptions.retrieve(subId);
      const planRow = current.find((o) => o.stripe_subscription_id === subId && !o.parent_order_id);
      if (!planRow) continue;
      if (["canceled", "incomplete_expired"].includes(sub.status) && planRow.status === "active") {
        await onSubscriptionEnded(sub);
        statusChanges += 1;
      } else if (["past_due", "unpaid"].includes(sub.status) && !planRow.past_due_at) {
        await db.from("orders").update({ past_due_at: new Date().toISOString() }).eq("id", planRow.id);
        statusChanges += 1;
      } else if (sub.status === "active" && planRow.past_due_at) {
        await db.from("orders").update({ past_due_at: null }).eq("id", planRow.id);
        statusChanges += 1;
      }
    }
  } catch (err) {
    console.error("[billing] stripe sync failed", safeError(err));
    return { error: "Couldn't reach Stripe. Please try again in a minute." };
  }

  const added = (await ordersFor(userId)).filter(isPaid).length - paidBefore;
  refresh(userId);
  if (added === 0 && statusChanges === 0) {
    return { message: "Everything matches Stripe. Nothing was missing." };
  }
  return {
    message: `Synced with Stripe: ${added} missing payment${added === 1 ? "" : "s"} recorded${statusChanges ? ", plan status updated" : ""}.`,
  };
}
