import { createHash, randomBytes } from "node:crypto";
import { sql } from "kysely";
import type { ContactInput, ContactService } from "../../audience/index.js";
import type { ConsentService, PreferenceService, PublicRequest } from "../../consent/index.js";
import type { Clock } from "../../../shared/clock.js";
import { contactContext } from "../../../shared/context.js";
import { withTenant, withoutTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, validation } from "../../../shared/errors.js";
import { hashIp } from "../../../shared/identifiers.js";
import { newId } from "../../../shared/ids.js";
import { enqueueSystemEmail } from "../../../shared/jobs.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import {
  needsDoubleOptIn,
  originOf,
  parseSubmission,
  type FormDefinition,
  type FormSettings,
} from "../domain/definition.js";

const CONFIRM_DAYS = 7;
/** Faster than a person can fill in a form: treated as a bot. */
const MIN_FILL_MS = 1500;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

export interface SubmitInput {
  values: Record<string, unknown>;
  utm?: Partial<Record<(typeof UTM_KEYS)[number], string>>;
  page_url?: string;
  /** The landing page the form was sent on (its analytics count the submission). */
  landing_page_id?: string;
  /** The website visitor id of the VEYRA tracking snippet, when the visitor allowed tracking. */
  anonymous_id?: string;
  /** Honeypot: a field people never see. Bots fill it. */
  _hp?: string;
  /** Milliseconds between showing the form and submitting it. */
  elapsed_ms?: number;
}

interface PublishedForm {
  id: string;
  organization_id: string;
  brand_id: string;
  brand_name: string;
  version: number;
  definition: FormDefinition;
  settings: FormSettings;
}

/**
 * What a ticked consent box records: marketing on its channel, and its topic when it names one (a
 * topic is only sent to people who also accept the channel). Repeats are no-ops in the ledger.
 */
const scopes = (topicId: string | null): (string | null)[] => (topicId ? [null, topicId] : [null]);

const notAvailable = () => new AppError("not_found", "This form is not available");

/**
 * Public side of forms: the hosted page and embed script read the published form, people submit it,
 * and confirm double opt-in. No sign-in: a form is found by its public key, then all work runs with
 * the form's organization as tenant and the person as actor (`contact`).
 */
