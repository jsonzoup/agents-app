/** Wall-clock schedules use a saved IANA zone rather than the host's timezone.
 * Missing DST times are skipped; repeated times run only at the first occurrence. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string) {
  let value = formatters.get(timeZone);
  if (!value) {
    value = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    if (formatters.size >= 100) formatters.clear();
    formatters.set(timeZone, value);
  }
  return value;
}
function localParts(at: number, timeZone: string) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(at).map(part => [part.type, part.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}
export function validTimeZone(value: string) {
  try { formatter(value); return true; } catch { return false; }
}
export function nextDailyOccurrence(times: readonly string[], timeZone: string, after: number): number {
  const local = localParts(after, timeZone);
  const midnight = Date.UTC(local.year, local.month - 1, local.day);
  let next = Infinity;
  for (let day = 0; day < 4; day++) {
    const date = new Date(midnight + day * 86400000), nominal = date.getTime();
    // Observe both sides of transitions, including half-hour and date-line shifts.
    const offsets = new Set<number>();
    for (let hour = -36; hour <= 36; hour += 6) {
      const probe = nominal + hour * 3600000, p = localParts(probe, timeZone);
      offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - probe);
    }
    for (const time of times) {
      const [hour, minute] = time.split(":").map(Number), wall = nominal + hour * 3600000 + minute * 60000;
      let first = Infinity;
      for (const offset of offsets) {
        const candidate = wall - offset, p = localParts(candidate, timeZone);
        if (p.year === date.getUTCFullYear() && p.month === date.getUTCMonth() + 1 && p.day === date.getUTCDate() && p.hour === hour && p.minute === minute && p.second === 0) first = Math.min(first, candidate);
      }
      if (first > after) next = Math.min(next, first);
    }
    if (Number.isFinite(next)) return next;
  }
  throw new Error("无法计算下次研究时间，请检查时间与时区。");
}
