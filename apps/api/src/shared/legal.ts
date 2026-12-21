/**
 * Versions of the legal documents people accept (launch readiness, Legal C). The documents live in
 * apps/web/src/content/legal and are DRAFTS until a qualified lawyer approves them: the "-draft"
 * suffix stays until then, so every acceptance recorded before approval is recognisably a draft
 * acceptance and can be asked again for the approved version.
 */
export const LEGAL_VERSIONS = {
  terms: "2026-12-21-draft",
  privacy: "2026-12-21-draft",
  dpa: "2026-12-21-draft",
} as const;

export type LegalDocument = keyof typeof LEGAL_VERSIONS;

/** Whether the documents have been approved by a lawyer. Changed only with that approval. */
export const LEGAL_REVIEW_STATUS = "draft_pending_legal_review" as const;
