# 5Launcher — development

Technical notes: stack, layout, how each part works and how it was checked. The player-facing description is in the [README](../README.md).

- `desktop/` — Tauri 2 app (Rust backend in `src-tauri`, React + TypeScript + Tailwind frontend in `src`)
- `server/` — sync server: Cloudflare Worker (TypeScript) + D1
- `assets/icon.png` — source icon; `npx tauri icon ../assets/icon.png` regenerates `desktop/src-tauri/icons`

## Development

Requirements on Windows: Rust (MSVC toolchain), Node.js LTS, Visual Studio Build Tools with the C++ workload, WebView2 (ships with Windows 11).

```powershell
cd desktop
npm install
npm run tauri dev
```

Tests:

```powershell
cd desktop/src-tauri
cargo test                      # unit tests
cargo test -- --ignored live    # end-to-end install against the real Thunderstore (needs internet)
```

```powershell
cd desktop
npm run build                   # typecheck + production frontend build
```

Launcher data lives in `%APPDATA%\dev.fivelauncher.app\`:

| Path | What |
|---|---|
| `launcher.db` | SQLite: profiles, settings, Thunderstore listing cache (FTS5 trigram search), archive index |
| `cache/archives/<sha256>.zip` | downloaded mod archives, shared by all profiles |
| `cache/extracted/<sha256>/` | unpacked archives; profile mod files are hard links into here |
| `profiles/<id>/` | one BepInEx install per profile + `profile.lock.json` |
| `logs/launcher.*.log` | launcher logs, rotated daily, 7 kept |

## Phase 1 — core: game, profiles, installing mods

Done:

- **Game detection** via the Steam registry key → `libraryfolders.vdf` → `appmanifest_1966720.acf`, with a manual folder picker in Settings.
- **Profiles**: create, rename, clone, delete. Each profile is its own folder with its own BepInExPack. Cloning copies configs and re-links mods from the cache instead of copying them.
- **Launching** through `steam.exe -applaunch 1966720` with Doorstop arguments pointing at the profile's preloader. Doorstop v3/v4 is detected from the profile's `.doorstop_version`, the same way r2modman does it. The only files placed in the game folder are `winhttp.dll` and a `doorstop_config.ini` with `enabled = false`, so starting the game from Steam directly stays vanilla. A proxy left by another manager is backed up and restored by "Remove Doorstop" in Settings. "Vanilla" launches with Doorstop forced off.
- **Thunderstore browser**: the chunked `package-listing-index` is cached in SQLite and refreshed at startup and then hourly. It is only re-downloaded when the index blob changes. Supports search, category filter, sort (popular / updated / rating), versions, dependencies, and readme/changelog (`/api/cyberstorm/...`, sanitized with DOMPurify).
- **Installing** resolves dependencies recursively: dependency versions are lower bounds, the newest required version wins, explicitly chosen versions are pinned, and stale dependencies are pruned. Before installing, a plan shows what will be added, updated, or removed, plus warnings (missing or deprecated packages, unavailable versions). Files are routed with r2modman's BepInEx rules (`plugins`, `core`, `patchers`, `monomod` per-mod folders, `config` shared), so profiles stay interchangeable with r2modman.
- **Enable/disable** without removing, by renaming files to `*.old` (r2modman convention).
- **Shared archive cache**: one copy of each archive and its unpacked files; profiles hard-link to it (falling back to a copy on another drive). Configs are always real copies, and an update never overwrites a config the player already has.
- **Lock file** `profile.lock.json`: the exact version and archive sha256 of every mod, plus a hash of the whole list (`sha256` over `id@version:enabled` lines, sorted). It changes only on an explicit install, remove, or toggle.
- **Safety**:
  - Archives are streamed to a temp file while hashing, and the size is checked against Thunderstore's `file_size`. A sha256 from a lock file must match exactly.
  - Zip entries with `..`, absolute paths, drive letters, NTFS streams, or symlinks are rejected. Entry count and unpacked size are capped.
  - Every install is staged in `.staging/` and committed with renames. The lock is written last, and a marker file lets an interrupted install finish on the next start.
- Long operations report progress to the bottom bar and can be cancelled. Errors are mapped to plain-language RU/EN messages (Russian by default).

How to check:

1. `npm run tauri dev` in `desktop/`. The mod list starts downloading in the background (bottom bar).
2. Settings shows the detected game folder (or pick it).
3. Create a profile in the sidebar. BepInExPack is installed into it automatically.
4. Thunderstore tab: search "morecompany", pick a version, and install. The plan dialog lists the changes.
5. Mods tab: toggle and remove mods; "Open folder" shows `BepInEx/plugins/<Owner-Name>/`.
6. Press "Play". Steam starts the game with BepInEx from the profile. "Vanilla" starts it without mods.

Known limits:

- Linux/Proton launching is not finished. It needs `WINEDLLOVERRIDES="winhttp=n,b" %command%` in the game's Steam launch options.

### Phase 1 follow-up: freeze fix, design pass, context menus

Fixed:

- **The launcher froze when the Thunderstore tab was opened.** `listing_status` held the database lock in one field of a struct literal and took it again in the next field, which deadlocked the main thread. Fixes:
  - Commands that touch the database or disk now run on Tauri's thread pool instead of the UI thread.
  - `Db::conn()` panics with a clear message on same-thread re-entry instead of hanging; covered by a test.
  - The listing refresh builds into `packages_next` / `packages_fts_next` with one short transaction per chunk, then swaps the tables in. Installing a mod while the list is refreshing no longer waits on a minute-long write lock.
  - Logs are written synchronously and panics are logged, so a hang or crash leaves its cause in `logs/launcher.*.log`. Every error shown in the UI is logged too.

Design:

- Brighter, higher-contrast terminal theme: saturated orange with a stronger glow, lighter text, and a dark green background instead of flat black.
- Scanlines are fainter.
- One style for buttons (primary / outline / phosphor / ghost / danger) and cards.
- Hover and screen transitions.
- Skeletons while lists load.
- Empty states with a hint and an action.

Context menus (right-click; arrow keys, Enter, → / ← for submenus, Esc or a click outside to close):

| Where | Items |
|---|---|
| Profile in the sidebar | Play, Rename, Clone, Open folder, Export r2modman code, Delete |
| Mod in a profile | Enable/Disable, Update, Choose version ▸, Open on Thunderstore, Open mod folder, Open config, Remove |
| Mod in the Thunderstore browser | Install into current profile, Install into profile ▸, Open on Thunderstore, Copy ID |

Destructive items are red and ask for confirmation in a launcher-styled dialog, with focus on Cancel.

"Export r2modman code" builds the same zip r2modman does (`export.r2x` plus `config/`). It uploads `#r2modman\n` + base64 to `POST /api/experimental/legacyprofile/create/` and shows the returned code. "Open config" matches `BepInEx/config/*.cfg` by mod name, because configs are named by plugin GUID.

