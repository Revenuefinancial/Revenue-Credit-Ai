import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { planSummary, currentPeriodEnd } from "@/lib/billing";
import { getStripe, stripeConfigured } from "@/lib/stripe";
import { safeError } from "@/lib/log-safe";
import type {
  Order,
  Profile,
  CreditReport,
  DisputeLetter,
  LetterDraft,
  DisputeItem,
  Agreement,
  ScoreEntry,
  VerificationDocument,
  DocumentAccess,
} from "@/lib/types";
import { isWin } from "@/lib/dispute";
import {
  agreementStatus,
  refundWindow,
  REFUND_MIN_ITEMS,
  REFUND_WINDOW_DAYS,
} from "@/lib/compliance";
import { UploadLetterForm } from "../upload-letter-form";
import { AdminDownloadButton } from "../admin-download-button";
import { AiLetters } from "../ai-letters";
import { ClientAddressForm } from "../client-address-form";
import { DisputeItemsPanel } from "../dispute-items-panel";
import { ScoreHistoryPanel } from "../score-history-panel";
import { VerificationReviewPanel } from "../verification-panel";
import { BillingPanel } from "../billing-panel";

// AI generation can take up to a minute on large reports.
export const maxDuration = 60;

export default async function AdminClientPage({
  params,
}: {
  params: Promise<{ userId: string }>;
}) {
  await requireAdmin();
  const { userId } = await params;
  const db = createAdminClient();

  const { data: profile } = await db
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .single();
  if (!profile) notFound();
  const prof = profile as Profile;

  const [
    { data: orders },
    { data: reports },
    { data: letters },
    { data: drafts },
    { data: items },
    { data: agreements },
    { data: scores },
    { data: verifications },
    { data: accessLog },
  ] = await Promise.all([
    db
      .from("orders")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    db
      .from("credit_reports")
      .select("*")
      .eq("user_id", userId)
      .order("uploaded_at", { ascending: false }),
    db
      .from("dispute_letters")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    db
      .from("letter_drafts")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    db
      .from("dispute_items")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    db
      .from("agreements")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    db
      .from("score_history")
      .select("*")
      .eq("user_id", userId)
      .order("recorded_at", { ascending: false }),
    db
      .from("verification_documents")
      .select("*")
      .eq("user_id", userId)
      .order("uploaded_at", { ascending: false }),
    db
      .from("document_access_log")
      .select("*")
      .eq("owner_id", userId)
      .order("created_at", { ascending: false })
      .limit(25),
  ]);

  const allOrders = (orders as Order[] | null) ?? [];
  const allReports = (reports as CreditReport[] | null) ?? [];
  const allLetters = (letters as DisputeLetter[] | null) ?? [];
  const allDrafts = (drafts as LetterDraft[] | null) ?? [];
  const allItems = (items as DisputeItem[] | null) ?? [];
  const allAgreements = (agreements as Agreement[] | null) ?? [];
  const allScores = (scores as ScoreEntry[] | null) ?? [];
  const allVerifications =
    (verifications as VerificationDocument[] | null) ?? [];

  // Compliance + refund-window summary for this client.
  const compliance = agreementStatus(allAgreements);
  const activeOrders = allOrders.filter(
    (o) => o.status === "active" || o.status === "completed",
  );
  const serviceStart = activeOrders.map((o) => o.created_at).sort()[0] ?? null;
  const refund = refundWindow(serviceStart);
  const wins = allItems.filter((i) => isWin(i.status)).length;

  // Names for the identity-document access log.
  const actorIds = [
    ...new Set(((accessLog as DocumentAccess[] | null) ?? []).map((e) => e.actor_id).filter((x): x is string => !!x)),
  ];
  const actorNames: Record<string, string> = {};
  if (actorIds.length) {
    const { data: actors } = await db.from("profiles").select("id, full_name, email").in("id", actorIds);
    for (const a of (actors as { id: string; full_name: string | null; email: string | null }[] | null) ?? []) {
      actorNames[a.id] = a.full_name ?? a.email ?? "Admin";
    }
  }

  // Billing summary + next Stripe charge date for a card-paying client.
  const billing = planSummary(allOrders);
  let nextChargeAt: string | null = null;
  if (
    billing.plan?.stripe_subscription_id &&
    billing.state === "active" &&
    stripeConfigured()
  ) {
    try {
      const sub = await getStripe().subscriptions.retrieve(billing.plan.stripe_subscription_id);
      nextChargeAt = sub.cancel_at_period_end ? null : currentPeriodEnd(sub);
    } catch (err) {
      console.error("[admin] could not load subscription", safeError(err));
    }
  }
  const fmtDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString() : "—";

  return (
    <div className="min-h-screen bg-bg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto max-w-4xl px-5 py-4">
          <Link href="/admin" className="text-sm font-semibold text-brand">
            ← All clients
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-8">
        <h1 className="text-2xl font-bold text-ink">
          {prof.full_name ?? prof.email}
        </h1>
        <p className="mt-1 text-sm text-muted">
          {prof.email}
          {prof.phone ? ` · ${prof.phone}` : ""} · joined{" "}
          {new Date(prof.created_at).toLocaleDateString()}
        </p>

        {/* Compliance + refund window — what you must know before billing / refunds */}
        <Section title="Compliance & service window">
          <dl className="grid gap-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted">
                Agreement
              </dt>
              <dd className="mt-1 text-sm font-semibold text-ink">
                {compliance.canceled
                  ? "Canceled"
                  : compliance.accepted
                    ? `Signed ${fmtDate(compliance.acceptedAt)}`
                    : "Not signed"}
              </dd>
              {compliance.accepted && compliance.cancelable && (
                <dd className="mt-1 text-xs font-semibold text-[var(--rc-amber)]">
                  In 3-business-day cancel window until{" "}
                  {fmtDate(compliance.deadline)} — don&apos;t bill or start work
                  yet.
                </dd>
              )}
              {compliance.accepted && !compliance.cancelable && (
                <dd className="mt-1 text-xs text-muted">
                  Cancel window passed — cleared to perform paid work.
                </dd>
              )}
              {!compliance.accepted && !compliance.canceled && (
                <dd className="mt-1 text-xs text-muted">
                  Client must sign the disclosure + agreement before any paid
                  service.
                </dd>
              )}
            </div>

            <div>
              <dt className="text-xs uppercase tracking-wide text-muted">
                Service window
              </dt>
              <dd className="mt-1 text-sm font-semibold text-ink">
                {refund.started
                  ? refund.elapsed
                    ? "180-day window closed"
                    : `Day ${refund.daysIn} of ${REFUND_WINDOW_DAYS}`
                  : "Not started"}
              </dd>
              {refund.started && (
                <dd className="mt-1 text-xs text-muted">
                  Started {fmtDate(refund.startedAt)}
                  {!refund.elapsed && ` · ${refund.daysLeft} days left`}
                </dd>
              )}
            </div>

            <div>
              <dt className="text-xs uppercase tracking-wide text-muted">
                Results vs. refund floor
              </dt>
              <dd
                className={`mt-1 text-sm font-semibold ${
                  wins >= REFUND_MIN_ITEMS
                    ? "text-[var(--rc-green)]"
                    : refund.elapsed
                      ? "text-[var(--rc-red)]"
                      : "text-ink"
                }`}
              >
                {wins} of {REFUND_MIN_ITEMS} removed/corrected
              </dd>
              <dd className="mt-1 text-xs text-muted">
                {wins >= REFUND_MIN_ITEMS
                  ? "Meets the 3-item floor — no refund owed on that basis."
                  : wins === 0
                    ? "Zero so far — 100% refund risk if none by day 180."
                    : "Below the 3-item floor — 50% refund risk if not met by day 180."}
              </dd>
            </div>
          </dl>
        </Section>

        {/* Billing: plan status, payments, balance, manual payments */}
        <Section title="Billing & payments">
          <BillingPanel
            userId={prof.id}
            summary={billing}
            orders={allOrders}
            nextChargeAt={nextChargeAt}
            hasStripe={allOrders.some((o) => o.stripe_checkout_session_id || o.stripe_subscription_id)}
          />
        </Section>

        {/* Uploaded credit reports */}
        <Section title="Credit report history">
          {allReports.length ? (
            <ul className="divide-y divide-line">
              {allReports.map((r, i) => (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-3 py-3 text-sm"
                >
                  <span className="min-w-0 truncate text-ink-2">
                    <span className="font-semibold text-ink">Report {allReports.length - i}</span>
                    {i === 0 && (
                      <span className="ml-2 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-semibold text-brand">
                        Latest
                      </span>
                    )}
                    <span className="ml-2 text-muted">
                      Uploaded {new Date(r.uploaded_at).toLocaleDateString("en-US", { dateStyle: "medium" })} · {r.file_name}
                    </span>
                  </span>
                  <AdminDownloadButton
                    bucket="credit-reports"
                    path={r.file_path}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No reports uploaded yet.</p>
          )}
        </Section>

        {/* Identity verification documents — manual approve / reject */}
        <Section title="Identity verification">
          <VerificationReviewPanel docs={allVerifications} />
          <AccessLog
            entries={(accessLog as DocumentAccess[] | null) ?? []}
            docs={allVerifications}
            names={actorNames}
            ownerName={prof.full_name ?? prof.email ?? "Client"}
          />
        </Section>

        {/* Client mailing address (printed on generated letters) */}
        <Section title="Client mailing address">
          <ClientAddressForm
            userId={prof.id}
            current={prof.mailing_address ?? null}
          />
        </Section>

        {/* AI dispute-letter drafting + review */}
        <Section title="AI dispute letters">
          <AiLetters
            userId={prof.id}
            reports={allReports}
            drafts={allDrafts}
          />
        </Section>

        {/* Dispute-item lifecycle tracking */}
        <Section title="Dispute tracking & outcomes">
          <DisputeItemsPanel userId={prof.id} items={allItems} />
        </Section>

        {/* Score history (logged by admin or self-reported by client) */}
        <Section title="Score history">
          <ScoreHistoryPanel scores={allScores} />
        </Section>

        {/* Upload a dispute letter back */}
        <Section title="Upload completed dispute letter">
          <UploadLetterForm userId={prof.id} />
        </Section>

        {/* Existing letters */}
        <Section title="Dispute letters sent">
          {allLetters.length ? (
            <ul className="divide-y divide-line">
              {allLetters.map((l) => (
                <li
                  key={l.id}
                  className="flex items-center justify-between py-3 text-sm"
                >
                  <span className="text-ink-2">
                    <span className="font-semibold">Round {l.round}</span> ·{" "}
                    {l.file_name}
                    {l.notes && (
                      <span className="block text-xs text-muted">{l.notes}</span>
                    )}
                  </span>
                  <div className="flex flex-none items-center gap-2">
                    <AdminDownloadButton
                      bucket="dispute-letters"
                      path={l.file_path}
                      label="Download"
                    />
                    <a
                      href={`/api/letters/file/${l.id}/pdf`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-rc bg-brand px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-brand-2"
                    >
                      + ID docs (PDF)
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No letters sent yet.</p>
          )}
        </Section>
      </main>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-6 rounded-2xl border border-line bg-surface p-6 shadow-sm">
      <h2 className="mb-4 text-lg font-bold text-ink">{title}</h2>
      {children}
    </section>
  );
}

function AccessLog({
  entries,
  docs,
  names,
  ownerName,
}: {
  entries: DocumentAccess[];
  docs: VerificationDocument[];
  names: Record<string, string>;
  ownerName: string;
}) {
  const docName = (id: string) => {
    const d = docs.find((x) => x.id === id);
    return d ? d.doc_type ?? d.file_name : "Document";
  };
  return (
    <details className="mt-4 rounded-xl border border-line bg-bg p-3">
      <summary className="cursor-pointer text-sm font-semibold text-ink">
        Access log · who viewed these documents
      </summary>
      {entries.length ? (
        <ul className="mt-2 divide-y divide-line text-xs">
          {entries.map((e) => (
            <li key={e.id} className="flex justify-between gap-3 py-1.5">
              <span className="text-ink-2">
                {e.actor_role === "client" ? `${ownerName} (client)` : (e.actor_id && names[e.actor_id]) || "Admin"}{" "}
                {e.action === "download" ? "downloaded" : "viewed"} {docName(e.document_id)}
              </span>
              <span className="flex-none text-muted">
                {new Date(e.created_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted">No one has opened these documents yet.</p>
      )}
    </details>
  );
}
