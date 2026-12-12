"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";

const inputCls =
  "w-full rounded-rc border border-line bg-surface px-4 py-3 text-center font-mono text-xl tracking-[0.4em] text-ink outline-none transition focus:border-brand";

interface Enrollment {
  factorId: string;
  qrCode: string;
  secret: string;
}

export function MfaForm({ mode, email }: { mode: "enroll" | "verify"; email: string }) {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // React dev mode runs effects twice
    started.current = true;
    const supabase = createClient();

    (async () => {
      const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
      if (listError) {
        setError("Couldn't load your sign-in settings. Refresh the page to try again.");
        return;
      }

      if (mode === "verify") {
        const factor = factors.totp[0];
        if (!factor) {
          window.location.reload(); // no verified factor after all — page will show setup
          return;
        }
        setFactorId(factor.id);
        return;
      }

      // Clear any half-finished setup from an earlier attempt, then start fresh.
      for (const f of factors.all) {
        if (f.factor_type === "totp" && f.status === "unverified") {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      }
      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: `Admin ${new Date().toISOString().slice(0, 10)} ${Date.now() % 10000}`,
        issuer: "Revenue Credit AI",
      });
      if (enrollError || !data) {
        setError(
          "Two-step verification couldn't be started. Make sure it's turned on in Supabase (Authentication → Multi-Factor), then refresh.",
        );
        return;
      }
      setEnrollment({ factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
      setFactorId(data.id);
    })();
  }, [mode]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!factorId) return;
    setPending(true);
    setError(null);
    const { error: verifyError } = await createClient().auth.mfa.challengeAndVerify({
      factorId,
      code: code.trim(),
    });
    if (verifyError) {
      setPending(false);
      setError("That code didn't work. Codes change every 30 seconds — try the current one.");
      setCode("");
      return;
    }
    // Full reload so the server sees the upgraded session cookies.
    window.location.assign("/admin");
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {mode === "enroll" && (
        <div className="flex flex-col items-center gap-3 text-sm text-muted">
          <p className="self-start">
            1. Scan this QR code with your authenticator app
            {email ? ` (account: ${email})` : ""}.
          </p>
          {enrollment ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={enrollment.qrCode}
              alt="QR code for your authenticator app"
              width={180}
              height={180}
              className="rounded-lg border border-line bg-white p-2"
            />
          ) : (
            !error && <p>Preparing your QR code…</p>
          )}
          {enrollment && (
            <p className="self-start text-xs">
              Can&apos;t scan? Enter this key instead:{" "}
              <span className="break-all font-mono text-ink">{enrollment.secret}</span>
            </p>
          )}
          <p className="self-start">2. Enter the 6-digit code it shows.</p>
        </div>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-ink">6-digit code</span>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
          pattern="\d{6}"
          className={inputCls}
          placeholder="123456"
        />
      </label>

      {error && (
        <p className="text-sm text-[var(--rc-red)]" aria-live="polite">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={pending || !factorId || code.length !== 6}
        className="mt-1 rounded-rc bg-brand px-4 py-3 font-semibold text-white transition hover:bg-brand-2 disabled:opacity-60"
      >
        {pending ? "Checking…" : mode === "enroll" ? "Turn on and continue" : "Verify"}
      </button>
    </form>
  );
}
