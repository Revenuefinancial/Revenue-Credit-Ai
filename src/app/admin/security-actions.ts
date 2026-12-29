"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { docEncryptionConfigured, encryptDocument, isEncrypted } from "@/lib/doc-crypto";
import { sniffFileType } from "@/lib/upload-check";
import { safeError } from "@/lib/log-safe";
import type { VerificationDocument } from "@/lib/types";

const BUCKET = "verification-documents";
const BATCH = 25;

// One-time job: encrypts identity documents uploaded before encryption was
// turned on. Each file is read, encrypted and written back to the same place.
// Runs in batches; click again until nothing is left. Safe to repeat.
export async function encryptExistingDocuments(): Promise<{ error?: string; message?: string }> {
  await requireAdmin();
  if (!docEncryptionConfigured()) {
    return { error: "DOC_ENCRYPTION_KEY isn't set in Vercel yet." };
  }
  const db = createAdminClient();
  const { data } = await db
    .from("verification_documents")
    .select("*")
    .eq("encrypted", false)
    .limit(BATCH);
  const docs = (data as VerificationDocument[] | null) ?? [];

  let done = 0;
  let failed = 0;
  for (const doc of docs) {
    try {
      const { data: blob, error } = await db.storage.from(BUCKET).download(doc.file_path);
      if (error || !blob) throw error ?? new Error("missing file");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!isEncrypted(bytes)) {
        const mime = sniffFileType(bytes)?.mime ?? blob.type ?? "application/pdf";
        const { error: upErr } = await db.storage
          .from(BUCKET)
          .upload(doc.file_path, encryptDocument(bytes), { contentType: mime, upsert: true });
        if (upErr) throw upErr;
        await db.from("verification_documents").update({ encrypted: true, mime_type: mime }).eq("id", doc.id);
      } else {
        await db.from("verification_documents").update({ encrypted: true }).eq("id", doc.id);
      }
      done += 1;
    } catch (err) {
      failed += 1;
      console.error("[security] could not encrypt document", doc.id, safeError(err));
    }
  }

  const { count } = await db
    .from("verification_documents")
    .select("id", { count: "exact", head: true })
    .eq("encrypted", false);
  revalidatePath("/admin");
  const left = count ?? 0;
  return {
    message: `Encrypted ${done} document${done === 1 ? "" : "s"}${failed ? `, ${failed} couldn't be processed (see logs)` : ""}. ${left === 0 ? "All identity documents are encrypted." : `${left} left — click again to continue.`}`,
  };
}
