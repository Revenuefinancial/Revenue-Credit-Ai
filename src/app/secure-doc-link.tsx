// Opens an encrypted identity document through the secure route, which checks
// access, decrypts the file and records who viewed it.
export function SecureDocLink({ id, label = "View" }: { id: string; label?: string }) {
  return (
    <a
      href={`/api/documents/verification/${id}`}
      target="_blank"
      rel="noopener noreferrer"
      className="rounded-rc border border-line bg-surface px-3 py-1.5 text-sm font-semibold text-brand transition hover:border-brand"
    >
      {label}
    </a>
  );
}
