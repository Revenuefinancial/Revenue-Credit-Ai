"use client";

import { useState } from "react";

// Opens Stripe's secure billing page so the client can update their card.
export function UpdateCardButton({ primary = false }: { primary?: boolean }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/stripe/portal", { method: "POST" });
      const body = await res.json();
      if (body.url) {
        window.location.assign(body.url);
        return;
      }
      setError(body.error ?? "Something went wrong. Please try again.");
    } catch {
      setError("Something went wrong. Please try again.");
    }
    setLoading(false);
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={open}
        disabled={loading}
        className={
          primary
            ? "rounded-rc bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-2 disabled:opacity-60"
            : "rounded-rc border border-line bg-surface px-4 py-2 text-sm font-semibold text-brand transition hover:border-brand disabled:opacity-60"
        }
      >
        {loading ? "Opening…" : "Update payment method"}
      </button>
      {error && <span className="text-sm text-[var(--rc-red)]">{error}</span>}
    </span>
  );
}
