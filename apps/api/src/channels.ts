import type { FastifyInstance } from "fastify";
import type { TenantContext } from "./shared/context.js";
import { ok } from "./shared/http.js";
import type { DomainService, MessagingService } from "./modules/messaging/index.js";
import { textChannelStatus, type TextProvider } from "./modules/messaging/index.js";
import type { PublishService } from "./modules/social/index.js";

/**
 * One overview of every channel (launch readiness): whether each is available, connected,
 * disconnected or not configured, and what that means for a first-time user. Composed here from
 * the messaging and social modules, so neither depends on the other.
 */
export function channelRoutes(
  app: FastifyInstance,
  d: {
    messaging: MessagingService;
    domains: DomainService;
    social: PublishService;
    textProviders: TextProvider[];
  },
) {
  app.get("/channels", async (req) => {
    const ctx: TenantContext = await req.tenant();
    const sending = d.messaging.status();
    const domains = await d.domains.list(ctx).catch(() => [] as { status: string }[]);
    const verified = domains.filter((x) => x.status === "verified").length;
    const email =
      sending.mode === "capture"
        ? {
            status: "available",
            detail: "test_inbox",
            message:
              "Emails are built, checked and sent to your test inbox. Delivery to real inboxes is switched on by VEYRA once Amazon SES production access is approved.",
          }
        : {
            status: verified > 0 ? "connected" : "not_configured",
            detail: sending.mode,
            message:
              verified > 0
                ? sending.mode === "allowlist"
                  ? "Emails go through Amazon SES, but only to approved test addresses."
                  : "Emails go through Amazon SES."
                : "Add and verify a sending domain to send email.",
          };
    const text = async (channel: "sms" | "whatsapp", label: string) => {
      const s = await textChannelStatus(d.textProviders, channel, ctx.orgId);
      return {
        status: s.status,
        provider: s.provider,
        message:
          s.status === "connected"
            ? `${label} is connected.`
            : `${label} is not connected. Templates can be written and tested in the test inbox; nothing is sent to phones.`,
      };
    };
    return ok(req, {
      email: { ...email, verified_domains: verified },
      social: await d.social.connections(ctx).catch(() => []),
      sms: await text("sms", "SMS"),
      whatsapp: await text("whatsapp", "WhatsApp"),
    });
  });
}
