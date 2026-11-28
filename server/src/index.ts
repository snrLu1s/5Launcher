import { validateConfigSet } from "./configs";
import { inviteCode, newId, randomToken, sha256 } from "./crypto";
import { ApiError, badRequest, errorResponse, forbidden, json, notFound, now, readJson, text } from "./http";
import { diffBuilds, logEvent } from "./events";
import { validateLock, type Lock } from "./lock";
import { identify, LOGIN_SECONDS, provider, providers, resultPage, startLogin, type OAuthEnv } from "./oauth";

export interface Env extends OAuthEnv {
  DB: D1Database;
  /** Accounts made from just a nickname; off in production, where sign-in goes through Telegram or Discord. */
  ALLOW_NICKNAME_SIGNUP?: string;
}

type Role = "owner" | "admin" | "member";

interface Caller {
  userId: string;
  deviceId: string;
}

interface Context {
  request: Request;
  env: Env;
  params: Record<string, string>;
  url: URL;
}

type Handler = (context: Context) => Promise<Response>;

/**
 * Presence is the busiest thing the server does, so it is kept cheap: the launcher reports every
 * couple of minutes (more often while playing), the row is only rewritten when something changed or
 * it is about to go stale, and the answer carries the group's presence so nobody has to ask again.
 */
const ONLINE_SECONDS = 400;
const PRESENCE_REFRESH_SECONDS = 300;
const LINK_CODE_SECONDS = 10 * 60;
const HISTORY_LIMIT = 20;
const FEED_PAGE = 30;
const UNREAD_CAP = 99;

async function nicknameOf(env: Env, userId: string) {
  const row = await env.DB.prepare("SELECT nickname FROM users WHERE id = ?1").bind(userId).first<{ nickname: string }>();
  return row?.nickname ?? "";
}