export class PublicFormService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly contacts: ContactService,
    private readonly consent: ConsentService,
    private readonly preferences: PreferenceService,
    private readonly opts: {
      webPublicUrl: string;
      /** Origin of the landing pages service (PAGES_PUBLIC_URL): its pages may use any form. */
      pagesOrigin?: string;
      /** Content module port: whether a host is a verified landing page domain of the organization. */
      isPageDomain?: (orgId: string, host: string) => Promise<boolean>;
      /** Tracking module port: links a website visitor to the contact a submission found or created. */
      linkVisitor?: (tx: Tx, orgId: string, anonymousId: string, contactId: string) => Promise<void>;
    },
  ) {}

  /** Whether a browser at `origin` may use the form (the hosted page always may). */
  async originAllowed(key: string, origin: string | undefined): Promise<boolean> {
    if (!origin) return true;
    if (origin === new URL(this.opts.webPublicUrl).origin || origin === this.opts.pagesOrigin) return true;
    const form = await this.published(key).catch(() => null);
    if (!form) return false;
    if (form.settings.allowed_origins.includes(originOf(origin) ?? "")) return true;
    // Landing pages on the organization's own verified domains (5c).
    let host: string;
    try {
      host = new URL(origin).hostname;
    } catch {
      return false;
    }
    return this.opts.isPageDomain ? this.opts.isPageDomain(form.organization_id, host) : false;
  }

  /** What a page needs to render the form. Counts a view. */
  async definition(key: string) {
    const f = await this.published(key);
    await withTenant(this.db, f.organization_id, (tx) =>
      tx
        .updateTable("forms")
        .set({ view_count: sql`view_count + 1` })
        .where("id", "=", f.id)
        .execute(),
    );
    return {
      key,
      brand: f.brand_name,
      title: f.definition.title ?? null,
      description: f.definition.description ?? null,
      submit_label: f.definition.submit_label,
      step_titles: f.definition.step_titles ?? null,
      // Hidden fields are filled in on the server; what saves where is not shown.
      fields: f.definition.fields
        .filter((x) => x.type !== "hidden")
        .map((x) => ({
          id: x.id,
          type: x.type,
          label: x.label,
          required: Boolean(x.required),
          placeholder: x.placeholder ?? null,
          help: x.help ?? null,
          options: x.options ?? null,
          consent_text: x.consent?.text ?? null,
          step: x.step ?? 0,
          show_if: x.show_if ?? null,
        })),
    };
  }

  /**
   * A submission: spam is stored and answered like success (bots learn nothing); otherwise the
   * contact is created, or an existing one gets the answers it lacks, the form's lists and tags are
   * applied, and ticked consent boxes are recorded at once or after email confirmation.
   */
  async submit(key: string, input: SubmitInput, req: PublicRequest) {
    const f = await this.published(key);
    const parsed = parseSubmission(f.definition, input.values ?? {});
    const spamReason = input._hp
      ? "honeypot"
      : input.elapsed_ms !== undefined && input.elapsed_ms < MIN_FILL_MS
        ? "too_fast"
        : null;
    const done = {
      status: "accepted" as string,
      message: f.settings.success_message,
      redirect_url: f.settings.redirect_url,
    };
    const utm = Object.fromEntries(
      UTM_KEYS.filter((k) => typeof input.utm?.[k] === "string" && input.utm[k]!.length <= 200).map((k) => [
        k,
        input.utm![k],
      ]),
    );
    const meta = {
      ip_hash: req.ip ? Buffer.from(hashIp(f.organization_id, req.ip), "hex") : null,
      user_agent: req.userAgent?.slice(0, 500) ?? null,
      page_url: input.page_url?.slice(0, 2000) ?? null,
      utm: JSON.stringify(utm),
      landing_page_id: input.landing_page_id ?? null,
    };

    // Answers are checked first, so a person who sends an incomplete form quickly is told what is
    // missing; only complete submissions are screened for spam.
    if (parsed.errors.length) throw validation("Check your answers", parsed.errors);
    if (spamReason) {
      await withTenant(this.db, f.organization_id, (tx) =>
        tx
          .insertInto("form_submissions")
          .values({
            id: newId(),
            organization_id: f.organization_id,
            form_id: f.id,
            form_version: f.version,
            status: "spam",
            data: null,
            spam_reason: spamReason,
            ...meta,
          })
          .execute(),
      );
      return done;
    }

    return withTenant(this.db, f.organization_id, async (tx) => {
      const ctx = contactContext(f.organization_id, null, req);
      const { id: contactId, created } = await this.contacts.fillMissingInTx(
        tx,
        ctx,
        parsed.contact as ContactInput,
        {
          source: "form",
          source_ref: f.id,
        },
      );
      const personCtx = contactContext(f.organization_id, contactId, req);
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "primary_email", "primary_phone", "country"])
        .where("id", "=", contactId)
        .executeTakeFirstOrThrow();

      // Lists and tags named by the form (skipping any archived or deleted since publishing).
      if (f.settings.list_ids.length) {
        const lists = await tx
          .selectFrom("lists")
          .select("id")
          .where("id", "in", f.settings.list_ids)
          .where("archived_at", "is", null)
          .execute();
        await this.contacts.addToListsInTx(
          tx,
          personCtx,
          [contactId],
          lists.map((l) => l.id),
          "form",
        );
      }
      if (f.settings.tag_ids.length) {
        const tags = await tx.selectFrom("tags").select("id").where("id", "in", f.settings.tag_ids).execute();
        await this.contacts.addTagsInTx(
          tx,
          personCtx,
          [contactId],
          tags.map((t) => t.id),
          "form",
        );
      }

      const submissionId = newId();
      const evidence = (c: { channel: string; topic_id: string | null; text: string; field_id: string }) => ({
        form_id: f.id,
        form_version: f.version,
        field_id: c.field_id,
        consent_text: c.text,
        submission_id: submissionId,
        ip_hash: req.ip ? hashIp(f.organization_id, req.ip) : null,
        user_agent: req.userAgent?.slice(0, 300) ?? null,
        page_url: meta.page_url,
      });
      const doi = parsed.consents.length > 0 && needsDoubleOptIn(f.settings, contact.country);
      const status = doi ? "pending_confirmation" : "accepted";
      await tx
        .insertInto("form_submissions")
        .values({
          id: submissionId,
          organization_id: f.organization_id,
          form_id: f.id,
          form_version: f.version,
          contact_id: contactId,
          status,
          data: JSON.stringify(parsed.data),
          ...meta,
        })
        .execute();

      if (doi) {
        const email = contact.primary_email;
        if (!email)
          throw validation("Check your answers", [
            { field: "email", code: "required", message: "Enter your email address to confirm" },
          ]);
        const token = randomBytes(32).toString("base64url");
        await tx
          .insertInto("double_opt_in_tokens")
          .values({
            id: newId(),
            organization_id: f.organization_id,
            submission_id: submissionId,
            contact_id: contactId,
            token_hash: createHash("sha256").update(token).digest(),
            consents: JSON.stringify(parsed.consents.map((c) => ({ ...c, evidence: evidence(c) }))),
            expires_at: new Date(this.clock.now().getTime() + CONFIRM_DAYS * 86_400_000),
          })
          .execute();
        const link = `${this.opts.webPublicUrl.replace(/\/$/, "")}/confirm?token=${token}`;
        await enqueueSystemEmail(tx, {
          to: email,
          subject: `Confirm your subscription to ${f.brand_name}`,
          text: [
            `Please confirm that you want to hear from ${f.brand_name}:`,
            "",
            link,
            "",
            `The link works for ${CONFIRM_DAYS} days. If you did not sign up, ignore this email and nothing will be sent to you.`,
          ].join("\n"),
          template: "double_opt_in",
        });
      } else {
        for (const c of parsed.consents)
          for (const topic_id of scopes(c.topic_id))
            await this.consent.recordInTx(tx, personCtx, contact, {
              channel: c.channel,
              topic_id,
              status: "opted_in",
              basis: "consent",
              source: "form",
              source_ref: f.id,
              evidence: evidence(c),
            });
      }

      if (input.anonymous_id && this.opts.linkVisitor)
        await this.opts.linkVisitor(tx, f.organization_id, input.anonymous_id, contactId);

      await tx
        .updateTable("forms")
        .set({ submission_count: sql`submission_count + 1` })
        .where("id", "=", f.id)
        .execute();
      await enqueueEvent(tx, personCtx, {
        type: "form.submitted",
        subjectType: "form",
        subjectId: f.id,
        data: {
          form_id: f.id,
          submission_id: submissionId,
          contact_id: contactId,
          form_version: f.version,
          status,
          created,
        },
      });
      return {
        ...done,
        status: doi ? "confirmation_sent" : "accepted",
        message: doi
          ? "Almost done: check your inbox and click the link to confirm."
          : f.settings.success_message,
      };
    });
  }

  /** The link in the double opt-in email: records the consent the person gave on the form. */
  async confirm(token: string, req: PublicRequest) {
    const hash = createHash("sha256").update(token).digest();
    const found = await withoutTenant(
      this.db,
      async (tx) =>
        (
          await sql<{
            id: string;
            organization_id: string;
          }>`SELECT * FROM app_find_double_opt_in(${hash})`.execute(tx)
        ).rows[0],
    );
    const invalid = () =>
      new AppError(
        "not_found",
        "This confirmation link is not valid. Submit the form again to get a new one.",
      );
    if (!found) throw invalid();
    return withTenant(this.db, found.organization_id, async (tx) => {
      const t = await tx
        .selectFrom("double_opt_in_tokens")
        .selectAll()
        .where("id", "=", found.id)
        .forUpdate()
        .executeTakeFirst();
      if (!t) throw invalid();
      const sub = await tx
        .selectFrom("form_submissions")
        .select(["form_id"])
        .where("id", "=", t.submission_id)
        .executeTakeFirstOrThrow();
      const form = await tx
        .selectFrom("forms")
        .select(["brand_id"])
        .where("id", "=", sub.form_id)
        .executeTakeFirstOrThrow();
      const preferences = this.preferences.link(
        found.organization_id,
        t.contact_id,
        form.brand_id,
        this.opts.webPublicUrl,
      );
      if (t.confirmed_at) return { confirmed: true, already: true, preferences_url: preferences.url };
      if (t.expires_at < this.clock.now())
        throw new AppError(
          "not_found",
          "This confirmation link has expired. Submit the form again to get a new one.",
        );
      const ctx = contactContext(found.organization_id, t.contact_id, req);
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "primary_email", "primary_phone"])
        .where("id", "=", t.contact_id)
        .executeTakeFirstOrThrow();
      const now = this.clock.now();
      for (const c of t.consents as unknown as {
        channel: "email" | "sms" | "whatsapp";
        topic_id: string | null;
        evidence: Record<string, unknown>;
      }[])
        for (const topic_id of scopes(c.topic_id))
          await this.consent.recordInTx(tx, ctx, contact, {
            channel: c.channel,
            topic_id,
            status: "opted_in",
            basis: "consent",
            source: "double_opt_in",
            source_ref: sub.form_id,
            evidence: {
              ...c.evidence,
              confirmed_at: now.toISOString(),
              confirm_ip_hash: req.ip ? hashIp(found.organization_id, req.ip) : null,
            },
          });
      await tx
        .updateTable("double_opt_in_tokens")
        .set({ confirmed_at: now })
        .where("id", "=", t.id)
        .execute();
      await tx
        .updateTable("form_submissions")
        .set({ status: "confirmed", confirmed_at: now })
        .where("id", "=", t.submission_id)
        .execute();
      // The address is proven: mark it verified.
      await this.contacts.markPrimaryEmailVerifiedInTx(tx, t.contact_id, now);
      await enqueueEvent(tx, ctx, {
        type: "form.confirmed",
        subjectType: "form",
        subjectId: sub.form_id,
        data: { form_id: sub.form_id, submission_id: t.submission_id, contact_id: t.contact_id },
      });
      return { confirmed: true, already: false, preferences_url: preferences.url };
    });
  }

  // ------------------------------------------------------------------ internals

  private async published(key: string): Promise<PublishedForm> {
    if (!/^[A-Za-z0-9_-]{16,40}$/.test(key)) throw notAvailable();
    const found = await withoutTenant(
      this.db,
      async (tx) =>
        (await sql<{ id: string; organization_id: string }>`SELECT * FROM app_find_form(${key})`.execute(tx))
          .rows[0],
    );
    if (!found) throw notAvailable();
    return withTenant(this.db, found.organization_id, async (tx) => {
      const f = await tx
        .selectFrom("forms")
        .innerJoin("brands", "brands.id", "forms.brand_id")
        .select([
          "forms.id",
          "forms.status",
          "forms.brand_id",
          "forms.published_version",
          "brands.name as brand_name",
          "brands.archived_at",
        ])
        .where("forms.id", "=", found.id)
        .executeTakeFirst();
      if (!f || f.status !== "published" || !f.published_version || f.archived_at) throw notAvailable();
      const v = await tx
        .selectFrom("form_versions")
        .select(["definition", "settings"])
        .where("form_id", "=", f.id)
        .where("version", "=", f.published_version)
        .executeTakeFirstOrThrow();
      return {
        id: f.id,
        organization_id: found.organization_id,
        brand_id: f.brand_id,
        brand_name: f.brand_name,
        version: f.published_version,
        definition: v.definition as unknown as FormDefinition,
        settings: v.settings as unknown as FormSettings,
      };
    });
  }
}
