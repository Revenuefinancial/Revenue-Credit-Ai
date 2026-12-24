import type { NextConfig } from "next";

// Browser security headers sent with every response.
// - HSTS: browsers only ever connect over HTTPS (2 years, incl. subdomains).
// - frame-ancestors / X-Frame-Options: other sites can't embed our pages in a
//   frame (clickjacking). Our own pages may still frame each other.
// - nosniff: browsers trust the declared file type instead of guessing.
// - Referrer-Policy: full URLs (which can contain ids) stay on our site.
// - Permissions-Policy: camera, microphone, location etc. are never used.
// A full script-src CSP is intentionally not set: Next.js, Stripe and
// Supabase need inline/remote scripts, and a wrong policy breaks checkout.
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests",
  },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(self), usb=()",
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: {
    // Server Actions default to a 1MB request body, which rejects real
    // phone photos of IDs/documents (typically 2-5MB) before our own
    // handler runs. Raise it above our app-level 10MB cap so the friendly
    // "up to 10 MB" validation is what enforces the ceiling, not a 500.
    serverActions: {
      bodySizeLimit: "12mb",
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
