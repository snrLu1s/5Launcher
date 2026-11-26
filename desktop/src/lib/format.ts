import i18n from "../i18n";

const UNITS = ["B", "KB", "MB", "GB"];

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
