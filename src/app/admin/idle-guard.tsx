"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { ADMIN_IDLE_MS, ADMIN_KEEPALIVE_PATH } from "@/lib/admin-session";

const WARN_BEFORE_MS = 2 * 60 * 1000; // show a warning 2 minutes before
const PING_EVERY_MS = 5 * 60 * 1000; // refresh server activity at most every 5 min
const EVENTS = ["mousedown", "keydown", "scroll", "touchstart", "mousemove"] as const;

// Signs the admin out after ADMIN_IDLE_MINUTES with no mouse, keyboard or
// touch activity, so client records aren't left on an unattended screen.
// The proxy enforces the same limit on the server.
export function AdminIdleGuard() {
  const lastActivity = useRef(0);
  const lastPing = useRef(0);
  const [warning, setWarning] = useState(false);

  useEffect(() => {
    lastActivity.current = Date.now();
    lastPing.current = Date.now();
    const onActivity = () => {
      lastActivity.current = Date.now();
      setWarning(false);
      if (Date.now() - lastPing.current > PING_EVERY_MS) {
        lastPing.current = Date.now();
        fetch(ADMIN_KEEPALIVE_PATH, { cache: "no-store" }).then((res) => {
          if (res.status === 401) window.location.assign("/signin?next=/admin");
        });
      }
    };
    EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));

    const timer = window.setInterval(async () => {
      const idle = Date.now() - lastActivity.current;
      if (idle >= ADMIN_IDLE_MS) {
        window.clearInterval(timer);
        await createClient().auth.signOut({ scope: "local" });
        window.location.assign("/signin?next=/admin&reason=idle");
      } else if (idle >= ADMIN_IDLE_MS - WARN_BEFORE_MS) {
        setWarning(true);
      }
    }, 15_000);

    return () => {
      EVENTS.forEach((e) => window.removeEventListener(e, onActivity));
      window.clearInterval(timer);
    };
  }, []);

  if (!warning) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-2xl border border-line bg-surface p-4 text-sm text-ink shadow-lg"
    >
      <p className="font-semibold">Still there?</p>
      <p className="mt-1 text-muted">
        For security, you&apos;ll be signed out of the admin area in about 2
        minutes. Move your mouse or press any key to stay signed in.
      </p>
    </div>
  );
}
