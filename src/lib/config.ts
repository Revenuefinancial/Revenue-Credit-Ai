// Central config. Pricing lives here (NOT hardcoded in components) so the
// numbers are a one-line change.
// 2026-06-12: DIY $39 one-time / Done-For-You $99 per round.
// 2026-12-05: DIY retired; Done-For-You is the only plan: six monthly payments
// of $99 ($594 total) as a Stripe subscription — charged at checkout, then
// monthly, and billing stops automatically after the sixth payment.
// DIY stays defined (retired: true) so existing DIY orders still display.

export const BRAND = {
  // Brand is "Revenue Credit AI". Kept in one place so the name stays a one-line change.
  name: "Revenue Credit AI",
  parent: "Revenue Financial Services",
  supportEmail: "support@revenuecreditai.com",
} as const;

export type PlanId = "diy" | "dfy";

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  amountCents: number;
  interval: "one_time" | "per_round" | "monthly";
  /** Monthly plans: number of payments before billing stops on its own. */
  installments?: number;
  featured?: boolean;
  /** No longer sold: hidden from pricing + checkout, kept for old orders. */
  retired?: boolean;
  features: string[];
}

export const PLANS: Record<PlanId, Plan> = {
  diy: {
    id: "diy",
    name: "DIY Credit Repair",
    tagline: "Generate. Print. Mail yourself.",
    amountCents: 3900, // $39
    interval: "one_time",
    retired: true,
    features: [
      "AI-drafted dispute letters · all 3 bureaus",
      "Unlimited revisions for 30 days",
      "Mailing instructions + envelope templates",
      "Live dashboard tracking",
      "Email support",
    ],
  },
  dfy: {
    id: "dfy",
    name: "Done-For-You",
    tagline: "We mail certified. You watch the score climb.",
    amountCents: 9900, // $99 per month
    interval: "monthly",
    installments: 6, // 6 × $99 = $594, then billing stops
    featured: true,
    features: [
      "6 monthly payments · $594 total, then billing stops",
      "AI-drafted dispute letters · all 3 bureaus",
      "Certified mail with USPS tracking",
      "Automatic follow-up rounds",
      "Direct bureau response uploads",
      "SMS + email progress alerts",
      "Priority chat support",
    ],
  },
} as const;

/** Plans currently offered (shown on pricing pages and accepted at checkout). */
export const ACTIVE_PLANS: Plan[] = Object.values(PLANS).filter(
  (p) => !p.retired,
);

export function intervalLabel(interval: Plan["interval"] | null): string {
  if (interval === "monthly") return "per month";
  if (interval === "per_round") return "per round";
  return "one-time";
}

/** e.g. "for 6 months ($594 total)" — empty for plans without a fixed term. */
export function termLabel(plan: Plan): string {
  if (!plan.installments) return "";
  const total = (plan.amountCents * plan.installments) / 100;
  return `for ${plan.installments} months ($${total.toFixed(0)} total)`;
}

export function formatPrice(plan: Plan): { amount: string; unit: string } {
  return {
    amount: `$${(plan.amountCents / 100).toFixed(0)}`,
    unit: intervalLabel(plan.interval),
  };
}

export const SMARTCREDIT_URL =
  process.env.NEXT_PUBLIC_SMARTCREDIT_URL ??
  "https://www.smartcredit.com/?PID=98507";

// Onboarding-call booking link (Calendly / GoHighLevel / etc). Public URL shown
// in a client-facing "Book My Onboarding Call" button on the homepage and
// dashboard. Hardcoded default (like SMARTCREDIT_URL above) so it bakes into the
// statically prerendered homepage; overridable via env. Empty = buttons hidden.
export const BOOKING_URL =
  process.env.NEXT_PUBLIC_BOOKING_URL ||
  "https://api.leadconnectorhq.com/widget/booking/EiJZLTaQmL3uIc0WtvsX";
