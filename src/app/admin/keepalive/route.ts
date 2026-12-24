// GET /admin/keepalive
// Pinged by AdminIdleGuard while the admin is active on a page. The proxy
// refreshes the admin activity cookie on every /admin request, so this only
// needs to confirm the session is still signed in.
import { getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getSessionUser();
  return new Response(null, {
    status: user ? 204 : 401,
    headers: { "Cache-Control": "no-store" },
  });
}
