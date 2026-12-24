// Helpers for keeping client personal data out of server logs (Vercel keeps
// logs and anyone with project access can read them).
//
// Use these whenever something about a client, or an error from a provider
// (Stripe, Resend, Twilio, Supabase), is written with console.*.

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
// 10+ digit runs with optional +, spaces, dots, dashes or brackets (phones,
// card or account numbers). Keeps the last 4 digits for troubleshooting.
const LONG_NUMBER_RE = /\+?\d[\d\s().-]{8,}\d/g;

// "jane.doe@gmail.com" -> "j***@g***.com"
export function maskEmail(email: string | null | undefined): string {
  if (!email) return "(none)";
  const [user, domain = ""] = email.split("@");
  const dot = domain.lastIndexOf(".");
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${user.slice(0, 1)}***@${host.slice(0, 1)}***${tld}`;
}

// "+1 555 123 4567" -> "***4567"
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "(none)";
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 4 ? `***${digits.slice(-4)}` : "***";
}

// Masks emails, SSNs and long numbers inside free text (e.g. an API error body).
export function redact(text: string): string {
  return text
    .replace(EMAIL_RE, (m) => maskEmail(m))
    .replace(SSN_RE, "***-**-****")
    .replace(LONG_NUMBER_RE, (m) => maskPhone(m));
}

// A loggable summary of an error: type, code and a redacted message only —
// never the raw object, which can carry request bodies, headers or customer
// details (Stripe errors include the request that failed).
export function safeError(err: unknown): Record<string, string | number> {
  if (err instanceof Error) {
    const e = err as Error & { code?: unknown; type?: unknown; statusCode?: unknown; status?: unknown };
    const out: Record<string, string | number> = { name: e.name, message: redact(e.message) };
    if (typeof e.type === "string") out.type = e.type;
    if (typeof e.code === "string" || typeof e.code === "number") out.code = e.code;
    const status = e.statusCode ?? e.status;
    if (typeof status === "number") out.status = status;
    return out;
  }
  return { message: redact(String(err)) };
}

// Escapes client-entered text before it goes into an HTML email, so a name
// like "<a href=...>" can't add links or markup to messages we send.
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
