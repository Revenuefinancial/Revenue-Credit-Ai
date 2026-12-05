"use client";

import { useState, useTransition } from "react";
import { cancelMonthlyPlan, resumeMonthlyPlan } from "./plan-actions";

// Shows a monthly client their plan status and lets them cancel anytime (or
// undo a cancellation before the paid month ends). Inside the 3-business-day
// window the separate "Cancel agreement" box handles cancel-with-refund.
export function ManagePlan({
  price,
  periodEnd,
  cancelAtPeriodEnd,
  inCancelWindow,
}: {
  price: string;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  inCancelWindow: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const date = periodEnd
    ? new Date(periodEnd).toLocaleDateString(undefined, { dateStyle: "long" })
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
        </p>
        <p className="mt-1 text-sm text-ink-2">
          {cancelAtPeriodEnd
            ? `Canceled — you won't be charged again. Your plan stays active${date ? ` until ${date}` : " until the end of the month you've paid for"}.`
            : `Renews automatically${date ? ` on ${date}` : " each month"}. Each month we draft and certified-mail your next round and track the bureaus' 35-day clock for you.`}
        </p>
        {inCancelWindow && !cancelAtPeriodEnd && (
          <p className="mt-1 text-sm text-muted">
            You&apos;re still within your 3-business-day window — use
            &ldquo;Cancel agreement&rdquo; above for a full refund instead.
          </p>
        )}
      </div>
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
    </div>
  );
}
