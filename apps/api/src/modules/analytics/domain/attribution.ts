/**
 * Attribution (Phase 7, ANL-05). Pure: which campaign or journey email gets the credit for a
 * conversion. A touch is a marketing email the contact clicked; only clicks in the window before the
 * conversion count. First touch credits the earliest, last touch the latest.
 */
export const ATTRIBUTION_WINDOW_DAYS = 30;

export interface Touch {
  sourceType: "campaign" | "journey";
  sourceId: string;
  clickedAt: Date;
}

export interface Attribution {
  first: Touch | null;
  last: Touch | null;
}

export function attribute(
  touches: readonly Touch[],
  occurredAt: Date,
  windowDays = ATTRIBUTION_WINDOW_DAYS,
): Attribution {
  const start = occurredAt.getTime() - windowDays * 86_400_000;
  const inWindow = touches
    .filter((t) => t.clickedAt.getTime() >= start && t.clickedAt.getTime() <= occurredAt.getTime())
    .sort((a, b) => a.clickedAt.getTime() - b.clickedAt.getTime());
  return { first: inWindow[0] ?? null, last: inWindow[inWindow.length - 1] ?? null };
}
