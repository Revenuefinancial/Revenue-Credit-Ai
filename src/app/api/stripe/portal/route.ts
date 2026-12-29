import { NextResponse, type NextRequest } from "next/server";
import { getStripe, stripeConfigured } from "@/lib/stripe";
import { getSessionUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { baseUrlFromRequest } from "@/lib/url";
import { safeError } from "@/lib/log-safe";

export const runtime = "nodejs";

// POST /api/stripe/portal
// Opens Stripe's secure billing page so a client can update the card used for
// their monthly plan (and see their Stripe receipts). The portal's options are
// set in Stripe → Settings → Billing → Customer portal.
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!stripeConfigured()) {
    return NextResponse.json({ error: "Payments aren't set up yet." }, { status: 503 });
  }

  const { data } = await createAdminClient()
    .from("orders")
    .select("stripe_customer_id")
    .eq("user_id", user.id)
    .not("stripe_customer_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1);
  const customer = (data?.[0]?.stripe_customer_id as string | undefined) ?? null;
  if (!customer) {
    return NextResponse.json(
      { error: "We couldn't find a card on file for your account." },
      { status: 404 },
    );
  }

  try {
    const session = await getStripe().billingPortal.sessions.create({
      customer,
      return_url: `${baseUrlFromRequest(req)}/dashboard`,
    });
    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("[portal] could not open billing portal", safeError(err));
    return NextResponse.json(
      { error: "We couldn't open the billing page. Please try again or contact us." },
      { status: 502 },
    );
  }
}
