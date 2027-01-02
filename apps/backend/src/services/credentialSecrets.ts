import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// REQ-CRED-001. The prefix marks ciphertext, so that a stored value is never encrypted twice.
const prefix = "enc:v1:";
const ivBytes = 12;
const tagBytes = 16;

export function requireCredentialsKey(env = process.env): Buffer {
  const value = env.CREDENTIALS_KEY?.trim() ?? "";
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new Error("Set CREDENTIALS_KEY to 64 hexadecimal characters. Create one with: openssl rand -hex 32");
  }
  return Buffer.from(value, "hex");
}

export const isEncrypted = (value: unknown): value is string => typeof value === "string" && value.startsWith(prefix);

export function encryptSecret<T>(value: T): T | string {
  if (typeof value !== "string" || !value || isEncrypted(value)) return value;
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv("aes-256-gcm", requireCredentialsKey(), iv);
  const text = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return prefix + Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64");
}

export function decryptSecret<T>(value: T): T | string {
  if (!isEncrypted(value)) return value;
  const data = Buffer.from(value.slice(prefix.length), "base64");
  try {
    const decipher = createDecipheriv("aes-256-gcm", requireCredentialsKey(), data.subarray(0, ivBytes), { authTagLength: tagBytes });
    decipher.setAuthTag(data.subarray(ivBytes, ivBytes + tagBytes));
    return Buffer.concat([decipher.update(data.subarray(ivBytes + tagBytes)), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("CREDENTIALS_KEY does not match the stored accounts. Restore the previous key, or remove the accounts and add them again.");
  }
}
