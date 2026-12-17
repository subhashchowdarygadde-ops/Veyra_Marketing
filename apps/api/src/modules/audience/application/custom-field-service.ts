import { audit } from "../../../shared/audit.js";
import { requireAllBrands, requirePermission, type TenantContext } from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { MAX_CUSTOM_FIELDS, RESERVED_KEYS, type CustomFieldType } from "../domain/custom-fields.js";

export interface CustomFieldInput {
  key: string;
  label: string;
  description?: string | null;
  data_type: CustomFieldType;
  options?: { value: string; label: string }[];
  segmentable?: boolean;
}

const COLUMNS = [
  "id",
  "key",
  "label",
  "description",
  "data_type",
  "options",
  "segmentable",
  "archived_at",
  "created_at",
  "updated_at",
] as const;

const SELECT_TYPES: readonly CustomFieldType[] = ["single_select", "multi_select"];

function checkOptions(type: CustomFieldType, options: { value: string; label: string }[] | undefined) {
  if (SELECT_TYPES.includes(type)) {
    if (!options?.length)
      throw validation("Add at least one option", [
        { field: "options", code: "required", message: "Add options" },
      ]);
    if (new Set(options.map((o) => o.value)).size !== options.length)
      throw validation("Option values must be unique", [
        { field: "options", code: "duplicate", message: "Duplicate value" },
      ]);
  } else if (options?.length)
    throw validation("Only select fields have options", [
      { field: "options", code: "invalid", message: "Remove options" },
    ]);
}

/**
 * Custom contact fields. The definition is organization-wide configuration (the audience is shared by
 * all brands), so changing it needs all-brand access. The data type of a field cannot change once
 * created: stored values would silently become invalid.
 */
export class CustomFieldService {
  constructor(private readonly db: Db) {}

  async list(ctx: TenantContext, opts: { include_archived?: boolean } = {}) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = tx.selectFrom("custom_field_definitions").select(COLUMNS);
      if (!opts.include_archived) q = q.where("archived_at", "is", null);
      return q.orderBy("label").execute();
    });
  }

  async create(ctx: TenantContext, input: CustomFieldInput) {
    requirePermission(ctx, "contact_fields.manage");
    requireAllBrands(ctx);
    if (RESERVED_KEYS.has(input.key))
      throw validation("This key is a standard contact field", [
        { field: "key", code: "reserved", message: "Choose another key" },
      ]);
    checkOptions(input.data_type, input.options);
    const id = newId();
    try {
      await withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("custom_field_definitions")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_CUSTOM_FIELDS)
          throw validation(`An organization can have up to ${MAX_CUSTOM_FIELDS} custom fields`);
        await tx
          .insertInto("custom_field_definitions")
          .values({
            id,
            organization_id: ctx.orgId,
            key: input.key,
            label: input.label.trim(),
            description: input.description ?? null,
            data_type: input.data_type,
            options: JSON.stringify(input.options ?? []),
            segmentable: input.segmentable ?? true,
          })
          .execute();
        await audit(tx, ctx, {
          action: "custom_field.created",
          subjectType: "custom_field",
          subjectId: id,
          changes: { key: input.key, data_type: input.data_type },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A field with this key already exists", [
          { field: "key", code: "taken", message: "Keys cannot be reused, even after archiving" },
        ]);
      throw err;
    }
    return this.get(ctx, id);
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "contacts.read");
    return withTenant(this.db, ctx.orgId, (tx) => this.find(tx, id));
  }

  /**
   * Label, description, options and segmentable can change. Options can be added and relabelled; an
   * option value that contacts still use cannot be removed.
   */
  async update(
    ctx: TenantContext,
    id: string,
    input: Partial<Pick<CustomFieldInput, "label" | "description" | "options" | "segmentable">>,
  ) {
    requirePermission(ctx, "contact_fields.manage");
    requireAllBrands(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const field = await this.find(tx, id);
      if (input.options !== undefined) {
        checkOptions(field.data_type, input.options);
        const kept = new Set(input.options.map((o) => o.value));
        const removed = field.options.map((o) => o.value).filter((v) => !kept.has(v));
        for (const value of removed) {
          const used = await tx
            .selectFrom("contacts")
            .select("id")
            .where((eb) =>
              field.data_type === "multi_select"
                ? eb(eb.ref(`attributes`, "->").key(field.key), "@>", JSON.stringify([value]) as never)
                : eb(eb.ref("attributes", "->>").key(field.key), "=", value),
            )
            .limit(1)
            .executeTakeFirst();
          if (used)
            throw conflict(`Contacts still use the option "${value}"`, [
              { field: "options", code: "in_use", message: "Change those contacts first" },
            ]);
        }
      }
      await tx
        .updateTable("custom_field_definitions")
        .set({
          // Always touches updated_at, so an empty change is a valid no-op.
          updated_at: new Date(),
          ...(input.label !== undefined && { label: input.label.trim() }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.options !== undefined && { options: JSON.stringify(input.options) }),
          ...(input.segmentable !== undefined && { segmentable: input.segmentable }),
        })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "custom_field.updated",
        subjectType: "custom_field",
        subjectId: id,
        changes: input,
      });
    });
    return this.get(ctx, id);
  }

  /** Archived fields keep their stored values but are hidden and cannot be set. */
  async setArchived(ctx: TenantContext, id: string, archived: boolean) {
    requirePermission(ctx, "contact_fields.manage");
    requireAllBrands(ctx);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.find(tx, id);
      await tx
        .updateTable("custom_field_definitions")
        .set({ archived_at: archived ? new Date() : null })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: archived ? "custom_field.archived" : "custom_field.restored",
        subjectType: "custom_field",
        subjectId: id,
      });
    });
    return this.get(ctx, id);
  }

  private async find(tx: Tx, id: string) {
    const field = await tx
      .selectFrom("custom_field_definitions")
      .select(COLUMNS)
      .where("id", "=", id)
      .executeTakeFirst();
    if (!field) throw notFound("Custom field");
    return field;
  }
}