/** Fixed one-minute window per key, stored in D1 so it holds across isolates. */
async function rateLimit(env: Env, key: string, limit: number, windowSeconds = 60) {
  const windowStart = now() - (now() % windowSeconds);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`,
  )
    .bind(key, windowStart)
    .first<{ count: number }>();
  if ((row?.count ?? 0) > limit) throw new ApiError(429, "rate_limited", "Too many requests, try again in a minute.");
}

async function authenticate({ request, env }: Context, limited = true): Promise<Caller> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new ApiError(401, "unauthorized", "Sign-in required.");
  const device = await env.DB.prepare("SELECT id, user_id FROM devices WHERE token_hash = ?1")
    .bind(await sha256(token))
    .first<{ id: string; user_id: string }>();
  if (!device) throw new ApiError(401, "unauthorized", "This device is not registered.");
  if (limited && request.method !== "GET") await rateLimit(env, `device:${device.id}`, 60);
  return { userId: device.user_id, deviceId: device.id };
}

async function membership(env: Env, groupId: string, userId: string): Promise<Role> {
  const row = await env.DB.prepare("SELECT role FROM members WHERE group_id = ?1 AND user_id = ?2")
    .bind(groupId, userId)
    .first<{ role: Role }>();
  if (!row) throw notFound("Group not found.");
  return row.role;
}

const canEditBuild = (role: Role) => role === "owner" || role === "admin";

function clientIp(request: Request) {
  return request.headers.get("cf-connecting-ip") ?? "local";
}

async function issueDevice(env: Env, userId: string) {
  const token = randomToken();
  const deviceId = newId();
  await env.DB.prepare("INSERT INTO devices (id, user_id, token_hash, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?4)")
    .bind(deviceId, userId, await sha256(token), now())
    .run();
  return { deviceId, token };
}

const register: Handler = async ({ request, env }) => {
  if (env.ALLOW_NICKNAME_SIGNUP !== "1") {
    throw new ApiError(410, "gone", "Sign in with Telegram or Discord: update 5Launcher to the latest version.");
  }
  await rateLimit(env, `register:${clientIp(request)}`, 10, 3600);
  const body = await readJson<{ nickname?: unknown }>(request);
  const nickname = text(body.nickname, "nickname", { max: 32 });
  const userId = newId();
  await env.DB.prepare("INSERT INTO users (id, nickname, created_at) VALUES (?1, ?2, ?3)").bind(userId, nickname, now()).run();
  const device = await issueDevice(env, userId);
  return json({ userId, nickname, ...device }, 201);
};

async function profileOf(env: Env, userId: string) {
  const user = await env.DB.prepare("SELECT id, nickname, avatar FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ id: string; nickname: string; avatar: string | null }>();
  if (!user) throw notFound();
  const linked = await env.DB.prepare("SELECT provider, name, avatar FROM identities WHERE user_id = ?1 ORDER BY provider")
    .bind(userId)
    .all<{ provider: string; name: string; avatar: string | null }>();
  const groups = await env.DB.prepare(
    `SELECT g.id, g.name, m.role, g.current_rev AS rev FROM members m JOIN groups g ON g.id = m.group_id
     WHERE m.user_id = ?1 ORDER BY g.name`,
  )
    .bind(userId)
    .all();
  return { userId: user.id, nickname: user.nickname, avatar: user.avatar, identities: linked.results, groups: groups.results };
}

const me: Handler = async (context) => {
  const caller = await authenticate(context);
  await context.env.DB.prepare("UPDATE devices SET last_seen = ?1 WHERE id = ?2").bind(now(), caller.deviceId).run();
  return json(await profileOf(context.env, caller.userId));
};

/** Small pictures only: the launcher sends a 128 px square, so anything near this size is not one. */
const MAX_AVATAR_CHARS = 96 * 1024;

/**
 * The avatar is a picture the user chose (a data URL), the one from a linked Telegram or Discord
 * account, or none.
 */
async function avatarOf(env: Env, userId: string, value: unknown): Promise<string | null> {
  if (value === null || value === "none") return null;
  if (value === "telegram" || value === "discord") {
    const row = await env.DB.prepare("SELECT avatar FROM identities WHERE user_id = ?1 AND provider = ?2").bind(userId, value).first<{ avatar: string | null }>();
    if (!row) throw badRequest(`No ${value} account is linked.`);
    return row.avatar;
  }
  if (typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= MAX_AVATAR_CHARS) return value;
  throw badRequest("avatar must be a small PNG, JPEG or WebP picture, a linked provider, or none.");
}

const renameMe: Handler = async (context) => {
  const caller = await authenticate(context);
  const body = await readJson<{ nickname?: unknown; avatar?: unknown }>(context.request);
  if (body.nickname === undefined && body.avatar === undefined) throw badRequest("Nothing to change.");
  if (body.nickname !== undefined) {
    await context.env.DB.prepare("UPDATE users SET nickname = ?1 WHERE id = ?2").bind(text(body.nickname, "nickname", { max: 32 }), caller.userId).run();
  }
  if (body.avatar !== undefined) {
    const avatar = await avatarOf(context.env, caller.userId, body.avatar);
    await context.env.DB.prepare("UPDATE users SET avatar = ?1 WHERE id = ?2").bind(avatar, caller.userId).run();
  }
  return json(await profileOf(context.env, caller.userId));
};

const createLinkCode: Handler = async (context) => {
  const caller = await authenticate(context);
  const code = inviteCode(10);
  const expiresAt = now() + LINK_CODE_SECONDS;
  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM link_codes WHERE user_id = ?1 OR expires_at < ?2").bind(caller.userId, now()),
    context.env.DB.prepare("INSERT INTO link_codes (code, user_id, expires_at) VALUES (?1, ?2, ?3)").bind(code, caller.userId, expiresAt),
  ]);
  return json({ code, expiresAt });
};

const claimLinkCode: Handler = async ({ request, env }) => {
  await rateLimit(env, `link:${clientIp(request)}`, 10);
  const body = await readJson<{ code?: unknown }>(request);
  const code = text(body.code, "code", { max: 16 }).toUpperCase();
  const row = await env.DB.prepare("DELETE FROM link_codes WHERE code = ?1 AND expires_at >= ?2 RETURNING user_id")
    .bind(code, now())
    .first<{ user_id: string }>();
  if (!row) throw notFound("This code is wrong or has expired.");
  const device = await issueDevice(env, row.user_id);
  return json({ ...(await profileOf(env, row.user_id)), ...device }, 201);
};

async function groupView(env: Env, groupId: string, role: Role) {
  const group = await env.DB.prepare("SELECT id, name, invite_code, current_rev, owner_id FROM groups WHERE id = ?1")
    .bind(groupId)
    .first<{ id: string; name: string; invite_code: string; current_rev: number; owner_id: string }>();
  if (!group) throw notFound("Group not found.");
  const members = await env.DB.prepare(
    `SELECT u.id AS userId, u.nickname, u.avatar, m.role, m.joined_at AS joinedAt FROM members m JOIN users u ON u.id = m.user_id
     WHERE m.group_id = ?1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.nickname`,
  )
    .bind(groupId)
    .all();
  return {
    id: group.id,
    name: group.name,
    rev: group.current_rev,
    role,
    inviteCode: canEditBuild(role) ? group.invite_code : null,
    members: members.results,
  };
}

const createGroup: Handler = async (context) => {
  const caller = await authenticate(context);
  const body = await readJson<{ name?: unknown }>(context.request);
  const name = text(body.name, "name", { max: 48 });
  const groupId = newId();
  await context.env.DB.batch([
    context.env.DB.prepare("INSERT INTO groups (id, name, owner_id, invite_code, created_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(
      groupId,
      name,
      caller.userId,
      inviteCode(),
      now(),
    ),
    context.env.DB.prepare("INSERT INTO members (group_id, user_id, role, joined_at) VALUES (?1, ?2, 'owner', ?3)").bind(
      groupId,
      caller.userId,
      now(),
    ),
    ...logEvent(context.env.DB, groupId, caller.userId, "created", { name }, now()),
  ]);
  return json(await groupView(context.env, groupId, "owner"), 201);
};

const joinGroup: Handler = async (context) => {
  const caller = await authenticate(context);
  const body = await readJson<{ code?: unknown }>(context.request);
  const code = text(body.code, "code", { max: 16 }).toUpperCase();
  const group = await context.env.DB.prepare("SELECT id FROM groups WHERE invite_code = ?1").bind(code).first<{ id: string }>();
  if (!group) throw notFound("No group with this invite code.");
  const inserted = await context.env.DB.prepare(
    "INSERT OR IGNORE INTO members (group_id, user_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)",
  )
    .bind(group.id, caller.userId, now())
    .run();
  if (inserted.meta.changes > 0) await context.env.DB.batch(logEvent(context.env.DB, group.id, caller.userId, "joined", {}, now()));
  return json(await groupView(context.env, group.id, await membership(context.env, group.id, caller.userId)));
};

const getGroup: Handler = async (context) => {
  const caller = await authenticate(context);
  const role = await membership(context.env, context.params.group, caller.userId);
  return json(await groupView(context.env, context.params.group, role));
};

const rotateInvite: Handler = async (context) => {
  const caller = await authenticate(context);
  const role = await membership(context.env, context.params.group, caller.userId);
  if (!canEditBuild(role)) throw forbidden();
  await context.env.DB.prepare("UPDATE groups SET invite_code = ?1 WHERE id = ?2").bind(inviteCode(), context.params.group).run();
  return json(await groupView(context.env, context.params.group, role));
};

const setRole: Handler = async (context) => {
  const caller = await authenticate(context);
  const { group, user } = context.params;
  if ((await membership(context.env, group, caller.userId)) !== "owner") throw forbidden("Only the owner can change roles.");
  const body = await readJson<{ role?: unknown }>(context.request);
  if (body.role !== "admin" && body.role !== "member") throw badRequest("role must be admin or member.");
  if (user === caller.userId) throw badRequest("The owner cannot change their own role.");
  await membership(context.env, group, user);
  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE members SET role = ?1 WHERE group_id = ?2 AND user_id = ?3").bind(body.role, group, user),
    ...logEvent(context.env.DB, group, caller.userId, "role", { targetId: user, targetName: await nicknameOf(context.env, user), role: body.role }, now()),
  ]);
  return json(await groupView(context.env, group, "owner"));
};

/** Leaving is always allowed; kicking needs a higher role than the target. The owner cannot leave. */
const removeMember: Handler = async (context) => {
  const caller = await authenticate(context);
  const { group, user } = context.params;
  const callerRole = await membership(context.env, group, caller.userId);
  const targetRole = await membership(context.env, group, user);
  const rank: Record<Role, number> = { owner: 2, admin: 1, member: 0 };
  if (targetRole === "owner") throw badRequest("The owner cannot leave the group.");
  if (user !== caller.userId && rank[callerRole] <= rank[targetRole]) throw forbidden();
  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM members WHERE group_id = ?1 AND user_id = ?2").bind(group, user),
    context.env.DB.prepare("DELETE FROM presence WHERE group_id = ?1 AND user_id = ?2").bind(group, user),
    ...(user === caller.userId
      ? logEvent(context.env.DB, group, caller.userId, "left", {}, now())
      : logEvent(context.env.DB, group, caller.userId, "removed", { targetId: user, targetName: await nicknameOf(context.env, user) }, now())),
  ]);
  return new Response(null, { status: 204 });
};

async function revisionView(env: Env, groupId: string, rev: number) {
  const row = await env.DB.prepare(
    `SELECT r.rev, r.lock_json, r.lock_hash, r.message, r.created_at, u.nickname AS author
     FROM revisions r JOIN users u ON u.id = r.author_id WHERE r.group_id = ?1 AND r.rev = ?2`,
  )
    .bind(groupId, rev)
    .first<{ rev: number; lock_json: string; lock_hash: string; message: string; created_at: number; author: string }>();
  if (!row) return null;
  const configs = await env.DB.prepare("SELECT path, hash FROM revision_configs WHERE group_id = ?1 AND rev = ?2 ORDER BY path")
    .bind(groupId, rev)
    .all<{ path: string; hash: string }>();
  return {
    rev: row.rev,
    lock: JSON.parse(row.lock_json) as Lock,
    lockHash: row.lock_hash,
    message: row.message,
    author: row.author,
    createdAt: row.created_at,
    configs: configs.results,
  };
}

/** Cheap to poll: answers 204 when the caller already has the latest revision. */
const latestRevision: Handler = async (context) => {
  const caller = await authenticate(context);
  const groupId = context.params.group;
  await membership(context.env, groupId, caller.userId);
  const group = await context.env.DB.prepare("SELECT current_rev FROM groups WHERE id = ?1").bind(groupId).first<{ current_rev: number }>();
  const since = Number(context.url.searchParams.get("since") ?? -1);
  if (!group || group.current_rev === 0 || group.current_rev === since) return new Response(null, { status: 204 });
  return json(await revisionView(context.env, groupId, group.current_rev));
};

const revisionHistory: Handler = async (context) => {
  const caller = await authenticate(context);
  await membership(context.env, context.params.group, caller.userId);
  const rows = await context.env.DB.prepare(
    `SELECT r.rev, r.lock_hash AS lockHash, r.message, r.created_at AS createdAt, u.nickname AS author
     FROM revisions r JOIN users u ON u.id = r.author_id WHERE r.group_id = ?1 ORDER BY r.rev DESC LIMIT ?2`,
  )
    .bind(context.params.group, HISTORY_LIMIT)
    .all();
  return json(rows.results);
};

const revisionConfigs: Handler = async (context) => {
  const caller = await authenticate(context);
  const { group, rev } = context.params;
  await membership(context.env, group, caller.userId);
  const rows = await context.env.DB.prepare(
    `SELECT rc.path, b.body FROM revision_configs rc JOIN config_blobs b ON b.group_id = rc.group_id AND b.hash = rc.hash
     WHERE rc.group_id = ?1 AND rc.rev = ?2`,
  )
    .bind(group, Number(rev))
    .all<{ path: string; body: string }>();
  return json(Object.fromEntries(rows.results.map((row) => [row.path, row.body])));
};

/**
 * Optimistic concurrency: `baseRev` must be the current revision, so two admins editing at once
 * cannot silently overwrite each other; the loser gets 409 and re-applies on top of the new build.
 */
const publishRevision: Handler = async (context) => {
  const caller = await authenticate(context);
  const groupId = context.params.group;
  if (!canEditBuild(await membership(context.env, groupId, caller.userId))) {
    throw forbidden("Only the owner and admins can change the group build.");
  }
  const body = await readJson<{ baseRev?: unknown; lock?: unknown; configs?: unknown; message?: unknown }>(context.request);
  const lock = await validateLock(body.lock);
  const configs = validateConfigSet(body.configs);
  const message = typeof body.message === "string" ? body.message.trim().slice(0, 200) : "";
  if (typeof body.baseRev !== "number") throw badRequest("baseRev is required.");

  const rev = body.baseRev + 1;
  const claimed = await context.env.DB.prepare("UPDATE groups SET current_rev = ?1 WHERE id = ?2 AND current_rev = ?3 RETURNING current_rev")
    .bind(rev, groupId, body.baseRev)
    .first();
  if (!claimed) throw new ApiError(409, "conflict", "The group build changed in the meantime. Sync and try again.");

  const previous = body.baseRev > 0 ? await revisionView(context.env, groupId, body.baseRev) : null;
  const hashes = new Map<string, string>();
  for (const [path, text] of configs) hashes.set(path, await sha256(text));
  const diff = diffBuilds(previous?.lock ?? null, lock, new Map((previous?.configs ?? []).map((c) => [c.path, c.hash])), hashes);

  const statements = [
    context.env.DB.prepare(
      "INSERT INTO revisions (group_id, rev, lock_json, lock_hash, author_id, message, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    ).bind(groupId, rev, JSON.stringify(lock), lock.hash, caller.userId, message, now()),
    ...logEvent(context.env.DB, groupId, caller.userId, "published", { rev, message, ...diff }, now()),
  ];
  for (const [path, text] of configs) {
    const hash = hashes.get(path)!;
    statements.push(
      context.env.DB.prepare("INSERT OR IGNORE INTO config_blobs (group_id, hash, body) VALUES (?1, ?2, ?3)").bind(groupId, hash, text),
      context.env.DB.prepare("INSERT INTO revision_configs (group_id, rev, path, hash) VALUES (?1, ?2, ?3, ?4)").bind(groupId, rev, path, hash),
    );
  }
  try {
    await context.env.DB.batch(statements);
  } catch (error) {
    await context.env.DB.prepare("UPDATE groups SET current_rev = ?1 WHERE id = ?2 AND current_rev = ?3").bind(body.baseRev, groupId, rev).run();
    throw error;
  }
  return json(await revisionView(context.env, groupId, rev), 201);
};

const putPresence: Handler = async (context) => {
  // No rate-limit row here: a heartbeat that changes nothing must not cost a write either.
  const caller = await authenticate(context, false);
  const groupId = context.params.group;
  await membership(context.env, groupId, caller.userId);
  const body = await readJson<{ status?: unknown; lock?: unknown; seenEvent?: unknown; lobby?: unknown }>(context.request);
  const lobby = lobbyOf(body.lobby);
  const status = body.status === "playing" ? "playing" : "online";
  const lock = await validateLock(body.lock);
  const mods = lock.mods.map(({ id, version, enabled }) => ({ id, version, enabled }));
  await context.env.DB.prepare(
    `INSERT INTO presence (group_id, user_id, status, lock_hash, mods_json, updated_at, lobby_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(group_id, user_id) DO UPDATE SET status = excluded.status, lock_hash = excluded.lock_hash,
       mods_json = excluded.mods_json, updated_at = excluded.updated_at, lobby_json = excluded.lobby_json
     WHERE presence.status != excluded.status OR presence.lock_hash != excluded.lock_hash
       OR presence.lobby_json IS NOT excluded.lobby_json OR presence.updated_at < excluded.updated_at - ?8`,
  )
    .bind(groupId, caller.userId, status, lock.hash, JSON.stringify(mods), now(), lobby ? JSON.stringify(lobby) : null, PRESENCE_REFRESH_SECONDS)
    .run();
  const [feed, presence, group] = await Promise.all([
    feedState(context.env, groupId, caller.userId, body.seenEvent),
    presenceOf(context.env, groupId),
    context.env.DB.prepare("SELECT current_rev AS rev FROM groups WHERE id = ?1").bind(groupId).first<{ rev: number }>(),
  ]);
  return json({ ...feed, rev: group?.rev ?? 0, presence });
};

/** Unread = events by others after the last one this device has shown. Older clients send nothing. */
async function feedState(env: Env, groupId: string, userId: string, seen: unknown) {
  const latest = await env.DB.prepare("SELECT MAX(id) AS id FROM events WHERE group_id = ?1").bind(groupId).first<{ id: number | null }>();
  if (typeof seen !== "number") return { latestEvent: latest?.id ?? 0, unread: 0 };
  const unread = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM (SELECT 1 FROM events WHERE group_id = ?1 AND id > ?2 AND actor_id != ?3 LIMIT ?4)",
  )
    .bind(groupId, seen, userId, UNREAD_CAP)
    .first<{ n: number }>();
  return { latestEvent: latest?.id ?? 0, unread: unread?.n ?? 0 };
}

/** Newest first, paged by id: `before` is the smallest id the client already has. */
const groupEvents: Handler = async (context) => {
  const caller = await authenticate(context);
  const groupId = context.params.group;
  await membership(context.env, groupId, caller.userId);
  const before = Number(context.url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
  const rows = await context.env.DB.prepare(
    `SELECT e.id, e.kind, e.actor_id AS actorId, COALESCE(u.nickname, '') AS actor, e.data_json, e.created_at AS createdAt
     FROM events e LEFT JOIN users u ON u.id = e.actor_id
     WHERE e.group_id = ?1 AND e.id < ?2 ORDER BY e.id DESC LIMIT ?3`,
  )
    .bind(groupId, before, FEED_PAGE)
    .all<{ id: number; kind: string; actorId: string; actor: string; data_json: string; createdAt: number }>();
  return json(rows.results.map(({ data_json, ...event }) => ({ ...event, data: JSON.parse(data_json) })));
};

/** Only what the join button needs; anything malformed is treated as "not in a lobby". */
function lobbyOf(input: unknown) {
  const lobby = input as Record<string, unknown> | null;
  if (!lobby || typeof lobby !== "object" || typeof lobby.id !== "string" || !/^\d{1,20}$/.test(lobby.id)) return null;
  const count = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255 ? value : 0);
  return {
    id: lobby.id,
    host: lobby.host === true,
    joinable: lobby.joinable === true,
    inRound: lobby.inRound === true,
    members: count(lobby.members),
    max: count(lobby.max),
  };
}

async function presenceOf(env: Env, groupId: string) {
  const rows = await env.DB.prepare(
    `SELECT p.user_id AS userId, u.nickname, p.status, p.lock_hash AS lockHash, p.mods_json, p.lobby_json, p.updated_at AS updatedAt
     FROM presence p JOIN users u ON u.id = p.user_id WHERE p.group_id = ?1`,
  )
    .bind(groupId)
    .all<{ userId: string; nickname: string; status: string; lockHash: string; mods_json: string; lobby_json: string | null; updatedAt: number }>();
  return rows.results.map(({ mods_json, lobby_json, ...row }) => {
    const online = now() - row.updatedAt <= ONLINE_SECONDS;
    return { ...row, online, mods: JSON.parse(mods_json), lobby: online && lobby_json ? JSON.parse(lobby_json) : null };
  });
}

const getPresence: Handler = async (context) => {
  const caller = await authenticate(context);
  await membership(context.env, context.params.group, caller.userId);
  return json(await presenceOf(context.env, context.params.group));
};

/**
 * Deletes the caller and everything that is theirs. A group they own passes to the longest-standing
 * admin, or member, or goes away with them when they were alone in it. History rows other people
 * still need (a published build, a proposal) keep pointing at an anonymous "deleted" user.
 */
const deleteMe: Handler = async (context) => {
  const caller = await authenticate(context);
  const { DB } = context.env;
  const userId = caller.userId;
  const owned = await DB.prepare("SELECT id FROM groups WHERE owner_id = ?1").bind(userId).all<{ id: string }>();
  for (const { id } of owned.results) {
    const heir = await DB.prepare(
      `SELECT user_id AS userId FROM members WHERE group_id = ?1 AND user_id != ?2
       ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at LIMIT 1`,
    )
      .bind(id, userId)
      .first<{ userId: string }>();
    if (heir) {
      await DB.batch([
        DB.prepare("UPDATE groups SET owner_id = ?1 WHERE id = ?2").bind(heir.userId, id),
        DB.prepare("UPDATE members SET role = 'owner' WHERE group_id = ?1 AND user_id = ?2").bind(id, heir.userId),
      ]);
    } else {
      await DB.batch(
        [
          "DELETE FROM votes WHERE proposal_id IN (SELECT id FROM proposals WHERE group_id = ?1)",
          "DELETE FROM proposals WHERE group_id = ?1",
          "DELETE FROM events WHERE group_id = ?1",
          "DELETE FROM revision_configs WHERE group_id = ?1",
          "DELETE FROM config_blobs WHERE group_id = ?1",
          "DELETE FROM revisions WHERE group_id = ?1",
          "DELETE FROM presence WHERE group_id = ?1",
          "DELETE FROM playtime WHERE group_id = ?1",
          "DELETE FROM members WHERE group_id = ?1",
          "DELETE FROM groups WHERE id = ?1",
        ].map((sql) => DB.prepare(sql).bind(id)),
      );
    }
  }
  await DB.batch(
    [
      "DELETE FROM votes WHERE user_id = ?1",
      "DELETE FROM events WHERE actor_id = ?1",
      "DELETE FROM presence WHERE user_id = ?1",
      "DELETE FROM playtime WHERE user_id = ?1",
      "DELETE FROM members WHERE user_id = ?1",
      "DELETE FROM link_codes WHERE user_id = ?1",
      "DELETE FROM identities WHERE user_id = ?1",
      "DELETE FROM logins WHERE link_user = ?1",
      "DELETE FROM devices WHERE user_id = ?1",
    ].map((sql) => DB.prepare(sql).bind(userId)),
  );
  const referenced = await DB.prepare(
    "SELECT EXISTS (SELECT 1 FROM revisions WHERE author_id = ?1) OR EXISTS (SELECT 1 FROM proposals WHERE author_id = ?1) AS still",
  )
    .bind(userId)
    .first<{ still: number }>();
  if (referenced?.still) {
    await DB.prepare("UPDATE users SET nickname = 'deleted', avatar = NULL WHERE id = ?1").bind(userId).run();
  } else {
    await DB.prepare("DELETE FROM users WHERE id = ?1").bind(userId).run();
  }
  return new Response(null, { status: 204 });
};

async function proposalView(env: Env, groupId: string) {
  const rows = await env.DB.prepare(
    `SELECT p.id, p.package_id AS packageId, p.version, p.note, p.status, p.created_at AS createdAt, u.nickname AS author,
       COALESCE(SUM(CASE WHEN v.value = 1 THEN 1 END), 0) AS up, COALESCE(SUM(CASE WHEN v.value = -1 THEN 1 END), 0) AS down
     FROM proposals p JOIN users u ON u.id = p.author_id LEFT JOIN votes v ON v.proposal_id = p.id
     WHERE p.group_id = ?1 GROUP BY p.id ORDER BY p.status = 'open' DESC, p.created_at DESC LIMIT 100`,
  )
    .bind(groupId)
    .all();
  return rows.results;
}

const listProposals: Handler = async (context) => {
  const caller = await authenticate(context);
  await membership(context.env, context.params.group, caller.userId);
  const mine = await context.env.DB.prepare(
    "SELECT v.proposal_id AS id, v.value FROM votes v JOIN proposals p ON p.id = v.proposal_id WHERE p.group_id = ?1 AND v.user_id = ?2",
  )
    .bind(context.params.group, caller.userId)
    .all<{ id: string; value: number }>();
  const myVotes = new Map(mine.results.map((vote) => [vote.id, vote.value]));
  const proposals = (await proposalView(context.env, context.params.group)) as { id: string }[];
  return json(proposals.map((proposal) => ({ ...proposal, myVote: myVotes.get(proposal.id) ?? 0 })));
};

const createProposal: Handler = async (context) => {
  const caller = await authenticate(context);
  const groupId = context.params.group;
  await membership(context.env, groupId, caller.userId);
  const body = await readJson<{ packageId?: unknown; version?: unknown; note?: unknown }>(context.request);
  const packageId = text(body.packageId, "packageId", { max: 200 });
  const version = text(body.version, "version", { max: 32 });
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 300) : "";
  const id = newId();
  await context.env.DB.batch([
    context.env.DB.prepare(
      "INSERT INTO proposals (id, group_id, author_id, package_id, version, note, status, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7)",
    ).bind(id, groupId, caller.userId, packageId, version, note, now()),
    context.env.DB.prepare("INSERT INTO votes (proposal_id, user_id, value) VALUES (?1, ?2, 1)").bind(id, caller.userId),
    ...logEvent(context.env.DB, groupId, caller.userId, "proposed", { proposalId: id, packageId, version, note }, now()),
  ]);
  return json({ id }, 201);
};

async function proposalGroup(env: Env, proposalId: string) {
  const row = await env.DB.prepare("SELECT group_id, status FROM proposals WHERE id = ?1")
    .bind(proposalId)
    .first<{ group_id: string; status: string }>();
  if (!row) throw notFound("Proposal not found.");
  return row;
}

const vote: Handler = async (context) => {
  const caller = await authenticate(context);
  const proposal = await proposalGroup(context.env, context.params.proposal);
  await membership(context.env, proposal.group_id, caller.userId);
  if (proposal.status !== "open") throw badRequest("Voting is closed.");
  const body = await readJson<{ value?: unknown }>(context.request);
  if (body.value === 0) {
    await context.env.DB.prepare("DELETE FROM votes WHERE proposal_id = ?1 AND user_id = ?2").bind(context.params.proposal, caller.userId).run();
  } else if (body.value === 1 || body.value === -1) {
    await context.env.DB.prepare(
      "INSERT INTO votes (proposal_id, user_id, value) VALUES (?1, ?2, ?3) ON CONFLICT(proposal_id, user_id) DO UPDATE SET value = excluded.value",
    )
      .bind(context.params.proposal, caller.userId, body.value)
      .run();
  } else {
    throw badRequest("value must be 1, -1 or 0.");
  }
  return new Response(null, { status: 204 });
};

const resolveProposal: Handler = async (context) => {
  const caller = await authenticate(context);
  const proposal = await proposalGroup(context.env, context.params.proposal);
  if (!canEditBuild(await membership(context.env, proposal.group_id, caller.userId))) throw forbidden();
  const body = await readJson<{ approve?: unknown }>(context.request);
  if (typeof body.approve !== "boolean") throw badRequest("approve must be true or false.");
  const details = await context.env.DB.prepare(
    `SELECT package_id AS packageId, version,
       (SELECT COUNT(*) FROM votes WHERE proposal_id = ?1 AND value = 1) AS up,
       (SELECT COUNT(*) FROM votes WHERE proposal_id = ?1 AND value = -1) AS down
     FROM proposals WHERE id = ?1`,
  )
    .bind(context.params.proposal)
    .first<{ packageId: string; version: string; up: number; down: number }>();
  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE proposals SET status = ?1, resolved_by = ?2 WHERE id = ?3").bind(
      body.approve ? "approved" : "rejected",
      caller.userId,
      context.params.proposal,
    ),
    ...logEvent(
      context.env.DB,
      proposal.group_id,
      caller.userId,
      "resolved",
      { proposalId: context.params.proposal, approved: body.approve, ...details },
      now(),
    ),
  ]);
  return new Response(null, { status: 204 });
};

/** One session can not honestly be longer than a day; anything bigger is a bug or abuse. */
const MAX_SESSION = 24 * 3600;

const addPlaytime: Handler = async (context) => {
  const caller = await authenticate(context);
  const groupId = context.params.group;
  await membership(context.env, groupId, caller.userId);
  const body = await readJson<{ seconds?: unknown; together?: unknown }>(context.request);
  const clamp = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.min(MAX_SESSION, Math.max(0, Math.floor(value))) : 0);
  const seconds = clamp(body.seconds);
  const together = Math.min(seconds, clamp(body.together));
  await context.env.DB.prepare(
    `INSERT INTO playtime (group_id, user_id, seconds, together) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(group_id, user_id) DO UPDATE SET seconds = seconds + excluded.seconds, together = together + excluded.together`,
  )
    .bind(groupId, caller.userId, seconds, together)
    .run();
  return new Response(null, { status: 204 });
};

const getPlaytime: Handler = async (context) => {
  const caller = await authenticate(context);
  await membership(context.env, context.params.group, caller.userId);
  const rows = await context.env.DB.prepare(
    `SELECT p.user_id AS userId, u.nickname, p.seconds, p.together
     FROM playtime p JOIN users u ON u.id = p.user_id WHERE p.group_id = ?1 ORDER BY p.seconds DESC`,
  )
    .bind(context.params.group)
    .all<{ userId: string; nickname: string; seconds: number; together: number }>();
  return json(rows.results);
};

const authProviders: Handler = async ({ env }) => json({ providers: providers(env) });

/** Optional sign-in: with a device token the new identity is linked to that account instead. */
async function optionalCaller(context: Context): Promise<Caller | null> {
  return context.request.headers.get("authorization") ? authenticate(context) : null;
}

const startAuth: Handler = async (context) => {
  const { request, env, url } = context;
  await rateLimit(env, `auth:${clientIp(request)}`, 30, 3600);
  const body = await readJson<{ provider?: unknown }>(request);
  const which = provider(body.provider, env);
  const caller = await optionalCaller(context);
  const login = await startLogin(env, which, url.origin);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM logins WHERE created_at < ?1").bind(now() - LOGIN_SECONDS),
    env.DB.prepare("INSERT INTO logins (id, state, provider, verifier, link_user, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(
      login.id,
      login.state,
      which,
      login.verifier,
      caller?.userId ?? null,
      now(),
    ),
  ]);
  return json({ loginId: login.id, url: login.url, expiresAt: now() + LOGIN_SECONDS });
};

const ALREADY_LINKED = "Этот аккаунт уже привязан к другому профилю 5Launcher.";

const authCallback: Handler = async ({ env, url, params }) => {
  const which = params.provider === "telegram" || params.provider === "discord" ? params.provider : null;
  const state = url.searchParams.get("state") ?? "";
  const login = which
    ? await env.DB.prepare("SELECT id, verifier, link_user AS linkUser, created_at AS createdAt, status FROM logins WHERE state = ?1 AND provider = ?2")
        .bind(state, which)
        .first<{ id: string; verifier: string; linkUser: string | null; createdAt: number; status: string }>()
    : null;
  if (!which || !login || login.status !== "pending" || login.createdAt < now() - LOGIN_SECONDS) {
    return resultPage(false, "Ссылка для входа устарела. Начните вход в 5Launcher заново.");
  }
  const fail = async (message: string) => {
    await env.DB.prepare("UPDATE logins SET status = 'failed', message = ?1 WHERE id = ?2").bind(message, login.id).run();
    return resultPage(false, message);
  };
  const code = url.searchParams.get("code");
  if (!code) return fail("Вход отменён.");

  let identity;
  try {
    identity = await identify(env, which, code, login.verifier, url.origin);
  } catch (error) {
    return fail(error instanceof ApiError ? error.message : "Провайдер не ответил. Попробуйте ещё раз.");
  }
  const owner = await env.DB.prepare("SELECT user_id AS userId FROM identities WHERE provider = ?1 AND subject = ?2")
    .bind(which, identity.subject)
    .first<{ userId: string }>();

  let userId: string;
  let token: string | null = null;
  if (login.linkUser) {
    if (owner && owner.userId !== login.linkUser) return fail(ALREADY_LINKED);
    userId = login.linkUser;
  } else if (owner) {
    userId = owner.userId;
  } else {
    userId = newId();
    await env.DB.prepare("INSERT INTO users (id, nickname, created_at, avatar) VALUES (?1, ?2, ?3, ?4)")
      .bind(userId, identity.name.slice(0, 32), now(), identity.avatar)
      .run();
  }
  if (!login.linkUser) token = (await issueDevice(env, userId)).token;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO identities (provider, subject, user_id, name, avatar, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(provider, subject) DO UPDATE SET name = excluded.name, avatar = excluded.avatar`,
    ).bind(which, identity.subject, userId, identity.name, identity.avatar, now()),
    env.DB.prepare("UPDATE users SET avatar = COALESCE(?1, avatar) WHERE id = ?2").bind(identity.avatar, userId),
    env.DB.prepare("UPDATE logins SET status = 'done', token = ?1 WHERE id = ?2").bind(token, login.id),
  ]);
  return resultPage(true, "Можно вернуться в 5Launcher — вход уже выполнен.");
};

