import { AdminIdleGuard } from "@/app/admin/idle-guard";

// Wraps every /admin page with the inactivity sign-out guard.
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <AdminIdleGuard />
    </>
  );
}
