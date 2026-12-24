// Server-side checks for every file uploaded to the app (credit reports,
// identity documents, dispute letters).
//
// The browser-supplied file type and name can be anything, so we look at the
// file's actual first bytes ("magic numbers") to confirm it really is a PDF,
// PNG or JPEG, store it with that verified type and a matching extension,
// and refuse PDFs that carry embedded scripts or launch actions.

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export interface UploadKind {
  mime: "application/pdf" | "image/png" | "image/jpeg";
  ext: "pdf" | "png" | "jpg";
}

const PDF: UploadKind = { mime: "application/pdf", ext: "pdf" };
const PNG: UploadKind = { mime: "image/png", ext: "png" };
const JPEG: UploadKind = { mime: "image/jpeg", ext: "jpg" };

function startsWith(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}

// Identifies a file from its contents. Returns null for anything else.
export function sniffFileType(bytes: Uint8Array): UploadKind | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return PNG;
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return JPEG;
  // "%PDF-" must appear in the first 1 KB (the PDF spec allows a short preamble).
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  if (head.includes("%PDF-")) return PDF;
  return null;
}

// PDF features that run code or open other programs when the file is viewed.
// Bank and bureau statements don't need them.
const RISKY_PDF = /\/(JavaScript|JS|Launch|EmbeddedFiles|RichMedia)\b/;

export function pdfHasActiveContent(bytes: Uint8Array): boolean {
  return RISKY_PDF.test(new TextDecoder("latin1").decode(bytes));
}

// Safe storage name: original name without its extension, limited to
// harmless characters, plus the extension that matches the real contents.
export function storageFileName(original: string, kind: UploadKind): string {
  const base = original.replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(-60);
  return `${base || "file"}.${kind.ext}`;
}

export type UploadCheck =
  | { ok: true; kind: UploadKind; bytes: Uint8Array; size: number; storageName: string }
  | { ok: false; error: string };

export async function checkUpload(file: FormDataEntryValue | null): Promise<UploadCheck> {
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: "Please choose a file to upload." };
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return { ok: false, error: "File is too large (max 10 MB)." };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffFileType(bytes);
  if (!kind) {
    return {
      ok: false,
      error:
        "This file isn't a PDF, PNG or JPG. Please upload the original PDF or a photo of the document.",
    };
  }
  if (kind === PDF && pdfHasActiveContent(bytes)) {
    return {
      ok: false,
      error:
        "This PDF contains embedded scripts or attachments, which we can't accept for security. Open it and use Print → Save as PDF, then upload the new copy.",
    };
  }

  return { ok: true, kind, bytes, size: bytes.byteLength, storageName: storageFileName(file.name, kind) };
}
