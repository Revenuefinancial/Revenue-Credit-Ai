import { NextResponse, type NextRequest } from "next/server";
import { getStripe } from "@/lib/stripe";
import { getSessionUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PLANS, type PlanId } from "@/lib/config";
import { agreementStatus } from "@/lib/compliance";
import { baseUrlFromRequest } from "@/lib/url";
import { hasLiveSubscription } from "@/lib/billing";
import type { Agreement, Order } from "@/lib/types";

export const runtime = "nodejs";

// Creates a Stripe Checkout Session for the chosen plan and returns its URL.
// Done-For-You is six $99 monthly payments (since Dec 2026): Checkout runs in
// `subscription` mode, charges the first month immediately, and Stripe bills
// monthly after that; the webhook ends billing after the sixth payment. Retired plans (DIY) can't be
// bought. Renewals and cancellations arrive via the Stripe webhook.
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let planId: PlanId;
  try {
    const body = await req.json();
    planId = body.planId;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const plan = PLANS[planId];
  if (!plan || plan.retired) {
    return NextResponse.json({ error: "Unknown plan" }, { status: 400 });
  }

  // CROA gate: no paid service may begin until the consumer has signed the
  // service agreement + disclosure. Block checkout and point them to /agreement.
  const supabase = await createClient();
  const { data: agreements } = await supabase
    .from("agreements")
    .select("*")
    .eq("user_id", user.id);
  if (!agreementStatus((agreements as Agreement[] | null) ?? null).accepted) {
    return NextResponse.json(
      {
        error: "Please review and sign the service agreement before paying.",
        needsAgreement: true,
      },
      { status: 403 },
    );
  }

  // One monthly subscription at a time — a second would double-bill. (Older
  // one-time orders don't block: those clients can move to the monthly plan.)
  const { data: existing } = await supabase
    .from("orders")
    .select("*")
    .eq("user_id", user.id);
  if (((existing as Order[] | null) ?? []).some(hasLiveSubscription)) {
    return NextResponse.json(
      { error: "You already have an active plan." },
      { status: 409 },
    );
  }

  const appUrl = baseUrlFromRequest(req);
  const stripe = getStripe();
  const metadata = { user_id: user.id, plan_id: plan.id };
  const recurring = plan.interval === "monthly";
  const session = await stripe.checkout.sessions.create({
    mode: recurring ? "subscription" : "payment",
    customer_email: user.email ?? undefined,
    client_reference_id: user.id,
    metadata,
    ...(recurring ? { subscription_data: { metadata } } : {}),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: plan.amountCents,
          product_data: { name: plan.name, description: plan.tagline },
          ...(recurring ? { recurring: { interval: "month" as const } } : {}),
        },
      },
    ],
    success_url: `${appUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appUrl}/checkout/cancel`,
  });

  // Record a pending order so abandoned checkouts are also visible to admin.
  // Service-role client: orders are written server-side only.
  const admin = createAdminClient();
  await admin.from("orders").insert({
    user_id: user.id,
    plan_id: plan.id,
    status: "pending",
    amount_cents: plan.amountCents,
    interval: plan.interval,
    stripe_checkout_session_id: session.id,
  });

  return NextResponse.json({ url: session.url });
}
