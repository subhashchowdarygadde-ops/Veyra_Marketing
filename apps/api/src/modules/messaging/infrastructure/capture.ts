import type { Tx } from "../../../shared/db.js";
import { newId } from "../../../shared/ids.js";
import type { EmailProvider, OutgoingEmail, SendResult } from "../application/providers.js";

/**
 * SENDING_MODE=capture (development, staging, and production until live sending is approved): emails
 * are stored in the organization's test inbox (captured_emails, kept 7 days) instead of being sent.
 */
export class CaptureProvider implements EmailProvider {
  readonly name = "capture" as const;

  async registerDomain(): Promise<string> {
    return "capture";
  }

  async send(tx: Tx, e: OutgoingEmail): Promise<SendResult> {
    const id = newId();
    await tx
      .insertInto("captured_emails")
      .values({
        id,
        organization_id: e.organizationId,
        message_id: e.messageId,
        from_header: e.from,
        to_address: e.to,
        reply_to: e.replyTo,
        subject: e.subject,
        html: e.html,
        text: e.text,
        headers: JSON.stringify(e.headers),
      })
      .execute();
    return { status: "accepted", providerMessageId: `capture-${id}` };
  }
}
