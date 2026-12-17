import { Readable } from "node:stream";
import { parse } from "csv-parse";
import { sql, type Selectable } from "kysely";
import { audit } from "../../../shared/audit.js";
import type { Clock } from "../../../shared/clock.js";
import { requirePermission, systemContext, type TenantContext } from "../../../shared/context.js";
import { withTenant, type Db, type Tx } from "../../../shared/db.js";
import type { Channel, ConsentBasis, ConsentStatus, ImportsTable } from "../../../shared/db-schema.js";
import { AppError, notFound, validation, type ErrorDetail } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { enqueueJob } from "../../../shared/jobs.js";
import { enqueueEvent } from "../../../shared/outbox.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { coerceCell, csvLine, splitTags, suggestMapping, validateMapping } from "../domain/csv.js";
import type { FieldDef } from "../domain/custom-fields.js";
import { LIFECYCLE_STAGES, type ContactInput, type ContactService } from "./contact-service.js";
import type { ConsentPort, FilesPort } from "./ports.js";

/** Background job that runs an import (apps/worker). */
export const IMPORT_TASK = "audience_import:run";

export interface ImportOptions {
  /** upsert: create new and update existing; create_only: skip rows that match a contact; update_only: skip new. */
  mode: "upsert" | "create_only" | "update_only";
  /** ignore: an empty cell leaves the value as it is; clear: an empty cell removes it. */
  blank_values: "ignore" | "clear";
  /** Tags added to every imported contact (created when they do not exist). */
  tag_names: string[];
  /** Static list every imported contact is added to. */
  list_id: string | null;
  /** Consent recorded for every imported contact; null records none. */
  consent: { channel: Channel; status: ConsentStatus; basis: ConsentBasis | null } | null;
}

export interface ConsentAttestation {
  /** The wording the contacts agreed to, as it was shown to them. */
  wording: string;
  /** Where and how the consent was collected. */
  collected_via: string;
  /** When the consent was collected (approximate is fine), ISO date. */
  collected_on?: string | null;
}

const DEFAULT_OPTIONS: ImportOptions = {
  mode: "upsert",
  blank_values: "ignore",
  tag_names: [],
  list_id: null,
  consent: null,
};

const DELIMITERS = [",", ";", "\t", "|"] as const;
const MAX_COLUMNS = 200;
export const MAX_IMPORT_ROWS = 1_000_000;
const BATCH = 500;
const MAX_STORED_ERRORS = 10_000;
const PREVIEW_ROWS = 5;

const COLUMNS = [
  "id",
  "file_id",
  "filename",
  "status",
  "delimiter",
  "columns",
  "mapping",
  "options",
  "consent_attestation",
  "total_rows",
  "processed_rows",
  "created_count",
  "updated_count",
  "skipped_count",
  "failed_count",
  "consent_kept_count",
  "error",
  "created_by",
  "queued_at",
  "started_at",
  "finished_at",
  "created_at",
  "updated_at",
] as const;

type ImportRow = Pick<Selectable<ImportsTable>, (typeof COLUMNS)[number]>;

function parser(delimiter: string) {
  return parse({
    delimiter,
    bom: true,
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: true,
    max_record_size: 1_000_000,
  });
}

/** Guesses the delimiter from the first line: the candidate that appears most often. */
function detectDelimiter(firstLine: string): string {
  let best: string = ",";
  let bestCount = 0;
  for (const d of DELIMITERS) {
    const n = firstLine.split(d).length - 1;
    if (n > bestCount) {
      best = d;
      bestCount = n;
    }
  }
  return best;
}

async function readFirstLine(stream: Readable): Promise<string> {
  let text = "";
  for await (const chunk of stream) {
    text += (chunk as Buffer).toString("utf8");
    const nl = text.search(/\r?\n/);
    if (nl >= 0 || text.length > 65_536) {
      stream.destroy();
      return nl >= 0 ? text.slice(0, nl) : text;
    }
  }
  return text;
}

/** Errors a row can have that are about its data, not about the system: reported, not retried. */
function rowErrors(err: unknown): ErrorDetail[] | null {
  if (err instanceof AppError) {
    if (err.details.length) return err.details;
    return [{ code: err.code, message: err.message }];
  }
  const code = (err as { code?: string })?.code;
  // PostgreSQL integrity (23) and data (22) errors: the row breaks a rule of the database.
  if (typeof code === "string" && /^2[23]/.test(code))
    return [{ code: "invalid", message: "This row could not be saved (it breaks a data rule)" }];
  return null;
}

