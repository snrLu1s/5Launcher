<p align="center">
  <img src="docs/media/icon.png" width="96" alt="">
</p>

<h1 align="center">5Launcher</h1>

<p align="center">
  A mod launcher for Lethal Company: one mod setup for your whole group of friends.<br>
  <a href="https://github.com/snrLu1s/5Launcher/releases/latest"><b>Download for Windows</b></a> · <a href="README.md">Русский</a>
</p>

![Profile mods](docs/media/mods.jpg)

## Why

Playing modded with four people usually means passing r2modman codes around, finding out who has which version, and figuring out why one of you keeps crashing. In 5Launcher one person puts the setup together and publishes it to the group. Everyone else gets it installed on their own, configs included. Before you play, the launcher checks that everyone has the same thing, and then you just play.

## What it does

**Profiles and mods.** As many profiles as you like, each with its own BepInEx. Mods install from Thunderstore with their dependencies and update in one click, with the changelog shown. A snapshot is taken before every install and update, so rolling back takes seconds.

**Thunderstore built in.** Fast search across every mod, categories, and sorts including "Popular this week" and "this month": the launcher works out what people are downloading right now.

![Thunderstore](docs/media/browse.jpg)

**Groups of friends.**
- Join with a code or a `5launcher://join/…` link.
- Admins publish the setup; everyone else gets it applied automatically and sees what changed.
- An activity feed shows who published what, who joined, and which mods were proposed.
- Vote on mods.
- Your own graphics and keybind settings can stay yours and are not synced.

![Group and feed](docs/media/group.jpg)

**Join a friend in one click.** When a friend is hosting, a "Join" button appears next to them. The launcher syncs the setup, starts the game, and you join their lobby from the main menu. A small helper mod, 5Launcher Companion, does this: it installs itself, changes nothing in gameplay, and the others in the lobby don't need it.

**Pre-game check.** If your setup or an online friend's differs from the group's, the launcher tells you before the game starts.

**Crash analysis.** After a crash the launcher reads the logs and explains in plain words what happened and which mod is most likely at fault. You can disable that mod in one click.

![Crash analysis](docs/media/logs.jpg)

**Also:**
- r2modman profile import and export (codes and `.r2z` files);
- a config editor with sliders and switches;
- Discord status;
- three themes;
- automatic updates of the launcher itself.

## Install

1. Download `5Launcher_…_x64-setup.exe` from the [release page](https://github.com/snrLu1s/5Launcher/releases/latest).
2. Run it. The installer isn't signed with a paid certificate, so Windows may show **"Windows protected your PC"**: click **"More info"** → **"Run anyway"**. No admin rights needed.
3. On the **Group** tab enter a nickname, paste your friend's invite code and click **Join**. The launcher creates the profile and downloads the mods.
4. Click **Play**.

Lethal Company must be installed through Steam. A step-by-step guide for friends (in Russian) is in [docs/FRIENDS.md](docs/FRIENDS.md).

## FAQ

**Why does the game start without mods from Steam?**
On purpose. The launcher never modifies game files: only a switched-off loader sits next to the game, and mods load only when you start from the launcher. A normal Steam launch always stays vanilla.

**Does it work with r2modman and Gale?**
Yes. Profile codes and `.r2z` files work both ways: import a profile from r2modman, or give a code to a friend who uses r2modman. The launchers keep their profiles in separate folders and don't get in each other's way.

**Where did my mods go?**
Check that the right profile is selected on the left; each profile has its own mods. If you're in a group, an admin may have updated the setup. The group feed shows what changed, and the Snapshots tab brings back any earlier state.

**How do I remove the launcher completely?**
1. In **Settings**, click "Remove Doorstop from the game folder".
2. Uninstall 5Launcher in Settings → Apps.
3. Delete `%APPDATA%\dev.fivelauncher.app`, which holds your profiles, mods and cache.

After that nothing is left behind.

## For developers

The stack, architecture, sync server and release process are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
