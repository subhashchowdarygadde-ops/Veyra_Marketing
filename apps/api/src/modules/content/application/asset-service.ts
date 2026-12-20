import { sql } from "kysely";
import { audit } from "../../../shared/audit.js";
import { scopeToBrands } from "../../../shared/brand-scope.js";
import {
  assertBrandAccess,
  requireAllBrands,
  requirePermission,
  type TenantContext,
} from "../../../shared/context.js";
import { isUniqueViolation, withTenant, type Db, type Tx } from "../../../shared/db.js";
import { AppError, conflict, notFound, validation } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { decodeCursor, encodeCursor } from "../../../shared/pagination.js";
import { imageSize } from "../domain/image-size.js";

/** Where an asset is used: shown in the library and checked before it may be deleted. */
export interface AssetUsage {
  type: "email_template" | "saved_section" | "landing_page" | "brand_kit" | "campaign";
  id: string;
  name: string;
}

export interface AssetPorts {
  /** Platform module: the first bytes of an uploaded file, for image dimensions. */
  head: (orgId: string, fileId: string) => Promise<Buffer>;
  /** Platform module: deletes the file (checks assets.write and brand access). */
  removeFile: (ctx: TenantContext, fileId: string) => Promise<void>;
  /** Other modules that keep documents with images (campaigns). */
  usages: ((tx: Tx, fileId: string) => Promise<AssetUsage[]>)[];
}

const TAG = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u;
const MAX_FOLDERS = 500;
const MAX_DEPTH = 4;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AssetQuery {
  limit: number;
  cursor?: string;
  brand_id?: string;
  /** A folder id, or "none" for assets outside any folder. Omitted: every folder. */
  folder_id?: string;
  q?: string;
  tag?: string;
  kind?: "image" | "document";
}

/**
 * The asset library (Content Studio, CNT-01): uploaded files with purpose "asset" (platform module)
 * with a folder, display name, alternative text, tags and image size, the places each one is used,
 * and deletion that is refused while anything still uses the file.
 */
export class AssetService {
  constructor(
    private readonly db: Db,
    private readonly ports: AssetPorts,
  ) {}

  // ------------------------------------------------------------------ folders