/**
 * Contact imports from CSV (audience module). The flow is: upload the file (files API, purpose
 * "import") → create the import (the header is read and a column mapping suggested) → adjust mapping
 * and options → start (consent attestation when opting contacts in) → the worker runs it in batches,
 * resumably, keeping row errors for a report.
 */
export class ImportService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly contacts: ContactService,
    private readonly consent: ConsentPort,
    private readonly files: FilesPort,
  ) {}

  // ------------------------------------------------------------------ HTTP API

  async create(ctx: TenantContext, input: { file_id: string; delimiter?: string }) {
    requirePermission(ctx, "contacts.import");
    const file = await this.files.openInternal(ctx.orgId, input.file_id).catch(() => null);
    // Import files are private to whoever uploaded them.
    if (!file || file.purpose !== "import" || file.createdBy !== ctx.userId) throw notFound("File");
    const delimiter = input.delimiter ?? detectDelimiter(await readFirstLine(file.stream()));

    let header: string[] | null = null;
    const preview: string[][] = [];
    let rows = 0;
    try {
      for await (const record of file.stream().pipe(parser(delimiter)) as AsyncIterable<string[]>) {
        if (!header) {
          header = record.map((h) => h.trim());
          continue;
        }
        rows++;
        if (preview.length < PREVIEW_ROWS) preview.push(record);
        if (rows > MAX_IMPORT_ROWS) break;
      }
    } catch {
      throw validation("The file could not be read as CSV", [
        { field: "file_id", code: "invalid", message: "Check that it is a CSV file saved as UTF-8" },
      ]);
    }
    const problems: ErrorDetail[] = [];
    if (!header || header.every((h) => h === ""))
      problems.push({ field: "file_id", code: "empty", message: "The first row must name the columns" });
    else if (header.length > MAX_COLUMNS)
      problems.push({
        field: "file_id",
        code: "too_many_columns",
        message: `Use at most ${MAX_COLUMNS} columns`,
      });
    if (rows === 0) problems.push({ field: "file_id", code: "empty", message: "The file has no contacts" });
    if (rows > MAX_IMPORT_ROWS)
      problems.push({
        field: "file_id",
        code: "too_many_rows",
        message: `Import at most ${MAX_IMPORT_ROWS.toLocaleString("en")} rows at a time`,
      });
    if (problems.length) throw validation("The file cannot be imported", problems);
    const columns = header!.map((h, i) => h || `Column ${i + 1}`);

    const id = newId();
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const mapping = suggestMapping(columns, await this.fieldDefs(tx));
      await tx
        .insertInto("imports")
        .values({
          id,
          organization_id: ctx.orgId,
          file_id: input.file_id,
          filename: file.filename.slice(0, 255),
          delimiter,
          columns: JSON.stringify(columns),
          mapping: JSON.stringify(mapping),
          options: JSON.stringify(DEFAULT_OPTIONS),
          total_rows: rows,
          created_by: ctx.userId,
        } as never)
        .execute();
      await audit(tx, ctx, {
        action: "import.created",
        subjectType: "import",
        subjectId: id,
        changes: { filename: file.filename, rows },
      });
    });
    return { ...(await this.get(ctx, id)), preview };
  }

  async list(ctx: TenantContext, q: { limit: number; cursor?: string }) {
    requirePermission(ctx, "contacts.import");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = tx.selectFrom("imports").select(COLUMNS);
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("created_at", "<", new Date(cursor.t)),
            eb.and([eb("created_at", "=", new Date(cursor.t)), eb("id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(q.limit + 1)
        .execute();
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        items: items.map((r) => this.present(ctx, r as ImportRow)),
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  async get(ctx: TenantContext, id: string) {
    requirePermission(ctx, "contacts.import");
    return withTenant(this.db, ctx.orgId, async (tx) => this.present(ctx, await this.row(tx, id)));
  }

  /** Changes the column mapping and options; only before the import starts. */
  async configure(
    ctx: TenantContext,
    id: string,
    input: { mapping?: Record<string, string>; options?: Partial<ImportOptions> },
  ) {
    requirePermission(ctx, "contacts.import");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const imp = await this.row(tx, id, true);
      if (imp.status !== "uploaded")
        throw new AppError("invalid_state_transition", "The import has already started");
      const mapping = input.mapping ?? imp.mapping;
      const options = { ...DEFAULT_OPTIONS, ...imp.options, ...input.options } as ImportOptions;
      if (input.mapping) {
        const errors = validateMapping(mapping, imp.columns.length, await this.fieldDefs(tx));
        // A mapping without an identifier is accepted while editing; start refuses it.
        const blocking = errors.filter((e) => e.field !== "mapping");
        if (blocking.length) throw validation("Check the column mapping", blocking);
      }
      await this.checkOptions(tx, ctx, options);
      await tx
        .updateTable("imports")
        .set({ mapping: JSON.stringify(mapping), options: JSON.stringify(options) } as never)
        .where("id", "=", id)
        .execute();
    });
    return this.get(ctx, id);
  }

  /** Queues the import. Opting contacts in needs compliance.manage and a consent attestation. */
  async start(ctx: TenantContext, id: string, input: { attestation?: ConsentAttestation | null }) {
    requirePermission(ctx, "contacts.import");
    requirePermission(ctx, "contacts.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const imp = await this.row(tx, id, true);
      if (imp.status !== "uploaded")
        throw new AppError("invalid_state_transition", "The import has already started");
      const errors = validateMapping(imp.mapping, imp.columns.length, await this.fieldDefs(tx));
      if (errors.length) throw validation("Check the column mapping", errors);
      const options = { ...DEFAULT_OPTIONS, ...imp.options } as ImportOptions;
      await this.checkOptions(tx, ctx, options);
      if (options.tag_names.length || Object.values(imp.mapping).includes("tags"))
        requirePermission(ctx, "tags.write");
      if (options.list_id) requirePermission(ctx, "lists.write");
      let attestation: Record<string, unknown> | null = null;
      if (options.consent?.status === "opted_in") {
        requirePermission(ctx, "compliance.manage");
        const a = input.attestation;
        if (!a || !a.wording?.trim() || !a.collected_via?.trim())
          throw validation("Confirm how these contacts agreed to receive marketing", [
            {
              field: "attestation",
              code: "required",
              message: "Give the consent wording and how it was collected",
            },
          ]);
        attestation = {
          wording: a.wording.trim(),
          collected_via: a.collected_via.trim(),
          collected_on: a.collected_on ?? null,
          confirmed_by_type: ctx.actor.type,
          confirmed_by: ctx.actor.id,
          confirmed_at: this.clock.now().toISOString(),
        };
      }
      await tx
        .updateTable("imports")
        .set({
          status: "queued",
          queued_at: this.clock.now(),
          consent_attestation: attestation ? JSON.stringify(attestation) : null,
        } as never)
        .where("id", "=", id)
        .execute();
      await enqueueJob(
        tx,
        IMPORT_TASK,
        { organization_id: ctx.orgId, import_id: id },
        { jobKey: `import:${id}`, maxAttempts: 5 },
      );
      await audit(tx, ctx, {
        action: "import.started",
        subjectType: "import",
        subjectId: id,
        changes: {
          mode: options.mode,
          consent: options.consent,
          attestation: attestation ? { collected_via: attestation.collected_via } : null,
        },
      });
    });
    return this.get(ctx, id);
  }

  async cancel(ctx: TenantContext, id: string) {
    requirePermission(ctx, "contacts.import");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const imp = await this.row(tx, id, true);
      if (!["uploaded", "queued", "running"].includes(imp.status))
        throw new AppError("invalid_state_transition", "The import has already finished");
      await tx
        .updateTable("imports")
        .set({ status: "cancelled", finished_at: this.clock.now() })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, { action: "import.cancelled", subjectType: "import", subjectId: id });
    });
    return this.get(ctx, id);
  }

  /** Row errors (row numbers count data rows from 1). */
  async errors(ctx: TenantContext, id: string, q: { limit: number; after?: number }) {
    requirePermission(ctx, "contacts.import");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      await this.row(tx, id);
      const rows = await tx
        .selectFrom("import_errors")
        .select(["row_number", "errors"])
        .where("import_id", "=", id)
        .where("row_number", ">", q.after ?? 0)
        .orderBy("row_number")
        .limit(q.limit + 1)
        .execute();
      const items = rows.slice(0, q.limit);
      return {
        items,
        next_after: rows.length > q.limit ? (items[items.length - 1]?.row_number ?? null) : null,
      };
    });
  }

  /**
   * The rows that failed, as CSV: the original columns plus what was wrong. Built from the uploaded
   * file, so only the person who uploaded it can download it.
   */
  async errorReport(ctx: TenantContext, id: string): Promise<{ filename: string; body: Readable }> {
    requirePermission(ctx, "contacts.import");
    const { imp, errors } = await withTenant(this.db, ctx.orgId, async (tx) => {
      const imp = await this.row(tx, id);
      const errors = await tx
        .selectFrom("import_errors")
        .select(["row_number", "errors"])
        .where("import_id", "=", id)
        .execute();
      return { imp, errors };
    });
    if (imp.created_by !== ctx.userId) throw notFound("Error report");
    const file = await this.files.openInternal(ctx.orgId, imp.file_id).catch(() => null);
    if (!file) throw notFound("Error report");
    const byRow = new Map(errors.map((e) => [e.row_number, e.errors]));
    const columns = imp.columns;
    async function* lines() {
      yield csvLine(["row", "errors", ...columns]);
      let n = 0;
      for await (const record of file!.stream().pipe(parser(imp.delimiter)) as AsyncIterable<string[]>) {
        if (n++ === 0) continue;
        const errs = byRow.get(n - 1);
        if (errs)
          yield csvLine([
            n - 1,
            errs.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message)).join("; "),
            ...record,
          ]);
      }
    }
    return { filename: `import-errors-${id}.csv`, body: Readable.from(lines()) };
  }

  // ------------------------------------------------------------------ worker

  /**
   * Runs (or resumes) an import. Rows are processed in batches of 500, one transaction each, with a
   * savepoint per row so a bad row never undoes the others. processed_rows is saved with each batch,
   * so a retried job continues where the last one stopped.
   */
  async run(orgId: string, id: string): Promise<void> {
    const ctx = systemContext(orgId, `import:${id}`);
    const prepared = await withTenant(this.db, orgId, async (tx) => {
      const imp = await this.row(tx, id, true);
      if (imp.status !== "queued" && imp.status !== "running") return null;
      await tx
        .updateTable("imports")
        .set({ status: "running", started_at: imp.started_at ?? this.clock.now() })
        .where("id", "=", id)
        .execute();
      const options = { ...DEFAULT_OPTIONS, ...imp.options } as ImportOptions;
      return {
        imp,
        options,
        fields: await this.fieldDefs(tx),
        tagIds: await this.contacts.tagIdsForNames(tx, ctx, options.tag_names),
      };
    });
    if (!prepared) return;
    const { imp, options, fields, tagIds } = prepared;

    try {
      const file = await this.files.openInternal(orgId, imp.file_id);
      let rowNumber = 0;
      let batch: { n: number; cells: string[] }[] = [];
      let header = true;
      let stored = await this.storedErrorCount(orgId, id);
      const flush = async () => {
        if (!batch.length) return true;
        const result = await this.processBatch(ctx, imp, options, fields, tagIds, batch, stored);
        stored += result.storedErrors;
        batch = [];
        return result.continue;
      };
      for await (const record of file.stream().pipe(parser(imp.delimiter)) as AsyncIterable<string[]>) {
        if (header) {
          header = false;
          continue;
        }
        rowNumber++;
        if (rowNumber <= imp.processed_rows) continue;
        if (rowNumber > MAX_IMPORT_ROWS) break;
        batch.push({ n: rowNumber, cells: record });
        if (batch.length >= BATCH && !(await flush())) return;
      }
      if (!(await flush())) return;
      await this.finish(ctx, id, "completed", null, rowNumber);
    } catch (err) {
      const message =
        err instanceof AppError
          ? err.message
          : "The import stopped because of an unexpected problem. Try again.";
      // Data problems end the import; anything else (database or storage outage) is retried by the worker.
      if (err instanceof AppError) await this.finish(ctx, id, "failed", message, null);
      else throw err;
    }
  }

  // ------------------------------------------------------------------ internals

  private async processBatch(
    ctx: TenantContext,
    imp: ImportRow,
    options: ImportOptions,
    fields: FieldDef[],
    tagIds: string[],
    batch: { n: number; cells: string[] }[],
    storedErrors: number,
  ): Promise<{ continue: boolean; storedErrors: number }> {
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const current = await tx
        .selectFrom("imports")
        .select(["status"])
        .where("id", "=", imp.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (current.status !== "running") return { continue: false, storedErrors: 0 };
      const counts = { created: 0, updated: 0, skipped: 0, failed: 0, kept: 0 };
      const errors: { row_number: number; errors: ErrorDetail[] }[] = [];
      const done = await this.createNewInBulk(tx, ctx, imp, options, fields, tagIds, batch);
      counts.created += done.size;
      for (const [i, row] of batch.entries()) {
        if (done.has(i)) continue;
        await sql`SAVEPOINT import_row`.execute(tx);
        try {
          const outcome = await this.processRow(tx, ctx, imp, options, fields, tagIds, row.cells);
          counts[outcome.result]++;
          if (outcome.kept) counts.kept++;
          await sql`RELEASE SAVEPOINT import_row`.execute(tx);
        } catch (err) {
          await sql`ROLLBACK TO SAVEPOINT import_row`.execute(tx);
          const details = rowErrors(err);
          if (!details) throw err;
          counts.failed++;
          errors.push({ row_number: row.n, errors: details.slice(0, 20) });
        }
      }
      const keep = errors.slice(0, Math.max(0, MAX_STORED_ERRORS - storedErrors));
      if (keep.length)
        await tx
          .insertInto("import_errors")
          .values(
            keep.map((e) => ({
              organization_id: ctx.orgId,
              import_id: imp.id,
              row_number: e.row_number,
              errors: JSON.stringify(e.errors),
            })) as never,
          )
          .onConflict((oc) => oc.doNothing())
          .execute();
      await tx
        .updateTable("imports")
        .set((eb) => ({
          processed_rows: batch[batch.length - 1]!.n,
          created_count: eb("created_count", "+", counts.created),
          updated_count: eb("updated_count", "+", counts.updated),
          skipped_count: eb("skipped_count", "+", counts.skipped),
          failed_count: eb("failed_count", "+", counts.failed),
          consent_kept_count: eb("consent_kept_count", "+", counts.kept),
        }))
        .where("id", "=", imp.id)
        .execute();
      return { continue: true, storedErrors: keep.length };
    });
  }

  /**
   * Creates the batch's new contacts with set-based statements (contacts, identifiers, tags, list,
   * consent, audit entries and events), which is what makes large imports fast. Rows that match an
   * existing contact, repeat an identifier of the batch or have errors are left to processRow. If
   * anything goes wrong here, the whole batch falls back to processRow. Returns the rows it handled.
   */
  private async createNewInBulk(
    tx: Tx,
    ctx: TenantContext,
    imp: ImportRow,
    options: ImportOptions,
    fields: FieldDef[],
    tagIds: string[],
    batch: { n: number; cells: string[] }[],
  ): Promise<Set<number>> {
    if (options.mode === "update_only") return new Set();
    const parsed = batch.map((row) => this.toInput(imp.mapping, options, fields, row.cells));
    const valid = parsed.flatMap((p, i) => (p.errors.length ? [] : [i]));
    if (!valid.length) return new Set();
    await sql`SAVEPOINT import_bulk`.execute(tx);
    try {
      const { created } = await this.contacts.createManyInTx(
        tx,
        ctx,
        valid.map((i) => parsed[i]!.input),
        { source: "import", source_ref: imp.id },
      );
      const rows = [...created].map(([k, contact]) => ({ i: valid[k]!, contact }));
      if (!rows.length) {
        await sql`RELEASE SAVEPOINT import_bulk`.execute(tx);
        return new Set();
      }
      // Tags: the import's own plus each row's, grouped so rows with the same tags share a statement.
      const names = [...new Set(rows.flatMap((r) => parsed[r.i]!.tags))];
      const byName = new Map<string, string>();
      if (names.length) {
        const ids = await this.contacts.tagIdsForNames(tx, ctx, names);
        // tagIdsForNames returns ids for the distinct, trimmed names in order.
        const distinct = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
        distinct.forEach((n, k) => byName.set(n.toLowerCase(), ids[k]!));
      }
      const groups = new Map<string, { tags: string[]; contacts: string[] }>();
      for (const r of rows) {
        const own = parsed[r.i]!.tags.map((t) => byName.get(t.trim().toLowerCase())).filter(
          (t): t is string => !!t,
        );
        const all = [...new Set([...tagIds, ...own])].sort();
        if (!all.length) continue;
        const key = all.join(",");
        const g = groups.get(key) ?? { tags: all, contacts: [] };
        g.contacts.push(r.contact.id);
        groups.set(key, g);
      }
      for (const g of groups.values()) await this.contacts.addTagsInTx(tx, ctx, g.contacts, g.tags, "import");
      if (options.list_id)
        await this.contacts.addToListsInTx(
          tx,
          ctx,
          rows.map((r) => r.contact.id),
          [options.list_id],
          "import",
        );
      if (options.consent)
        await this.consent.recordForNewContactsInTx(
          tx,
          ctx,
          rows.map((r) => r.contact),
          {
            channel: options.consent.channel,
            status: options.consent.status,
            basis: options.consent.basis,
            source: "import",
            source_ref: imp.id,
            evidence: { import_id: imp.id, filename: imp.filename, ...(imp.consent_attestation ?? {}) },
          },
        );
      await sql`RELEASE SAVEPOINT import_bulk`.execute(tx);
      return new Set(rows.map((r) => r.i));
    } catch {
      // For example a concurrent change took an identifier: process the batch row by row instead.
      await sql`ROLLBACK TO SAVEPOINT import_bulk`.execute(tx);
      return new Set();
    }
  }

  private async processRow(
    tx: Tx,
    ctx: TenantContext,
    imp: ImportRow,
    options: ImportOptions,
    fields: FieldDef[],
    tagIds: string[],
    cells: string[],
  ): Promise<{ result: "created" | "updated" | "skipped"; kept?: boolean }> {
    const { input, tags, errors } = this.toInput(imp.mapping, options, fields, cells);
    if (errors.length) throw validation("Check the row", errors);
    const match = await this.contacts.match(tx, input);
    if ((match && options.mode === "create_only") || (!match && options.mode === "update_only"))
      return { result: "skipped" };
    if (!match && !input.email && !input.phone && !input.external_id)
      throw validation("Check the row", [
        { field: "email", code: "required", message: "The row has no email, phone or external id" },
      ]);
    const { id, created } = await this.contacts.upsertInTx(tx, ctx, input, {
      source: "import",
      source_ref: imp.id,
    });
    const rowTags = tags.length ? await this.contacts.tagIdsForNames(tx, ctx, tags) : [];
    await this.contacts.addTagsInTx(tx, ctx, [id], [...tagIds, ...rowTags], "import");
    if (options.list_id) await this.contacts.addToListsInTx(tx, ctx, [id], [options.list_id], "import");
    let kept = false;
    if (options.consent) {
      const contact = await tx
        .selectFrom("contacts")
        .select(["id", "primary_email", "primary_phone"])
        .where("id", "=", id)
        .executeTakeFirstOrThrow();
      const r = await this.consent.recordInTx(tx, ctx, contact, {
        channel: options.consent.channel,
        status: options.consent.status,
        basis: options.consent.basis,
        source: "import",
        source_ref: imp.id,
        evidence: { import_id: imp.id, filename: imp.filename, ...(imp.consent_attestation ?? {}) },
        keep_opt_out: true,
      });
      kept = Boolean(r.kept_opt_out);
    }
    return { result: created ? "created" : "updated", kept };
  }

  /** Converts one CSV row into contact input following the mapping. */
  private toInput(
    mapping: Record<string, string>,
    options: ImportOptions,
    fields: FieldDef[],
    cells: string[],
  ) {
    const input: ContactInput & Record<string, unknown> = {};
    const attributes: Record<string, unknown> = {};
    const errors: ErrorDetail[] = [];
    let tags: string[] = [];
    const defs = new Map(fields.map((f) => [f.key, f]));
    for (const [col, target] of Object.entries(mapping)) {
      const raw = (cells[Number(col)] ?? "").trim();
      const identifier = target === "email" || target === "phone" || target === "external_id";
      if (raw === "") {
        if (options.blank_values === "clear" && !identifier && target !== "tags") {
          if (target.startsWith("attributes.")) attributes[target.slice(11)] = null;
          else if (target !== "lifecycle_stage") input[target] = null;
        }
        continue;
      }
      if (target === "tags") tags = splitTags(raw);
      else if (target.startsWith("attributes.")) {
        const def = defs.get(target.slice(11));
        if (def) attributes[def.key] = coerceCell(def.data_type, raw);
      } else if (target === "audience_type") {
        const v = raw.toLowerCase();
        if (v === "b2b" || v === "b2c") input.audience_type = v;
        else errors.push({ field: target, code: "invalid", message: "Use b2b or b2c" });
      } else if (target === "lifecycle_stage") {
        const v = raw.toLowerCase().replace(/[\s-]+/g, "_");
        if ((LIFECYCLE_STAGES as readonly string[]).includes(v)) input.lifecycle_stage = v as never;
        else errors.push({ field: target, code: "invalid", message: "Not a lifecycle stage" });
      } else input[target] = raw;
    }
    if (Object.keys(attributes).length) input.attributes = attributes;
    return { input: input as ContactInput, tags, errors };
  }

  private async checkOptions(tx: Tx, ctx: TenantContext, o: ImportOptions) {
    const errors: ErrorDetail[] = [];
    if (o.tag_names.some((t) => t.trim().length > 80))
      errors.push({
        field: "options.tag_names",
        code: "invalid",
        message: "Tag names have at most 80 characters",
      });
    if (o.consent?.status === "opted_in" && !o.consent.basis)
      errors.push({ field: "options.consent.basis", code: "required", message: "Say on what basis" });
    if (o.list_id) {
      const list = await tx
        .selectFrom("lists")
        .select(["brand_id", "archived_at"])
        .where("id", "=", o.list_id)
        .executeTakeFirst();
      if (!list || (list.brand_id && !ctx.brands.all && !ctx.brands.brandIds.includes(list.brand_id)))
        errors.push({ field: "options.list_id", code: "not_found", message: "List not found" });
      else if (list.archived_at)
        errors.push({ field: "options.list_id", code: "archived", message: "This list is archived" });
    }
    if (errors.length) throw validation("Check the import options", errors);
  }

  private async finish(
    ctx: TenantContext,
    id: string,
    status: "completed" | "failed",
    error: string | null,
    totalRows: number | null,
  ) {
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const imp = await this.row(tx, id, true);
      if (imp.status !== "running") return;
      const done = await tx
        .updateTable("imports")
        .set({
          status,
          error,
          finished_at: this.clock.now(),
          ...(totalRows !== null && { total_rows: totalRows }),
        })
        .where("id", "=", id)
        .returning(["created_count", "updated_count", "skipped_count", "failed_count"])
        .executeTakeFirstOrThrow();
      await audit(tx, ctx, {
        action: `import.${status}`,
        subjectType: "import",
        subjectId: id,
        changes: { ...done, error },
      });
      await enqueueEvent(tx, ctx, {
        type: "import.finished",
        subjectType: "import",
        subjectId: id,
        data: {
          import_id: id,
          status,
          created: done.created_count,
          updated: done.updated_count,
          skipped: done.skipped_count,
          failed: done.failed_count,
        },
      });
    });
  }

  private async storedErrorCount(orgId: string, id: string) {
    const r = await withTenant(this.db, orgId, (tx) =>
      tx
        .selectFrom("import_errors")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("import_id", "=", id)
        .executeTakeFirstOrThrow(),
    );
    return Number(r.n);
  }

  private async fieldDefs(tx: Tx): Promise<FieldDef[]> {
    return (await tx
      .selectFrom("custom_field_definitions")
      .select(["key", "label", "data_type", "options", "archived_at"])
      .execute()) as FieldDef[];
  }

  private async row(tx: Tx, id: string, lock = false): Promise<ImportRow> {
    let q = tx.selectFrom("imports").select(COLUMNS).where("id", "=", id);
    if (lock) q = q.forUpdate();
    const r = await q.executeTakeFirst();
    if (!r) throw notFound("Import");
    return r as ImportRow;
  }

  private present(ctx: TenantContext, r: ImportRow) {
    return {
      ...r,
      // Only the person who uploaded the file can download the rows that failed.
      error_report_available: r.failed_count > 0 && r.created_by === ctx.userId,
    };
  }
}
