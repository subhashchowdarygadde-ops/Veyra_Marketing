import type { TextChannel } from "./texts.js";

/**
 * SMS and WhatsApp providers (launch readiness, Channel integrations). Both are separately
 * configurable channels and possible paid add-ons. VEYRA ships no provider adapter yet: connecting
 * one costs money per message and needs the product owner's approval; WhatsApp also needs a
 * WhatsApp Business account, approved message templates and the contact's opt-in for WhatsApp.
 * Until an adapter is configured the channel is "not configured", templates can be written and
 * tested in the test inbox, and nothing is sent to a phone.
 */
export type TextConnection = "connected" | "disconnected" | "not_configured";

export interface TextDeliveryResult {
  ok: boolean;
  /** The provider's id for the message; delivery is confirmed later by its status callback. */
  providerMessageId?: string;
  code?: string;
  message?: string;
}

export interface TextProvider {
  readonly channel: TextChannel;
  /** The provider's name, for example twilio or meta-cloud-api. */
  readonly provider: string;
  connection(organizationId: string): Promise<TextConnection>;
  /** Hands one message to the provider. Accepted is not delivered: delivery comes from callbacks. */
  send(input: {
    organizationId: string;
    to: string;
    body: string;
    templateName?: string;
  }): Promise<TextDeliveryResult>;
}

export async function textChannelStatus(
  providers: TextProvider[],
  channel: TextChannel,
  organizationId: string,
) {
  const p = providers.find((x) => x.channel === channel);
  const status: TextConnection = p ? await p.connection(organizationId) : "not_configured";
  return { status, provider: p?.provider ?? null };
}
