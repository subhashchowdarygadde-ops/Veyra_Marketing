import { createHash } from "node:crypto";
import { validation } from "./errors.js";

/**
 * Normalisation of the identifiers that recognise a contact (shared by the audience and consent
 * modules, so de-duplication and suppression always agree on what "the same address" means).
 */
export type IdentifierType = "email" | "phone" | "external_id";
export type IdentifierChannel = "email" | "sms" | "whatsapp";

// Deliberately permissive local part (RFC 5321 allows much more than most validators accept), strict
// enough to refuse obvious junk. Provider-specific rewriting (dots, +tags) is NOT applied: those can
// be different mailboxes, and rewriting would merge different people.
const EMAIL_RE =
  /^[^\s@"(),:;<>[\\\]]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normaliseEmail(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  if (v.length > 254 || !EMAIL_RE.test(v)) return null;
  return v;
}

/**
 * Phone numbers are stored in E.164 (+ country code and number, no spaces). Without a country code a
 * number is ambiguous for a global product, so it is refused rather than guessed.
 */
export function normalisePhone(raw: string): string | null {
  let v = raw.trim().replace(/[\s().-]/g, "");
  if (v.startsWith("00")) v = `+${v.slice(2)}`;
  return /^\+[1-9][0-9]{6,14}$/.test(v) ? v : null;
}

export function normaliseExternalId(raw: string): string | null {
  const v = raw.trim();
  return v.length >= 1 && v.length <= 200 && ![...v].some((c) => c.charCodeAt(0) < 32) ? v : null;
}

export function normaliseIdentifier(type: IdentifierType, raw: string): string | null {
  return type === "email"
    ? normaliseEmail(raw)
    : type === "phone"
      ? normalisePhone(raw)
      : normaliseExternalId(raw);
}

/** Like normaliseIdentifier, but throws a validation error that names the field. */
export function requireIdentifier(type: IdentifierType, raw: string, field: string = type): string {
  const v = normaliseIdentifier(type, raw);
  if (v === null)
    throw validation("Check the highlighted fields", [
      {
        field,
        code: "invalid",
        message:
          type === "email"
            ? "Enter a valid email address"
            : type === "phone"
              ? "Enter the number with its country code, for example +91 98765 43210"
              : "Use 1 to 200 printable characters",
      },
    ]);
  return v;
}

/**
 * Hash of an address on a channel, scoped to one organization. Suppressions and consent proof are
 * matched by this hash, so they keep working after the contact (and its address) is erased.
 * SMS and WhatsApp share the phone number, but are suppressed separately.
 */
export function identifierHash(orgId: string, channel: IdentifierChannel, normalised: string): Buffer {
  return createHash("sha256").update(`${orgId}:${channel}:${normalised}`).digest();
}

/** "jane@example.com" -> "j***@example.com", "+919876543210" -> "+91******3210". */
export function identifierHint(channel: IdentifierChannel, normalised: string): string {
  if (channel === "email") {
    const [local, domain] = normalised.split("@");
    return `${local!.slice(0, 1)}***@${domain}`;
  }
  return `${normalised.slice(0, 3)}${"*".repeat(Math.max(normalised.length - 7, 2))}${normalised.slice(-4)}`;
}

/** The identifier type a channel is addressed by. */
export const channelIdentifier = (channel: IdentifierChannel): IdentifierType =>
  channel === "email" ? "email" : "phone";

/**
 * Hash of a visitor's IP address, scoped to one organization (proof on consent records and form
 * submissions without keeping the address itself).
 */
export function hashIp(orgId: string, ip: string): string {
  return createHash("sha256").update(`${orgId}:ip:${ip}`).digest("hex");
}