/** The launcher asks until the browser half is done; a finished login hands its token over once. */
const pollAuth: Handler = async ({ request, env }) => {
  await rateLimit(env, `poll:${clientIp(request)}`, 120);
  const body = await readJson<{ loginId?: unknown }>(request);
  const loginId = text(body.loginId, "loginId", { max: 64 });
  const login = await env.DB.prepare("SELECT status, token, message, link_user AS linkUser, created_at AS createdAt FROM logins WHERE id = ?1")
    .bind(loginId)
    .first<{ status: string; token: string | null; message: string | null; linkUser: string | null; createdAt: number }>();
  if (!login || login.createdAt < now() - LOGIN_SECONDS) return json({ status: "failed", message: "Время на вход вышло. Попробуйте ещё раз." });
  if (login.status === "pending") return json({ status: "pending" });
  await env.DB.prepare("DELETE FROM logins WHERE id = ?1").bind(loginId).run();
  if (login.status === "failed") return json({ status: "failed", message: login.message ?? "Вход не удался." });
  return json({ status: "done", token: login.token, linked: !!login.linkUser });
};

const routes: [string, string, Handler][] = [
  ["POST", "/v1/devices", register],
  ["GET", "/v1/auth/providers", authProviders],
  ["POST", "/v1/auth/start", startAuth],
  ["POST", "/v1/auth/poll", pollAuth],
  ["GET", "/v1/auth/:provider/callback", authCallback],
  ["POST", "/v1/devices/link", createLinkCode],
  ["POST", "/v1/devices/link/claim", claimLinkCode],
  ["GET", "/v1/me", me],
  ["PATCH", "/v1/me", renameMe],
  ["DELETE", "/v1/me", deleteMe],
  ["POST", "/v1/groups", createGroup],
  ["POST", "/v1/groups/join", joinGroup],
  ["GET", "/v1/groups/:group", getGroup],
  ["POST", "/v1/groups/:group/invite", rotateInvite],
  ["PATCH", "/v1/groups/:group/members/:user", setRole],
  ["DELETE", "/v1/groups/:group/members/:user", removeMember],
  ["GET", "/v1/groups/:group/revisions/latest", latestRevision],
  ["GET", "/v1/groups/:group/revisions", revisionHistory],
  ["POST", "/v1/groups/:group/revisions", publishRevision],
  ["GET", "/v1/groups/:group/revisions/:rev/configs", revisionConfigs],
  ["PUT", "/v1/groups/:group/presence", putPresence],
  ["GET", "/v1/groups/:group/presence", getPresence],
  ["GET", "/v1/groups/:group/events", groupEvents],
  ["POST", "/v1/groups/:group/playtime", addPlaytime],
  ["GET", "/v1/groups/:group/playtime", getPlaytime],
  ["GET", "/v1/groups/:group/proposals", listProposals],
  ["POST", "/v1/groups/:group/proposals", createProposal],
  ["PUT", "/v1/proposals/:proposal/vote", vote],
  ["POST", "/v1/proposals/:proposal/resolve", resolveProposal],
];

function match(pattern: string, path: string): Record<string, string> | null {
  const expected = pattern.split("/");
  const actual = path.split("/");
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < expected.length; i++) {
    if (expected[i].startsWith(":")) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(actual[i])) return null;
      params[expected[i].slice(1)] = actual[i];
    } else if (expected[i] !== actual[i]) {
      return null;
    }
  }
  return params;
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  try {
    const allowed: string[] = [];
    for (const [method, pattern, handler] of routes) {
      const params = match(pattern, path);
      if (!params) continue;
      if (method === request.method) return await handler({ request, env, params, url });
      allowed.push(method);
    }
    if (allowed.length) throw new ApiError(405, "method_not_allowed", `Use ${allowed.join(", ")}.`);
    throw notFound();
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error);
    console.error(error);
    return errorResponse(new ApiError(500, "internal", "Server error."));
  }
}

export default { fetch: handle } satisfies ExportedHandler<Env>;
