import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";
const IV_BYTES = 12;

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function isEncrypted(value: string): boolean {
  return value.startsWith(PREFIX);
}

/**
 * Encrypts a secret with AES-256-GCM using a key derived from SESSION_SECRET.
 * Format: "enc:v1:<iv>:<tag>:<ciphertext>" (base64url segments).
 * If SESSION_SECRET is unset (e.g. in unit tests), returns plaintext unchanged.
 */
export function encryptSecret(plaintext: string, secret: string | undefined = process.env.SESSION_SECRET): string {
  if (!secret) return plaintext;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ct.toString("base64url")}`;
}

/**
 * Decrypts a value produced by encryptSecret.
 * Plaintext values (without the "enc:v1:" prefix) are returned as-is for backward compatibility.
 * Returns null if decryption fails or SESSION_SECRET is missing for an encrypted value.
 */
export function decryptSecret(stored: string, secret: string | undefined = process.env.SESSION_SECRET): string | null {
  if (!isEncrypted(stored)) return stored;
  if (!secret) return null;
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, ctB64] = parts;
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const ct = Buffer.from(ctB64, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
