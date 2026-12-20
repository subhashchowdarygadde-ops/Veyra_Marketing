import { audit } from "../../../shared/audit.js";
import { assertBrandAccess, requirePermission, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db } from "../../../shared/db.js";
import { AppError, notFound } from "../../../shared/errors.js";
import {
  ASSIST_TASKS,
  acceptSuggestions,
  assistPrompt,
  type AssistTask,
  type AssistTone,
} from "../domain/assist.js";

export type WritingResult =
  | { status: "ok"; suggestions: string[] }
  | { status: "declined" }
  | { status: "busy" }
  | { status: "failed" };

/** A language model behind the writing assist (port; the Claude adapter is in infrastructure). */
export interface WritingModel {
  readonly name: string;
  suggest(prompt: string): Promise<WritingResult>;
}

/**
 * Writing assist (AI-01): suggestions for the text an author is writing. Off unless a provider is
 * configured (AI_PROVIDER); then only the author's text, the brand name and the task leave VEYRA.
 * Suggestions are offered, never applied or sent by themselves.
 */
export class AssistService {
  constructor(
    private readonly db: Db,
    private readonly model: WritingModel | null,
  ) {}

  status(ctx: TenantContext) {
    requirePermission(ctx, "content.read");
    return {
      available: this.model !== null,
      tasks: Object.entries(ASSIST_TASKS).map(([key, t]) => ({ key, label: t.label })),
    };
  }

  async suggest(
    ctx: TenantContext,
    input: { task: AssistTask; text: string; brand_id: string; tone?: AssistTone; language?: string },
  ) {
    requirePermission(ctx, "content.write");
    assertBrandAccess(ctx, input.brand_id, "Brand");
    if (!this.model)
      throw new AppError("unavailable", "Writing assist is not switched on for this installation");
    const brandName = await withTenant(this.db, ctx.orgId, async (tx) => {
      const b = await tx
        .selectFrom("brands")
        .select("name")
        .where("id", "=", input.brand_id)
        .executeTakeFirst();
      if (!b) throw notFound("Brand");
      return b.name;
    });
    const result = await this.model.suggest(
      assistPrompt({
        task: input.task,
        text: input.text,
        tone: input.tone,
        brandName,
        language: input.language,
      }),
    );
    const suggestions =
      result.status === "ok" ? acceptSuggestions(input.task, input.text, result.suggestions) : [];
    // What was asked and how it went, never the text itself.
    await withTenant(this.db, ctx.orgId, (tx) =>
      audit(tx, ctx, {
        action: "assist.used",
        subjectType: "brand",
        subjectId: input.brand_id,
        brandId: input.brand_id,
        changes: {
          task: input.task,
          provider: this.model!.name,
          result: result.status,
          chars: input.text.length,
        },
      }),
    );
    if (result.status === "busy")
      throw new AppError("rate_limited", "Writing assist is busy. Try again in a minute.");
    if (result.status === "failed") throw new AppError("unavailable", "Writing assist failed. Try again.");
    return {
      suggestions,
      ...(result.status === "declined" || suggestions.length === 0
        ? { message: "No suggestions for this text. Try changing the text or the task." }
        : {}),
    };
  }
}