  async folders(ctx: TenantContext) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, (tx) =>
      scopeToBrands(
        tx.selectFrom("asset_folders").select(["id", "brand_id", "parent_id", "name", "created_at"]),
        "asset_folders",
        ctx.brands,
      )
        .orderBy("name")
        .execute(),
    );
  }

  async createFolder(
    ctx: TenantContext,
    input: { name: string; brand_id: string | null; parent_id?: string | null },
  ) {
    requirePermission(ctx, "assets.write");
    if (input.brand_id === null) requireAllBrands(ctx);
    else assertBrandAccess(ctx, input.brand_id, "Brand");
    const id = newId();
    await this.uniqueName(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const { n } = await tx
          .selectFrom("asset_folders")
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_FOLDERS) throw new AppError("limit_exceeded", `At most ${MAX_FOLDERS} folders`);
        if (input.parent_id) {
          const parent = await this.folder(tx, ctx, input.parent_id);
          if (parent.brand_id !== input.brand_id)
            throw validation("Check the folder", [
              { field: "parent_id", code: "invalid", message: "A folder is in the same brand as its parent" },
            ]);
          if ((await this.depth(tx, parent.id)) >= MAX_DEPTH)
            throw validation("Check the folder", [
              { field: "parent_id", code: "invalid", message: `Folders go at most ${MAX_DEPTH} levels deep` },
            ]);
        }
        await tx
          .insertInto("asset_folders")
          .values({
            id,
            organization_id: ctx.orgId,
            brand_id: input.brand_id,
            parent_id: input.parent_id ?? null,
            name: input.name.trim(),
            created_by: ctx.userId,
          })
          .execute();
        await audit(tx, ctx, {
          action: "asset_folder.created",
          subjectType: "asset_folder",
          subjectId: id,
          brandId: input.brand_id,
          changes: { name: input.name },
        });
      }),
    );
    return withTenant(this.db, ctx.orgId, (tx) => this.folder(tx, ctx, id));
  }

  async renameFolder(ctx: TenantContext, id: string, name: string) {
    requirePermission(ctx, "assets.write");
    await this.uniqueName(() =>
      withTenant(this.db, ctx.orgId, async (tx) => {
        const f = await this.folder(tx, ctx, id);
        await tx.updateTable("asset_folders").set({ name: name.trim() }).where("id", "=", id).execute();
        await audit(tx, ctx, {
          action: "asset_folder.renamed",
          subjectType: "asset_folder",
          subjectId: id,
          brandId: f.brand_id,
          changes: { from: f.name, to: name },
        });
      }),
    );
    return withTenant(this.db, ctx.orgId, (tx) => this.folder(tx, ctx, id));
  }

  /** Only empty folders: files are moved or deleted on purpose, never by deleting a folder. */
  async removeFolder(ctx: TenantContext, id: string) {
    requirePermission(ctx, "assets.write");
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const f = await this.folder(tx, ctx, id);
      const inside =
        (await tx.selectFrom("asset_folders").select("id").where("parent_id", "=", id).executeTakeFirst()) ??
        (await tx
          .selectFrom("assets")
          .innerJoin("files", "files.id", "assets.file_id")
          .select("assets.file_id as id")
          .where("assets.folder_id", "=", id)
          .where("files.status", "=", "uploaded")
          .executeTakeFirst());
      if (inside) throw conflict("Move or delete what is in this folder first");
      await tx.deleteFrom("asset_folders").where("id", "=", id).execute();
      await audit(tx, ctx, {
        action: "asset_folder.deleted",
        subjectType: "asset_folder",
        subjectId: id,
        brandId: f.brand_id,
        changes: { name: f.name },
      });
    });
  }

  // ------------------------------------------------------------------ assets

  async list(ctx: TenantContext, q: AssetQuery) {
    requirePermission(ctx, "content.read");
    if (q.brand_id) assertBrandAccess(ctx, q.brand_id, "Brand");
    const cursor = decodeCursor(q.cursor);
    return withTenant(this.db, ctx.orgId, async (tx) => {
      let query = scopeToBrands(
        tx
          .selectFrom("files")
          .leftJoin("assets", "assets.file_id", "files.id")
          .select([
            "files.id",
            "files.brand_id",
            "files.filename",
            "files.mime_type",
            "files.size_bytes",
            "files.created_at",
            "assets.name",
            "assets.alt_text",
            "assets.tags",
            "assets.folder_id",
            "assets.width",
            "assets.height",
          ])
          .where("files.purpose", "=", "asset")
          .where("files.status", "=", "uploaded"),
        "files",
        ctx.brands,
      );
      if (q.brand_id) query = query.where("files.brand_id", "=", q.brand_id);
      if (q.folder_id === "none") query = query.where("assets.folder_id", "is", null);
      else if (q.folder_id) query = query.where("assets.folder_id", "=", q.folder_id);
      if (q.kind === "image") query = query.where("files.mime_type", "like", "image/%");
      if (q.kind === "document") query = query.where("files.mime_type", "not like", "image/%");
      if (q.tag) query = query.where(sql<boolean>`${q.tag.toLowerCase()} = ANY(assets.tags)`);
      if (q.q) {
        const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        query = query.where((eb) =>
          eb.or([
            eb("files.filename", "ilike", like),
            eb("assets.name", "ilike", like),
            eb("assets.alt_text", "ilike", like),
          ]),
        );
      }
      if (cursor)
        query = query.where((eb) =>
          eb.or([
            eb("files.created_at", "<", new Date(cursor.t)),
            eb.and([eb("files.created_at", "=", new Date(cursor.t)), eb("files.id", "<", cursor.id)]),
          ]),
        );
      const rows = await query
        .orderBy("files.created_at", "desc")
        .orderBy("files.id", "desc")
        .limit(q.limit + 1)
        .execute();
      const page = rows.slice(0, q.limit).map((r) => this.view(r));
      const last = rows[q.limit - 1];
      return {
        items: page,
        next_cursor:
          rows.length > q.limit && last
            ? encodeCursor({ t: last.created_at.toISOString(), id: last.id })
            : null,
      };
    });
  }

  async get(ctx: TenantContext, fileId: string) {
    requirePermission(ctx, "content.read");
    return withTenant(this.db, ctx.orgId, async (tx) => {
      const r = await this.row(tx, ctx, fileId);
      return { ...this.view(r), used_in: await this.usages(tx, fileId) };
    });
  }

  /**
   * Adds an uploaded asset file to the library (the web app calls this after every asset upload):
   * a display name from the file name and, for images, the size in pixels. Safe to repeat.
   */
  async register(ctx: TenantContext, fileId: string, input: { folder_id?: string | null } = {}) {
    requirePermission(ctx, "assets.write");
    const head = await withTenant(this.db, ctx.orgId, async (tx) => {
      const r = await this.row(tx, ctx, fileId);
      if (input.folder_id) await this.checkFolder(tx, ctx, input.folder_id, r.brand_id);
      return r.mime_type.startsWith("image/") ? this.ports.head(ctx.orgId, fileId).catch(() => null) : null;
    });
    const size = head ? imageSize(head) : null;
    await withTenant(this.db, ctx.orgId, async (tx) => {
      const r = await this.row(tx, ctx, fileId);
      await tx
        .insertInto("assets")
        .values({
          file_id: fileId,
          organization_id: ctx.orgId,
          folder_id: input.folder_id ?? null,
          name: r.filename.replace(/\.[a-z0-9]{1,5}$/i, "").slice(0, 200) || r.filename.slice(0, 200),
          width: size?.width ?? null,
          height: size?.height ?? null,
        })
        .onConflict((oc) =>
          oc.column("file_id").doUpdateSet({
            width: size?.width ?? null,
            height: size?.height ?? null,
            ...(input.folder_id !== undefined ? { folder_id: input.folder_id } : {}),
          }),
        )
        .execute();
    });
    return this.get(ctx, fileId);
  }

  async update(
    ctx: TenantContext,
    fileId: string,
    input: { name?: string; alt_text?: string; tags?: string[]; folder_id?: string | null },
  ) {
    requirePermission(ctx, "assets.write");
    const tags = input.tags ? this.tags(input.tags) : undefined;
    const exists = await withTenant(this.db, ctx.orgId, async (tx) => {
      const r = await this.row(tx, ctx, fileId);
      if (input.folder_id) await this.checkFolder(tx, ctx, input.folder_id, r.brand_id);
      return r.name !== null;
    });
    if (!exists) await this.register(ctx, fileId);
    await withTenant(this.db, ctx.orgId, async (tx) => {
      await tx
        .updateTable("assets")
        .set({
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.alt_text !== undefined ? { alt_text: input.alt_text.trim() } : {}),
          ...(tags ? { tags } : {}),
          ...(input.folder_id !== undefined ? { folder_id: input.folder_id } : {}),
        })
        .where("file_id", "=", fileId)
        .execute();
      await audit(tx, ctx, {
        action: "asset.updated",
        subjectType: "file",
        subjectId: fileId,
        changes: { ...input, ...(tags ? { tags } : {}) },
      });
    });
    return this.get(ctx, fileId);
  }

  /** Refused while a template, section, page, brand kit or campaign uses the file. */
  async remove(ctx: TenantContext, fileId: string) {
    requirePermission(ctx, "assets.write");
    const used = await withTenant(this.db, ctx.orgId, async (tx) => {
      await this.row(tx, ctx, fileId);
      return this.usages(tx, fileId);
    });
    if (used.length)
      throw conflict(
        `This file is used in ${used.length} place${used.length === 1 ? "" : "s"}. Remove it there first.`,
        used.map((u) => ({ field: u.type, code: "in_use", message: u.name })),
      );
    await this.ports.removeFile(ctx, fileId);
  }

  // ------------------------------------------------------------------ helpers

  /** Content that references the file. File ids are UUIDs, so a text search of a document is exact. */
  private async usages(tx: Tx, fileId: string): Promise<AssetUsage[]> {
    if (!UUID.test(fileId)) return [];
    const like = `%${fileId}%`;
    const [templates, sections, pages, brands, ...others] = await Promise.all([
      tx
        .selectFrom("email_templates")
        .select(["id", "name"])
        .where(sql<boolean>`document::text LIKE ${like}`)
        .execute(),
      tx
        .selectFrom("saved_sections")
        .select(["id", "name"])
        .where(sql<boolean>`section::text LIKE ${like}`)
        .execute(),
      tx
        .selectFrom("landing_pages")
        .select(["id", "name"])
        .where((eb) => eb.or([eb(sql`document::text`, "like", like), eb("og_image_file_id", "=", fileId)]))
        .execute(),
      tx
        .selectFrom("brands")
        .select(["id", "name"])
        .where(sql<boolean>`kit->>'logo_file_id' = ${fileId}`)
        .execute(),
      ...this.ports.usages.map((u) => u(tx, fileId)),
    ]);
    return [
      ...templates.map((r) => ({ type: "email_template" as const, ...r })),
      ...sections.map((r) => ({ type: "saved_section" as const, ...r })),
      ...pages.map((r) => ({ type: "landing_page" as const, ...r })),
      ...brands.map((r) => ({ type: "brand_kit" as const, ...r })),
      ...others.flat(),
    ];
  }

  private view(r: {
    id: string;
    brand_id: string | null;
    filename: string;
    mime_type: string;
    size_bytes: string | number;
    created_at: Date;
    name: string | null;
    alt_text: string | null;
    tags: string[] | null;
    folder_id: string | null;
    width: number | null;
    height: number | null;
  }) {
    return {
      id: r.id,
      brand_id: r.brand_id,
      filename: r.filename,
      mime_type: r.mime_type,
      size_bytes: Number(r.size_bytes),
      created_at: r.created_at,
      name: r.name ?? r.filename,
      alt_text: r.alt_text ?? "",
      tags: r.tags ?? [],
      folder_id: r.folder_id,
      width: r.width,
      height: r.height,
      in_library: r.name !== null,
    };
  }

  private async row(tx: Tx, ctx: TenantContext, fileId: string) {
    if (!UUID.test(fileId)) throw notFound("File");
    const r = await tx
      .selectFrom("files")
      .leftJoin("assets", "assets.file_id", "files.id")
      .select([
        "files.id",
        "files.brand_id",
        "files.filename",
        "files.mime_type",
        "files.size_bytes",
        "files.created_at",
        "assets.name",
        "assets.alt_text",
        "assets.tags",
        "assets.folder_id",
        "assets.width",
        "assets.height",
      ])
      .where("files.id", "=", fileId)
      .where("files.purpose", "=", "asset")
      .where("files.status", "=", "uploaded")
      .executeTakeFirst();
    if (!r) throw notFound("File");
    assertBrandAccess(ctx, r.brand_id, "File");
    return r;
  }

  private async folder(tx: Tx, ctx: TenantContext, id: string) {
    const f = await tx
      .selectFrom("asset_folders")
      .select(["id", "brand_id", "parent_id", "name", "created_at"])
      .where("id", "=", id)
      .executeTakeFirst();
    if (!f) throw notFound("Folder");
    assertBrandAccess(ctx, f.brand_id, "Folder");
    return f;
  }

  /** A file goes in a folder of its own brand, or in a shared folder. */
  private async checkFolder(tx: Tx, ctx: TenantContext, folderId: string, brandId: string | null) {
    const f = await this.folder(tx, ctx, folderId).catch(() => null);
    if (!f || (f.brand_id !== null && f.brand_id !== brandId))
      throw validation("Check the folder", [
        {
          field: "folder_id",
          code: "invalid",
          message: "Choose a folder of this file's brand or a shared one",
        },
      ]);
  }

  private async depth(tx: Tx, id: string) {
    let depth = 1;
    let current: string | null = id;
    while (current && depth <= MAX_DEPTH + 1) {
      const row: { parent_id: string | null } | undefined = await tx
        .selectFrom("asset_folders")
        .select("parent_id")
        .where("id", "=", current)
        .executeTakeFirst();
      current = row?.parent_id ?? null;
      if (current) depth += 1;
    }
    return depth;
  }

  private tags(list: string[]) {
    const out = [...new Set(list.map((t) => t.trim().toLowerCase()).filter(Boolean))];
    if (out.length > 20 || out.some((t) => !TAG.test(t)))
      throw validation("Check the tags", [
        { field: "tags", code: "invalid", message: "Up to 20 tags of letters, digits, spaces and hyphens" },
      ]);
    return out;
  }

  private async uniqueName<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUniqueViolation(err))
        throw conflict("A folder with this name is already here", [
          { field: "name", code: "taken", message: "Choose another name" },
        ]);
      throw err;
    }
  }
}
