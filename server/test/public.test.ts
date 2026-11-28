import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Env } from "../src/index";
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

const user = async (nickname: string) => (await call("POST", "/v1/devices", undefined, { nickname })).body as { token: string; userId: string };
const build = { schema: 1, community: "lethal-company", hash: "x", mods: [{ id: "A-B", version: "1.0.0", sha256: "a".repeat(64), enabled: true }] };

beforeEach(() => {
  env = { DB: createD1(), ALLOW_NICKNAME_SIGNUP: "1" };
});

describe("public server", () => {
  it("does not hand out nickname-only accounts in production", async () => {
    env.ALLOW_NICKNAME_SIGNUP = undefined;
    expect((await call("POST", "/v1/devices", undefined, { nickname: "x" })).status).toBe(410);
  });

  it("answers a heartbeat with the group's presence and skips writes that change nothing", async () => {
    const owner = await user("Owner");
    const group = (await call("POST", "/v1/groups", owner.token, { name: "G" })).body;
    const id = group.group?.id ?? group.id;
    const first = (await call("PUT", `/v1/groups/${id}/presence`, owner.token, { lock: build, seenEvent: 0 })).body;
    expect(first.presence).toHaveLength(1);
    expect(first.presence[0]).toMatchObject({ nickname: "Owner", online: true });
    expect(typeof first.rev).toBe("number");

    await env.DB.prepare("UPDATE presence SET updated_at = updated_at - 10").run();
    const before = (await env.DB.prepare("SELECT updated_at FROM presence").first<{ updated_at: number }>())!.updated_at;
    await call("PUT", `/v1/groups/${id}/presence`, owner.token, { lock: build });
    expect((await env.DB.prepare("SELECT updated_at FROM presence").first<{ updated_at: number }>())!.updated_at).toBe(before);

    await call("PUT", `/v1/groups/${id}/presence`, owner.token, { lock: build, status: "playing" });
    expect((await env.DB.prepare("SELECT status FROM presence").first<{ status: string }>())!.status).toBe("playing");
  });

  it("deletes an account: its own lonely group goes, a shared one passes on", async () => {
    const owner = await user("Owner");
    const friend = await user("Friend");
    const lonely = (await call("POST", "/v1/groups", owner.token, { name: "Alone" })).body;
    const shared = (await call("POST", "/v1/groups", owner.token, { name: "Crew" })).body;
    const sharedId = shared.group?.id ?? shared.id;
    const invite = (await call("GET", `/v1/groups/${sharedId}`, owner.token)).body;
    await call("POST", "/v1/groups/join", friend.token, { code: (invite.group ?? invite).inviteCode });

    expect((await call("DELETE", "/v1/me", owner.token)).status).toBe(204);
    expect((await call("GET", "/v1/me", owner.token)).status).toBe(401);
    expect((await call("GET", `/v1/groups/${lonely.group?.id ?? lonely.id}`, friend.token)).status).toBe(404);
    const crew = (await call("GET", `/v1/groups/${sharedId}`, friend.token)).body;
    expect((crew.group ?? crew).role).toBe("owner");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE nickname = 'Owner'").first<{ n: number }>()).toEqual({ n: 0 });
  });
});
