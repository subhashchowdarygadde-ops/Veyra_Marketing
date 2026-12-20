import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * AES-256-GCM for small secrets at rest (authenticator secrets, DKIM keys, webhook signing secrets).
 * Format: v1.<iv>.<tag>.<ciphertext>, base64url. New secrets are always sealed with the current key;
 * previous keys only open secrets sealed before a key rotation, until `reseal` has moved them over
 * (ops:reseal-secrets, R-05).
 */
export class SecretBox {
  private readonly key: Buffer;
  private readonly previous: Buffer[];
  constructor(base64Key: string, previousBase64Keys: readonly string[] = []) {
    this.key = SecretBox.parse(base64Key);
    this.previous = previousBase64Keys.map((k) => SecretBox.parse(k));
  }

  private static parse(base64Key: string): Buffer {
    const key = Buffer.from(base64Key, "base64");
    if (key.length !== 32) throw new Error("SecretBox key must be 32 bytes");
    return key;
  }

  seal(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return ["v1", iv, cipher.getAuthTag(), ct]
      .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
      .join(".");
  }

  open(sealed: string): string {
    return this.openWith(sealed).plaintext;
  }

  /**
   * The secret sealed again with the current key when it was sealed with a previous one; null when
   * it already uses the current key. Throws when no key opens it.
   */
  reseal(sealed: string): string | null {
    const { plaintext, current } = this.openWith(sealed);
    return current ? null : this.seal(plaintext);
  }

  private openWith(sealed: string): { plaintext: string; current: boolean } {
    const [v, iv, tag, ct] = sealed.split(".");
    if (v !== "v1" || !iv || !tag || !ct) throw new Error("Unrecognised sealed secret");
    const keys = [this.key, ...this.previous];
    for (const [i, key] of keys.entries()) {
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        const plaintext = Buffer.concat([
          decipher.update(Buffer.from(ct, "base64url")),
          decipher.final(),
        ]).toString("utf8");
        return { plaintext, current: i === 0 };
      } catch {
        // The authentication tag does not match this key: try the next one.
      }
    }
    throw new Error("No key opens this sealed secret");
  }
}

/** A separate key for one purpose, derived from a server secret (so one leaked key reveals no other). */
export function deriveKey(secret: string, purpose: string): string {
  return createHmac("sha256", secret).update(`veyra-marketing:${purpose}`).digest("base64url");
}

/**
 * Checks a signature against the current key and any previous ones, in constant time for each.
 * Links in emails already sent (unsubscribe, tracking, images) are signed with the key of the day
 * they were sent, so they keep working after the server secret is rotated.
 */
export function signatureMatches(
  keys: readonly Buffer[],
  sign: (key: Buffer) => string,
  given: string,
): boolean {
  const g = Buffer.from(given);
  let ok = false;
  for (const key of keys) {
    const expected = Buffer.from(sign(key));
    if (expected.length === g.length && timingSafeEqual(expected, g)) ok = true;
  }
  return ok;
}
