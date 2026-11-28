/**
 * Sign-in with Telegram or Discord, both as an OAuth authorization-code flow with PKCE that the
 * worker runs on the launcher's behalf:
 *   1. the launcher asks for a login and opens the returned URL in the browser;
 *   2. the provider sends the browser back to /v1/auth/<provider>/callback, where the worker trades
 *      the code for the user's identity and issues a device token;
 *   3. the launcher polls with its login id and picks the token up once.
 * Client secrets live in worker secrets, never in the launcher.
 */
import { newId, randomToken } from "./crypto";
import { ApiError, badRequest } from "./http";

export type Provider = "telegram" | "discord";

export interface OAuthEnv {
  TELEGRAM_CLIENT_ID?: string;
  TELEGRAM_CLIENT_SECRET?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
}

export interface Identity {
  subject: string;
  name: string;
  avatar: string | null;
}

export const LOGIN_SECONDS = 10 * 60;

export function providers(env: OAuthEnv): Provider[] {
  const list: Provider[] = [];
  if (env.TELEGRAM_CLIENT_ID && env.TELEGRAM_CLIENT_SECRET) list.push("telegram");
  if (env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) list.push("discord");
  return list;
}

export function provider(value: unknown, env: OAuthEnv): Provider {
  if ((value === "telegram" || value === "discord") && providers(env).includes(value)) return value;
  throw badRequest("Unknown or disabled sign-in provider.");
}

export const callbackUrl = (origin: string, which: Provider) => `${origin}/v1/auth/${which}/callback`;

async function challengeOf(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A fresh login: the state ties the callback to it, the verifier proves the code is ours. */
export async function startLogin(env: OAuthEnv, which: Provider, origin: string) {
  const id = newId();
  const state = randomToken(24);
  const verifier = randomToken(48);
  const params = new URLSearchParams({
    response_type: "code",
    redirect_uri: callbackUrl(origin, which),
    state,
    code_challenge: await challengeOf(verifier),
    code_challenge_method: "S256",
  });
  let url: string;
  if (which === "telegram") {
    params.set("client_id", env.TELEGRAM_CLIENT_ID!);
    params.set("scope", "openid profile");
    url = `https://oauth.telegram.org/auth?${params}`;
  } else {
    params.set("client_id", env.DISCORD_CLIENT_ID!);
    params.set("scope", "identify");
    params.set("prompt", "none");
    url = `https://discord.com/oauth2/authorize?${params}`;
  }
  return { id, state, verifier, url };
}

async function tokenRequest(url: string, body: Record<string, string>, basic?: [string, string]) {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (basic) headers.authorization = `Basic ${btoa(`${basic[0]}:${basic[1]}`)}`;
  const response = await fetch(url, { method: "POST", headers, body: new URLSearchParams(body) });
  if (!response.ok) throw new ApiError(502, "provider_error", `The sign-in provider refused the code (${response.status}).`);
  return (await response.json()) as Record<string, unknown>;
}

/** Trades the code from the callback for who the user is. */
export async function identify(env: OAuthEnv, which: Provider, code: string, verifier: string, origin: string): Promise<Identity> {
  const redirect_uri = callbackUrl(origin, which);
  if (which === "telegram") {
    const id = env.TELEGRAM_CLIENT_ID!;
    const tokens = await tokenRequest(
      "https://oauth.telegram.org/token",
      { grant_type: "authorization_code", code, redirect_uri, client_id: id, code_verifier: verifier },
      [id, env.TELEGRAM_CLIENT_SECRET!],
    );
    const claims = await verifyTelegramToken(String(tokens.id_token ?? ""), id);
    const name = String(claims.name ?? claims.preferred_username ?? "").trim() || `tg${String(claims.sub).slice(-4)}`;
    return { subject: String(claims.sub), name, avatar: typeof claims.picture === "string" ? claims.picture : null };
  }
  const tokens = await tokenRequest("https://discord.com/api/oauth2/token", {
    grant_type: "authorization_code",
    code,
    redirect_uri,
    client_id: env.DISCORD_CLIENT_ID!,
    client_secret: env.DISCORD_CLIENT_SECRET!,
    code_verifier: verifier,
  });
  const response = await fetch("https://discord.com/api/users/@me", { headers: { authorization: `Bearer ${tokens.access_token}` } });
  if (!response.ok) throw new ApiError(502, "provider_error", "Discord did not return the account.");
  const user = (await response.json()) as { id: string; username: string; global_name?: string | null; avatar?: string | null };
  return {
    subject: user.id,
    name: (user.global_name || user.username || "").trim() || `ds${user.id.slice(-4)}`,
    avatar: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128` : null,
  };
}

const base64url = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

let jwks: { keys: (JsonWebKey & { kid?: string })[]; at: number } | null = null;

async function telegramKeys() {
  if (!jwks || Date.now() - jwks.at > 3600_000) {
    const response = await fetch("https://oauth.telegram.org/.well-known/jwks.json");
    if (!response.ok) throw new ApiError(502, "provider_error", "Could not load Telegram's signing keys.");
    jwks = { keys: ((await response.json()) as { keys: JsonWebKey[] }).keys, at: Date.now() };
  }
  return jwks.keys;
}

/** RS256 ID token from Telegram: signature by one of its published keys, issuer, audience, expiry. */
export async function verifyTelegramToken(token: string, clientId: string): Promise<Record<string, unknown>> {
  const [head, body, signature] = token.split(".");
  if (!head || !body || !signature) throw new ApiError(502, "provider_error", "Telegram sent a malformed ID token.");
  const header = JSON.parse(new TextDecoder().decode(base64url(head))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256") throw new ApiError(502, "provider_error", "Unsupported Telegram token algorithm.");
  const keys = (await telegramKeys()).filter((key) => !header.kid || key.kid === header.kid);
  const data = new TextEncoder().encode(`${head}.${body}`);
  let valid = false;
  for (const jwk of keys) {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if (await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, base64url(signature), data)) {
      valid = true;
      break;
    }
  }
  if (!valid) throw new ApiError(401, "unauthorized", "Telegram's ID token signature does not check out.");
  const claims = JSON.parse(new TextDecoder().decode(base64url(body))) as Record<string, unknown>;
  const audience = Array.isArray(claims.aud) ? claims.aud.map(String) : [String(claims.aud)];
  if (claims.iss !== "https://oauth.telegram.org" || !audience.includes(clientId) || Number(claims.exp) < Date.now() / 1000) {
    throw new ApiError(401, "unauthorized", "Telegram's ID token is not for this app or has expired.");
  }
  return claims;
}

/** For tests: forget cached keys so a test can serve its own. */
export function resetKeys() {
  jwks = null;
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page the browser lands on after the provider; the launcher itself carries on by polling. */
export function resultPage(ok: boolean, message: string) {
  const title = ok ? "5Launcher: вход выполнен" : "5Launcher: вход не удался";
  const html = `<!doctype html><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="margin:0;display:grid;place-items:center;height:100vh;background:#0c0c0d;color:#e8e6e1;font:15px/1.5 system-ui,sans-serif">
<div style="max-width:420px;padding:24px;text-align:center">
<div style="font-size:18px;font-weight:600;margin-bottom:6px;color:${ok ? "#7fb77e" : "#e0796f"}">${ok ? "Готово" : "Не получилось"}</div>
<div>${escape(message)}</div></div></body>`;
  return new Response(html, { status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
