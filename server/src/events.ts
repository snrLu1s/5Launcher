import type { Lock } from "./lock";

export const EVENTS_KEPT = 500;
/** Long diffs are cut in the feed; the full build is always in the revision itself. */
const DIFF_ITEMS = 50;

export type EventKind = "created" | "joined" | "left" | "removed" | "role" | "published" | "proposed" | "resolved";

/**
 * The insert plus a trim, as statements to run in the same batch as the change they describe,
 * so the feed never shows something that did not happen.
 */
export function logEvent(db: D1Database, groupId: string, actorId: string, kind: EventKind, data: object, at: number) {
  return [
    db
      .prepare("INSERT INTO events (group_id, actor_id, kind, data_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(groupId, actorId, kind, JSON.stringify(data), at),
    db
      .prepare(
        `DELETE FROM events WHERE group_id = ?1
         AND id <= (SELECT id FROM events WHERE group_id = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)`,
      )
      .bind(groupId, EVENTS_KEPT),
  ];
}

interface ModRef {
  id: string;
  version: string;
}

export interface BuildDiff {
  added: ModRef[];
  removed: ModRef[];
  updated: { id: string; from: string; to: string }[];
  toggled: { id: string; enabled: boolean }[];
  configs: string[];
  /** Totals before the lists were cut to fit the feed. */
  counts: { added: number; removed: number; updated: number; toggled: number; configs: number };
}

/** What a new revision changes compared to the previous one (`before` is null for the first build). */
export function diffBuilds(
  before: Lock | null,
  after: Lock,
  beforeConfigs: Map<string, string>,
  afterConfigs: Map<string, string>,
): BuildDiff {
  const old = new Map((before?.mods ?? []).map((mod) => [mod.id.toLowerCase(), mod]));
  const now = new Map(after.mods.map((mod) => [mod.id.toLowerCase(), mod]));
  const added: ModRef[] = [];
  const updated: BuildDiff["updated"] = [];
  const toggled: BuildDiff["toggled"] = [];
  for (const [key, mod] of now) {
    const previous = old.get(key);
    if (!previous) added.push({ id: mod.id, version: mod.version });
    else if (previous.version !== mod.version) updated.push({ id: mod.id, from: previous.version, to: mod.version });
    else if (previous.enabled !== mod.enabled) toggled.push({ id: mod.id, enabled: mod.enabled });
  }
  const removed = [...old].filter(([key]) => !now.has(key)).map(([, mod]) => ({ id: mod.id, version: mod.version }));
  const paths = new Set([...beforeConfigs.keys(), ...afterConfigs.keys()]);
  const configs = [...paths].filter((path) => beforeConfigs.get(path) !== afterConfigs.get(path)).sort();

  const cut = <T>(items: T[]) => items.slice(0, DIFF_ITEMS);
  return {
    added: cut(added),
    removed: cut(removed),
    updated: cut(updated),
    toggled: cut(toggled),
    configs: cut(configs),
    counts: { added: added.length, removed: removed.length, updated: updated.length, toggled: toggled.length, configs: configs.length },
  };
}
