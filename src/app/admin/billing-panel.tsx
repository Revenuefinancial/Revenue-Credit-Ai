"use client";

import { useActionState, useState, useTransition } from "react";
import {
  recordManualPayment,
  syncWithStripe,
  voidManualPayment,
  type BillingActionState,
} from "./billing-actions";
import {
  MANUAL_PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  PLAN_STATE_LABELS,
  formatCents,
  paidDate,
  type PlanSummary,
} from "@/lib/billing";
import type { Order } from "@/lib/types";

const STATE_BADGE: Record<string, string> = {
  active: "bg-[var(--rc-green)]/10 text-[var(--rc-green)]",
  paid_in_full: "bg-[var(--rc-green)]/10 text-[var(--rc-green)]",
  past_due: "bg-[var(--rc-red)]/10 text-[var(--rc-red)]",
  ended: "bg-[var(--rc-amber)]/10 text-[var(--rc-amber)]",
  refunded: "bg-line-soft text-muted",
  not_enrolled: "bg-line-soft text-muted",
};

const ROW_STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: "Paid", cls: "text-[var(--rc-green)]" },
  completed: { label: "Paid", cls: "text-[var(--rc-green)]" },
  pending: { label: "Checkout not finished", cls: "text-muted" },
  canceled: { label: "Refunded / removed", cls: "text-muted" },
};

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { dateStyle: "medium" }) : "—";

