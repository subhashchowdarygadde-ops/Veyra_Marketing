import { z } from "zod";
import { validation } from "./errors.js";

/** Cursor pagination (API standards): ?limit (default 25, max 100) and an opaque ?cursor. */
export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});

export interface KeysetCursor {
  t: string; // ISO timestamp of the sort column
  id: string;
}

export function encodeCursor(c: KeysetCursor): string {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): KeysetCursor | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as KeysetCursor;
    if (typeof parsed.t !== "string" || typeof parsed.id !== "string") throw new Error("bad cursor");
    return parsed;
  } catch {
    throw validation("Invalid cursor", [
      { field: "cursor", code: "invalid", message: "Use next_cursor as given" },
    ]);
  }
}
