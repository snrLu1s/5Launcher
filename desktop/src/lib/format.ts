import i18n from "../i18n";

const UNITS = ["B", "KB", "MB", "GB"];

/** "35 min", "12 h": play time at a glance. */
export function formatDuration(seconds: number): string {
  if (seconds < 3600) return i18n.t("stats.minutes", { count: Math.max(1, Math.round(seconds / 60)) });
  return i18n.t("stats.hours", { count: Math.round(seconds / 3600) });
}

export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${UNITS[unit]}`;
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat(i18n.language, { notation: "compact" }).format(value);
}

export function formatDate(value: string | number): string {
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(date);
}

export function formatDateTime(unixSeconds: number): string {
  return new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" }).format(
    new Date(unixSeconds * 1000),
  );
}

const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["minute", 60],
  ["hour", 3600],
  ["day", 86_400],
];

/** "5 мин назад" for the last week, a date after that. */
export function formatRelative(unixSeconds: number): string {
  const ago = Math.max(0, Date.now() / 1000 - unixSeconds);
  if (ago < 60) return i18n.t("time.justNow");
  if (ago > 7 * 86_400) return formatDateTime(unixSeconds);
  const [unit, size] = [...STEPS].reverse().find(([, seconds]) => ago >= seconds)!;
  return new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto", style: "short" }).format(-Math.floor(ago / size), unit);
}