How to check:

1. Open the Thunderstore tab while "Refresh list" is running. The UI stays responsive.
2. Install a mod during the refresh.
3. Right-click a profile, a mod in the profile, and a mod in the browser. Walk each menu with the keyboard.
4. Delete a mod or profile from the menu and cancel with Esc.
5. Create an empty profile to see the empty state.

## Phase 2

### Profile import and export (moved here from phase 3)

- **Import by code**: Sidebar → Import → paste an r2modman / Thunderstore code. The launcher calls `GET /api/experimental/legacyprofile/get/{code}/`, which redirects to the CDN, then decodes `#r2modman\n` + base64 into the `.r2z` zip.
- **Import from file**: pick a `.r2z` (r2modman / Gale) in the same dialog, or drop it anywhere on the window.
- **Preview before anything is created**:
  - profile name: if it is taken, a free one is suggested (`pip (2)`); nothing is overwritten;
  - every mod with its status: OK, missing on Thunderstore (skipped, with a warning), or that version gone (latest is used);
  - disabled mods, number of config files, and download size.
- **Import order** is the same as r2modman: mods first (exact versions pinned, disabled state kept), then the archive's files. `config/…` goes to `BepInEx/config/`, other files keep their path from the profile root. Only text config types are unpacked (`cfg txt json yml yaml ini xml toml csv`); entries with `..`, absolute paths, or drive letters reject the whole file before anything is installed. If the import fails, the half-made profile is removed.
- **Export to file**: profile menu → "Export to .r2z file", next to "Export r2modman code".

