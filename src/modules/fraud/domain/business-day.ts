export const BUSINESS_TIME_ZONE = 'Africa/Cairo';

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function wallClock(instant: Date): { year: number; month: number; day: number; asUtc: number } {
  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const asUtc = Date.UTC(
    year,
    month - 1,
    day,
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return { year, month, day, asUtc };
}

/** Offset of Cairo from UTC at the given instant, in milliseconds. */
function offsetAt(instantMs: number): number {
  const truncated = Math.floor(instantMs / 1000) * 1000;
  return wallClock(new Date(truncated)).asUtc - truncated;
}

/** Start (00:00) of the Africa/Cairo calendar day containing `now`, as a UTC instant (Q-04). */
export function startOfCairoDay(now: Date): Date {
  const { year, month, day } = wallClock(now);
  const midnightAsUtc = Date.UTC(year, month - 1, day);
  let candidate = midnightAsUtc - offsetAt(midnightAsUtc);
  candidate = midnightAsUtc - offsetAt(candidate);
  return new Date(candidate);
}

/** Inclusive start and exclusive end of a 'YYYY-MM-DD' Cairo business day. */
export function cairoDayRange(day: string): { start: Date; end: Date } {
  const [year, month, date] = day.split('-').map(Number);
  const noon = new Date(Date.UTC(year, month - 1, date, 12));
  const nextNoon = new Date(Date.UTC(year, month - 1, date + 1, 12));
  return { start: startOfCairoDay(noon), end: startOfCairoDay(nextNoon) };
}
