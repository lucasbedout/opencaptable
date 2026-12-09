import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

// Application-level encryption of cap-table values (docs/encryption.md).
//
// The master key is DATA_ENCRYPTION_KEY (32 bytes, base64). It lives only in the app runtime: the
// database, its dumps and the Storage browser only ever see ciphertext. Every company has its own
// key, derived with HKDF-SHA256(master, salt = company_id, info = "opencaptable-data-v1").
//
// Values: AES-256-GCM, random 12-byte IV, AAD binding the ciphertext to "<table>.<column>.<row id>"
// (a ciphertext moved to another row, column or company does not decrypt).
//   text  "enc:v1:<base64 iv>.<base64 tag>.<base64 ciphertext>"
//   bytes MAGIC (8 bytes) | iv (12) | tag (16) | ciphertext        (Storage objects, AAD = object path)
//
// Without the key (self-host that chose not to set it) values are stored in plaintext, as before.
// Hosted mode requires the key (lib/env.ts: the app answers 503 without it).

export const ENC_PREFIX = "enc:v1:";
const INFO = "opencaptable-data-v1";
const MAGIC = Buffer.from("OCTENC1\0", "latin1");

export class EncryptionError extends Error {
  status = 503;
}

let cachedRaw: string | undefined;
let cachedMaster: Buffer | null = null;
const companyKeys = new Map<string, Buffer>();

function masterKey(): Buffer | null {
  const raw = process.env.DATA_ENCRYPTION_KEY?.replace(/\\n/g, "").trim() ?? "";
  if (raw === cachedRaw) return cachedMaster;
  cachedRaw = raw;
  companyKeys.clear();
  if (!raw) {
    cachedMaster = null;
    return null;
  }
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) {
    cachedMaster = null;
    throw new EncryptionError("DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)");
  }
  cachedMaster = k;
  return k;
}

/** True when DATA_ENCRYPTION_KEY is set (and valid). */
export function encryptionEnabled(): boolean {
  return masterKey() !== null;
}

function hostedMode(): boolean {
  return process.env.HOSTED_MODE === "true";
}

/**
 * Writes refuse to store plaintext in hosted mode. Self-host without a key stores plaintext (the
 * company is its own operator). Returns the company key, or null when plaintext is allowed.
 */
function writeKey(companyId: string): Buffer | null {
  const master = masterKey();
  if (!master) {
    if (hostedMode()) throw new EncryptionError("DATA_ENCRYPTION_KEY is not set: hosted mode refuses to store cap-table data unencrypted.");
    return null;
  }
  return companyKey(companyId, master);
}

/**
 * True when values may be stored as they are (no key, self-host). Throws in hosted mode without a
 * key. False when they must be encrypted.
 */
export function storesPlaintext(): boolean {
  if (masterKey()) return false;
  if (hostedMode()) throw new EncryptionError("DATA_ENCRYPTION_KEY is not set: hosted mode refuses to store cap-table data unencrypted.");
  return true;
}

function readKey(companyId: string): Buffer {
  const master = masterKey();
  if (!master) throw new EncryptionError("This value is encrypted and DATA_ENCRYPTION_KEY is not set.");
  return companyKey(companyId, master);
}

function companyKey(companyId: string, master: Buffer): Buffer {
  let k = companyKeys.get(companyId);
  if (!k) {
    k = Buffer.from(hkdfSync("sha256", master, Buffer.from(companyId, "utf8"), Buffer.from(INFO, "utf8"), 32));
    companyKeys.set(companyId, k);
  }
  return k;
}

/** HKDF output for tests (known-answer vectors). */
export function deriveCompanyKeyForTest(masterBase64: string, companyId: string): string {
  return Buffer.from(hkdfSync("sha256", Buffer.from(masterBase64, "base64"), Buffer.from(companyId, "utf8"), Buffer.from(INFO, "utf8"), 32)).toString("hex");
}

/**
 * Blind index: HMAC-SHA256 of a value with a key derived from the company key, hex. Lets the
 * database enforce uniqueness (a class code, a source id) and the app look a record up, without the
 * value itself being readable. Same value, same company, same scope: same index. Without
 * DATA_ENCRYPTION_KEY (self-host, plaintext) a plain SHA-256 of company, scope and value.
 */
