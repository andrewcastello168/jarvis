const dayMs = 86_400_000;
const minuteMs = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

export function localTime(date: Date, zone: string) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    if (formatters.size >= 256) formatters.clear();
    formatters.set(zone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export const daysAfter = (day: string, days: number) => new Date(Date.parse(day) + days * dayMs).toISOString().slice(0, 10);
const asUtc = (day: string, time: string) => Date.parse(`${day}T${time}:00Z`);

export function localInstant(day: string, time: string, zone: string) {
  const desired = asUtc(day, time);
  const offsets = new Set([-2, -1, 0, 1, 2].map(days => {
    const instant = desired + days * dayMs;
    const local = localTime(new Date(instant), zone);
    return asUtc(local.day, local.time) - instant;
  }));
  const possible = [...offsets].map(offset => desired - offset).sort((a, b) => a - b);
  const exact = possible.find(instant => {
    const local = localTime(new Date(instant), zone);
    return local.day === day && local.time === time;
  });
  if (exact !== undefined) return new Date(exact);

  // A DST gap has no exact instant. Find the first wall-clock minute after it.
  let lo = possible[0], hi = possible.at(-1)!;
  while (hi - lo > minuteMs) {
    const midpoint = Math.floor((lo + hi) / (2 * minuteMs)) * minuteMs;
    const local = localTime(new Date(midpoint), zone);
    if (asUtc(local.day, local.time) < desired) lo = midpoint;
    else hi = midpoint;
  }
  return new Date(hi);
}

export function quietUntil(now: Date, zone: string, start: string, end: string) {
  if (start === end) return null;
  const { day, time } = localTime(now, zone);
  const overnight = start > end;
  if (overnight ? time < end || time >= start : time >= start && time < end) {
    const target = overnight && time >= start ? daysAfter(day, 1) : day;
    const first = localInstant(target, end, zone);
    // During a repeated hour, an already-past first occurrence cannot release a quiet interval.
    return +first > +now ? first : new Date(+now + 15 * minuteMs);
  }
  return null;
}