Checked live:
- Exported `pip` as a code and as a file, then imported both back as `pip (2)` and `pip (3)`. All three `profile.lock.json` files are byte-identical, with the same archive sha256 and the same config hashes.
- A hand-made `.r2z` with a non-existent mod, a non-existent version, and a disabled mod, zipped by PowerShell with backslash paths: the missing mod is warned about and skipped, the version falls back to latest, and the disabled mod is installed as `*.old`.

### Updates, snapshots, problems, sides, config editor

Each profile has three tabs: **Mods / Configs / Snapshots**.

- **Updates**: a banner shows how many mods have a newer version. "Review" opens a list with checkboxes and each mod's changelog (`/api/cyberstorm/…/changelog/`, shown before updating). The selected mods go through the usual install plan. Single mods update from the row button or the menu ("Update to X", "Choose version ▸").
- **Snapshots**: taken automatically before every install, update, and removal. A snapshot holds the exact lock (archive hashes) and a copy of `BepInEx/config`; mods are not copied because the shared cache keeps them. The last 10 are kept. "Roll back" first saves the current state as a "before rollback" snapshot, so a rollback can be undone, then restores mods and swaps the whole config folder.
- **Problems** (a collapsible panel plus a badge on each mod):
  - deprecated packages;
  - dependencies that are missing, disabled, or older than required;
  - the same DLL shipped by several enabled mods;
  - the same package name under different authors (forks and re-uploads).
- **Who needs it**: worked out from Thunderstore categories. "Client-side" without "Server-side" means client only; everything else means every player. It can be overridden per mod from the menu (stored in `profile.meta.json`; the tag shows `*`). Phase 3 sync will use this.
- **Config editor**: parses BepInEx `.cfg` (sections, `##` descriptions, `# Setting type`, `# Default value`, `# Acceptable values` / `value range`, flag enums). Field types:
  - toggles for booleans;
  - dropdowns for enums;
  - chips for flags;
  - slider plus number for ranges;
  - number or text inputs for everything else.

  Per-field reset to default, dirty tracking, and "discard" with confirmation. Saving rewrites only the changed `Key = Value` lines: comments, order, and the rest of the file stay byte-identical. "Open config" in a mod's menu jumps to its file.

Fixed along the way: a webview reload during a listing refresh started a second refresh in parallel, and the two corrupted each other's staging tables. That left 17k of 52k packages and caused bogus "not on Thunderstore" warnings. Refreshes are now serialized in Rust, the staging table is checked against the number of packages read before it is swapped in, and a stored package count makes a damaged listing re-download itself.

Checked live on a test profile:
1. Update 3 mods. The plan is shown, and LethalLib stays disabled after updating.
2. Roll back. The build hash returns to the previous one and a "before rollback" snapshot appears.
3. Toggle two settings in `BepInEx.cfg`. The diff against the snapshot copy is exactly those 2 lines.
4. Disable a dependency. The panel reports "LethalLib needs HookGenPatcher, which is disabled".
5. Mark MoreCompany as client only from the menu.

## Phase 3 — groups and sync

The sync server is a Cloudflare Worker with a D1 database (`server/`), running on the free plan. It stores only what a group needs to agree on a build: nicknames, device token hashes, group membership, the lock file of each revision (mod ids, versions, archive hashes), shared `.cfg` text, presence, proposals and votes. **Mods are never uploaded**: every player downloads them from Thunderstore and checks the sha256 from the lock. There is no telemetry.

