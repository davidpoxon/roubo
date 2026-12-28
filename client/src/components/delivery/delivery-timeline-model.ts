const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const DAY_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const DAY_MS = 86_400_000;

// The count of local calendar days from `from` to `to`. Each date is taken at
// UTC midnight of its local calendar day, so a DST change does not move it.
function calendarDaysBetween(from: Date, to: Date): number {
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((day(to) - day(from)) / DAY_MS);
}

/**
 * An RFC 3339 time as the timeline shows it, in local time and 24 hours:
 * `13:33:57` on the day of `now`, `Tue 13:33:57` on the six days before it,
 * and `10 Nov 13:33:57` before that or after `now`'s day. The year comes
 * after the month when it is not `now`'s year. `withSeconds: false` drops
 * the seconds (`13:33`).
 */
export function timelineTime(ts: string | null, now = new Date(), withSeconds = true): string {
  if (ts === null) return "no time";
  const parsed = new Date(ts);
  if (Number.isNaN(parsed.getTime())) return ts;
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock = [
    parsed.getHours(),
    parsed.getMinutes(),
    ...(withSeconds ? [parsed.getSeconds()] : []),
  ]
    .map(pad)
    .join(":");
  const daysAgo = calendarDaysBetween(parsed, now);
  if (daysAgo === 0) return clock;
  if (daysAgo > 0 && daysAgo < 7) return `${WEEKDAY.format(parsed)} ${clock}`;
  const year = parsed.getFullYear() === now.getFullYear() ? "" : ` ${parsed.getFullYear()}`;
  return `${DAY_MONTH.format(parsed)}${year} ${clock}`;
}
