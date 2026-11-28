import i18n from "../i18n";
import type { AppErrorPayload } from "../api/types";

function isAppError(value: unknown): value is AppErrorPayload {
  return typeof value === "object" && value !== null && "code" in value && "message" in value;
}

export function errorText(error: unknown): string {
  if (!isAppError(error)) {
    return i18n.t("errors.unknown", { message: String(error) });
  }
  const key = `errors.${error.code}`;
  return i18n.exists(key) ? i18n.t(key, { message: error.message }) : i18n.t("errors.unknown", { message: error.message });
}

export function isSyncUnavailable(error: unknown): boolean {
  return isAppError(error) && error.code === "sync_unavailable";
}

export function isCancelled(error: unknown): boolean {
  return isAppError(error) && error.code === "cancelled";
}