Default server: `https://fivelauncher-sync.5launcher-server.workers.dev`. The env var `FIVELAUNCHER_SYNC_URL` points the launcher at another one, for example `http://127.0.0.1:8787` with `npx wrangler dev`.

How it works:
- **Account**: a nickname, nothing else. The device gets a random token, and the server keeps only its hash. "Another device" gives a 10-minute code that links a second PC to the same account. There is no Discord OAuth and no password.
- **Groups**: create a group from one of your profiles, then share the invite code or the `5launcher://join/<code>` link. Joining creates a new profile, bound to the group, with a free name.
- **Roles**:
  - owner: everything, including promoting members to admin and demoting them back;
  - admin: publishes builds, resolves proposals, removes members;
  - member: follows the group build.

  "New code" invalidates the old invite.
- **Publishing** takes the lock and shared configs of the bound profile and makes a new revision. Publishing is optimistic: if someone published in between, the server answers 409 and the launcher asks you to apply the newer revision first.
- **Applying**: members get a new revision applied automatically, checked on start and every 5 minutes, and then see what changed. Owners and admins are asked first, because they may have unpublished local edits. Every apply takes a "sync" snapshot first, so it can be rolled back.
- **Local configs**: in the config editor of a group profile, "Local file" keeps a whole `.cfg` out of sync, and the `⌂`/`⇄` button next to a setting keeps a single key (graphics, keybinds) yours. Local values are never uploaded and are never overwritten on apply.
- **Presence and pre-game check**: the launcher sends a heartbeat with its build every minute. The member list shows who is online and how their build differs ("Friend2 has MoreCompany 0.0.1 instead of 1.14.0"). "Play" on a group profile first checks whether your build is the group build and whether online friends match it, and offers "Sync and play" or "Play anyway".
- **Voting**: right-click a mod on the Thunderstore tab → "Propose to group ▸". Members vote ▲/▼. An admin approves (installs it into the bound profile, ready to publish) or rejects.
- **Limits on the server**:
  - 60 writes per minute per device;
  - 10 registrations per hour per IP;
  - 10 link-code claims per minute per IP;
  - at most 1000 mods per build;
  - configs: `.cfg` only, 256 KB per file, 2 MB and 300 files per revision;
  - request bodies up to 3 MB.

  The server recomputes the build hash itself and never trusts the client's.

`5launcher://` begins with a digit, which RFC 3986 does not allow in a URL scheme, so the deep-link plugin's URL parser drops such links. Windows still opens them, so the launcher takes the link straight from its command-line arguments: on start, or when a second instance forwards it.

Deploying the server (needs `npx wrangler login` once):

```powershell
cd server
npm install
npx wrangler d1 migrations apply fivelauncher --remote
npx wrangler deploy
```

### Sign-in with Telegram and Discord

Accounts are created through Telegram or Discord: an OAuth authorization-code flow with PKCE that the worker runs (`server/src/oauth.ts`). The launcher asks `POST /v1/auth/start`, opens the returned URL in the browser and polls `POST /v1/auth/poll`; the provider sends the browser to `/v1/auth/<provider>/callback`, where the worker exchanges the code, checks who the user is (Telegram's RS256 ID token against its JWKS; Discord's `/users/@me`) and issues a device token. A device that is already signed in can link a provider to its account the same way, so nickname-only accounts from before keep their groups. A provider shows up in the launcher only when its secrets are set.

Telegram: in @BotFather pick the bot → Login Widget → Allowed URLs, add `https://fivelauncher-sync.5launcher-server.workers.dev/v1/auth/telegram/callback`, then take the Client ID and Client Secret it shows. Discord: in the Developer Portal → the application → OAuth2, add the redirect `https://fivelauncher-sync.5launcher-server.workers.dev/v1/auth/discord/callback` and copy the Client Secret. Then:

