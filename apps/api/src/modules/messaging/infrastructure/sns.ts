import { createPublicKey, verify } from "node:crypto";

/**
 * Amazon SNS messages (how SES delivers its events): signature verification and subscription
 * confirmation. https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 */
export interface SnsMessage {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
}

/** Only SNS's own certificate and subscription hosts are ever fetched. */
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

export function isSnsUrl(url: string, path?: RegExp): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" && SNS_HOST.test(u.hostname) && !u.port && (!path || path.test(u.pathname))
    );
  } catch {
    return false;
  }
}

export function parseSnsMessage(body: string): SnsMessage | null {
  try {
    const m = JSON.parse(body) as Partial<SnsMessage>;
    const strings = [
      "Type",
      "MessageId",
      "TopicArn",
      "Message",
      "Timestamp",
      "SignatureVersion",
      "Signature",
      "SigningCertURL",
    ] as const;
    if (!strings.every((k) => typeof m[k] === "string")) return null;
    if (!["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(m.Type!))
      return null;
    return m as SnsMessage;
  } catch {
    return null;
  }
}

function stringToSign(m: SnsMessage): string {
  const keys =
    m.Type === "Notification"
      ? [
          "Message",
          "MessageId",
          ...(m.Subject !== undefined ? ["Subject"] : []),
          "Timestamp",
          "TopicArn",
          "Type",
        ]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys.map((k) => `${k}\n${(m as unknown as Record<string, string>)[k] ?? ""}\n`).join("");
}

/** Fetches a PEM certificate (or public key) by URL; cached by the verifier. */
export type CertFetcher = (url: string) => Promise<string>;

export const fetchCert: CertFetcher = async (url) => {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Certificate download failed (${res.status})`);
  return res.text();
};

export class SnsVerifier {
  private readonly certs = new Map<string, Promise<string>>();
  constructor(private readonly fetcher: CertFetcher = fetchCert) {}

  /** True when the message is signed by SNS: certificate from an SNS host, signature valid, recent. */
  async verify(m: SnsMessage, now: Date): Promise<boolean> {
    if (!isSnsUrl(m.SigningCertURL, /\.pem$/)) return false;
    const algorithm =
      m.SignatureVersion === "1" ? "RSA-SHA1" : m.SignatureVersion === "2" ? "RSA-SHA256" : null;
    if (!algorithm) return false;
    // Replays of old messages are refused (SNS retries for up to an hour by default).
    const sent = new Date(m.Timestamp).getTime();
    if (Number.isNaN(sent) || Math.abs(now.getTime() - sent) > 2 * 60 * 60 * 1000) return false;
    let pem = this.certs.get(m.SigningCertURL);
    if (!pem) {
      pem = this.fetcher(m.SigningCertURL);
      this.certs.set(m.SigningCertURL, pem);
      pem.catch(() => this.certs.delete(m.SigningCertURL));
    }
    try {
      const key = createPublicKey(await pem);
      return verify(algorithm, Buffer.from(stringToSign(m)), key, Buffer.from(m.Signature, "base64"));
    } catch {
      return false;
    }
  }
}
