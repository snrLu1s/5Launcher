<p align="center">
  <img src="docs/media/icon.png" width="96" alt="">
</p>

<h1 align="center">5Launcher</h1>

<p align="center">
  A mod launcher for Lethal Company that keeps your whole crew on the same build.<br>
  <a href="https://github.com/snrLu1s/5Launcher/releases/latest"><b>Download for Windows</b></a>
</p>

![Home](docs/media/home.jpg)

## Why another mod manager

r2modman and Gale are good at installing mods. The trouble starts when four people want to play together: someone sends a profile code, someone else has an older version of one mod, a third friend crashes on landing, and half an hour goes into comparing mod lists.

5Launcher is built around the group. One person puts the build together and publishes it; everyone else gets it automatically, configs included. Before you play, the launcher checks that you and your friends really have the same thing. And when a friend is hosting, you join their lobby with one click.

## What it does

**Profiles and mods.** As many profiles as you like, each with its own BepInEx. Mods come from Thunderstore with their dependencies and update with one click. Every install and update takes a snapshot first, so rolling back takes a couple of seconds.

**Thunderstore built in.** Fast search over every Lethal Company mod, categories, and a "trending this week" sort that the launcher works out itself. Mods you already have are marked as installed, disabled or out of date.

![Thunderstore](docs/media/browse.jpg)

**Groups.**
- Invite friends with a code or a `5launcher://join/…` link.
- Owners and admins publish the build; members get it applied on their own and see what changed.
- A feed of who published what, who joined, and which mods were proposed; members vote on proposals.
- Graphics and key bindings can stay yours: mark a config value as local and it is never synced.

![Group](docs/media/group.jpg)

**Join a friend in one click.** When someone in your group is hosting, a Join button appears next to them. The launcher syncs your build, starts the game, and you land in their lobby from the main menu. A tiny helper mod, 5Launcher Companion, does the joining. It installs itself, does not change gameplay, and nobody else in the lobby needs it.

**Checks before playing.** If your build or an online friend's build differs from the group's, the launcher says so before the game starts, not after the first crash.

**Crash reports in plain words.** After a crash the launcher reads the logs and tells you what happened and which mod is the likely culprit.

**Also:**
- import and export r2modman profiles (codes and `.r2z` files);
- a config editor with sliders and switches;
- play time per profile and with friends;
- Discord status;
- four themes, from a glassy console look to a flat minimal one;
- the launcher updates itself.

## Install

1. Download `5Launcher_…_x64-setup.exe` from the [latest release](https://github.com/snrLu1s/5Launcher/releases/latest).
2. Run it. The installer is not signed with a paid certificate, so Windows SmartScreen may say **"Windows protected your PC"**. Click **More info → Run anyway**. No admin rights are needed; it installs for your user only.
3. Lethal Company has to be installed through Steam. The launcher finds it on its own; if it does not, pick the game folder in **Settings**.

## Play with friends

1. Click your name at the bottom left (or open **Group**) and sign in with **Discord** or **Telegram**. The browser opens, you confirm, and you are back in the launcher. No passwords.
2. One of you creates a group from a profile: **Group → Create group**. Copy the invite code or link and send it to your friends.
3. Friends paste the code in **Group → Join by code**, or just open the link. The launcher creates the group's profile and downloads every mod.
4. Press **Play**. When someone publishes a new build, everyone else gets it on their next start.

Already signed in on another PC? Open **Group → Another device** there and enter the code on the new PC.

## FAQ

**The game starts without mods when I launch it from Steam.**
That is on purpose. The launcher does not modify the game: next to it sits only a disabled loader, and mods load only when you start the game from the launcher. Starting from Steam always gives you the vanilla game.

**Does it work with r2modman and Gale?**
Yes. Profile codes and `.r2z` files work both ways. The launchers keep their profiles in separate folders and do not get in each other's way.

**My mods are gone.**
Check that the right profile is selected: every profile has its own mods. If you are in a group, an admin may have published a new build. The group feed shows what changed, and the **Snapshots** tab brings back any earlier state.

**Sync is unavailable.**
The sync server runs on a free plan. If it is out of reach or over its daily limit, the launcher says so once and carries on: profiles, mods and playing all work offline, and groups catch up when the server is back.

**How do I uninstall it completely?**
1. In **Settings**, click "Remove Doorstop from the game folder".
2. If you have an account, delete it in **Settings → Account**.
3. Uninstall 5Launcher in Windows Settings → Apps.
4. Delete `%APPDATA%\dev.fivelauncher.app` (profiles, mods and cache).

## Privacy

The sync server stores only what a group needs to agree on a build:
- your Discord or Telegram account id, name and avatar, and the nickname you pick;
- the groups you are in and your role;
- the build of each group profile: mod names, versions and file hashes, plus shared `.cfg` files;
- presence: online, in game, the Steam lobby you are in, and which build you have;
- proposals, votes, the group feed, and play time on group profiles.

It does not store passwords (there are none), mods (everyone downloads them straight from Thunderstore), your local profiles, or anything about your PC. There is no telemetry and no analytics.

**Delete your account** in **Settings → Account → Delete account**. It removes your account and its data from the server: linked Discord and Telegram, memberships, presence and play time. Groups where you were alone go too; shared groups pass to another member. Your profiles and mods on your PC are not touched.

## Disclaimer

5Launcher is an unofficial fan project. It is not affiliated with or endorsed by Zeekerss, Lethal Company or Thunderstore. Mods are downloaded directly from [Thunderstore](https://thunderstore.io/c/lethal-company/) and belong to their authors.

## License

[MIT](LICENSE). Developer notes (architecture, building, tests, deploying the server, releases) are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
