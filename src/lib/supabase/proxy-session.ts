import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_IDLE_MS, ADMIN_SEEN_COOKIE } from "@/lib/admin-session";

// Refreshes the auth session on every request and guards protected routes.
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  const isProtected = path.startsWith("/dashboard") || path.startsWith("/admin");

  if (isProtected && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/signin";
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }

  // Admin inactivity sign-out. The admin area shows every client's credit
  // reports and ID documents, so an admin session left open is signed out
  // after ADMIN_IDLE_MINUTES without an admin-area request.
  if (user && path.startsWith("/admin")) {
    const lastSeen = Number(request.cookies.get(ADMIN_SEEN_COOKIE)?.value);
    if (lastSeen && Date.now() - lastSeen > ADMIN_IDLE_MS) {
      await supabase.auth.signOut({ scope: "local" });
      const url = request.nextUrl.clone();
      url.pathname = "/signin";
      url.search = "";
      url.searchParams.set("next", "/admin");
      url.searchParams.set("reason", "idle");
      const redirect = NextResponse.redirect(url);
      // Carry over the cleared auth cookies from signOut().
      response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
      redirect.cookies.delete(ADMIN_SEEN_COOKIE);
      return redirect;
    }
    response.cookies.set(ADMIN_SEEN_COOKIE, String(Date.now()), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 12,
    });
  }

  return response;
}
