import { badRequest } from "./http";
import { sha256 } from "./crypto";

export interface LockedMod {
  id: string;
  version: string;
  sha256: string;
  enabled: boolean;
}

export interface Lock {
  schema: number;
  community: string;
  mods: LockedMod[];
  hash: string;
}

const MAX_MODS = 1000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}-[A-Za-z0-9_]{1,128}$/;
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;
const SHA = /^[0-9a-f]{64}$/;

/** Must match `hash_mods` in the desktop app: sorted, lowercase id, `id@version:enabled` lines. */
export async function hashMods(mods: LockedMod[]): Promise<string> {
  const lines = [...mods]
    .sort((a, b) => (a.id.toLowerCase() < b.id.toLowerCase() ? -1 : a.id.toLowerCase() > b.id.toLowerCase() ? 1 : 0))
    .map((mod) => `${mod.id.toLowerCase()}@${mod.version}:${mod.enabled ? 1 : 0}\n`)
    .join("");
  return sha256(lines);
}

/** The server never trusts the client's hash; it is recomputed so every member compares the same value. */
export async function validateLock(input: unknown): Promise<Lock> {
  const lock = input as Partial<Lock> | null;
  if (!lock || typeof lock !== "object" || !Array.isArray(lock.mods)) throw badRequest("lock.mods is required.");
  if (lock.community !== "lethal-company") throw badRequest("Only lethal-company builds are supported.");
  if (lock.mods.length > MAX_MODS) throw badRequest(`A build can have at most ${MAX_MODS} mods.`);

  const seen = new Set<string>();
  const mods: LockedMod[] = lock.mods.map((raw) => {
    const mod = raw as Partial<LockedMod>;
    if (typeof mod.id !== "string" || !ID.test(mod.id)) throw badRequest(`Invalid mod id: ${String(mod.id)}`);
    if (typeof mod.version !== "string" || !VERSION.test(mod.version)) throw badRequest(`Invalid version for ${mod.id}`);
    if (typeof mod.sha256 !== "string" || !SHA.test(mod.sha256)) throw badRequest(`Invalid archive hash for ${mod.id}`);
    if (typeof mod.enabled !== "boolean") throw badRequest(`Invalid enabled flag for ${mod.id}`);
    if (seen.has(mod.id.toLowerCase())) throw badRequest(`${mod.id} is listed twice.`);
    seen.add(mod.id.toLowerCase());
    return { id: mod.id, version: mod.version, sha256: mod.sha256, enabled: mod.enabled };
  });
  mods.sort((a, b) => (a.id.toLowerCase() < b.id.toLowerCase() ? -1 : 1));
  return { schema: 1, community: "lethal-company", mods, hash: await hashMods(mods) };
}
