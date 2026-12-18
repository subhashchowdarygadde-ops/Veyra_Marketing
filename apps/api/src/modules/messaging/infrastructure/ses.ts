import { createPrivateKey } from "node:crypto";
import {
  CreateEmailIdentityCommand,
  GetEmailIdentityCommand,
  PutEmailIdentityMailFromAttributesCommand,
  SESv2Client,
  SendEmailCommand,
} from "@aws-sdk/client-sesv2";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import type {
  DomainRegistration,
  EmailProvider,
  OutgoingEmail,
  SendResult,
} from "../application/providers.js";

/** The part of the SES client the adapter uses, so tests can stand in for AWS. */
export interface SesClientLike {
  send(command: object): Promise<unknown>;
}

export interface SesSettings {
  region: string;
  /** Configuration set with the event destination for delivery events (slice 3b part 2). */
  configurationSet?: string;
}

const RETRYABLE = new Set([
  "TooManyRequestsException",
  "ThrottlingException",
  "LimitExceededException",
  "InternalFailure",
  "ServiceUnavailable",
  "ServiceUnavailableException",
  "RequestTimeout",
  "TimeoutError",
]);

/**
 * Amazon SES v2 (ADR-0010). Credentials come from the runtime's IAM role through the AWS SDK's
 * default chain: none are configured or stored by VEYRA Marketing. Only constructed when
 * SENDING_MODE is allowlist (or live, once approved).
 */
export class SesProvider implements EmailProvider {
  readonly name = "ses" as const;
  private readonly client: SesClientLike;

  constructor(
    private readonly settings: SesSettings,
    client?: SesClientLike,
  ) {
    this.client = client ?? new SESv2Client({ region: settings.region });
  }

  async registerDomain(d: DomainRegistration): Promise<string> {
    const key = createPrivateKey(d.privateKey).export({ type: "pkcs1", format: "der" }).toString("base64");
    try {
      await this.client.send(
        new CreateEmailIdentityCommand({
          EmailIdentity: d.domain,
          DkimSigningAttributes: { DomainSigningSelector: d.selector, DomainSigningPrivateKey: key },
          ...(this.settings.configurationSet ? { ConfigurationSetName: this.settings.configurationSet } : {}),
        }),
      );
    } catch (err) {
      if ((err as { name?: string }).name !== "AlreadyExistsException") throw err;
    }
    await this.client.send(
      new PutEmailIdentityMailFromAttributesCommand({
        EmailIdentity: d.domain,
        MailFromDomain: d.mailFromDomain,
        BehaviorOnMxFailure: "REJECT_MESSAGE",
      }),
    );
    const identity = (await this.client.send(new GetEmailIdentityCommand({ EmailIdentity: d.domain }))) as {
      VerificationStatus?: string;
    };
    return (identity.VerificationStatus ?? "PENDING").toLowerCase();
  }

  async send(_tx: unknown, e: OutgoingEmail): Promise<SendResult> {
    const raw = await new MailComposer({
      from: e.from,
      to: e.to,
      replyTo: e.replyTo ?? undefined,
      subject: e.subject,
      html: e.html,
      text: e.text,
      headers: e.headers,
    })
      .compile()
      .build();
    try {
      const out = (await this.client.send(
        new SendEmailCommand({
          Destination: { ToAddresses: [e.to] },
          Content: { Raw: { Data: raw } },
          ...(this.settings.configurationSet ? { ConfigurationSetName: this.settings.configurationSet } : {}),
          // Delivery events carry these back (slice 3b part 2).
          EmailTags: [
            { Name: "organization_id", Value: e.organizationId },
            { Name: "message_id", Value: e.messageId },
          ],
        }),
      )) as { MessageId?: string };
      if (!out.MessageId) return { status: "retryable", reason: "SES returned no message id" };
      return { status: "accepted", providerMessageId: out.MessageId };
    } catch (err) {
      const name = (err as { name?: string }).name ?? "Error";
      const reason = `${name}: ${(err as Error).message}`.slice(0, 500);
      return RETRYABLE.has(name) ? { status: "retryable", reason } : { status: "rejected", reason };
    }
  }
}