export function blindIndex(companyId: string, scope: string, value: string): string {
  const master = masterKey();
  if (!master) {
    if (hostedMode()) throw new EncryptionError("DATA_ENCRYPTION_KEY is not set: hosted mode refuses to store cap-table data unencrypted.");
    return createHash("sha256").update(`${companyId}\0${scope}\0${value}`).digest("hex");
  }
  const k = Buffer.from(hkdfSync("sha256", companyKey(companyId, master), Buffer.alloc(0), Buffer.from("opencaptable-blind-index-v1", "utf8"), 32));
  return createHmac("sha256", k).update(`${scope}\0${value}`).digest("hex");
}

export function isEncryptedText(v: unknown): v is string {
  return typeof v === "string" && v.startsWith(ENC_PREFIX);
}

/** Encrypt a string for one company, bound to `aad`. Plaintext comes back unchanged when encryption is off (self-host). */
export function encryptText(companyId: string, plaintext: string, aad: string): string {
  const key = writeKey(companyId);
  if (!key) return plaintext;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return `${ENC_PREFIX}${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${ct.toString("base64")}`;
}

let warnedPlaintext = false;

/**
 * Decrypt an "enc:v1:" value. Anything else is a value written before encryption was turned on
 * (or by a self-host without a key): returned as is, logged once. A ciphertext that does not
 * authenticate (wrong company, row or column, or tampered) throws.
 */
export function decryptText(companyId: string, value: string, aad: string): string {
  if (!isEncryptedText(value)) {
    if (!warnedPlaintext && encryptionEnabled()) {
      warnedPlaintext = true;
      console.warn("[encryption] read a plaintext cap-table value: run /api/ops/encrypt-existing to encrypt rows written before DATA_ENCRYPTION_KEY was set.");
    }
    return value;
  }
  const parts = value.slice(ENC_PREFIX.length).split(".");
  if (parts.length !== 3) throw new EncryptionError("Malformed encrypted value.");
  const [iv, tag, ct] = parts.map((p) => Buffer.from(p, "base64"));
  if (iv.length !== 12 || tag.length !== 16) throw new EncryptionError("Malformed encrypted value.");
  try {
    const d = createDecipheriv("aes-256-gcm", readKey(companyId), iv);
    d.setAAD(Buffer.from(aad, "utf8"));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch (e) {
    if (e instanceof EncryptionError) throw e;
    throw new EncryptionError(`An encrypted value does not authenticate (${aad.split(".").slice(0, 2).join(".")}).`);
  }
}

export function isEncryptedBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= MAGIC.length + 28 && Buffer.from(bytes.buffer, bytes.byteOffset, MAGIC.length).equals(MAGIC);
}

/** Encrypt a file's bytes for one company, bound to its object path. Unchanged when encryption is off. */
export function encryptBytes(companyId: string, bytes: Uint8Array, aad: string): Uint8Array {
  const key = writeKey(companyId);
  if (!key) return bytes;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(bytes), c.final()]);
  return new Uint8Array(Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]));
}

/** Decrypt a Storage object. Objects uploaded before encryption are returned as is. */
export function decryptBytes(companyId: string, bytes: Uint8Array, aad: string): Uint8Array {
  if (!isEncryptedBytes(bytes)) return bytes;
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const iv = b.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = b.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const ct = b.subarray(MAGIC.length + 28);
  try {
    const d = createDecipheriv("aes-256-gcm", readKey(companyId), iv);
    d.setAAD(Buffer.from(aad, "utf8"));
    d.setAuthTag(tag);
    return new Uint8Array(Buffer.concat([d.update(ct), d.final()]));
  } catch (e) {
    if (e instanceof EncryptionError) throw e;
    throw new EncryptionError("An encrypted file does not authenticate.");
  }
}

// ---------------------------------------------------------------------------
// Short-lived download tokens for agents (MCP get_document): an app URL replaces the raw Storage
// signed URL, which would serve ciphertext. HMAC with a key derived from the master key.
// ---------------------------------------------------------------------------

function downloadKey(): Buffer {
  const master = masterKey();
  if (!master) throw new EncryptionError("DATA_ENCRYPTION_KEY is not set.");
  return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), Buffer.from("opencaptable-download-v1", "utf8"), 32));
}

export function signDownloadToken(companyId: string, documentId: string, expiresAtSec: number): string {
  const mac = createHmac("sha256", downloadKey()).update(`${companyId}.${documentId}.${expiresAtSec}`).digest("base64url");
  return `${expiresAtSec}.${mac}`;
}

export function verifyDownloadToken(companyId: string, documentId: string, token: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp >= nowSec)) return false;
  const expected = Buffer.from(createHmac("sha256", downloadKey()).update(`${companyId}.${documentId}.${exp}`).digest("base64url"));
  const got = Buffer.from(m[2]);
  return expected.length === got.length && timingSafeEqual(expected, got);
}
