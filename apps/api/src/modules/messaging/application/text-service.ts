import { customFieldPath } from "@veyra-marketing/content-model";
import { checkLiquid, renderLiquid, sampleContext } from "@veyra-marketing/content-model/render";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import type { Clock } from "../../../shared/clock.js";
import { assertBrandAccess, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { checkText, isE164, smsLength, type TextChannel } from "../domain/texts.js";

export interface TextTemplateInput {
  brand_id: string;
  channel: TextChannel;
  name: string;
  body?: string;
  whatsapp_category?: "marketing" | "utility";
  language?: string;
}

const COLUMNS = [
  "id",
  "brand_id",
  "channel",
  "name",
  "body",
  "whatsapp_category",
  "language",
  "issue_count",
  "archived_at",
  "version",
  "created_at",
  "updated_at",
] as const;
const MAX_TEMPLATES = 1000;
/** Test sends an organization may make in an hour. */
const TEST_SENDS_PER_HOUR = 50;

/**
 * SMS and WhatsApp text templates (Phase 6): written with the same personalization as emails, checked
 * (SMS parts, an opt-out in SMS, WhatsApp's length), previewed with sample values and test-sent into
 * the test inbox. No SMS or WhatsApp provider is connected, so a test send never reaches a phone.
 */
export class TextService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
  ) {}

  async list(ctx: TenantContext, q: { channel?: TextChannel; brand_id?: string; archived?: boolean } = {}) {
    requirePermission(ctx, "content.read");
    if (q.brand_id) assertBrandAccess(ctx, q.brand_id, "Brand");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(
        tx.selectFrom("text_templates").select(COLUMNS),
        "text_templates",
        ctx.brands,
        {
          shared: false,
        },
      );
      if (q.channel) query = query.where("channel", "=", q.channel);
      if (q.brand_id) query = query.where("brand_id", "=", q.brand_id);
      query = q.archived
        ? query.where("archived_at", "is not", null)
        : query.where("archived_at", "is", null);
      return query.orderBy("updated_at", "desc").limit(500).execute();
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const t = await this.find(tx, ctx, id);
      return { ...t, ...(await this.evaluate(tx, t.brand_id, t.channel, t.body)) };
    });
  }

  async create(ctx: TenantContext, input: TextTemplateInput) {
    requirePermission(ctx, "content.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.activeBrand(tx, input.brand_id);
      const { n } = await tx
        .selectFrom("text_templates")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_TEMPLATES)
        throw new AppError("limit_exceeded", `At most ${MAX_TEMPLATES} text templates`);
      await this.uniqueName(tx, input.brand_id, input.channel, input.name);
      const body = input.body ?? "";
      const { issues } = await this.evaluate(tx, input.brand_id, input.channel, body);
      await tx
        .insertInto("text_templates")
        .values({
          id,
          organization_id: ctx.orgId,
          brand_id: input.brand_id,
          channel: input.channel,
          name: input.name.trim(),
          body,
          whatsapp_category: input.channel === "whatsapp" ? (input.whatsapp_category ?? "marketing") : null,
          language: input.language ?? "en",
          issue_count: issues.length,
          created_by: ctx.userId,
          updated_by: ctx.userId,
        })
        .execute();
      await audit(tx, ctx, {
        action: "text_template.created",
        subjectType: "text_template",
        subjectId: id,
        brandId: input.brand_id,
        changes: { channel: input.channel, name: input.name },
      });
    });
    return this.get(ctx, id);
  }

  async update(
    ctx: TenantContext,
    id: string,
    input: {
      name?: string;
      body?: string;
      whatsapp_category?: "marketing" | "utility";
      language?: string;
      version?: number;
    },
  ) {
    requirePermission(ctx, "content.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const t = await this.find(tx, ctx, id, true);
      if (t.archived_at)
        throw new AppError("invalid_state_transition", "Restore the template before editing it");
      if (input.version !== undefined && input.version !== t.version)
        throw conflict("Someone else changed this template. Reload to see their changes.");
      if (input.whatsapp_category && t.channel !== "whatsapp")
        throw validation("Check the template", [
          { field: "whatsapp_category", code: "invalid", message: "Only WhatsApp templates have a category" },
        ]);
      if (input.name !== undefined && input.name.trim().toLowerCase() !== t.name.toLowerCase())
        await this.uniqueName(tx, t.brand_id, t.channel, input.name);
      const body = input.body ?? t.body;
      const { issues } = await this.evaluate(tx, t.brand_id, t.channel, body);
      await tx
        .updateTable("text_templates")
        .set({
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.whatsapp_category ? { whatsapp_category: input.whatsapp_category } : {}),
          ...(input.language ? { language: input.language } : {}),
          body,
          issue_count: issues.length,
          version: t.version + 1,
          updated_by: ctx.userId,
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "text_template.updated",
        subjectType: "text_template",
        subjectId: id,
        brandId: t.brand_id,
        changes: { fields: Object.keys(input).filter((k) => k !== "version") },
      });
    });
    return this.get(ctx, id);
  }

  async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "content.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const t = await this.find(tx, ctx, id, true);
      if (archived === !!t.archived_at) return;
      if (!archived) await this.uniqueName(tx, t.brand_id, t.channel, t.name);
      await tx
        .updateTable("text_templates")
        .set({ archived_at: archived ? this.clock.now() : null })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: archived ? "text_template.archived" : "text_template.restored",
        subjectType: "text_template",
        subjectId: id,
        brandId: t.brand_id,
      });
    });
    return this.get(ctx, id);
  }

  /** The text with sample values, and its length; nothing is stored. */
  async preview(ctx: TenantContext, input: { brand_id: string; channel: TextChannel; body: string }) {
    requirePermission(ctx, "content.read");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    return withTenant(this.db, ctx.orgId, (tx) =>
      this.evaluate(tx, input.brand_id, input.channel, input.body),
    );
  }

  /**
   * Renders the template with sample values and keeps it in the test inbox, addressed to the number
   * given. No provider is connected, so it is never delivered to that phone.
   */
  async testSend(ctx: TenantContext, id: string, toPhone: string) {
    requirePermission(ctx, "content.write");
    if (!isE164(toPhone))
      throw validation("Check the number", [
        {
          field: "to_phone",
          code: "invalid",
          message: "Use the international format, such as +919876543210",
        },
      ]);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const t = await this.find(tx, ctx, id);
      if (t.archived_at)
        throw new AppError("invalid_state_transition", "Restore the template before sending a test");
      const r = await this.evaluate(tx, t.brand_id, t.channel, t.body);
      if (r.issues.length) throw validation("Fix the template first", r.issues);
      const { n } = await tx
        .selectFrom("captured_texts")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("captured_at", ">", new Date(this.clock.now().getTime() - 3_600_000))
        .executeTakeFirstOrThrow();
      if (Number(n) >= TEST_SENDS_PER_HOUR)
        throw new AppError(
          "rate_limited",
          `At most ${TEST_SENDS_PER_HOUR} test texts an hour. Try again later.`,
        );
      const captured = {
        id: newId(),
        organization_id: ctx.orgId,
        template_id: t.id,
        channel: t.channel,
        to_phone: toPhone,
        body: r.text,
        encoding: t.channel === "sms" ? r.length.encoding : null,
        parts: t.channel === "sms" ? r.length.parts : null,
        created_by: ctx.userId,
      };
      await tx.insertInto("captured_texts").values(captured).execute();
      await audit(tx, ctx, {
        action: "text_template.test_sent",
        subjectType: "text_template",
        subjectId: t.id,
        brandId: t.brand_id,
        changes: { to_phone: `${toPhone.slice(0, 4)}…${toPhone.slice(-2)}` },
      });
      return { id: captured.id, delivered: false };
    });
  }

  async listCaptured(ctx: TenantContext, q: { cursor?: string; limit: number }) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = tx
        .selectFrom("captured_texts")
        .select(["id", "template_id", "channel", "to_phone", "body", "encoding", "parts", "captured_at"]);
      const cursor = decodeCursor(q.cursor);
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("captured_at", "<", new Date(cursor.t)),
            eb.and([eb("captured_at", "=", new Date(cursor.t)), eb("id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("captured_at", "desc")
        .orderBy("id", "desc")
        .limit(q.limit + 1)
        .execute();
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.captured_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  // ------------------------------------------------------------------ helpers

  /** Issues and the sample rendering (whose length the counter shows). */
  private async evaluate(tx: Tx, brandId: string, channel: TextChannel, body: string) {
    const names = await tx
      .selectFrom("brands")
      .innerJoin("organizations", "organizations.id", "brands.organization_id")
      .select(["brands.name as brand", "organizations.display_name as organization"])
      .where("brands.id", "=", brandId)
      .executeTakeFirst();
    if (!names) throw notFound("Brand");
    const fields = await tx
      .selectFrom("custom_field_definitions")
      .select("key")
      .where("archived_at", "is", null)
      .execute();
    const liquid: ErrorDetail[] = checkLiquid(
      body,
      fields.map((f) => customFieldPath(f.key)),
    ).map((i) => ({ field: "body", code: "personalization", message: i.message }));
    let text = body;
    if (liquid.length === 0) {
      try {
        text = await renderLiquid(body, sampleContext(names), { escape: false });
      } catch {
        liquid.push({
          field: "body",
          code: "personalization",
          message: "The personalization could not be rendered",
        });
      }
    }
    return { issues: [...liquid, ...checkText(channel, text)], text, length: smsLength(text) };
  }

  private async activeBrand(tx: Tx, brandId: string) {
    const brand = await tx
      .selectFrom("brands")
      .select("archived_at")
      .where("id", "=", brandId)
      .executeTakeFirst();
    if (!brand || brand.archived_at)
      throw validation("Check the brand", [
        { field: "brand_id", code: "invalid", message: "Choose an active brand" },
      ]);
  }

  private async uniqueName(tx: Tx, brandId: string, channel: TextChannel, name: string) {
    const clash = await tx
      .selectFrom("text_templates")
      .select("id")
      .where("brand_id", "=", brandId)
      .where("channel", "=", channel)
      .where("archived_at", "is", null)
      .where((eb) => eb(eb.fn("lower", ["name"]), "=", name.trim().toLowerCase()))
      .executeTakeFirst();
    if (clash)
      throw conflict("A template with this name already exists", [
        { field: "name", code: "taken", message: "Choose another name" },
      ]);
  }

  private async find(tx: Tx, ctx: TenantContext, id: string, forUpdate = false) {
    let q = tx.selectFrom("text_templates").select(COLUMNS).where("id", "=", id);
    if (forUpdate) q = q.forUpdate();
    const t = await q.executeTakeFirst();
    if (!t) throw notFound("Text template");
    assertBrandAccess(ctx, t.brand_id, "Text template");
    return t;
  }
}
