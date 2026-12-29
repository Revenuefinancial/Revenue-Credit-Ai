// App-level encryption for identity documents (photo ID, proof of address,
// proof of Social Security number). Files are encrypted on our server before
// they reach storage, so the stored file is unreadable without the key —
// including to anyone with direct access to the storage bucket.
//
// Format: "RCAENC1" (7 bytes) | IV (12 bytes) | auth tag (16 bytes) | ciphertext
// Cipher: AES-256-GCM (authenticated: a tampered file fails to decrypt).
// Key:    DOC_ENCRYPTION_KEY, 32 random bytes in base64, set in Vercel.
//         Generate one with:  openssl rand -base64 32
//         Keep a copy somewhere safe — files can't be opened without it.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const MAGIC = Buffer.from("RCAENC1", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;

function key(): Buffer {
  const raw = process.env.DOC_ENCRYPTION_KEY;
  if (!raw) throw new Error("DOC_ENCRYPTION_KEY is not set");
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("DOC_ENCRYPTION_KEY must be 32 bytes (base64)");
  return k;
}

export function docEncryptionConfigured(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

/** True when the bytes are in our encrypted format. */
export function isEncrypted(bytes: Uint8Array): boolean {
  return bytes.length > MAGIC.length && Buffer.from(bytes.subarray(0, MAGIC.length)).equals(MAGIC);
}

export function encryptDocument(plain: Uint8Array): Uint8Array {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return new Uint8Array(Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]));
}

/**
 * Returns the original file. Files stored before encryption was turned on
 * are returned as they are.
 */
export function decryptDocument(stored: Uint8Array): Uint8Array {
  if (!isEncrypted(stored)) return stored;
  const buf = Buffer.from(stored);
  const iv = buf.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
  const tag = buf.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
  const body = buf.subarray(MAGIC.length + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([decipher.update(body), decipher.final()]));
}
