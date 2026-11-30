import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, isEncrypted } from "./crypto";

const SECRET = "a-very-long-session-secret-with-at-least-32-chars";

describe("crypto", () => {
  it("encrypts with enc:v1: format and round-trips with AES-256-GCM", () => {
    const plain = "sk-ant-api03-abcdefghijklmnop1234";
    const enc1 = encryptSecret(plain, SECRET);
    const enc2 = encryptSecret(plain, SECRET);
    expect(isEncrypted(enc1)).toBe(true);
    expect(enc1).toMatch(/^enc:v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(enc1).not.toContain(plain);
    expect(enc1).not.toBe(enc2);
    expect(decryptSecret(enc1, SECRET)).toBe(plain);
    expect(decryptSecret(enc2, SECRET)).toBe(plain);
  });

  it("returns legacy plaintext values as-is for backward compatibility", () => {
    expect(isEncrypted("sk-ant-legacy-plain")).toBe(false);
    expect(decryptSecret("sk-ant-legacy-plain", SECRET)).toBe("sk-ant-legacy-plain");
    expect(decryptSecret("sk-ant-legacy-plain", undefined)).toBe("sk-ant-legacy-plain");
  });

  it("handles missing or wrong secret and tampered ciphertext gracefully", () => {
    const plain = "sk-ant-api03-secret-value";
    expect(encryptSecret(plain, undefined)).toBe(plain);

    const enc = encryptSecret(plain, SECRET);
    expect(decryptSecret(enc, undefined)).toBeNull();
    expect(decryptSecret(enc, "different-secret-that-is-also-32-chars-long")).toBeNull();
    expect(decryptSecret(`${enc}x`, SECRET)).toBeNull();
    expect(decryptSecret("enc:v1:broken", SECRET)).toBeNull();
  });
});
