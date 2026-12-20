import type { ErrorDetail } from "../../../shared/errors.js";

/**
 * Text messages (SMS and WhatsApp, Phase 6). Pure rules: how many SMS parts a text takes, and what
 * stops a text template from being used. Nothing here sends anything.
 */
export type TextChannel = "sms" | "whatsapp";

// GSM 03.38 basic character set, and the extension table (each extension character costs two).
const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "^{}\\[~]|€\f";
const BASIC = new Set(GSM_BASIC);
const EXTENDED = new Set(GSM_EXTENDED);

export const SMS_MAX_PARTS = 10;
export const WHATSAPP_MAX_CHARS = 1024;

export interface SmsLength {
  encoding: "gsm7" | "ucs2";
  /** Characters as the network counts them (GSM septets, or UTF-16 code units). */
  units: number;
  parts: number;
  /** Units left in the last part before another part is needed. */
  remaining: number;
}

/**
 * GSM-7 when every character is in the GSM alphabet (160 per text, 153 per part when split), otherwise
 * UCS-2 (70, or 67 per part), counted in UTF-16 code units so an emoji takes two.
 */
export function smsLength(text: string): SmsLength {
  let septets = 0;
  let gsm = true;
  for (const ch of text) {
    if (BASIC.has(ch)) septets += 1;
    else if (EXTENDED.has(ch)) septets += 2;
    else {
      gsm = false;
      break;
    }
  }
  const [encoding, units, single, multi] = gsm
    ? (["gsm7", septets, 160, 153] as const)
    : (["ucs2", text.length, 70, 67] as const);
  const parts = units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi);
  const capacity = parts <= 1 ? single : parts * multi;
  return { encoding, units, parts, remaining: capacity - units };
}

/** "Reply STOP to opt out" or any wording with the word STOP, in any case. */
const OPT_OUT = /\bstop\b/i;

/** What stops a text template from being sent, by field. Empty when it is ready. */
export function checkText(channel: TextChannel, body: string): ErrorDetail[] {
  const issues: ErrorDetail[] = [];
  if (!body.trim()) issues.push({ field: "body", code: "required", message: "Write the message" });
  if (channel === "sms") {
    const len = smsLength(body);
    if (len.parts > SMS_MAX_PARTS)
      issues.push({
        field: "body",
        code: "too_long",
        message: `Too long: ${len.parts} SMS parts (at most ${SMS_MAX_PARTS})`,
      });
    if (body.trim() && !OPT_OUT.test(body))
      issues.push({
        field: "body",
        code: "opt_out_missing",
        message: 'Say how to opt out, such as "Reply STOP to opt out"',
      });
  } else if ([...body].length > WHATSAPP_MAX_CHARS) {
    issues.push({
      field: "body",
      code: "too_long",
      message: `WhatsApp templates take at most ${WHATSAPP_MAX_CHARS} characters`,
    });
  }
  return issues;
}

/** E.164: a plus, a country code and up to 15 digits in all. */
export function isE164(phone: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(phone);
}
