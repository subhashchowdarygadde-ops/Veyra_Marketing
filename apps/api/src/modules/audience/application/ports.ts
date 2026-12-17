import type { Readable } from "node:stream";
import type { ConsentChange, ConsentSnapshot, ConsentSummary } from "../../consent/index.js";
import type { TenantContext } from "../../../shared/context.js";
import type { Tx } from "../../../shared/db.js";

interface ContactAddresses {
  id: string;
  primary_email: string | null;
  primary_phone: string | null;
}

/**
 * What the audience module needs from the consent module (wired in app.ts). Audience depends on
 * consent, never the other way round: consent reads contact addresses through its own queries.
 */
export interface ConsentPort {
  summaries(tx: Tx, orgId: string, contacts: ContactAddresses[]): Promise<Map<string, ConsentSummary>>;
  /** Records a consent change in the caller's transaction (imports). */
  recordInTx(
    tx: Tx,
    ctx: TenantContext,
    contact: ContactAddresses,
    change: ConsentChange,
  ): Promise<{ changed: boolean; kept_opt_out?: boolean }>;
  /** Imports: one change for many contacts created in this transaction (no consent yet). */
  recordForNewContactsInTx(
    tx: Tx,
    ctx: TenantContext,
    contacts: ContactAddresses[],
    change: Omit<ConsentChange, "keep_opt_out">,
  ): Promise<void>;
  /** Merge and undo of merge. */
  snapshot(tx: Tx, contactIds: string[]): Promise<ConsentSnapshot>;
  mergeInto(tx: Tx, orgId: string, fromIds: string[], toId: string, before: ConsentSnapshot): Promise<void>;
  restore(tx: Tx, orgId: string, before: ConsentSnapshot): Promise<void>;
  recordCount(tx: Tx, contactId: string): Promise<number>;
  /** Data subject access export. */
  dataSubjectRecords(tx: Tx, orgId: string, contactId: string): Promise<Record<string, unknown[]>>;
}

/**
 * What the audience module needs from the tracking module (activity and anonymous visitors), wired
 * in app.ts. Tracking depends on audience, never the other way round.
 */
export interface ActivityPort {
  /** Merge: the merged contacts' activity and anonymous ids move to the survivor before deletion. */
  mergeInto(tx: Tx, fromIds: string[], toId: string): Promise<void>;
  /** Data subject access export. */
  dataSubjectRecords(tx: Tx, contactId: string): Promise<Record<string, unknown[]>>;
}

export interface StoredFile {
  stream: () => Readable;
  filename: string;
  mimeType: string;
  size: number;
  purpose: string;
  createdBy: string | null;
}

/** What the audience module needs from the platform module's file storage (wired in app.ts). */
export interface FilesPort {
  openInternal(orgId: string, id: string): Promise<StoredFile>;
  storeInternal(
    orgId: string,
    input: {
      filename: string;
      mimeType: string;
      purpose: "export";
      createdBy: string | null;
      body: Readable;
    },
  ): Promise<{ id: string; size: number }>;
  downloadInternal(
    orgId: string,
    id: string,
  ): Promise<{ url: string } | { stream: Readable; filename: string; mimeType: string; size: number }>;
  removeInternal(orgId: string, id: string): Promise<void>;
}
