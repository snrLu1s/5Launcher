# AGENTS.md — 5Launcher

Mod launcher for Lethal Company (Windows) that keeps a group of friends on one mod build: profiles, Thunderstore browser, group sync, one-click lobby join, Telegram/Discord sign-in. Public repo: https://github.com/snrLu1s/5Launcher. Player docs: `README.md`; architecture, build, tests, deploy, releases: `docs/DEVELOPMENT.md` (read it first).

## Structure
- `desktop/` — Tauri 2 app: Rust backend `src-tauri/src`, React + TS + Tailwind frontend `src`.
- `server/` — sync server: Cloudflare Worker (TS) + D1, migrations in `server/migrations`.
- `companion/` — BepInEx plugin (C#, .NET 8) bundled into group profiles.
- `docs/release-notes.md` — text of the next release (used by the release workflow and the update dialog).

## Commands
- Dev: `dotnet build companion -c Release`, then `cd desktop && npm install && npm run tauri dev`.
- Tests: `cd desktop/src-tauri && cargo test --lib`; `cd desktop && npx tsc -b`; `cd server && npm test && npm run typecheck`.
- Server deploy (needs `npx wrangler login`): `npx wrangler d1 migrations apply fivelauncher --remote`, `npx wrangler deploy`.
- Release: bump version in `desktop/package.json`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/tauri.conf.json`; write `docs/release-notes.md`; commit; tag `vX.Y.Z`; push tag; the workflow makes a draft release; publish with `gh release edit vX.Y.Z --draft=false --latest`; check the installed launcher offers the update.

## Rules (from the owner)
- The repo is public: never commit secrets (tokens, Cloudflare keys, `.dev.vars`, signing keys); they live in `.gitignore`, GitHub Secrets and Wrangler secrets.
- Never modify game files in the Steam folder, except `winhttp.dll` + `doorstop_config.ini` with `enabled=false`. No game DLLs in the repo.
- Do not host or redistribute mods on our server. No telemetry. No paid services (Cloudflare free plan).
- Commits as snrLu1s (noreply); end messages with a `Co-Authored-By` line for the AI that helped.
- Minimal comments, no emoji in code. Plain, human wording in UI and docs. Owner talks in Russian; be economical.

## Secrets (names only)
- GitHub: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (updater key also at `%USERPROFILE%\.tauri\5launcher.key` + `.password`; back it up, losing it breaks updates).
- Wrangler secrets: `TELEGRAM_CLIENT_ID`, `TELEGRAM_CLIENT_SECRET`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`.
- Local only: `server/.dev.vars` (`ALLOW_NICKNAME_SIGNUP=1` for local test accounts).

## Gotchas
- Running the launcher from a sandboxed/virtualized shell (e.g. an MSIX-packaged agent app) gives it a different `%APPDATA%`; that once corrupted `launcher.db`. Start test builds through `explorer.exe <script>.cmd` so they see the real data folder, and never run two launchers on the same data.
- A build with `TAURI_CONFIG='{"identifier":"dev.fivelauncher.demo"}'` and `FIVELAUNCHER_SYNC_URL=http://127.0.0.1:8787` uses a separate data folder and a local `wrangler dev` server — handy for demo screenshots.

## Status (handoff, 2026-11-28)
- Released: v0.5.0 (Telegram/Discord sign-in, profile dialog, Home screen, play time, covers, folders). Auto-update verified 0.4.0 → 0.5.0.
- On branch `wip/handoff`, not released, server part NOT deployed:
  - public readiness: English `README.md`, MIT `LICENSE`, shorter `docs/DEVELOPMENT.md`, removed `README.en.md`, `docs/FRIENDS.md`, old screenshots and unused icons/code;
  - Settings → Account → Delete account (`DELETE /v1/me`);
  - cheaper presence: heartbeat 150 s idle / 45 s playing, response carries group presence, conditional D1 writes, no rate-limit row on heartbeats, `ONLINE_SECONDS=400`;
  - "sync unavailable" handling (`sync_unavailable` error code, quiet note instead of error toasts);
  - nickname-only signup disabled on the server (`ALLOW_NICKNAME_SIGNUP` env for tests/local);
  - profile covers refresh after installs.
- Next steps:
  1. Take README screenshots `docs/media/home.jpg`, `browse.jpg`, `group.jpg` (README already links them; `browse.jpg`/`group.jpg` are old images, `home.jpg` is missing). Use the demo build; fake friends script idea: register users on the local server, join the group, send heartbeats with a hosted lobby.
  2. Deploy the server (`npx wrangler deploy`; no new migrations) — required before releasing, the launcher expects presence in the heartbeat answer but falls back if absent.
  3. Merge `wip/handoff` into `main`, release v0.5.1, verify auto-update from 0.5.0.
- Known issues: an orphaned nickname account "Lu1s" (no groups) remains on the production server — ask the owner before deleting. Weekly trending shows total downloads until 7 days of history exist.
