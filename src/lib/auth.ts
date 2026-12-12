import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { Profile } from "@/lib/types";

// Returns the signed-in auth user, or null. Uses getUser() (not getSession())
// so the token is verified against Supabase, not just read from the cookie.
export async function getSessionUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
}

// Server-side guard for client pages/actions. Redirects to /signin if absent.
export async function requireUser() {
  const user = await getSessionUser();
  if (!user) redirect("/signin");
  return user;
}

export async function getProfile(): Promise<Profile | null> {
  const user = await getSessionUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();
  return data as Profile | null;
}

type ServerClient = Awaited<ReturnType<typeof createClient>>;

// Where an admin stands with two-step verification on this session:
//   "ok"     → signed in with their authenticator code (aal2)
//   "verify" → has an authenticator set up but hasn't entered a code yet
//   "enroll" → hasn't set one up yet
export async function adminMfaStep(
  supabase: ServerClient,
): Promise<"ok" | "verify" | "enroll"> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error || !data) return "verify";
  if (data.currentLevel === "aal2") return "ok";
  return data.nextLevel === "aal2" ? "verify" : "enroll";
}

async function isAdminRole(supabase: ServerClient, userId: string) {
  const { data } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .single();
  return data?.role === "admin";
}

// True only for an admin who has completed two-step verification on this
// session. Use for routes that serve both clients and admins.
export async function hasAdminAccess(userId: string): Promise<boolean> {
  const supabase = await createClient();
  if (!(await isAdminRole(supabase, userId))) return false;
  return (await adminMfaStep(supabase)) === "ok";
}

// Server-side guard for admin pages/actions. Verifies the DB role, never
// trusts the client, and requires two-step verification (authenticator app)
// on this session. Non-admins are bounced to their own dashboard; admins who
// haven't entered a code yet go to /admin/mfa.
export async function requireAdmin() {
  const user = await requireUser();
  const supabase = await createClient();
  if (!(await isAdminRole(supabase, user.id))) redirect("/dashboard");
  if ((await adminMfaStep(supabase)) !== "ok") redirect("/admin/mfa");
  return user;
}

// Guard for the /admin/mfa page itself: admin role required, but not aal2.
export async function requireAdminRole() {
  const user = await requireUser();
  const supabase = await createClient();
  if (!(await isAdminRole(supabase, user.id))) redirect("/dashboard");
  return { user, step: await adminMfaStep(supabase) };
}
