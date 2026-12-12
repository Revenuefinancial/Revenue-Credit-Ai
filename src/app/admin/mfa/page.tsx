import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdminRole } from "@/lib/auth";
import { signOut } from "@/app/auth/actions";
import { BRAND } from "@/lib/config";
import { MfaForm } from "@/app/admin/mfa/mfa-form";

// Two-step verification gate for the admin area. Admins set up an
// authenticator app once, then enter a 6-digit code after each sign-in.
export default async function AdminMfaPage() {
  const { user, step } = await requireAdminRole();
  if (step === "ok") redirect("/admin");

  return (
    <main className="flex min-h-screen items-center justify-center bg-bg px-4 py-12">
      <div className="w-full max-w-md">
        <Link
          href="/"
          className="mb-8 block text-center font-mono text-sm font-semibold tracking-tight text-brand"
        >
          {BRAND.name}
        </Link>
        <div className="rounded-2xl border border-line bg-surface p-8 shadow-sm">
          <h1 className="mb-1 text-2xl font-bold text-ink">
            {step === "enroll" ? "Set up two-step verification" : "Enter your code"}
          </h1>
          <p className="mb-6 text-sm text-muted">
            {step === "enroll"
              ? "The admin area holds client credit reports and ID documents, so admin accounts need an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or 1Password)."
              : `Open your authenticator app and enter the 6-digit code for ${BRAND.name}.`}
          </p>
          <MfaForm mode={step} email={user.email ?? ""} />
          <form action={signOut} className="mt-6 text-center">
            <button type="submit" className="text-sm font-semibold text-muted hover:text-ink">
              Sign out
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
