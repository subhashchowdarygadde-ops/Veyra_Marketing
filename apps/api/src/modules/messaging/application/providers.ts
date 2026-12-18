import type { Tx } from "../../../shared/db.js";

/** One email ready to hand to a provider. Provider SDK types never leave the adapters (ADR-0007). */
export interface OutgoingEmail {
  organizationId: string;
  messageId: string;
  from: string;
  to: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export type SendResult =
  | { status: "accepted"; providerMessageId: string }
  | { status: "rejected"; reason: string }
  | { status: "retryable"; reason: string };

export interface DomainRegistration {
  domain: string;
  selector: string;
  /** PEM, PKCS#8. */
  privateKey: string;
  mailFromDomain: string;
}

export interface EmailProvider {
  readonly name: "capture" | "ses";
  /**
   * Makes the domain known to the provider (with our DKIM key and the MAIL FROM domain) and returns
   * the provider's view of it, such as SES's verification status. Safe to call again.
   */
  registerDomain(d: DomainRegistration): Promise<string>;
  /** Called inside the organization's transaction, so the capture provider can store the email. */
  send(tx: Tx, email: OutgoingEmail): Promise<SendResult>;
}
