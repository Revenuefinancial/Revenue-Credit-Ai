"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/stripe";
import { hasLiveSubscription, paymentsMade } from "@/lib/billing";
import { PLANS } from "@/lib/config";
import type { Order } from "@/lib/types";
import { safeError } from "@/lib/log-safe";

export interface PlanActionState {
  error?: string;
  message?: string;
}

// Cancel the client's monthly plan (after the 3-day window). Stripe stops all
// future charges and the plan stays active through the month already paid
// for; the webhook closes the order out when that month ends.
export async function cancelMonthlyPlan(): Promise<PlanActionState> {
  return setCancelAtPeriodEnd(true);
}

// Undo a pending cancellation before the paid month runs out.
export async function resumeMonthlyPlan(): Promise<PlanActionState> {
  return setCancelAtPeriodEnd(false);
}

async function setCancelAtPeriodEnd(cancel: boolean): Promise<PlanActionState> {
  const user = await requireUser();
  const admin = createAdminClient();
  const { data } = await admin
    .from("orders")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });
  const all = (data as Order[] | null) ?? [];
  const order = all.find(hasLiveSubscription);
  if (!order?.stripe_subscription_id) {
    return { error: "We couldn't find an active monthly plan on your account." };
  }
  const installments = PLANS[order.plan_id]?.installments;
  if (
    !cancel &&
    installments &&
    paymentsMade(all, order.stripe_subscription_id) >= installments
  ) {
    return {
      error: `All ${installments} payments are complete, so your plan ends at the end of this month and you won't be charged again.`,
    };
  }

  try {
    await getStripe().subscriptions.update(order.stripe_subscription_id, {
      cancel_at_period_end: cancel,
    });
  } catch (err) {
    console.error("[plan] could not update subscription", safeError(err));
    return {
      error: "Something went wrong. Please try again or contact support.",
    };
  }

  revalidatePath("/dashboard");
  return {
    message: cancel
      ? "Your plan is canceled. You won't be charged again, and your plan stays active until the end of the month you've paid for."
      : "Your plan will continue. Nothing else changes.",
  };
}
