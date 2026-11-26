import { ApiError, badRequest } from "./http";

export const MAX_CONFIG_BYTES = 256 * 1024;
export const MAX_CONFIG_SET_BYTES = 2 * 1024 * 1024;
export const MAX_CONFIG_FILES = 300;

/** Paths are relative to `BepInEx/config`, forward slashes, `.cfg` only. */
export function validateConfigPath(path: string): string {
  const parts = path.split("/");
  const valid =
    path.length <= 200 &&
    path.toLowerCase().endsWith(".cfg") &&
    parts.every((part) => part.length > 0 && part !== "." && part !== ".." && !/[\:\u0000-\u001f]/.test(part));
  if (!valid) throw badRequest(`Invalid config path: ${path}`);
  return path;
}

export function validateConfigSet(input: unknown): Map<string, string> {
  if (input === undefined || input === null) return new Map();
  if (typeof input !== "object" || Array.isArray(input)) throw badRequest("configs must be an object of path → text.");
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_CONFIG_FILES) throw badRequest(`At most ${MAX_CONFIG_FILES} config files.`);

  const configs = new Map<string, string>();
  let total = 0;
  for (const [path, body] of entries) {
    if (typeof body !== "string") throw badRequest(`Config ${path} must be text.`);
    const size = new TextEncoder().encode(body).length;
    if (size > MAX_CONFIG_BYTES) throw new ApiError(413, "too_large", `${path} is larger than 256 KB.`);
    total += size;
    configs.set(validateConfigPath(path), body);
  }
  if (total > MAX_CONFIG_SET_BYTES) throw new ApiError(413, "too_large", "Configs are larger than 2 MB in total.");
  return configs;
}