```powershell
cd server
npx wrangler secret put TELEGRAM_CLIENT_ID
npx wrangler secret put TELEGRAM_CLIENT_SECRET
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
```

Server tests run on an in-memory D1 stand-in built on `node:sqlite`. They include a cross-check of the build hash against the Rust implementation:

```powershell
cd server
npm test
npm run typecheck
```

CI runs them next to the desktop build.

Checked live against the deployed server. The launcher was one player; a script calling the same API was the second ("Friend2"):
1. Registered "Host", created "Test crew" from `pip (4)`, and published revision #1 with 6 mods and 3 configs.
2. Friend2 joined by code, reported an old MoreCompany, and proposed More_Suits. The member list showed the mismatch, the proposal appeared, and voting ▼ was counted.
3. "Play" opened the pre-game check with "Friend2 has notnotnotswipez-MoreCompany 0.0.1 instead of 1.14.0". It was cancelled; the game was not started.
4. Marked `Edge.cfg` → `General.Test` as local. It appears in `profile.meta.json` under `localKeys`.
5. Friend2 created "Friend crew" with MoreCompany disabled. Opening `5launcher://join/<code>` from Windows brought the launcher to the Group screen with the code filled in. Joining created the "Friend crew" profile and installed the build.
6. Friend2 published revision #2 without MoreCompany. The launcher applied it on its own and showed "− MoreCompany 1.14.0". The group card then showed "matches the group build".
7. Proposed LethalLib to "Friend crew" from the Thunderstore context menu. Friend2 saw the proposal with Host's vote.

## Phase 4 — crash analyzer, Discord, storage, updates

- **Crash analyzer** (Logs tab): reads the profile's `BepInEx/LogOutput.log` and, when it was written in the same session, Unity's `Player.log`. It looks for:
  - plugins that did not load: missing dependencies, incompatibilities, load errors;
  - failed Harmony patches;
  - exceptions;
  - duplicate plugin versions;
  - native Unity crashes and running out of memory.

  Repeated exceptions are grouped (`×N`). Each finding names the likely mod: the log source, or the first stack frame that belongs to an installed mod, matched by Thunderstore name or DLL name. BepInEx, Harmony and Unity frames never take the blame. A finding has a plain-language hint, the original log lines, and "Disable mod". When a game started from the launcher exits with errors, a dialog offers to open the analysis.
- **Game tracking**: after "Play", the launcher waits for `Lethal Company.exe` and follows it until it exits. Play turns into "In game", and the group heartbeat reports `playing`.
- **Discord Rich Presence** (Application ID `1575548471828549755`, on by default, can be turned off in Settings). It shows "In the launcher" or "Playing: <profile>", the mod count, the group, and the time in game, plus a "Get 5Launcher" button. The texts follow the UI language. Everything goes over Discord's local IPC; if Discord is started later, the launcher connects within 15 s.
- **Storage** (Settings): shows the size of the mod cache, the packages that no profile and no snapshot uses, temporary files, and logs. "Clean up unused" deletes only those packages and temporary files. It cannot run at the same time as an install, because both use the shared cache.
- **Updates**: Tauri updater with signed update files. The launcher checks `releases/latest/download/latest.json` 5 s after start and from Settings → "Check for updates", then downloads with a progress bar and restarts.

### Releasing

1. Bump the version in `desktop/package.json`, `desktop/src-tauri/Cargo.toml` and `desktop/src-tauri/tauri.conf.json`.
2. Write what changed in `docs/release-notes.md` (it becomes the release text and the notes in the update dialog).
3. Commit, then `git tag vX.Y.Z` and `git push --tags`.
4. `.github/workflows/release.yml` builds the NSIS `.exe` and the `.msi`, signs the update files, and uploads everything with `latest.json` to a **draft** release. The draft becomes visible to the launcher once it is published.

