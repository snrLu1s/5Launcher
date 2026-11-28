import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Env } from "../src/index";
import { logEvent } from "../src/events";
import { hashMods } from "../src/lock";
import { createD1 } from "./d1";

let env: Env;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const response = await handle(
    new Request(`https://sync.test${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function user(nickname: string) {
  return (await call("POST", "/v1/devices", undefined, { nickname })).body as { token: string; userId: string };
}

const sha = "a".repeat(64);
function lock(mods: [string, string, boolean?][]) {
  return {
    schema: 1,
    community: "lethal-company",
    hash: "client-hash-is-ignored",
    mods: mods.map(([id, version, enabled = true]) => ({ id, version, sha256: sha, enabled })),
  };
}

beforeEach(() => {
  env = { DB: createD1(), ALLOW_NICKNAME_SIGNUP: "1" };
});

describe("devices", () => {
  it("registers, authenticates and links a second device", async () => {
    const dima = await user("Дима");
    expect((await call("GET", "/v1/me", dima.token)).body.nickname).toBe("Дима");
    expect((await call("GET", "/v1/me", "nope")).status).toBe(401);

    const link = await call("POST", "/v1/devices/link", dima.token);
    const claimed = await call("POST", "/v1/devices/link/claim", undefined, { code: link.body.code.toLowerCase() });
    expect(claimed.status).toBe(201);
    expect(claimed.body.userId).toBe(dima.userId);
    expect((await call("GET", "/v1/me", claimed.body.token)).body.userId).toBe(dima.userId);
    expect((await call("POST", "/v1/devices/link/claim", undefined, { code: link.body.code })).status).toBe(404);
  });

  it("rejects bad nicknames", async () => {
    expect((await call("POST", "/v1/devices", undefined, { nickname: "" })).status).toBe(400);
    expect((await call("POST", "/v1/devices", undefined, { nickname: "x".repeat(40) })).status).toBe(400);
  });
});

describe("groups and builds", () => {
  it("lets the owner publish, members follow, and blocks members from editing", async () => {
    const owner = await user("Owner");
    const member = await user("Member");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "Ночная смена" })).body;
    expect(group.inviteCode).toMatch(/^[A-Z2-9]{8}$/);

    const joined = await call("POST", "/v1/groups/join", member.token, { code: group.inviteCode.toLowerCase() });
    expect(joined.body.role).toBe("member");
    expect(joined.body.inviteCode).toBeNull();
    expect((await call("GET", `/v1/groups/${group.id}/revisions/latest`, member.token)).status).toBe(204);

    const build = lock([
      ["notnotnotswipez-MoreCompany", "1.14.0"],
      ["BepInEx-BepInExPack", "5.4.2305"],
    ]);
    const published = await call("POST", `/v1/groups/${group.id}/revisions`, owner.token, {
      baseRev: 0,
      lock: build,
      configs: { "BepInEx.cfg": "[Logging]\nEnabled = true", "sub/Mod.cfg": "a = 1" },
      message: "first build",
    });
    expect(published.status).toBe(201);
    expect(published.body.rev).toBe(1);
    expect(published.body.lock.hash).toBe(await hashMods(published.body.lock.mods));
    expect(published.body.lock.mods[0].id).toBe("BepInEx-BepInExPack");

    const latest = await call("GET", `/v1/groups/${group.id}/revisions/latest?since=0`, member.token);
    expect(latest.body.rev).toBe(1);
    expect(latest.body.configs.map((c: { path: string }) => c.path)).toEqual(["BepInEx.cfg", "sub/Mod.cfg"]);
    expect((await call("GET", `/v1/groups/${group.id}/revisions/latest?since=1`, member.token)).status).toBe(204);
    expect((await call("GET", `/v1/groups/${group.id}/revisions/1/configs`, member.token)).body["sub/Mod.cfg"]).toBe("a = 1");

    const denied = await call("POST", `/v1/groups/${group.id}/revisions`, member.token, { baseRev: 1, lock: build });
    expect(denied.status).toBe(403);

    const promoted = await call("PATCH", `/v1/groups/${group.id}/members/${member.userId}`, owner.token, { role: "admin" });
    expect(promoted.status).toBe(200);
    const asAdmin = await call("POST", `/v1/groups/${group.id}/revisions`, member.token, { baseRev: 1, lock: build });
    expect(asAdmin.status).toBe(201);
  });

  it("rejects stale publishes with 409", async () => {
    const owner = await user("Owner");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    const build = lock([["A-Mod", "1.0.0"]]);
    expect((await call("POST", `/v1/groups/${group.id}/revisions`, owner.token, { baseRev: 0, lock: build })).status).toBe(201);
    const stale = await call("POST", `/v1/groups/${group.id}/revisions`, owner.token, { baseRev: 0, lock: build });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("conflict");
  });

  it("validates locks and configs", async () => {
    const owner = await user("Owner");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    const publish = (lockValue: unknown, configs?: unknown) =>
      call("POST", `/v1/groups/${group.id}/revisions`, owner.token, { baseRev: 0, lock: lockValue, configs });

    expect((await publish(lock([["A-Mod", "1.0"]]))).status).toBe(400);
    expect((await publish(lock([["A-Mod", "1.0.0"], ["a-mod", "2.0.0"]]))).status).toBe(400);
    expect((await publish(lock([["A-Mod", "1.0.0"]]), { "../evil.cfg": "x" })).status).toBe(400);
    expect((await publish(lock([["A-Mod", "1.0.0"]]), { "notes.txt": "x" })).status).toBe(400);
    expect((await publish(lock([["A-Mod", "1.0.0"]]), { "big.cfg": "x".repeat(300 * 1024) })).status).toBe(413);
  });

  it("hides groups from outsiders and handles leaving and kicking", async () => {
    const owner = await user("Owner");
    const member = await user("Member");
    const stranger = await user("Stranger");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    await call("POST", "/v1/groups/join", member.token, { code: group.inviteCode });

    expect((await call("GET", `/v1/groups/${group.id}`, stranger.token)).status).toBe(404);
    expect((await call("DELETE", `/v1/groups/${group.id}/members/${owner.userId}`, member.token)).status).toBe(400);
    expect((await call("DELETE", `/v1/groups/${group.id}/members/${member.userId}`, owner.token)).status).toBe(204);
    expect((await call("GET", `/v1/groups/${group.id}`, member.token)).status).toBe(404);
  });
});

describe("presence and proposals", () => {
  it("reports who is online with which build", async () => {
    const owner = await user("Owner");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    const build = lock([["A-LateCompany", "1.0.3"]]);
    const put = await call("PUT", `/v1/groups/${group.id}/presence`, owner.token, { status: "playing", lock: build });
    expect(put.status).toBe(200);
    expect(put.body.unread).toBe(0);
    const presence = (await call("GET", `/v1/groups/${group.id}/presence`, owner.token)).body;
    expect(presence[0]).toMatchObject({ nickname: "Owner", status: "playing", online: true });
    expect(presence[0].mods).toEqual([{ id: "A-LateCompany", version: "1.0.3", enabled: true }]);
    expect(presence[0].lockHash).toBe(await hashMods(build.mods));
    expect(presence[0].lobby).toBeNull();

    const lobby = { id: "109775241037624578", host: true, joinable: true, inRound: false, members: 2, max: 4 };
    await call("PUT", `/v1/groups/${group.id}/presence`, owner.token, { lock: build, lobby });
    expect((await call("GET", `/v1/groups/${group.id}/presence`, owner.token)).body[0].lobby).toEqual(lobby);
    await call("PUT", `/v1/groups/${group.id}/presence`, owner.token, { lock: build, lobby: { id: "1; DROP" } });
    expect((await call("GET", `/v1/groups/${group.id}/presence`, owner.token)).body[0].lobby).toBeNull();
  });

  it("adds up play time per member and caps silly values", async () => {
    const owner = await user("Owner");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    const path = `/v1/groups/${group.id}/playtime`;
    expect((await call("POST", path, owner.token, { seconds: 600, together: 900 })).status).toBe(204);
    await call("POST", path, owner.token, { seconds: 10 ** 9, together: "x" });
    expect((await call("GET", path, owner.token)).body).toEqual([{ userId: owner.userId, nickname: "Owner", seconds: 600 + 86400, together: 600 }]);
    const outsider = await user("Outsider");
    expect((await call("POST", path, outsider.token, { seconds: 1 })).status).toBe(404);
  });

  it("counts votes and lets only admins resolve", async () => {
    const owner = await user("Owner");
    const member = await user("Member");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    await call("POST", "/v1/groups/join", member.token, { code: group.inviteCode });

    const proposal = (
      await call("POST", `/v1/groups/${group.id}/proposals`, member.token, { packageId: "A-Mod", version: "1.0.0", note: "весело" })
    ).body;
    await call("PUT", `/v1/proposals/${proposal.id}/vote`, owner.token, { value: -1 });
    const list = (await call("GET", `/v1/groups/${group.id}/proposals`, owner.token)).body;
    expect(list[0]).toMatchObject({ packageId: "A-Mod", up: 1, down: 1, myVote: -1, status: "open" });

    expect((await call("POST", `/v1/proposals/${proposal.id}/resolve`, member.token, { approve: true })).status).toBe(403);
    expect((await call("POST", `/v1/proposals/${proposal.id}/resolve`, owner.token, { approve: true })).status).toBe(204);
    expect((await call("PUT", `/v1/proposals/${proposal.id}/vote`, member.token, { value: 1 })).status).toBe(400);
  });
});

describe("group feed", () => {
  it("records what happened, with the build diff, newest first", async () => {
    const owner = await user("Owner");
    const friend = await user("Friend");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    await call("POST", "/v1/groups/join", friend.token, { code: group.inviteCode });
    await call("POST", "/v1/groups/join", friend.token, { code: group.inviteCode });
    await call("POST", `/v1/groups/${group.id}/revisions`, owner.token, {
      baseRev: 0,
      lock: lock([["A-Keep", "1.0.0"], ["A-Old", "2.0.0"], ["A-Off", "1.0.0"]]),
      configs: { "a.cfg": "x = 1" },
    });
    await call("POST", `/v1/groups/${group.id}/revisions`, owner.token, {
      baseRev: 1,
      lock: lock([["A-Keep", "1.1.0"], ["A-New", "0.1.0"], ["A-Off", "1.0.0", false]]),
      configs: { "a.cfg": "x = 2", "b.cfg": "y = 1" },
      message: "update",
    });
    await call("PATCH", `/v1/groups/${group.id}/members/${friend.userId}`, owner.token, { role: "admin" });
    const proposal = (await call("POST", `/v1/groups/${group.id}/proposals`, friend.token, { packageId: "A-Suits", version: "1.0.0" })).body;
    await call("PUT", `/v1/proposals/${proposal.id}/vote`, owner.token, { value: -1 });
    await call("POST", `/v1/proposals/${proposal.id}/resolve`, owner.token, { approve: false });
    await call("DELETE", `/v1/groups/${group.id}/members/${friend.userId}`, friend.token);

    const feed = (await call("GET", `/v1/groups/${group.id}/events`, owner.token)).body;
    expect(feed.map((e: { kind: string }) => e.kind)).toEqual([
      "left", "resolved", "proposed", "role", "published", "published", "joined", "created",
    ]);
    expect(feed[0].actor).toBe("Friend");
    expect(feed[1].data).toMatchObject({ approved: false, packageId: "A-Suits", up: 1, down: 1 });
    expect(feed[3].data).toMatchObject({ targetName: "Friend", role: "admin" });
    expect(feed[4].data).toMatchObject({
      rev: 2,
      message: "update",
      added: [{ id: "A-New", version: "0.1.0" }],
      removed: [{ id: "A-Old", version: "2.0.0" }],
      updated: [{ id: "A-Keep", from: "1.0.0", to: "1.1.0" }],
      toggled: [{ id: "A-Off", enabled: false }],
      configs: ["a.cfg", "b.cfg"],
    });
    expect(feed[5].data.counts).toMatchObject({ added: 3, configs: 1 });
  });

  it("pages by id, counts unread events by others, and keeps the last 500", async () => {
    const owner = await user("Owner");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    const presence = (token: string, seenEvent?: number) =>
      call("PUT", `/v1/groups/${group.id}/presence`, token, { lock: lock([]), seenEvent });

    const friends = [];
    for (let i = 0; i < 3; i++) {
      const friend = await user(`F${i}`);
      await call("POST", "/v1/groups/join", friend.token, { code: group.inviteCode });
      friends.push(friend);
    }
    const first = (await presence(owner.token, 0)).body;
    expect(first.unread).toBe(3);
    expect((await presence(owner.token, first.latestEvent)).body.unread).toBe(0);
    // Your own actions are never unread.
    expect((await presence(friends[2].token, first.latestEvent - 1)).body.unread).toBe(0);

    const page = (await call("GET", `/v1/groups/${group.id}/events`, owner.token)).body;
    const older = (await call("GET", `/v1/groups/${group.id}/events?before=${page[1].id}`, owner.token)).body;
    expect(older.map((e: { id: number }) => e.id)).toEqual(page.slice(2).map((e: { id: number }) => e.id));

    // Writes are rate limited per device, so the filler goes straight to the database.
    for (let i = 0; i < 520; i++) await env.DB.batch(logEvent(env.DB, group.id, owner.userId, "joined", {}, i));
    const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE group_id = ?1").bind(group.id).first<{ n: number }>())!.n;
    expect(count).toBe(500);
    expect((await call("GET", `/v1/groups/${group.id}/events`, friends[2].token)).status).toBe(200);
  });
});

describe("hash compatibility", () => {
  it("ignores order and archive hashes, like the desktop app", async () => {
    const a = await hashMods([
      { id: "B-Two", version: "1.0.0", sha256: sha, enabled: true },
      { id: "A-One", version: "2.0.0", sha256: sha, enabled: false },
    ]);
    const b = await hashMods([
      { id: "A-One", version: "2.0.0", sha256: "b".repeat(64), enabled: false },
      { id: "B-Two", version: "1.0.0", sha256: sha, enabled: true },
    ]);
    expect(a).toBe(b);
  });

  it("matches a hash computed by the Rust lock module", async () => {
    const hash = await hashMods([
      { id: "BepInEx-BepInExPack", version: "5.4.2305", sha256: sha, enabled: true },
      { id: "notnotnotswipez-MoreCompany", version: "1.14.0", sha256: sha, enabled: true },
    ]);
    expect(hash).toBe("28e48f66c48b05581c5677cd7b7692a218f2cb245cb941903b895ab44780a7f1");
  });
});

describe("rate limiting", () => {
  it("limits registrations per IP", async () => {
    for (let i = 0; i < 10; i++) expect((await call("POST", "/v1/devices", undefined, { nickname: `u${i}` })).status).toBe(201);
    expect((await call("POST", "/v1/devices", undefined, { nickname: "one-too-many" })).status).toBe(429);
  });
});
