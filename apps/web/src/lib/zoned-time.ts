/**
 * Converting between an instant and the wall-clock time of a time zone, for <input type="datetime-local">
 * fields that mean "in the organization's time zone" (not the browser's).
 */
function offsetMs(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(instant))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    +parts.year!,
    +parts.month! - 1,
    +parts.day!,
    +parts.hour!,
    +parts.minute!,
    +parts.second!,
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** "2027-03-01T09:00" in the zone → ISO instant. */
export function zonedToIso(local: string, timeZone: string): string {
  const [date, time] = local.split("T");
  const [y, m, d] = date!.split("-").map(Number);
  const [hh, mm] = time!.split(":").map(Number);
  const wall = Date.UTC(y!, m! - 1, d!, hh!, mm!);
  let instant = wall - offsetMs(wall, timeZone);
  instant = wall - offsetMs(instant, timeZone);
  return new Date(instant).toISOString();
}

/** ISO instant → "2027-03-01T09:00" in the zone. */
export function isoToZoned(iso: string, timeZone: string): string {
  const t = new Date(iso).getTime();
  return new Date(t + offsetMs(t, timeZone)).toISOString().slice(0, 16);
}
