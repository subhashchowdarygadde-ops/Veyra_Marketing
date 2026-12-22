import { createHmac } from "node:crypto";
import type { Readable } from "node:stream";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import { signatureMatches } from "../../../shared/crypto.js";
import {
  assertBrandAccess,
  requireAllBrands,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import { sql } from "kysely";
import { withTenant, type Db } from "../../../shared/db.js";
import { AppError, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import type { Clock } from "../../../shared/clock.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import type { ObjectStorage } from "../infrastructure/storage.js";
import type { EntitlementService } from "./entitlement-service.js";

/** Types accepted in Phase 1. SVG and HTML are refused: they can carry scripts. */
export const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/csv",
  "text/plain",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

/** Files that hold contact data and are visible only to whoever made them. */
const PRIVATE_PURPOSES = new Set(["import", "export"]);

/**
 * Who may upload a file depends on what it is for: contact imports need contacts.import, not the
 * content permissions. Exports are only ever written by VEYRA Marketing itself.
 */
function writePermission(purpose: FileInput["purpose"]): string {
  if (purpose === "export") throw validation("Exports are created through /exports");
  return purpose === "import" ? "contacts.import" : "assets.write";
}

function readPermission(purpose: FileInput["purpose"]): string {
  if (purpose === "export") throw notFound("File");
  return purpose === "import" ? "contacts.import" : "content.read";
}

export interface FileInput {
  filename: string;
  mime_type: string;
  size_bytes: number;
  purpose: "asset" | "import" | "export" | "attachment";
  /** null = shared across all brands (needs all-brand access). */
  brand_id: string | null;
}

const COLUMNS = [
  "id",
  "brand_id",
  "purpose",
  "filename",
  "mime_type",
  "size_bytes",
  "status",
  "created_by",
  "created_at",
  "uploaded_at",
] as const;

export interface FileServiceConfig {
  maxUploadBytes: number;
  /** Contact import CSVs have their own, higher limit. */
  maxImportUploadBytes: number;
  apiPublicUrl: string;
  /** Signs public image links (emails). Derived from the session secret in the composition root. */
  imageSigningKey?: string;
  /** Keys from earlier SESSION_SECRET values: image links in emails sent before a rotation. */
  previousImageSigningKeys?: string[];
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * File metadata and upload flow: create (returns where to upload) → upload → complete. Binaries live
 * in object storage under a key that holds no user input. Files belong to one brand or are shared.
 */
export class FileService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly storage: ObjectStorage,
    private readonly entitlements: EntitlementService,
    private readonly config: FileServiceConfig,
  ) {}

  private contentUrl(id: string) {
    return `${this.config.apiPublicUrl}/api/v1/files/${id}/content`;
  }

  async create(ctx: TenantContext, input: FileInput) {
    requirePermission(ctx, writePermission(input.purpose));
    // Contact imports are organization-wide, like contacts, and never belong to a brand.
    if (input.purpose === "import" && input.brand_id !== null)
      throw validation("Check the file", [
        { field: "brand_id", code: "invalid", message: "Import files are not tied to a brand" },
      ]);
    if (input.brand_id === null) {
      if (input.purpose !== "import") requireAllBrands(ctx);
    } else assertBrandAccess(ctx, input.brand_id, "Brand");
    const details = [];
    if (!ALLOWED_MIME_TYPES.has(input.mime_type))
      details.push({ field: "mime_type", code: "unsupported", message: "This file type is not supported" });
    const max = input.purpose === "import" ? this.config.maxImportUploadBytes : this.config.maxUploadBytes;
    if (input.size_bytes > max)
      details.push({
        field: "size_bytes",
        code: "too_large",
        message: `Files can be up to ${formatMb(max)}`,
      });
    if (details.length) throw validation("Check the file", details);

    const id = newId();
    const storageKey = `orgs/${ctx.orgId}/files/${id}`;
    await withTenant(this.db, ctx.orgId, async (tx) => {
      if (input.brand_id) {
        const brand = await tx
          .selectFrom("brands")
          .select("archived_at")
          .where("id", "=", input.brand_id)
          .executeTakeFirst();
        if (!brand) throw notFound("Brand");
        if (brand.archived_at) throw new AppError("invalid_state_transition", "The brand is archived");
      }
      const used = await tx
        .selectFrom("files")
        .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("size_bytes"), eb.val("0")).as("bytes"))
        .where("status", "in", ["pending", "uploaded"])
        .executeTakeFirstOrThrow();
      await this.entitlements.assertWithinLimit(
        tx,
        ctx.orgId,
        "storage_bytes",
        Number(used.bytes),
        input.size_bytes,
      );
      await tx
        .insertInto("files")
        .values({
          id,
          organization_id: ctx.orgId,
          brand_id: input.brand_id,
          purpose: input.purpose,
          storage_key: storageKey,
          filename: input.filename,
          mime_type: input.mime_type,
          size_bytes: input.size_bytes,
          created_by: ctx.userId,
        })
        .execute();
    });
    const upload = (await this.storage.presignUpload(storageKey, input.mime_type, input.size_bytes)) ?? {
      method: "PUT" as const,
      url: this.contentUrl(id),
      headers: { "content-type": "application/octet-stream" },
    };
    return { file: await this.get(ctx, id), upload };
  }

  /** Upload through the API (local storage adapter only). */
  async writeContent(ctx: TenantContext, id: string, body: Readable, contentLength: number | null) {
    if (this.storage.direct)
      throw new AppError("invalid_state_transition", "Upload to the presigned URL instead");
    const file = await this.row(ctx, id);
    requirePermission(ctx, writePermission(file.purpose));
    if (file.status !== "pending")
      throw new AppError("invalid_state_transition", "This file was already uploaded");
    // The declared size is checked before any byte is read, so an oversized body is never streamed.
    if (contentLength !== Number(file.size_bytes))
      throw validation("The upload must have the declared size", [
        {
          field: "content-length",
          code: "size_mismatch",
          message: `Send exactly ${file.size_bytes} bytes with Content-Length`,
        },
      ]);
    await this.storage.write(file.storage_key, body, Number(file.size_bytes));
  }

  async complete(ctx: TenantContext, id: string) {
    const file = await this.row(ctx, id);
    requirePermission(ctx, writePermission(file.purpose));
    if (file.status === "uploaded") return this.get(ctx, id);
    if (file.status !== "pending")
      throw new AppError("invalid_state_transition", "This file cannot be completed");
    const size = await this.storage.size(file.storage_key);
    if (size === null) throw new AppError("invalid_state_transition", "The file has not been uploaded yet");
    if (size !== Number(file.size_bytes)) {
      await this.storage.delete(file.storage_key);
      throw validation("The uploaded size does not match", [
        { field: "size_bytes", code: "mismatch", message: "Upload the file again" },
      ]);
    }
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await tx
        .updateTable("files")
        .set({ status: "uploaded", uploaded_at: this.clock.now() })
        .where("id", "=", id)
        .execute();
      await audit(tx, ctx, {
        action: "file.uploaded",
        subjectType: "file",
        subjectId: id,
        brandId: file.brand_id,
        changes: { filename: file.filename, size_bytes: size },
      });
    });
    return this.get(ctx, id);
  }

  async list(ctx: TenantContext, opts: { limit: number; cursor?: string; brand_id?: string }) {
    requirePermission(ctx, "content.read");
    const cursor = decodeCursor(opts.cursor);
    if (opts.brand_id) assertBrandAccess(ctx, opts.brand_id, "Brand");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let q = scopeToBrands(tx.selectFrom("files").select(COLUMNS), "files", ctx.brands).where(
        "status",
        "=",
        "uploaded",
      );
      if (opts.brand_id) q = q.where("brand_id", "=", opts.brand_id);
      q = q.where((eb) =>
        eb.or([
          eb("purpose", "not in", [...PRIVATE_PURPOSES] as ("import" | "export")[]),
          ctx.userId ? eb("created_by", "=", ctx.userId) : eb("created_by", "is", null),
        ]),
      );
      if (cursor)
        q = q.where((eb) =>
          eb.or([
            eb("created_at", "<", new Date(cursor.t)),
            eb.and([eb("created_at", "=", new Date(cursor.t)), eb("id", "<", cursor.id)]),
          ]),
        );
      const rows = await q
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(opts.limit + 1)
        .execute();
      const page = rows.slice(0, opts.limit);
      const last = page[page.length - 1];
      return {
        items: page,
        next_cursor:
          rows.length > opts.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  async get(ctx: TenantContext, id: string) {
    const f = await this.row(ctx, id);
    return Object.fromEntries(COLUMNS.map((c) => [c, f[c]])) as Pick<typeof f, (typeof COLUMNS)[number]>;
  }

  /** Where to download: a short-lived presigned URL (S3) or the API content endpoint (local). */
  async downloadUrl(ctx: TenantContext, id: string) {
    const f = await this.row(ctx, id);
    requirePermission(ctx, readPermission(f.purpose));
    if (f.status !== "uploaded") throw notFound("File");
    return (
      (await this.storage.presignDownload(f.storage_key, f.filename, f.mime_type)) ?? this.contentUrl(id)
    );
  }

  /** Streams the content (local storage adapter only). */
  /**
   * Permanent public address of an uploaded image, for emails (mail clients fetch images without
   * signing in). The signature stops anyone from reaching other files by changing the id.
   */
  publicImageUrl(id: string): string {
    return `${this.config.apiPublicUrl}/api/v1/public/images/${id}/${this.imageSignature(id)}`;
  }

  /** The image behind a public link, or null when the link is wrong or the file is not a usable image. */
  async readPublicImage(id: string, signature: string) {
    const keys = [this.config.imageSigningKey ?? "", ...(this.config.previousImageSigningKeys ?? [])];
    if (!keys[0]) throw new Error("imageSigningKey is not configured");
    const sign = (key: Buffer) => imageSignature(key.toString(), id);
    if (
      !signatureMatches(
        keys.map((k) => Buffer.from(k)),
        sign,
        signature,
      )
    )
      return null;
    const found = await this.db
      .selectFrom(sql<{ id: string; organization_id: string }>`app_find_file(${id}::uuid)`.as("f"))
      .selectAll()
      .executeTakeFirst();
    if (!found) return null;
    const f = await withTenant(this.db, found.organization_id, (tx) =>
      tx
        .selectFrom("files")
        .select(["storage_key", "mime_type", "size_bytes", "status", "purpose"])
        .where("id", "=", id)
        .executeTakeFirst(),
    );
    if (!f || f.status !== "uploaded" || f.purpose !== "asset" || !IMAGE_TYPES.has(f.mime_type)) return null;
    return { stream: this.storage.read(f.storage_key), mimeType: f.mime_type, size: Number(f.size_bytes) };
  }

  /** Uploaded images of a brand (or shared) among the given ids, for content checks. */
  static isImage(row: { status: string; purpose: string; mime_type: string }): boolean {
    return row.status === "uploaded" && row.purpose === "asset" && IMAGE_TYPES.has(row.mime_type);
  }

  private imageSignature(id: string): string {
    const key = this.config.imageSigningKey;
    if (!key) throw new Error("imageSigningKey is not configured");
    return imageSignature(key, id);
  }

  async readContent(ctx: TenantContext, id: string) {
    if (this.storage.direct) throw new AppError("invalid_state_transition", "Use the download URL");
    const f = await this.row(ctx, id);
    requirePermission(ctx, readPermission(f.purpose));
    if (f.status !== "uploaded") throw notFound("File");
    return {
      stream: this.storage.read(f.storage_key),
      filename: f.filename,
      mimeType: f.mime_type,
      size: Number(f.size_bytes),
    };
  }

  async remove(ctx: TenantContext, id: string) {
    const f = await this.row(ctx, id);
    requirePermission(ctx, writePermission(f.purpose));
    if (f.status === "deleted") return;
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await tx.updateTable("files").set({ status: "deleted" }).where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "file.deleted",
        subjectType: "file",
        subjectId: id,
        brandId: f.brand_id,
        changes: { filename: f.filename },
      });
    });
    await this.storage.delete(f.storage_key);
  }

  private async row(ctx: TenantContext, id: string) {
    const f = await withTenant(this.db, ctx.orgId, (tx) =>
      tx.selectFrom("files").selectAll().where("id", "=", id).executeTakeFirst(),
    );
    if (!f || f.status === "deleted") throw notFound("File");
    // A file of a brand the caller cannot access does not exist for them (ADR-0012).
    assertBrandAccess(ctx, f.brand_id, "File");
    // Import and export files hold contact data: only the person (or API key) that made them sees
    // them here. Exports are downloaded through /exports, which checks contacts.export.
    if (PRIVATE_PURPOSES.has(f.purpose) && f.created_by !== ctx.userId) throw notFound("File");
    return f;
  }

  // ------------------------------------------------------------------ module API (no HTTP)
  // Used by other modules through ports wired in app.ts; callers have checked permissions.

  /** Opens an uploaded file for server-side processing (imports). */
  async openInternal(orgId: string, id: string) {
    const f = await withTenant(this.db, orgId, (tx) =>
      tx.selectFrom("files").selectAll().where("id", "=", id).executeTakeFirst(),
    );
    if (!f || f.status !== "uploaded") throw notFound("File");
    return {
      stream: () => this.storage.read(f.storage_key),
      filename: f.filename,
      mimeType: f.mime_type,
      size: Number(f.size_bytes),
      purpose: f.purpose,
      createdBy: f.created_by,
      brandId: f.brand_id,
    };
  }

  /** Stores generated content (exports) as a private, shared-brand file. */
  async storeInternal(
    orgId: string,
    input: {
      filename: string;
      mimeType: string;
      purpose: "export";
      createdBy: string | null;
      body: Readable;
    },
  ) {
    const id = newId();
    const storageKey = `orgs/${orgId}/files/${id}`;
    const size = await this.storage.put(storageKey, input.body, input.mimeType);
    await withTenant(this.db, orgId, (tx) =>
      tx
        .insertInto("files")
        .values({
          id,
          organization_id: orgId,
          brand_id: null,
          purpose: input.purpose,
          storage_key: storageKey,
          filename: input.filename,
          mime_type: input.mimeType,
          size_bytes: Math.max(size, 1),
          status: "uploaded",
          uploaded_at: this.clock.now(),
          created_by: input.createdBy,
        })
        .execute(),
    );
    return { id, size };
  }

  /** A presigned URL (S3) or the content stream (local storage) of a stored file. */
  async downloadInternal(orgId: string, id: string) {
    const f = await this.openInternal(orgId, id);
    const key = `orgs/${orgId}/files/${id}`;
    const url = await this.storage.presignDownload(key, f.filename, f.mimeType);
    return url ? { url } : { stream: f.stream(), filename: f.filename, mimeType: f.mimeType, size: f.size };
  }

  async removeInternal(orgId: string, id: string) {
    const f = await withTenant(this.db, orgId, (tx) =>
      tx
        .updateTable("files")
        .set({ status: "deleted" })
        .where("id", "=", id)
        .returning(["storage_key"])
        .executeTakeFirst(),
    );
    if (f) await this.storage.delete(f.storage_key);
  }

  /**
   * Organization closure: deletes every stored object of the organization (its rows are deleted
   * afterwards by the closure sweep). Deleting a missing object is not an error, so a retry is safe.
   */
  async purgeOrganization(orgId: string): Promise<number> {
    const keys = await withTenant(this.db, orgId, (tx) =>
      tx.selectFrom("files").select("storage_key").execute(),
    );
    for (const { storage_key } of keys) await this.storage.delete(storage_key);
    return keys.length;
  }
}

/** 26214400 -> "25 MB". */
function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

function imageSignature(key: string, id: string): string {
  return createHmac("sha256", key).update(`image:${id}`).digest("base64url").slice(0, 32);
}
