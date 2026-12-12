"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";

const inputCls =
  "w-full rounded-rc border border-line bg-surface px-4 py-3 text-center font-mono text-xl tracking-[0.4em] text-ink outline-none transition focus:border-brand";

interface Enrollment {
  factorId: string;
  qrCode: string;
  secret: string;
  uri: string;
}

export function MfaForm({ mode, email }: { mode: "enroll" | "verify"; email: string }) {
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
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
      setEnrollment({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
        uri: data.totp.uri,
      });
      setFactorId(data.id);
    })();
  }, [mode]);

  async function copySecret() {
    if (!enrollment) return;
    try {
      await navigator.clipboard.writeText(enrollment.secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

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
            1. Add this account to your authenticator app
            {email ? ` (${email})` : ""}.
          </p>
          {enrollment && (
            <a
              href={enrollment.uri}
              className="w-full rounded-rc border border-brand px-4 py-3 text-center font-semibold text-brand transition hover:bg-bg"
            >
              On this phone? Open in authenticator app
            </a>
          )}
          {enrollment && <p className="text-xs">On a computer? Scan this with your phone:</p>}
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
            <div className="w-full text-xs">
              <p>Or enter this setup key in the app:</p>
              <div className="mt-1 flex items-center gap-2">
                <span className="flex-1 break-all rounded-rc border border-line bg-bg px-3 py-2 font-mono text-ink">
                  {enrollment.secret}
                </span>
                <button
                  type="button"
                  onClick={copySecret}
                  className="shrink-0 rounded-rc border border-line px-3 py-2 font-semibold text-ink transition hover:border-brand"
                >
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          )}
          <p className="self-start">
            2. Enter the 6-digit code the app shows for Revenue Credit AI.
          </p>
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
