"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/stripe";
import type { Agreement, Order } from "@/lib/types";
import { paymentIntentForInvoice } from "@/lib/billing";
import { requireUser } from "@/lib/auth";
import { notifyAdminAgreementSigned, notifyAdminRefundNeeded } from "@/lib/notifications";
import {
  AGREEMENT_VERSION,
  REQUIRED_KINDS,
  agreementStatus,
  cancellationDeadline,
} from "@/lib/compliance";
import { safeError } from "@/lib/log-safe";

export interface AgreementState {
  error?: string;
  message?: string;
}

// Best-effort client IP for the audit trail. Vercel sets x-forwarded-for.
async function clientIp(): Promise<string | null> {
  const h = await headers();
  const fwd = h.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return h.get("x-real-ip");
}

// Records the consumer's acceptance of BOTH required artifacts (the CROA
// disclosure + the service agreement) in one signing event, with a typed
// signature and the 3-business-day cancellation deadline stamped on each row.
// This must happen BEFORE any paid service — checkout is gated on it.
export async function acceptAgreement(
  _prev: AgreementState,
  formData: FormData,
): Promise<AgreementState> {
  const user = await requireUser();

  const fullName = (formData.get("full_name") as string | null)?.trim() || "";
  const ackDisclosure = formData.get("ack_disclosure") === "on";
  const ackContract = formData.get("ack_contract") === "on";

  if (fullName.length < 2) {
    return { error: "Type your full legal name to sign." };
  }
  if (!ackDisclosure || !ackContract) {
    return {
      error: "Please confirm you have read both the disclosure and the agreement.",
    };
  }

  const now = new Date();
  const deadline = cancellationDeadline(now);
  const ip = await clientIp();

  const rows = REQUIRED_KINDS.map((kind) => ({
    user_id: user.id,
    kind,
    version: AGREEMENT_VERSION,
    full_name: fullName,
    accepted_at: now.toISOString(),
    cancellation_deadline: deadline.toISOString(),
    ip,
  }));

  // Written with the service role: clients have no direct write access to
  // agreements, so the deadline and timestamps can only come from this code.
  const { error } = await createAdminClient().from("agreements").insert(rows);
  if (error) {
    console.error("[agreement] could not record acceptance", safeError(error));
    return { error: "We couldn't record your signature. Please try again." };
  }

  await notifyAdminAgreementSigned(user.email ?? null, fullName);

  revalidatePath("/agreement");
  revalidatePath("/dashboard");
  return {
    message:
      "Agreement signed. You can cancel free of charge until the deadline shown on your dashboard.",
  };
}

// Honors the consumer's 3-business-day right to cancel. Stamps canceled_at on
// every current-version acceptance row (server-side, scoped to this user),
// then fully refunds anything they've paid. Cards are charged at checkout, so
// a cancellation inside the window must hand the money back automatically.
export async function cancelAgreement(): Promise<AgreementState> {
  const user = await requireUser();
  const supabase = await createClient();

  // Only inside the window — the server action is callable directly, and it
  // now issues refunds, so the UI hiding the button isn't enough.
  const { data: rows } = await supabase
    .from("agreements")
    .select("*")
    .eq("user_id", user.id);
  const status = agreementStatus((rows as Agreement[] | null) ?? null);
  if (!status.cancelable) {
    return {
      error:
        "Your 3-business-day cancellation window has passed. You can still cancel your monthly plan from your dashboard to stop future charges.",
    };
  }

  const { error } = await createAdminClient()
    .from("agreements")
    .update({ canceled_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .eq("version", AGREEMENT_VERSION)
    .is("canceled_at", null);
  if (error) {
    console.error("[cancel] could not record cancellation", safeError(error));
    return { error: "We couldn't process your cancellation. Please try again or contact support." };
  }

  const refund = await refundPaidOrders(user.id, status.acceptedAt);
  if (refund.failed > 0) {
    await notifyAdminRefundNeeded(user.email ?? null, refund.failed);
  }

  revalidatePath("/agreement");
  revalidatePath("/dashboard");
  revalidatePath("/admin");
  if (refund.failed > 0) {
    return {
      message:
        "Your agreement has been canceled. We couldn't process your refund automatically — our team has been alerted and will refund you in full.",
    };
  }
  return {
    message:
      refund.refunded > 0
        ? "Your agreement has been canceled and your payment has been refunded in full. Refunds usually reach your card in 5–10 business days."
        : "Your agreement has been canceled. You have not been charged.",
  };
}

// Full refund of every payment made since this agreement was signed, marking
// each order canceled, then ends any monthly subscription so the client is
// never charged again. Payments from before this signing (e.g. a client who
// re-signed an updated agreement) are not part of this cancellation.
// The idempotency key makes a double-click or retry safe: Stripe returns the
// original refund instead of issuing a second one.
async function refundPaidOrders(
  userId: string,
  signedAt: string | null,
): Promise<{ refunded: number; failed: number }> {
  const admin = createAdminClient();
  const stripe = getStripe();
  let query = admin
    .from("orders")
    .select("*")
    .eq("user_id", userId)
    .in("status", ["active", "completed"]);
  if (signedAt) query = query.gte("created_at", signedAt);
  const { data } = await query;
  const paid = (data as Order[] | null) ?? [];

  let refunded = 0;
  let failed = 0;
  const subscriptions = new Set<string>();
  for (const order of paid) {
    if (order.stripe_subscription_id) subscriptions.add(order.stripe_subscription_id);
    // Payments recorded by hand (Cash App, Zelle…) are refunded by the team.
    if (order.payment_method && order.payment_method !== "stripe") {
      failed += 1;
      continue;
    }

    let paymentIntentId = order.stripe_payment_intent_id;
    // A subscription's first payment can arrive without its payment intent
    // recorded; look it up from the subscription's latest invoice.
    if (!paymentIntentId && order.stripe_subscription_id) {
      paymentIntentId = await firstPaymentIntent(order.stripe_subscription_id);
    }
    if (!paymentIntentId) {
      failed += 1;
      console.error("[cancel] paid order has no payment intent", order.id);
      continue;
    }
    try {
      await stripe.refunds.create(
        { payment_intent: paymentIntentId },
        { idempotencyKey: `cancel-refund-${paymentIntentId}` },
      );
      await admin
        .from("orders")
        .update({
          status: "canceled",
          stripe_payment_intent_id: paymentIntentId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.id);
      refunded += 1;
    } catch (err) {
      failed += 1;
      console.error("[cancel] refund failed", order.id, safeError(err));
    }
  }

  // End the monthly plan immediately — no more charges.
  for (const subId of subscriptions) {
    try {
      await stripe.subscriptions.cancel(subId);
    } catch (err) {
      failed += 1;
      console.error("[cancel] could not end subscription", subId, safeError(err));
    }
  }
  return { refunded, failed };
}

async function firstPaymentIntent(subscriptionId: string): Promise<string | null> {
  try {
    const sub = await getStripe().subscriptions.retrieve(subscriptionId);
    const invoiceId =
      typeof sub.latest_invoice === "string"
        ? sub.latest_invoice
        : (sub.latest_invoice?.id ?? null);
    return invoiceId ? await paymentIntentForInvoice(getStripe(), invoiceId) : null;
  } catch (err) {
    console.error("[cancel] could not look up subscription", subscriptionId, safeError(err));
    return null;
  }
}
