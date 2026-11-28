# 5Launcher — development

How the launcher is put together, how to build and test it, and how to ship the server and releases. What it does for players is in the [README](../README.md).

## Layout

- `desktop/` — the launcher: Tauri 2, a Rust backend in `src-tauri`, a React + TypeScript + Tailwind frontend in `src`.
- `server/` — the sync server: a Cloudflare Worker in TypeScript with a D1 database, on the free plan.
- `companion/` — 5Launcher Companion, a small BepInEx plugin (C#) that reports the Steam lobby and joins friends.
- `assets/icon.png` — the source icon; `npx tauri icon ../assets/icon.png` (from `desktop/`) regenerates `desktop/src-tauri/icons`.

## Architecture

**Game and profiles.** The game is found through the Steam registry, `libraryfolders.vdf` and the app manifest. A profile is a folder with its own BepInExPack and a `profile.lock.json`: the exact version and archive sha256 of every mod plus a hash of the list. The game is started through `steam.exe -applaunch` with Doorstop pointed at the profile. The only files placed in the game folder are `winhttp.dll` and a `doorstop_config.ini` with `enabled = false`, so starting from Steam stays vanilla.

**Installing.** Dependencies resolve recursively (versions are lower bounds, explicit picks are pinned, stale dependencies are pruned), with a plan shown first. Archives are streamed to disk while hashing and kept once in a shared cache; profiles hard-link to the unpacked files. Zip entries that escape the target are rejected, sizes are capped, and every install is staged and committed with renames, with a snapshot taken before.

**Thunderstore.** The chunked package index is cached in SQLite with an FTS5 trigram index and refreshed hourly, only when the index changes. Each refresh stores the download counts that moved, which is what the "trending" sorts use.

**Local data** lives in `%APPDATA%\dev.fivelauncher.app\`:

| Path | What |
|---|---|
| `launcher.db` | profiles, settings, account token, play time; checked at start, repaired from what can be read, backed up daily (5 kept in `backups/`) |
| `cache.db` | Thunderstore listing and search index, download history, archive index; rebuilt silently if damaged |
| `cache/` | mod archives and their unpacked files, shared by all profiles |
| `profiles/<id>/` | one BepInEx install per profile |
| `covers/` | custom profile covers |
| `logs/` | launcher logs, rotated daily |

**Sync server.** It keeps what a group needs to agree on a build and nothing else (see Privacy in the README). Mods are never uploaded. Sign-in is an OAuth authorization-code flow with PKCE for Telegram (OpenID Connect, RS256 ID token checked against its JWKS) and Discord, run by the worker: the launcher starts a login, opens the provider in the browser, and polls until the callback has issued a device token. The server keeps only token hashes. Publishing is optimistic (a stale base revision gets 409); members get new builds applied automatically, owners and admins are asked first. Accounts can be deleted with everything in them (`DELETE /v1/me`).

**Staying on the free plan.** The Workers free plan allows 100k requests a day and D1 100k row writes. Presence is the bulk of the traffic, so the launcher beats every 150 s while idle and every 45 s while the game runs, the heartbeat answer carries the group's presence and unread count, and the server rewrites the presence row only when something changed or every 5 minutes. A player with the launcher open four hours a day costs roughly 200 requests and 60 writes, so the plan holds several hundred daily players. When the server is out of reach or over quota, the launcher marks sync as unavailable and everything local keeps working.

**Companion.** Built against `LethalCompany.GameLibs.Steam` and `BepInEx.Core` from NuGet; no game files are in the repo. It writes the lobby state to `BepInEx/5launcher/status.json`, and on "Join" reads `join.json` and joins through the game's own lobby code, reporting the result back. The launcher installs it into group profiles from its bundled resources.

## Building

Requirements on Windows: Rust (MSVC), Node.js LTS, Visual Studio Build Tools with the C++ workload, the .NET 8 SDK for the companion, and WebView2 (part of Windows 11).

```powershell
dotnet build companion -c Release   # copies the DLL into desktop/src-tauri/resources/companion/
cd desktop
npm install
npm run tauri dev
```

`FIVELAUNCHER_SYNC_URL` points the launcher at another sync server, for example `http://127.0.0.1:8787` from `npx wrangler dev` in `server/` (put `ALLOW_NICKNAME_SIGNUP=1` in `server/.dev.vars` to make test accounts without Telegram or Discord).

## Tests

```powershell
cd desktop/src-tauri
cargo test --lib                    # unit tests, including database repair and a kill-mid-write test
cargo test -- --ignored live        # end-to-end install against the real Thunderstore
cd ..
npm run build                       # typecheck and production build
cd ../server
npm test                            # API tests on an in-memory D1 stand-in
npm run typecheck
```

## Deploying the server

Needs `npx wrangler login` once.

```powershell
cd server
npx wrangler d1 migrations apply fivelauncher --remote
npx wrangler deploy
```

Sign-in providers appear in the launcher only when their secrets are set:

- Telegram: in @BotFather pick the bot → Login Widget → Allowed URLs, add `https://<worker>/v1/auth/telegram/callback`, then take the Client ID and Client Secret.
- Discord: Developer Portal → the application → OAuth2, add the redirect `https://<worker>/v1/auth/discord/callback` and copy the Client Secret.

```powershell
npx wrangler secret put TELEGRAM_CLIENT_ID
npx wrangler secret put TELEGRAM_CLIENT_SECRET
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
```

## Releasing

1. Bump the version in `desktop/package.json`, `desktop/src-tauri/Cargo.toml` and `desktop/src-tauri/tauri.conf.json`.
2. Write what changed in `docs/release-notes.md`; it becomes the release text and the notes in the update dialog.
3. Commit, `git tag vX.Y.Z`, push the tag.
4. `.github/workflows/release.yml` builds the NSIS `.exe` and the `.msi`, signs the update files and uploads them with `latest.json` to a draft release. Publishing the draft makes installed launchers offer the update.

The updater signing key and its password are GitHub secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) and are never in the repository; only the public key is in `tauri.conf.json`. Keep a backup of the key: without it, installed launchers can never be updated again. The installers are not code-signed, so SmartScreen warns on first run.
