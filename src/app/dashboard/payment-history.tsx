import { PAYMENT_METHOD_LABELS, formatCents, paidDate, type PlanSummary } from "@/lib/billing";

// The client's own payments on their current plan, newest first, with what's
// been paid so far and what's left.
export function PaymentHistory({ summary }: { summary: PlanSummary }) {
  if (summary.payments.length === 0) return null;
  const rows = [...summary.payments].reverse();
  return (
    <details className="mt-4 rounded-xl border border-line bg-bg p-4">
      <summary className="cursor-pointer text-sm font-semibold text-ink">
        Payment history · {formatCents(summary.totalPaidCents)} paid
        {summary.balanceCents !== null && summary.balanceCents > 0
          ? ` · ${formatCents(summary.balanceCents)} left`
          : ""}
      </summary>
      <ul className="mt-3 divide-y divide-line text-sm">
        {rows.map((o, i) => (
          <li key={o.id} className="flex items-center justify-between py-2">
            <span className="text-ink-2">
              Payment {rows.length - i}
              {summary.installments ? ` of ${summary.installments}` : ""} ·{" "}
              {new Date(paidDate(o)).toLocaleDateString("en-US", { dateStyle: "medium" })}
              <span className="ml-2 text-xs text-muted">
                {PAYMENT_METHOD_LABELS[o.payment_method] ?? ""}
              </span>
            </span>
            <span className="font-semibold text-ink">{formatCents(o.amount_cents)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
