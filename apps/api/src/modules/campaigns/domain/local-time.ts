/**
 * Sending at each contact's local time (CMP-06). The campaign's scheduled_at, read as a clock time in
 * the organization's time zone, is the clock time every contact gets in their own time zone. Pure.
 */

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** The furthest-ahead time zone (UTC+14): contact-local sending starts there. */
export const EARLIEST_ZONE = "Etc/GMT-14";

function validZone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The clock time an instant shows in a time zone. */
export function wallTime(at: Date, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { year: n("year"), month: n("month"), day: n("day"), hour: n("hour"), minute: n("minute") };
}

/** Minutes the time zone is ahead of UTC at an instant. */
function offsetMinutes(at: Date, timeZone: string): number {
  const w = wallTime(at, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/**
 * The instant a clock time happens in a time zone. A time skipped by a daylight-saving change is
 * moved forward by the change; a time that happens twice is the first one.
 */
export function zonedInstant(w: WallTime, timeZone: string): Date {
  const naive = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  // The zone's offsets half a day either side cover any daylight-saving change on that day.
  const before = naive - offsetMinutes(new Date(naive - 43_200_000), timeZone) * 60_000;
  const after = naive - offsetMinutes(new Date(naive + 43_200_000), timeZone) * 60_000;
  const same = (t: number) => {
    const x = wallTime(new Date(t), timeZone);
    return (
      x.year === w.year &&
      x.month === w.month &&
      x.day === w.day &&
      x.hour === w.hour &&
      x.minute === w.minute
    );
  };
  const valid = [before, after].filter(same);
  // Skipped (no valid instant): the old offset, which lands after the change.
  return new Date(valid.length ? Math.min(...valid) : before);
}

/** When one contact's email is due: the campaign's clock time in their zone (else the organization's). */
export function contactSendAt(w: WallTime, contactZone: string | null | undefined, orgZone: string): Date {
  return zonedInstant(w, validZone(contactZone) ? contactZone : orgZone);
}

/** When contact-local sending starts: the clock time in the furthest-ahead zone. */
export function earliestStart(w: WallTime): Date {
  return zonedInstant(w, EARLIEST_ZONE);
}
