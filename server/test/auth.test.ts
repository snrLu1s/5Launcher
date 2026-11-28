import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Env } from "../src/index";
import { resetKeys } from "../src/oauth";
import { createD1 } from "./d1";

let env: Env;
const origin = "https://sync.test";

async function call(method: string, path: string, token?: string, body?: unknown) {
  const response = await handle(
    new Request(`${origin}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  const type = response.headers.get("content-type") ?? "";
  const text = await response.text();
  return { status: response.status, body: type.includes("json") && text ? JSON.parse(text) : text };
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encode = (value: object) => b64url(new TextEncoder().encode(JSON.stringify(value)));

const rsaPair = async () =>
  (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;

/** A stand-in for Telegram: its own RSA key, a token endpoint that signs an ID token, and the JWKS. */
async function fakeTelegram(subject: string, name: string, keyPair?: CryptoKeyPair) {
  const keys = keyPair ?? (await rsaPair());
  const published = await rsaPair();
  const jwk = { ...(await crypto.subtle.exportKey("jwk", keyPair ? published.publicKey : keys.publicKey)), kid: "k1" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/jwks.json")) return Response.json({ keys: [jwk] });
    if (url === "https://oauth.telegram.org/token") {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Basic ${btoa("777:tg-secret")}`);
      const head = encode({ alg: "RS256", kid: "k1" });
      const body = encode({ iss: "https://oauth.telegram.org", aud: "777", sub: subject, name, exp: Math.floor(Date.now() / 1000) + 600 });
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${head}.${body}`));
      return Response.json({ access_token: "x", id_token: `${head}.${body}.${b64url(signature)}` });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

function fakeDiscord(id: string, name: string) {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "https://discord.com/api/oauth2/token") return Response.json({ access_token: "discord-token" });
    if (url === "https://discord.com/api/users/@me") return Response.json({ id, username: name.toLowerCase(), global_name: name, avatar: "abc" });
    throw new Error(`unexpected fetch ${url}`);
  });
}

/** Start a login, follow the browser through the callback, then poll as the launcher does. */
async function signIn(provider: "telegram" | "discord", token?: string) {
  const start = await call("POST", "/v1/auth/start", token, { provider });
  expect(start.status).toBe(200);
  const state = new URL(start.body.url).searchParams.get("state");
  expect((await call("POST", "/v1/auth/poll", undefined, { loginId: start.body.loginId })).body).toEqual({ status: "pending" });
  const page = await call("GET", `/v1/auth/${provider}/callback?code=abc&state=${state}`);
  const poll = await call("POST", "/v1/auth/poll", undefined, { loginId: start.body.loginId });
  return { page, poll, url: new URL(start.body.url) };
}

beforeEach(() => {
  env = { DB: createD1(), ALLOW_NICKNAME_SIGNUP: "1", TELEGRAM_CLIENT_ID: "777", TELEGRAM_CLIENT_SECRET: "tg-secret", DISCORD_CLIENT_ID: "555", DISCORD_CLIENT_SECRET: "ds-secret" };
  resetKeys();
});

afterEach(() => vi.unstubAllGlobals());

describe("sign-in with Telegram and Discord", () => {
  it("lists only providers that have their secrets", async () => {
    expect((await call("GET", "/v1/auth/providers")).body).toEqual({ providers: ["telegram", "discord"] });
    env.DISCORD_CLIENT_SECRET = undefined;
    expect((await call("GET", "/v1/auth/providers")).body).toEqual({ providers: ["telegram"] });
    expect((await call("POST", "/v1/auth/start", undefined, { provider: "discord" })).status).toBe(400);
  });

  it("creates an account from Discord and signs the same person in again", async () => {
    fakeDiscord("42", "Dima");
    const first = await signIn("discord");
    expect(first.url.origin + first.url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(first.url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(first.page.status).toBe(200);
    expect(first.poll.body.status).toBe("done");
    const me = (await call("GET", "/v1/me", first.poll.body.token)).body;
    expect(me).toMatchObject({ nickname: "Dima", identities: [{ provider: "discord", name: "Dima" }] });
    expect(me.avatar).toContain("cdn.discordapp.com/avatars/42/abc");

    const again = await signIn("discord");
    expect((await call("GET", "/v1/me", again.poll.body.token)).body.userId).toBe(me.userId);
    expect((await call("POST", "/v1/auth/poll", undefined, { loginId: "gone" })).body.status).toBe("failed");
  });

  it("verifies Telegram's signed ID token", async () => {
    await fakeTelegram("1001", "Kira");
    const { url, poll } = await signIn("telegram");
    expect(url.searchParams.get("client_id")).toBe("777");
    expect(url.searchParams.get("scope")).toBe("openid profile");
    expect((await call("GET", "/v1/me", poll.body.token)).body.nickname).toBe("Kira");
  });

  it("rejects a Telegram token signed by someone else", async () => {
    const forger = await rsaPair();
    await fakeTelegram("1001", "Kira", forger);
    const { page, poll } = await signIn("telegram");
    expect(page.status).toBe(400);
    expect(poll.body.status).toBe("failed");
  });

  it("links a provider to an old nickname account and keeps its groups", async () => {
    const old = (await call("POST", "/v1/devices", undefined, { nickname: "Oldtimer" })).body;
    await call("POST", "/v1/groups", old.token, { name: "Crew" });
    fakeDiscord("7", "Luis");
    const { poll } = await signIn("discord", old.token);
    expect(poll.body).toEqual({ status: "done", token: null, linked: true });
    const me = (await call("GET", "/v1/me", old.token)).body;
    expect(me.identities).toMatchObject([{ provider: "discord", name: "Luis" }]);
    expect(me.groups).toHaveLength(1);

    const fresh = await signIn("discord");
    expect((await call("GET", "/v1/me", fresh.poll.body.token)).body.userId).toBe(old.userId);

    const other = (await call("POST", "/v1/devices", undefined, { nickname: "Other" })).body;
    const clash = await signIn("discord", other.token);
    expect(clash.poll.body.status).toBe("failed");
  });

  it("changes the nickname and the avatar", async () => {
    fakeDiscord("42", "Dima");
    const { poll } = await signIn("discord");
    const token = poll.body.token;
    const picture = "data:image/png;base64,iVBORw0KGgo=";
    expect((await call("PATCH", "/v1/me", token, { nickname: "Dimon" })).body.nickname).toBe("Dimon");
    expect((await call("PATCH", "/v1/me", token, { avatar: picture })).body.avatar).toBe(picture);
    expect((await call("PATCH", "/v1/me", token, { avatar: "none" })).body.avatar).toBeNull();
    expect((await call("PATCH", "/v1/me", token, { avatar: "discord" })).body.avatar).toContain("cdn.discordapp.com");
    expect((await call("PATCH", "/v1/me", token, { avatar: "telegram" })).status).toBe(400);
    expect((await call("PATCH", "/v1/me", token, { avatar: "javascript:alert(1)" })).status).toBe(400);
    expect((await call("PATCH", "/v1/me", token, { avatar: `data:image/png;base64,${"A".repeat(200_000)}` })).status).toBe(400);

    const group = (await call("POST", "/v1/groups", token, { name: "G" })).body;
    expect((await call("GET", `/v1/groups/${group.group?.id ?? group.id}`, token)).body).toBeTruthy();
  });

  it("treats a cancelled or stale callback as a failed login", async () => {
    const start = await call("POST", "/v1/auth/start", undefined, { provider: "discord" });
    const state = new URL(start.body.url).searchParams.get("state");
    expect((await call("GET", `/v1/auth/discord/callback?error=access_denied&state=${state}`)).status).toBe(400);
    expect((await call("POST", "/v1/auth/poll", undefined, { loginId: start.body.loginId })).body.status).toBe("failed");
    expect((await call("GET", "/v1/auth/discord/callback?code=x&state=nope")).status).toBe(400);
  });
});
