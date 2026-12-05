"use client";

import { useState } from "react";
import { PLANS, formatPrice } from "@/lib/config";

// For clients on an older one-time purchase (DIY, or Done-For-You paid per
// round): moves them onto the $99/month Done-For-You plan through the same
// /api/stripe/checkout endpoint.
export function BuyRoundButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const price = formatPrice(PLANS.dfy);

  async function buy() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/stripe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: "dfy" }),
      });
      const data = await res.json();
      if (data.needsAgreement) {
        window.location.assign("/agreement");
        return;
      }
      if (!res.ok || !data.url) {
        throw new Error(data.error ?? "Could not start checkout.");
      }
      window.location.assign(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-sm font-semibold text-ink">
          Ready for your next dispute round?
        </p>
        <p className="mt-1 text-sm text-ink-2">
          Done-For-You is now {price.amount} per month for six months — each
          month we draft and certified-mail your next round and track the
          35-day bureau clock for you. Cancel anytime.
        </p>
      </div>
      <button
        onClick={buy}
        disabled={loading}
        className="flex-none rounded-rc bg-brand px-5 py-3 font-semibold text-white transition hover:bg-brand-2 disabled:opacity-60"
      >
        {loading ? "Redirecting…" : `Start monthly plan · ${price.amount}/mo`}
      </button>
      {error && <p className="text-sm text-[var(--rc-red)]">{error}</p>}
    </div>
  );
}
