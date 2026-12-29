"use client";

import { useState, useTransition } from "react";
import { encryptExistingDocuments } from "./security-actions";

// Shown on the admin home only while older identity documents still need
// encrypting. Disappears once everything is encrypted.
export function EncryptDocsCard({ remaining }: { remaining: number }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ error?: string; message?: string } | null>(null);
  return (
    <div className="mt-6 rounded-2xl border border-[var(--rc-amber)]/40 bg-[var(--rc-amber)]/5 p-5">
      <p className="text-sm font-semibold text-ink">
        {remaining} identity document{remaining === 1 ? "" : "s"} uploaded before encryption {remaining === 1 ? "needs" : "need"} to be encrypted.
      </p>
      <p className="mt-1 text-sm text-ink-2">
        This is a one-time step. Files are encrypted in batches; click until none are left.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={pending}
          onClick={() => start(async () => setResult(await encryptExistingDocuments()))}
          className="rounded-rc bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-2 disabled:opacity-60"
        >
          {pending ? "Encrypting…" : "Encrypt now"}
        </button>
        {result?.error && <span className="text-sm text-[var(--rc-red)]">{result.error}</span>}
        {result?.message && <span className="text-sm text-[var(--rc-green)]">{result.message}</span>}
      </div>
    </div>
  );
}
