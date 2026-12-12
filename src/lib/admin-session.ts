// Shared settings for admin session protection. No server-only imports, so
// both the proxy and browser components can use these.

// Admins are signed out after this many minutes with no activity in the
// admin area. Enforced by the proxy (server) and AdminIdleGuard (browser).
export const ADMIN_IDLE_MINUTES = 30;
export const ADMIN_IDLE_MS = ADMIN_IDLE_MINUTES * 60 * 1000;

// httpOnly cookie holding the time of the admin's last admin-area request.
export const ADMIN_SEEN_COOKIE = "rca_admin_seen";

// Lightweight endpoint the browser pings while the admin is active, so time
// spent reading or typing on one page still counts as activity.
export const ADMIN_KEEPALIVE_PATH = "/admin/keepalive";