The updater signing key is `%USERPROFILE%\.tauri\5launcher.key`, and its password is in `5launcher.key.password` next to it. Both are also stored as the GitHub secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and neither is in the repository. **Back the key up**: without it, installed launchers can never receive another update. Only the public key is in `tauri.conf.json`.

The installers are not code-signed, so Windows SmartScreen warns on first run. The user guide for friends is in [docs/FRIENDS.md](FRIENDS.md).

Checked live:
- On a real BepInEx log the analyzer reports "No errors found". On a log with a missing dependency, a repeated `NullReferenceException` inside MoreCompany, and a skipped duplicate, it shows 3 findings, `×2`, and MoreCompany as the culprit.
- Launched `pip`: the button switched to "In game" 2 s later. After the game was closed, the launcher logged the exit and the button came back.
- Discord: the launcher connected and Discord accepted the activity with no error reply (the reply is now read and logged).
- Settings show 9 cached packages and 0 unused. Cleaning is covered by a unit test (`cache::tests`), so the real cache was not touched.
- Updater, end to end. Built `0.0.9` locally with the same key, installed it with its NSIS installer, and started it:
  - 5 s after start it offered "Version 0.1.0 is available" from the published release;
  - "Update and restart" downloaded the signed `setup.exe`, ran it in passive mode, and restarted into `0.1.0`;
  - "Check for updates" then said the launcher is up to date.

  Note for testing from inside the Claude desktop app: it is an MSIX package, so programs started from its shell see a virtualized `%LOCALAPPDATA%`. An installer started that way lands in the package's `LocalCache`, where the updater cannot find its own path (os error 3). Install through Explorer to test it for real.

## After v0.1.0

- **Trending sorts** ("This week", "This month"): each listing refresh stores the download counts that moved, one row per package and day, in `download_history`. Package names are interned in `history_names`. 31 days are kept plus one baseline row per package. Growth is current downloads minus the newest snapshot at or before the period start. Until the history reaches that far back, the sort falls back to recently updated mods by total downloads and says so. Worst case (40% of 52k packages moving daily) is ~14 MB a month. The same change fixed `PRAGMA incremental_vacuum`, which had been stepped once, so the database used to grow to twice its size.
- **Group feed**: the server table `events` keeps the last 500 events per group. Each event is written in the same D1 batch as the change it describes, and a published revision carries its diff. The presence heartbeat returns the unread count (events by others after `seenEvent`), so the badge costs no extra requests.
- **Liquid Glass UI**: three themes on CSS variables (console, white, black) and Lucide icons. Springs come from Motion and follow the system "reduce motion" setting unless *Full animations* is on.
  - Large panes get per-size SVG refraction in `backdrop-filter` (`lib/refraction.tsx`). Lists use cheap `.glass-card` without blur.
  - The custom title bar has macOS-style lights; `decorations: false` plus the DWM shadow keeps resizing, snapping and Alt+F4 working.
  - Mica is opt-in, because a transparent WebView2 stops applying `backdrop-filter`.
- **5Launcher Companion** (`companion/`, C#): a BepInEx plugin built against `LethalCompany.GameLibs.Steam` and `BepInEx.Core` from NuGet. No game files are in the repo.
  - It writes `BepInEx/5launcher/status.json` (Steam lobby, joinable, in round, members) every 5 s. The launcher sends that with the presence heartbeat, every 15 s while playing.
  - "Join" syncs the build, writes `join.json` and starts the game. From the main menu the mod calls the game's own `LobbySlot.JoinLobbyAfterVerifying`, which checks version, landed ship and a full lobby. The game's refusal text, caught from `MenuManager.SetLoadingScreen`, goes back to the launcher through `join-result.json`.
  - The plugin is client-only and does not touch gameplay. The launcher installs it into group profiles on launch, from the bundled resource, so it updates together with the launcher.
  - Building needs the .NET 8 SDK: `dotnet build companion -c Release` copies the DLL into `desktop/src-tauri/resources/companion/`, which the Tauri build requires.
