// GET /api/documents/verification/[id]            → opens the file in the browser
// GET /api/documents/verification/[id]?download=1 → downloads it
//
// The only way to see an identity document. Files are stored encrypted, so
// this route checks who's asking, decrypts on the server, and records the
// access in document_access_log.
//
// Access: the client who uploaded it, or an admin who has completed two-step
// verification on this session. Nobody else, and never a cached copy.

import { getSessionUser, hasAdminAccess } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptDocument } from "@/lib/doc-crypto";
import { sniffFileType } from "@/lib/upload-check";
import { safeError } from "@/lib/log-safe";
import type { VerificationDocument } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BUCKET = "verification-documents";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getSessionUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });

  const db = createAdminClient();
  const { data } = await db.from("verification_documents").select("*").eq("id", id).single();
  const doc = data as VerificationDocument | null;
  if (!doc) return new Response("Not found", { status: 404 });

  const isOwner = doc.user_id === user.id;
  const isAdmin = !isOwner && (await hasAdminAccess(user.id));
  if (!isOwner && !isAdmin) return new Response("Not found", { status: 404 });

  const { data: blob, error } = await db.storage.from(BUCKET).download(doc.file_path);
  if (error || !blob) return new Response("File unavailable", { status: 404 });

  let bytes: Uint8Array;
  try {
    bytes = decryptDocument(new Uint8Array(await blob.arrayBuffer()));
  } catch (err) {
    console.error("[documents] could not decrypt", doc.id, safeError(err));
    return new Response("This document couldn't be opened.", { status: 500 });
  }

  // Serve only what the bytes really are; anything else downloads as data.
  const kind = sniffFileType(bytes);
  const download = new URL(req.url).searchParams.get("download") === "1";

  await db.from("document_access_log").insert({
    document_id: doc.id,
    owner_id: doc.user_id,
    actor_id: user.id,
    actor_role: isOwner ? "client" : "admin",
    action: download ? "download" : "view",
  });

  const base = doc.file_name.replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(-60) || "document";
  const name = `${base}.${kind?.ext ?? "bin"}`;
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": kind?.mime ?? "application/octet-stream",
      "Content-Disposition": `${download || !kind ? "attachment" : "inline"}; filename="${name}"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
