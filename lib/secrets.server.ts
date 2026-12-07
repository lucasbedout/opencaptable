import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// AES-256-GCM for company secrets (their own LLM key). The key comes from SECRETS_ENCRYPTION_KEY
// (32 bytes, base64), set only on the server. Ciphertext format: base64(iv).base64(tag).base64(data).

function key(): Buffer {
  const raw = process.env.SECRETS_ENCRYPTION_KEY?.trim();
  if (!raw) throw new Error("SECRETS_ENCRYPTION_KEY is not set");
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("SECRETS_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)");
  return k;
}

export function secretsConfigured(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

export function encryptSecret(plain: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

/** `aad` binds the ciphertext to its company: a row copied to another company does not decrypt. */
export function decryptSecret(blob: string, aad: string): string {
  const [iv, tag, data] = blob.split(".").map((p) => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString("utf8");
}

// Files (register import staging copies): one key per company and purpose, derived from the master
// key with HKDF, so a file is unreadable with another company's key even if moved. Format:
// "OCT1" | iv (12) | tag (16) | ciphertext. `aad` binds the bytes to their record (batch, file).
const FILE_MAGIC = Buffer.from("OCT1");

function companyKey(companyId: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", key(), Buffer.from("opencaptable/file-key/v1"), Buffer.from(`${purpose}:${companyId}`), 32));
}

export function encryptBytes(bytes: Uint8Array, companyId: string, purpose: string, aad: string): Uint8Array {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", companyKey(companyId, purpose), iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([c.update(bytes), c.final()]);
  return new Uint8Array(Buffer.concat([FILE_MAGIC, iv, c.getAuthTag(), data]));
}

export function decryptBytes(blob: Uint8Array, companyId: string, purpose: string, aad: string): Uint8Array {
  const b = Buffer.from(blob);
  if (b.length < 32 || !b.subarray(0, 4).equals(FILE_MAGIC)) throw new Error("not an encrypted file");
  const d = createDecipheriv("aes-256-gcm", companyKey(companyId, purpose), b.subarray(4, 16));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(b.subarray(16, 32));
  return new Uint8Array(Buffer.concat([d.update(b.subarray(32)), d.final()]));
}
