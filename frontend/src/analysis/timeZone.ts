import { dateMs, DAY } from "./cohorts";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let value = formatters.get(timeZone);
  if (!value) {
    value = new Intl.DateTimeFormat("en", {
      timeZone,
      calendar: "iso8601",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, value);
  }
  return value;
}

export function validTimeZone(value: string) {
  if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)$/.test(value)) return false;
  try {
    formatter(value);
    return true;
  } catch {
    return false;
  }
}

export function localDateTime(timestamp: string | Date, timeZone = "UTC") {
  const instant = new Date(timestamp);
  if (!Number.isFinite(instant.getTime())) return { day: "", clock: "" };
  if (timeZone === "UTC") {
    const iso = instant.toISOString();
    return { day: iso.slice(0, 10), clock: iso.slice(11, 19) };
  }
  const p = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(instant)
      .map(({ type, value }) => [type, value]),
  );
  return {
    day: `${p.year.padStart(4, "0")}-${p.month}-${p.day}`,
    clock: `${p.hour}:${p.minute}:${p.second}`,
  };
}

export const localDay = (timestamp: string | Date, timeZone?: string) =>
  localDateTime(timestamp, timeZone).day;

export const todayIn = (timeZone?: string) => localDay(new Date(), timeZone);

// Contribution endpoints accept whole UTC dates. A one-day margin covers
// every IANA offset, including on days where clocks change. Results apply
// the exact local date filter. Public APIs only accept dates through today.
export function contributionRequestDays(
  start: string,
  end: string,
  timeZone: string,
) {
  if (timeZone === "UTC") return { start, end };
  const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return {
    start: toDay(dateMs(start) - DAY),
    end: toDay(Math.min(dateMs(end) + DAY, dateMs(todayIn()))),
  };
}
