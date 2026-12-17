import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Connection secret vault: AES-256-GCM with a key derived from the server
 * master key (`AGENTHUB_MASTER_KEY`). Plaintext API keys never leave the
 * service layer; stored payloads are `v1.<iv>.<tag>.<ciphertext>` (base64url).
 */
export class SecretVault {
  private readonly key: Buffer;

  constructor(masterKey: string) {
    if (typeof masterKey !== "string" || masterKey.trim().length < 8) {
      throw new Error("AGENTHUB_MASTER_KEY must be set (at least 8 characters) before storing connection keys");
    }
    this.key = createHash("sha256").update(masterKey, "utf8").digest();
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ["v1", iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
  }

  decrypt(payload: string): string {
    const parts = payload.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw new Error("unsupported vault payload");
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    if (iv.length !== 12 || tag.length !== 16) throw new Error("corrupt vault payload");
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  }
}

export function secretHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return "****";
  return `${trimmed.slice(0, 3)}…${trimmed.slice(-2)}`;
}