export function BillingPanel({
  userId,
  summary,
  orders,
  nextChargeAt,
  hasStripe,
}: {
  userId: string;
  summary: PlanSummary;
  orders: Order[];
  nextChargeAt: string | null;
  hasStripe: boolean;
}) {
  const [syncPending, startSync] = useTransition();
  const [syncMsg, setSyncMsg] = useState<BillingActionState | null>(null);
  const [voidMsg, setVoidMsg] = useState<BillingActionState | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [state, formAction, saving] = useActionState(
    recordManualPayment.bind(null, userId),
    {} as BillingActionState,
  );

  const stripeLive =
    summary.plan && !summary.manual && (summary.state === "active" || summary.state === "past_due");
  const canRecord = !stripeLive && summary.state !== "paid_in_full";
  const progressPct =
    summary.installments ? Math.min(100, (summary.paymentsMade / summary.installments) * 100) : 0;
  const history = [...orders].sort((a, b) => paidDate(b).localeCompare(paidDate(a)));
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="flex flex-col gap-5">
      {/* Summary */}
      <dl className="grid gap-4 sm:grid-cols-3">
        <Stat label="Status">
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATE_BADGE[summary.state]}`}>
            {PLAN_STATE_LABELS[summary.state]}
          </span>
          {summary.plan && (
            <span className="ml-2 text-xs text-muted">
              {summary.manual ? "Paid outside the website" : "Card via website"}
            </span>
          )}
        </Stat>
        <Stat label="Enrolled">{fmt(summary.enrolledAt)}</Stat>
        <Stat label="Next charge">
          {summary.state === "past_due"
            ? "Retrying failed payment"
            : stripeLive
              ? fmt(nextChargeAt)
              : summary.manual && summary.state === "active"
                ? "Collected manually"
                : "—"}
        </Stat>
        <Stat label="Payments">
          {summary.installments
            ? `${summary.paymentsMade} of ${summary.installments}`
            : summary.paymentsMade}
          {summary.installments ? (
            <span className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full bg-line-soft">
              <span className="block h-full rounded-full bg-brand" style={{ width: `${progressPct}%` }} />
            </span>
          ) : null}
        </Stat>
        <Stat label="Total paid">{formatCents(summary.totalPaidCents)}</Stat>
        <Stat label="Balance remaining">
          {summary.balanceCents === null ? "—" : formatCents(summary.balanceCents)}
        </Stat>
      </dl>

      {summary.state === "past_due" && summary.plan?.past_due_at && (
        <p className="rounded-xl border border-[var(--rc-red)]/30 bg-[var(--rc-red)]/5 px-4 py-3 text-sm text-ink-2">
          A charge failed on {fmt(summary.plan.past_due_at)}. Stripe is retrying automatically and
          the client was emailed a link to update their card. If every retry fails, Stripe ends the
          plan and it shows as &ldquo;Ended early.&rdquo;
        </p>
      )}

      {/* Payment history */}
      <div>
        <h3 className="mb-2 text-sm font-bold text-ink">Payment history</h3>
        {history.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="py-2 pr-3 font-semibold">Date</th>
                  <th className="py-2 pr-3 font-semibold">Amount</th>
                  <th className="py-2 pr-3 font-semibold">Method</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2 font-semibold">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {history.map((o) => {
                  const manual = o.payment_method !== "stripe";
                  const paid = o.status === "active" || o.status === "completed";
                  return (
                    <tr key={o.id}>
                      <td className="py-2 pr-3 text-ink-2">{fmt(paidDate(o))}</td>
                      <td className="py-2 pr-3 font-semibold text-ink">{formatCents(o.amount_cents)}</td>
                      <td className="py-2 pr-3 text-ink-2">{PAYMENT_METHOD_LABELS[o.payment_method] ?? o.payment_method}</td>
                      <td className={`py-2 pr-3 text-xs font-semibold ${ROW_STATUS[o.status]?.cls ?? ""}`}>
                        {ROW_STATUS[o.status]?.label ?? o.status}
                      </td>
                      <td className="py-2 text-xs text-muted">
                        {o.payment_note && <span className="mr-2">{o.payment_note}</span>}
                        {o.stripe_payment_intent_id && (
                          <a
                            href={`https://dashboard.stripe.com/payments/${o.stripe_payment_intent_id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold text-brand"
                          >
                            View in Stripe ↗
                          </a>
                        )}
                        {manual && paid && (
                          <button
                            type="button"
                            className="ml-2 font-semibold text-[var(--rc-red)] hover:underline"
                            onClick={async () => {
                              if (!confirm("Remove this manually recorded payment?")) return;
                              setVoidMsg(await voidManualPayment(userId, o.id));
                            }}
                          >
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-muted">No payments yet.</p>
        )}
        {voidMsg && <Feedback state={voidMsg} />}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-3">
        {canRecord && (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="rounded-rc bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-2"
          >
            {showForm ? "Close" : "Record a manual payment"}
          </button>
        )}
        {hasStripe && (
          <button
            type="button"
            disabled={syncPending}
            onClick={() => startSync(async () => setSyncMsg(await syncWithStripe(userId)))}
            className="rounded-rc border border-line bg-surface px-4 py-2 text-sm font-semibold text-brand transition hover:border-brand disabled:opacity-60"
          >
            {syncPending ? "Checking Stripe…" : "Sync with Stripe"}
          </button>
        )}
        {syncMsg && <Feedback state={syncMsg} />}
      </div>
      {stripeLive && (
        <p className="-mt-2 text-xs text-muted">
          This client pays by card through the website, so Stripe records their payments
          automatically. Use &ldquo;Sync with Stripe&rdquo; if a payment seems to be missing.
        </p>
      )}

      {canRecord && showForm && (
        <form action={formAction} className="grid gap-3 rounded-xl border border-line bg-bg p-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-ink">Amount received</span>
            <input name="amount" defaultValue="99.00" inputMode="decimal" required className="rounded-lg border border-line bg-surface px-3 py-2 text-ink" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-ink">Paid with</span>
            <select name="method" required defaultValue="" className="rounded-lg border border-line bg-surface px-3 py-2 text-ink">
              <option value="" disabled>Choose…</option>
              {MANUAL_PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-ink">Date received</span>
            <input type="date" name="paid_on" defaultValue={today} max={today} required className="rounded-lg border border-line bg-surface px-3 py-2 text-ink" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-ink">Note (optional)</span>
            <input name="note" maxLength={300} placeholder="e.g. Cash App ref or check #" className="rounded-lg border border-line bg-surface px-3 py-2 text-ink" />
          </label>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <button type="submit" disabled={saving} className="rounded-rc bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-2 disabled:opacity-60">
              {saving ? "Saving…" : "Save payment"}
            </button>
            <span className="text-xs text-muted">The client gets an email confirming the payment.</span>
          </div>
          {(state.error || state.message) && (
            <div className="sm:col-span-2"><Feedback state={state} /></div>
          )}
        </form>
      )}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-1 text-sm font-semibold text-ink">{children}</dd>
    </div>
  );
}

function Feedback({ state }: { state: BillingActionState }) {
  if (state.error) return <span className="text-sm text-[var(--rc-red)]">{state.error}</span>;
  if (state.message) return <span className="text-sm text-[var(--rc-green)]">{state.message}</span>;
  return null;
}
