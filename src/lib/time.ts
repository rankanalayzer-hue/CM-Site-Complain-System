/** All timestamps are stored in UTC and displayed in Pakistan time. */
export const DISPLAY_TIME_ZONE = "Asia/Karachi";

const dateTimeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: DISPLAY_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const yearFmt = new Intl.DateTimeFormat("en-GB", { timeZone: DISPLAY_TIME_ZONE, year: "numeric" });

/** e.g. "08 Dec 2026, 3:45 pm PKT" */
export function formatKarachi(date: Date | string | null | undefined): string {
  if (!date) return "—";
  const d = typeof date === "string" ? new Date(date) : date;
  return `${dateTimeFmt.format(d)} PKT`;
}

export function karachiYear(date: Date): string {
  return yearFmt.format(date);
}

/** Whole elapsed seconds between two instants (wall-clock, includes nights/weekends/holidays). */
export function elapsedSeconds(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 1000));
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/**
 * Human-readable duration, e.g. "1 day, 3 hours, 20 minutes".
 * Under one minute it shows seconds; otherwise seconds are dropped (truncated, never rounded up).
 */
export function formatDuration(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined) return "—";
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s < 60) return plural(s, "second");
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const parts: string[] = [];
  if (days) parts.push(plural(days, "day"));
  if (hours) parts.push(plural(hours, "hour"));
  if (minutes) parts.push(plural(minutes, "minute"));
  return parts.join(", ");
}
