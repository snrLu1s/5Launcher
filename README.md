# 5Launcher

Mod launcher for Lethal Company with Thunderstore profiles and (soon) build syncing inside a group of friends.

- `desktop/` — Tauri 2 app (Rust backend in `src-tauri`, React + TypeScript + Tailwind frontend in `src`)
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
