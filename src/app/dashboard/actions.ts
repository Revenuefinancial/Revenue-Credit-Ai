"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireUser, getProfile } from "@/lib/auth";
import {
  notifyReportReceived,
  notifyAdminReportUploaded,
  notifyAdminVerificationUploaded,
} from "@/lib/notifications";
import { categoryTitle } from "@/lib/verification";
import type { VerificationCategory } from "@/lib/types";
import { checkUpload } from "@/lib/upload-check";
import { docEncryptionConfigured, encryptDocument } from "@/lib/doc-crypto";
import { safeError } from "@/lib/log-safe";

export interface UploadState {
  error?: string;
  message?: string;
}


const CREDIT_BUCKET = "credit-reports";

export async function uploadReport(
  _prev: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const user = await requireUser();
  const file = formData.get("file");

  // Checks the file's real contents, not just its name or declared type.
  const checked = await checkUpload(file);
  if (!checked.ok) return { error: checked.error };
  const fileName = (file as File).name;

  const supabase = await createClient();
  const path = `${user.id}/${Date.now()}-${checked.storageName}`;

  const { error: uploadError } = await supabase.storage
    .from(CREDIT_BUCKET)
    .upload(path, checked.bytes, { contentType: checked.kind.mime, upsert: false });
  if (uploadError) {
    console.error("[upload] storage upload failed", safeError(uploadError));
    return { error: "Upload failed. Please try again." };
  }

  const { error: insertError } = await supabase.from("credit_reports").insert({
    user_id: user.id,
    file_path: path,
    file_name: fileName,
    file_size: checked.size,
  });
  if (insertError) {
    console.error("[upload] could not save record", safeError(insertError));
    return { error: "We couldn't save your upload. Please try again." };
  }

  const profile = await getProfile();
  await notifyReportReceived(profile?.email ?? user.email ?? null);
  await notifyAdminReportUploaded(profile?.email ?? user.email ?? null);

  revalidatePath("/dashboard");
  return { message: "Credit report uploaded. Our team will review it shortly." };
}

const VERIFICATION_BUCKET = "verification-documents";
const VERIFICATION_CATEGORIES = new Set<VerificationCategory>([
  "photo_id",
  "proof_of_address",
  "proof_of_ssn",
]);

// Client uploads one identity-verification document (photo ID, proof of
// address, or proof of SSN). Stored privately under their own uid folder,
// then a human admin reviews it. Each upload starts as 'pending'.
export async function uploadVerificationDocument(
  _prev: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const user = await requireUser();
  const categoryRaw = (formData.get("category") as string | null) ?? "";
  const docType = (formData.get("doc_type") as string | null)?.trim() || null;
  const file = formData.get("file");

  if (!VERIFICATION_CATEGORIES.has(categoryRaw as VerificationCategory)) {
    return { error: "Please choose which document you're uploading." };
  }
  const category = categoryRaw as VerificationCategory;

  // Checks the file's real contents, not just its name or declared type.
  const checked = await checkUpload(file);
  if (!checked.ok) return { error: checked.error };
  const fileName = (file as File).name;

  // Identity documents are encrypted before they're stored.
  if (!docEncryptionConfigured()) {
    console.error("[upload] DOC_ENCRYPTION_KEY missing — identity upload refused");
    return { error: "Secure uploads are temporarily unavailable. Please try again later." };
  }
  const encrypted = encryptDocument(checked.bytes);

  const supabase = await createClient();
  const path = `${user.id}/${category}/${Date.now()}-${checked.storageName}`;

  const { error: uploadError } = await supabase.storage
    .from(VERIFICATION_BUCKET)
    .upload(path, encrypted, { contentType: checked.kind.mime, upsert: false });
  if (uploadError) {
    console.error("[upload] storage upload failed", safeError(uploadError));
    return { error: "Upload failed. Please try again." };
  }

  const { error: insertError } = await supabase
    .from("verification_documents")
    .insert({
      user_id: user.id,
      category,
      doc_type: docType,
      file_path: path,
      file_name: fileName,
      file_size: checked.size,
      encrypted: true,
      mime_type: checked.kind.mime,
    });
  if (insertError) {
    console.error("[upload] could not save record", safeError(insertError));
    return { error: "We couldn't save your upload. Please try again." };
  }

  const profile = await getProfile();
  await notifyAdminVerificationUploaded(
    profile?.email ?? user.email ?? null,
    categoryTitle(category),
  );

  revalidatePath("/dashboard");
  return {
    message: `${categoryTitle(category)} uploaded. We'll review it shortly.`,
  };
}

export interface AddressState {
  error?: string;
  message?: string;
}

// Saves the client's mailing address to their profile. This is printed at the
// top of every generated dispute letter, so the bureaus can respond to them.
export async function saveMailingAddress(
  _prev: AddressState,
  formData: FormData,
): Promise<AddressState> {
  const user = await requireUser();
  const address = (formData.get("mailing_address") as string | null)?.trim() || null;

  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ mailing_address: address })
    .eq("id", user.id);
  if (error) {
    console.error("[dashboard] save failed", safeError(error));
    return { error: "We couldn't save that. Please try again." };
  }

  revalidatePath("/dashboard");
  return { message: "Mailing address saved." };
}

export interface ScoreState {
  error?: string;
  message?: string;
}

const SCORE_BUREAUS = new Set(["Merged", "Equifax", "Experian", "TransUnion"]);

// Client self-reports a credit score from their latest report pull. Stored in
// score_history so the dashboard can chart progress over time.
export async function logScore(
  _prev: ScoreState,
  formData: FormData,
): Promise<ScoreState> {
  const user = await requireUser();
  const score = Number(formData.get("score"));
  const bureauRaw = (formData.get("bureau") as string | null)?.trim() || "Merged";
  const bureau = SCORE_BUREAUS.has(bureauRaw) ? bureauRaw : "Merged";

  if (!Number.isInteger(score) || score < 300 || score > 850) {
    return { error: "Enter a score between 300 and 850." };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("score_history").insert({
    user_id: user.id,
    bureau,
    score,
    source: "smartcredit",
  });
  if (error) {
    console.error("[dashboard] save failed", safeError(error));
    return { error: "We couldn't save that. Please try again." };
  }

  revalidatePath("/dashboard");
  return { message: "Score logged." };
}

// Returns a short-lived signed URL for a private file the caller owns.
// RLS on storage.objects enforces ownership; we also re-check the path prefix.
export async function getDownloadUrl(
  bucket: "credit-reports" | "dispute-letters" | "verification-documents",
  path: string,
): Promise<{ url?: string; error?: string }> {
  const user = await requireUser();
  // Identity documents are encrypted; they open only through the secure route.
  if (bucket === "verification-documents") {
    return { error: "Open identity documents with the View button." };
  }
  if (!path.startsWith(`${user.id}/`)) {
    return { error: "Not authorized for this file." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(path, 60);
  if (error || !data) return { error: error?.message ?? "Could not create link." };
  return { url: data.signedUrl };
}
