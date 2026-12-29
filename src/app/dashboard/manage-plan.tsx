"use client";

import { useState, useTransition } from "react";
import { cancelMonthlyPlan, resumeMonthlyPlan } from "./plan-actions";

// Shows a monthly client their plan status and lets them cancel anytime (or
// undo a cancellation before the paid month ends). Inside the 3-business-day
// window the separate "Cancel agreement" box handles cancel-with-refund.
export function ManagePlan({
  price,
  paymentNumber,
  totalPayments,
  periodEnd,
  cancelAtPeriodEnd,
  inCancelWindow,
  manual = false,
}: {
  price: string;
  paymentNumber: number;
  totalPayments: number | null;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  inCancelWindow: boolean;
  /** Paid directly to the team (Cash App, Zelle…) instead of by card. */
  manual?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const date = periodEnd
    ? new Date(periodEnd).toLocaleDateString(undefined, { dateStyle: "long" })
    : null;
  // All installments paid: the plan finishes on its own; nothing to cancel.
  const finished = totalPayments !== null && paymentNumber >= totalPayments;
  const progress =
    totalPayments !== null
      ? `Payment ${Math.min(paymentNumber, totalPayments)} of ${totalPayments}`
      : null;

  function run(action: () => Promise<{ error?: string; message?: string }>) {
    setMsg(null);
    setErr(null);
    startTransition(async () => {
      const res = await action();
      if (res.error) setErr(res.error);
      else setMsg(res.message ?? "Done.");
    });
  }

  function onCancel() {
    if (
      !confirm(
        `Cancel your monthly plan? You won't be charged again${date ? `, and your plan stays active until ${date}` : ""}.`,
      )
    )
      return;
    run(cancelMonthlyPlan);
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-sm font-semibold text-ink">
          Done-For-You · {price} per month
          {progress && (
            <span className="ml-2 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-semibold text-brand">
              {progress}
            </span>
          )}
        </p>
        {manual ? (
          <p className="mt-1 text-sm text-ink-2">
            {finished
              ? `All ${totalPayments} payments are complete. Thank you!`
              : `You're paying us directly each month${totalPayments !== null ? ` (${Math.min(paymentNumber, totalPayments)} of ${totalPayments} received so far)` : ""}. Questions about a payment? Just contact us.`}
          </p>
        ) : (
        <p className="mt-1 text-sm text-ink-2">
          {finished
            ? `All ${totalPayments} payments are complete — you won't be charged again. Your plan stays active${date ? ` until ${date}` : " through the end of this month"}.`
            : cancelAtPeriodEnd
              ? `Canceled — you won't be charged again. Your plan stays active${date ? ` until ${date}` : " until the end of the month you've paid for"}.`
              : `Next payment${date ? ` on ${date}` : " next month"}${totalPayments !== null ? ` (${Math.min(paymentNumber + 1, totalPayments)} of ${totalPayments}); billing stops automatically after payment ${totalPayments}` : ""}. Each month we draft and certified-mail your next round and track the bureaus' 35-day clock for you.`}
        </p>
        )}
        {inCancelWindow && !cancelAtPeriodEnd && (
          <p className="mt-1 text-sm text-muted">
            You&apos;re still within your 3-business-day window — use
            &ldquo;Cancel agreement&rdquo; above for a full refund instead.
          </p>
        )}
      </div>
      {!finished && !manual && (
        <div className="flex flex-wrap items-center gap-3">
          {cancelAtPeriodEnd ? (
            <button
              onClick={() => run(resumeMonthlyPlan)}
              disabled={pending || !!msg}
              className="rounded-rc bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-2 disabled:opacity-60"
            >
              {pending ? "Saving…" : "Keep my plan"}
            </button>
          ) : (
            <button
              onClick={onCancel}
              disabled={pending || !!msg}
              className="rounded-rc border border-line bg-surface px-4 py-2 text-sm font-semibold text-ink-2 transition hover:bg-line-soft disabled:opacity-60"
            >
              {pending ? "Canceling…" : "Cancel monthly plan"}
            </button>
          )}
          {err && <span className="text-sm text-[var(--rc-red)]">{err}</span>}
          {msg && <span className="text-sm text-[var(--rc-green)]">{msg}</span>}
        </div>
      )}
    </div>
  );
}
