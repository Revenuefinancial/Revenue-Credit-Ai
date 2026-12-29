import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import {
  onCheckoutCompleted,
  onInvoicePaid,
  onInvoiceFailed,
  onInvoiceUpcoming,
  onSubscriptionEnded,
} from "@/lib/stripe-events";

export const runtime = "nodejs";

// Events this endpoint handles. In Stripe → Workbench → Webhooks, each
// destination (live + sandbox) must listen for all of them:
//   checkout.session.completed    — first payment; order pending → active
//   invoice.paid                  — monthly payment; adds a paid order row
//   invoice.payment_failed        — charge failed; plan marked past due
//   invoice.upcoming              — reminder email before the next charge
//   customer.subscription.deleted — plan ended (canceled or unpaid)
//
// Stripe needs the raw, unparsed body to verify the signature, so we read
// req.text() and never req.json() here. Stripe can deliver an event more than
// once, so every handler is safe to run twice.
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
    case "invoice.payment_failed":
      await onInvoiceFailed(event.data.object);
      break;
    case "invoice.upcoming":
      await onInvoiceUpcoming(event.data.object);
      break;
    case "customer.subscription.deleted":
      await onSubscriptionEnded(event.data.object);
      break;
  }

  return NextResponse.json({ received: true });
}

