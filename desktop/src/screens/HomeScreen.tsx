import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpCircle,
  ChevronDown,
  CircleAlert,
  Download,
  EllipsisVertical,
  FolderPlus,
  Import,
  Play,
  Plus,
  RefreshCcw,
  Search,
  TrendingUp,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { syncApi } from "../api/sync";
import type { Account, GroupDetails, GroupSummary, MemberState, Profile } from "../api/types";
import { contextMenuHandler, type MenuItem, useContextMenu } from "../components/ContextMenu";
import { promptText } from "../components/Dialogs";
import { describe } from "../components/GroupFeed";
import { openImport } from "../components/ImportDialog";
import { requestInstall } from "../components/InstallDialog";
import { ProfileCover } from "../components/ProfileCover";
import { SyncDownNote } from "../components/Toast";
import { UserAvatar } from "../components/AccountDialog";
import { useProfileMenu, useProfiles } from "../components/Sidebar";
import { Button, Icon, ModIcon, Notice, Tag } from "../components/ui";
import { profileActions, refreshProfiles } from "../lib/actions";
import { errorText, isCancelled } from "../lib/errors";
import { formatCount, formatDuration, formatRelative } from "../lib/format";
import { useGame } from "../lib/game";
import { runJob } from "../lib/jobs";
import { type Badges, type LibrarySort, newFolder, sortProfiles, useBadges, useLibrary, useProfileGroups } from "../lib/library";
import { joinFriend, lobbyBlocker } from "../lib/quickJoin";
import { useAccount } from "../lib/sync";
import { useUi } from "../stores/ui";

const JUMP_IN = 3;
const TRENDING = 4;
/** Libraries trend because everything depends on them; nobody picks one to play with. */
const TRENDING_POOL = 24;
const isLibrary = (categories: string[]) => categories.some((category) => /librar/i.test(category));
const NEW_FOR = 3 * 24 * 3600;

const isNew = (profile: Profile) => !profile.playtime.lastPlayed && Date.now() / 1000 - profile.createdAt < NEW_FOR;

/** Live presence per group, shared with the group screen through the same query key. */
function usePresence(groups: GroupSummary[]) {
  const results = useQueries({
    queries: groups.map((group) => ({ queryKey: ["presence", group.id], queryFn: () => syncApi.presence(group.id), staleTime: 60_000, refetchInterval: 5 * 60_000 })),
  });
  return (groupId: string | null): MemberState[] => results[groups.findIndex((group) => group.id === groupId)]?.data ?? [];
}

export function HomeScreen() {
  const profiles = useProfiles().data ?? [];
  const account = useAccount().data ?? null;
  const groups = account?.groups ?? [];
  const presence = usePresence(groups);
  const badges = useBadges(profiles);

  return (
    <div className="flex min-h-full">
      <div className="min-w-0 flex-1 space-y-6 px-5 py-4">
        <JumpIn profiles={profiles} account={account} presence={presence} badges={badges} />
        <Trending />
        <Library profiles={profiles} badges={badges} />
      </div>
      <aside className="home-side w-72 shrink-0 border-l border-line px-4 py-4 max-[1250px]:hidden">
        <SyncDownNote />
        <Friends account={account} presence={presence} />
      </aside>
    </div>
  );
}

function SectionHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <h2 className="flex-1 text-[17px] font-bold text-ink">{title}</h2>
      {children}
    </div>
  );
}

/** Small marks that lead to where the problem is fixed. */
function BadgeRow({ profile, badges }: { profile: Profile; badges: Badges }) {
  const { t } = useTranslation();
  const { setScreen, setProfileId } = useUi();
  const go = (screen: "mods" | "logs" | "group") => (event: React.MouseEvent) => {
    event.stopPropagation();
    setProfileId(profile.id);
    setScreen(screen);
  };
  return (
    <>
      {badges.updates > 0 && (
        <button onClick={go("mods")} title={t("home.updatesHint")}>
          <Tag tone="signal">
            <Icon icon={ArrowUpCircle} size={10} />
            {t("home.updates", { count: badges.updates })}
          </Tag>
        </button>
      )}
      {badges.crashed && (
        <button onClick={go("logs")} title={t("home.crashedHint")}>
          <Tag tone="alarm">
            <Icon icon={CircleAlert} size={10} />
            {t("home.crashed")}
          </Tag>
        </button>
      )}
      {badges.outOfSync && (
        <button onClick={go("group")} title={t("home.outOfSyncHint")}>
          <Tag tone="alarm">
            <Icon icon={RefreshCcw} size={10} />
            {t("home.outOfSync")}
          </Tag>
        </button>
      )}
    </>
  );
}

function metaLine(profile: Profile, group: GroupSummary | null, t: TFunction) {
  const parts = [t("profiles.mods", { count: profile.modCount })];
  if (group && profile.appliedRev > 0) parts.push(t("home.build", { rev: profile.appliedRev }));
  parts.push(profile.playtime.lastPlayed ? t("home.played", { when: formatRelative(profile.playtime.lastPlayed) }) : t("home.neverPlayed"));
  if (profile.playtime.seconds >= 60) parts.push(t("home.playedFor", { time: formatDuration(profile.playtime.seconds) }));
  return parts.join(" · ");
}

function JumpIn({
  profiles,
  account,
  presence,
  badges,
}: {
  profiles: Profile[];
  account: Account | null;
  presence: (groupId: string | null) => MemberState[];
  badges: (profile: Profile) => Badges;
}) {
  const { t } = useTranslation();
  const recent = sortProfiles(profiles, "lastPlayed").slice(0, JUMP_IN);
  if (recent.length === 0) return <Notice icon={Play} text={t("home.noProfiles")} />;
  return (
    <section>
      <SectionHead title={t("home.jumpIn")} />
      <div className="space-y-1.5">
        {recent.map((profile) => (
          <JumpRow key={profile.id} profile={profile} account={account} members={presence(profile.groupId)} badges={badges(profile)} />
        ))}
      </div>
    </section>
  );
}

function JumpRow({ profile, account, members, badges }: { profile: Profile; account: Account | null; members: MemberState[]; badges: Badges }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const groupOf = useProfileGroups();
  const menu = useProfileMenu();
  const run = useGame((state) => state.run);
  const { setProfileId, setScreen } = useUi();
  const group = groupOf(profile);
  const host = members.find((member) => member.online && member.lobby?.host && member.userId !== account?.userId);
  const blocker = host?.lobby ? lobbyBlocker(host.lobby) : null;

  return (
    <div
      onContextMenu={menu(profile)}
      onDoubleClick={() => profileActions.launch(profile.id)}
      className="glass-card flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5"
    >
      <button
        onClick={() => {
          setProfileId(profile.id);
          setScreen("mods");
        }}
      >
        <ProfileCover profile={profile} size={44} />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[14.5px] font-semibold text-ink">{profile.name}</span>
          {group && <Tag tone="signal">{t("home.group")}</Tag>}
          {isNew(profile) && <Tag tone="phosphor">{t("home.new")}</Tag>}
          <BadgeRow profile={profile} badges={badges} />
        </div>
        <div className="mt-0.5 truncate text-xs text-ink-dim">{metaLine(profile, group, t)}</div>
      </div>
      {host?.lobby && group && (
        <>
          <span className="hidden items-center gap-1.5 text-xs text-phosphor md:flex">
            <span className="h-1.5 w-1.5 rounded-full bg-phosphor" />
            {t("home.hosting", { name: host.nickname })}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!!blocker || !!run}
            title={blocker ?? undefined}
            onClick={() => joinFriend(queryClient, group.id, group.name, profile.id, host.lobby!, host.nickname)}
          >
            {t("home.join")}
          </Button>
        </>
      )}
      <Button size="sm" variant={host ? "ghost" : "primary"} icon={Play} disabled={!!run} onClick={() => profileActions.launch(profile.id)} className="min-w-20">
        {t("play.play")}
      </Button>
      <button
        onClick={menu(profile)}
        aria-label={t("home.more")}
        className="flex h-7 w-6 items-center justify-center rounded-[var(--radius-btn)] text-ink-faint hover:bg-panel-hover hover:text-ink"
      >
        <Icon icon={EllipsisVertical} size={15} />
      </button>
    </div>
  );
}

function Trending() {
  const { t } = useTranslation();
  const { profileId, openBrowse } = useUi();
  const profiles = useProfiles().data ?? [];
  const trending = useQuery({
    queryKey: ["trending"],
    queryFn: () =>
      api.searchPackages({ text: "", categories: [], sort: "trendingWeek", includeDeprecated: false, includeNsfw: false, offset: 0, limit: TRENDING_POOL }),
    staleTime: 10 * 60_000,
  });
  const mods = useQuery({ queryKey: ["profileMods", profileId], queryFn: () => api.profileMods(profileId!), enabled: !!profileId });
  const installed = new Set((mods.data ?? []).map((mod) => mod.id.toLowerCase()));
  const items = (trending.data?.items ?? []).filter((item) => !isLibrary(item.categories) && !item.fullName.startsWith("BepInEx-")).slice(0, TRENDING);
  const historyPending = trending.data?.historyPending ?? false;
  if (items.length === 0) return null;

  const chooseProfile = (fullName: string) => (event: React.MouseEvent) => {
    event.stopPropagation();
    const ordered = [...profiles].sort((a, b) => Number(b.id === profileId) - Number(a.id === profileId));
    const choices: MenuItem[] = ordered.map((profile) => ({ label: profile.name, onSelect: () => requestInstall(profile.id, [{ id: fullName }]) }));
    useContextMenu.getState().open(event.clientX, event.clientY, choices);
  };

  return (
    <section>
      <SectionHead title={t("home.trending")}>
        {historyPending && <span className="text-[11px] text-ink-faint">{t("home.historyPending")}</span>}
        <button className="text-xs text-signal hover:underline" onClick={() => openBrowse("trendingWeek")}>
          {t("home.seeAll")}
        </button>
      </SectionHead>
      <div className="grid grid-cols-2 gap-1.5 2xl:grid-cols-4">
        {items.map((item) => (
          <div
            key={item.fullName}
            role="button"
            tabIndex={0}
            onClick={() => openBrowse("trendingWeek", item.fullName)}
            onKeyDown={(event) => event.key === "Enter" && openBrowse("trendingWeek", item.fullName)}
            className="glass-card flex items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 transition-colors hover:bg-panel-hover"
          >
            <ModIcon src={item.icon} size={36} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold text-ink">{item.name}</div>
              <div className="flex items-center gap-1 text-[11px] text-phosphor-dim">
                <Icon icon={TrendingUp} size={11} />
                {item.growth ? t("home.thisWeek", { count: formatCount(item.growth) }) : t("home.downloads", { count: formatCount(item.downloads) })}
              </div>
            </div>
            {installed.has(item.fullName.toLowerCase()) ? (
              <Tag tone="phosphor">{t("home.installed")}</Tag>
            ) : (
              <Button size="sm" icon={Download} onClick={chooseProfile(item.fullName)} disabled={profiles.length === 0}>
                {t("home.install")}
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

const SORTS: LibrarySort[] = ["lastPlayed", "name", "mods", "playtime"];

function Library({ profiles, badges }: { profiles: Profile[]; badges: (profile: Profile) => Badges }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { setProfileId, setScreen, showToast } = useUi();
  const library = useLibrary();
  const [query, setQuery] = useState("");
  const drag = useProfileDrag();

  const shown = sortProfiles(profiles, library.sort).filter((profile) => profile.name.toLowerCase().includes(query.trim().toLowerCase()));
  const folderIds = new Set(library.folders.map((folder) => folder.id));
  const inFolder = (folderId: string | null) =>
    shown.filter((profile) => {
      const placed = library.placement[profile.id];
      return folderId ? placed === folderId : !placed || !folderIds.has(placed);
    });

  const create = async () => {
    const name = await promptText({ title: t("profiles.new"), label: t("profiles.namePlaceholder"), confirmLabel: t("library.create") });
    if (!name) return;
    try {
      const profile = await api.createProfile(name);
      setProfileId(profile.id);
      await queryClient.invalidateQueries({ queryKey: ["profiles"] });
      await runJob(t("profiles.installingLoader"), (jobId) => api.installMods(profile.id, [], jobId));
    } catch (error) {
      if (!isCancelled(error)) showToast(errorText(error));
    } finally {
      refreshProfiles(queryClient);
    }
  };

  const open = (profile: Profile) => {
    setProfileId(profile.id);
    setScreen("mods");
    api.setActiveProfile(profile.id).catch(() => {});
  };

  const grid = (list: Profile[]) => (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-2">
      {list.map((profile) => (
        <LibraryCard key={profile.id} profile={profile} badges={badges(profile)} onOpen={() => open(profile)} drag={drag} />
      ))}
    </div>
  );

  return (
    <section>
      <SectionHead title={t("home.library")} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Icon icon={Search} size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("home.searchProfiles")}
            className="h-8 w-full border border-line-bright pl-8 pr-3 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-signal"
          />
        </div>
        <select
          value={library.sort}
          onChange={(event) => library.setSort(event.target.value as LibrarySort)}
          className="h-8 border border-line-bright px-2 text-xs text-ink-dim outline-none focus:border-signal"
        >
          {SORTS.map((sort) => (
            <option key={sort} value={sort}>
              {t(`library.sort.${sort}`)}
            </option>
          ))}
        </select>
        <Button icon={FolderPlus} onClick={newFolder}>
          {t("library.folder")}
        </Button>
        <Button icon={Import} onClick={openImport}>
          {t("import.button")}
        </Button>
        <Button variant="primary" icon={Plus} onClick={create}>
          {t("home.newProfile")}
        </Button>
      </div>

      <div className="space-y-3">
        {library.folders.map((folder) => {
          const list = inFolder(folder.id);
          return (
            <div key={folder.id} data-folder={folder.id} className={`rounded-[var(--radius-md)] ${drag.over === folder.id ? "bg-signal/8 outline outline-1 outline-signal/50" : ""}`}>
              <button
                onClick={() => library.toggleFolder(folder.id)}
                onContextMenu={contextMenuHandler(() => folderMenu(folder.id, folder.name, t))}
                className="mb-1.5 flex w-full items-center gap-1.5 py-1 text-left text-xs font-semibold uppercase tracking-wider text-ink-dim hover:text-ink"
              >
                <Icon icon={ChevronDown} size={13} className={`transition-transform ${folder.collapsed ? "-rotate-90" : ""}`} />
                {folder.name}
                <span className="font-normal text-ink-faint">{list.length}</span>
              </button>
              {!folder.collapsed && (list.length ? grid(list) : <p className="px-5 pb-2 text-xs text-ink-faint">{t("library.emptyFolder")}</p>)}
            </div>
          );
        })}
        <div data-folder="" className={`min-h-16 rounded-[var(--radius-md)] ${drag.over === "" ? "bg-signal/8 outline outline-1 outline-signal/50" : ""}`}>
          {grid(inFolder(null))}
        </div>
      </div>
      {drag.ghost}
    </section>
  );
}

function folderMenu(id: string, name: string, t: TFunction): MenuItem[] {
  const library = useLibrary.getState();
  return [
    {
      label: t("library.rename"),
      onSelect: async () => {
        const next = await promptText({ title: t("library.rename"), label: t("library.folderName"), value: name, confirmLabel: t("common.ok") });
        if (next) library.renameFolder(id, next);
      },
    },
    { label: t("library.moveUp"), onSelect: () => library.moveFolder(id, -1) },
    { label: t("library.moveDown"), onSelect: () => library.moveFolder(id, 1) },
    { separator: true },
    { label: t("library.deleteFolder"), danger: true, onSelect: () => library.removeFolder(id) },
  ];
}

interface Drag {
  over: string | null;
  start: (profile: Profile, event: React.PointerEvent) => void;
  /** True right after a drag, so the click that ends it does not open the profile. */
  moved: () => boolean;
  ghost: React.ReactNode;
}

/**
 * Pointer-driven dragging of profile cards onto folders. The webview's own drag and drop is taken
 * by file drops, so this follows the pointer itself and finds the folder under it on release.
 */
function useProfileDrag(): Drag {
  const [dragging, setDragging] = useState<{ profile: Profile; x: number; y: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const moved = useRef(false);
  const pending = useRef<{ profile: Profile; x: number; y: number } | null>(null);

  useEffect(() => {
    const folderAt = (x: number, y: number) => {
      const element = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-folder]");
      return element ? (element.dataset.folder ?? null) : null;
    };
    const move = (event: PointerEvent) => {
      const start = pending.current;
      if (!start) return;
      if (!moved.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
      moved.current = true;
      setDragging({ profile: start.profile, x: event.clientX, y: event.clientY });
      setOver(folderAt(event.clientX, event.clientY));
    };
    const up = (event: PointerEvent) => {
      const start = pending.current;
      pending.current = null;
      if (start && moved.current) {
        const folder = folderAt(event.clientX, event.clientY);
        if (folder !== null) useLibrary.getState().place(start.profile.id, folder || null);
      }
      setDragging(null);
      setOver(null);
      setTimeout(() => (moved.current = false), 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  return {
    over,
    start: (profile, event) => {
      if (event.button !== 0) return;
      pending.current = { profile, x: event.clientX, y: event.clientY };
    },
    moved: () => moved.current,
    ghost: dragging && (
      <div
        className="glass-strong pointer-events-none fixed z-[70] flex items-center gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-sm text-ink"
        style={{ left: dragging.x + 10, top: dragging.y + 10 }}
      >
        <ProfileCover profile={dragging.profile} size={24} />
        {dragging.profile.name}
      </div>
    ),
  };
}

function LibraryCard({ profile, badges, onOpen, drag }: { profile: Profile; badges: Badges; onOpen: () => void; drag: Drag }) {
  const { t } = useTranslation();
  const groupOf = useProfileGroups();
  const menu = useProfileMenu();
  const group = groupOf(profile);
  const parts = [t("profiles.mods", { count: profile.modCount })];
  if (group) parts.push(t("home.groupLower"));
  if (profile.playtime.seconds >= 60) parts.push(formatDuration(profile.playtime.seconds));

  return (
    <div
      role="button"
      tabIndex={0}
      onPointerDown={(event) => drag.start(profile, event)}
      onClick={() => !drag.moved() && onOpen()}
      onKeyDown={(event) => event.key === "Enter" && onOpen()}
      onContextMenu={menu(profile)}
      className="glass-card touch-none select-none rounded-[var(--radius-md)] p-2 transition-colors hover:bg-panel-hover"
    >
      <ProfileCover profile={profile} size="fill" />
      <div className="mt-1.5 truncate text-[13px] font-semibold text-ink">{profile.name}</div>
      <div className="truncate text-[11px] text-ink-dim">{parts.join(" · ")}</div>
      {(badges.updates > 0 || badges.crashed || badges.outOfSync) && (
        <div className="mt-1 flex flex-wrap gap-1">
          <BadgeRow profile={profile} badges={badges} />
        </div>
      )}
    </div>
  );
}

type FriendState = "hosting" | "lobby" | "game" | "launcher" | "offline";

function friendState(member: MemberState | undefined): FriendState {
  if (!member?.online) return "offline";
  if (member.lobby?.host) return "hosting";
  if (member.lobby) return "lobby";
  return member.status === "playing" ? "game" : "launcher";
}

const ORDER: Record<FriendState, number> = { hosting: 0, lobby: 1, game: 2, launcher: 3, offline: 4 };

function Friends({ account, presence }: { account: Account | null; presence: (groupId: string | null) => MemberState[] }) {
  const { t } = useTranslation();
  const setScreen = useUi((state) => state.setScreen);
  const groups = account?.groups ?? [];
  const details = useQueries({
    queries: groups.map((group) => ({ queryKey: ["group", group.id], queryFn: () => syncApi.group(group.id), staleTime: 60_000 })),
  });

  if (!account || groups.length === 0) {
    return (
      <div className="text-sm">
        <h2 className="mb-1 text-[15px] font-bold text-ink">{t("home.playTogether")}</h2>
        <p className="mb-3 text-xs text-ink-dim">{t("home.playTogetherHint")}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="primary" onClick={() => setScreen("group")}>
            {t("home.createGroup")}
          </Button>
          <Button size="sm" onClick={() => setScreen("group")}>
            {t("home.joinByCode")}
          </Button>
        </div>
      </div>
    );
  }

  const online = groups.reduce((sum, group) => sum + presence(group.id).filter((m) => m.online && m.userId !== account.userId).length, 0);
  return (
    <div className="flex h-full flex-col">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-[15px] font-bold text-ink">{t("home.friends")}</h2>
        <span className="text-xs text-ink-faint">{t("home.online", { count: online })}</span>
      </div>
      <div className="space-y-3">
        {groups.map((group, index) => (
          <FriendList key={group.id} group={group} details={details[index]?.data} members={presence(group.id)} me={account.userId} showName={groups.length > 1} />
        ))}
      </div>
      <RecentEvents groupId={groups[0].id} />
      <div className="mt-auto pt-4">
        <Button className="w-full" onClick={() => setScreen("group")}>
          {t("home.invite")}
        </Button>
      </div>
    </div>
  );
}

function FriendList({ group, details, members, me, showName }: { group: GroupSummary; details: GroupDetails | undefined; members: MemberState[]; me: string; showName: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const run = useGame((state) => state.run);
  const byUser = new Map(members.map((member) => [member.userId, member]));
  const people = (details?.group.members ?? []).filter((member) => member.userId !== me);
  const sorted = [...people].sort((a, b) => ORDER[friendState(byUser.get(a.userId))] - ORDER[friendState(byUser.get(b.userId))]);
  const hostOf = (lobbyId: string) => members.find((member) => member.lobby?.id === lobbyId && member.lobby.host)?.nickname;

  return (
    <div>
      {showName && <div className="mb-1 text-[11px] uppercase tracking-wider text-ink-faint">{group.name}</div>}
      {sorted.length === 0 && <p className="text-xs text-ink-faint">{t("home.aloneInGroup")}</p>}
      <div className="space-y-0.5">
        {sorted.map((person) => {
          const member = byUser.get(person.userId);
          const state = friendState(member);
          const lobby = member?.lobby;
          const text =
            state === "hosting"
              ? t("home.stateHosting", { group: group.name, members: lobby!.members, max: lobby!.max })
              : state === "lobby"
                ? hostOf(lobby!.id)
                  ? t("home.stateInLobbyOf", { name: hostOf(lobby!.id) })
                  : t("home.stateInLobby")
                : state === "game"
                  ? t("home.stateInGame")
                  : state === "launcher"
                    ? t("home.stateInLauncher")
                    : member
                      ? t("home.stateOfflineSince", { when: formatRelative(member.updatedAt) })
                      : t("home.stateOffline");
          const outOfSync = state !== "offline" && member && !member.matchesBuild;
          const tone = state === "offline" ? "text-ink-faint" : outOfSync ? "text-signal" : "text-phosphor";
          const blocker = lobby ? lobbyBlocker(lobby) : null;
          return (
            <div key={person.userId} className={`flex items-center gap-2.5 rounded-[var(--radius-md)] px-2 py-1.5 ${state === "hosting" ? "bg-signal/8" : ""}`}>
              <div className={state === "offline" ? "opacity-50" : ""}>
                <UserAvatar name={person.nickname} src={person.avatar} size={32} />
              </div>
              <div className="min-w-0 flex-1">
                <div className={`truncate text-[13px] font-semibold ${state === "offline" ? "text-ink-dim" : "text-ink"}`}>{person.nickname}</div>
                <div className={`truncate text-[11px] ${tone}`}>
                  {text}
                  {outOfSync ? ` · ${t("home.stateOutOfSync")}` : ""}
                </div>
              </div>
              {state === "hosting" && lobby && details?.profileId && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!!blocker || !!run}
                  title={blocker ?? undefined}
                  onClick={() => joinFriend(queryClient, group.id, group.name, details.profileId!, lobby, person.nickname)}
                >
                  {t("home.join")}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RecentEvents({ groupId }: { groupId: string }) {
  const { t } = useTranslation();
  const setScreen = useUi((state) => state.setScreen);
  const events = useQuery({ queryKey: ["homeEvents", groupId], queryFn: () => syncApi.events(groupId, null), staleTime: 60_000 });
  const recent = (events.data ?? []).slice(0, 3);
  if (recent.length === 0) return null;
  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="mb-1.5 text-[11px] uppercase tracking-wider text-ink-faint">{t("home.recent")}</div>
      <ul className="space-y-2">
        {recent.map((event) => (
          <li key={event.id} className="text-xs leading-snug">
            <span className="font-semibold text-ink">{event.actor || t("feed.someone")}</span> <span className="text-ink-dim">{describe(event, t)}</span>
            <div className="text-[11px] text-ink-faint">{formatRelative(event.createdAt)}</div>
          </li>
        ))}
      </ul>
      <button className="mt-2 text-xs text-signal hover:underline" onClick={() => setScreen("group")}>
        {t("home.openFeed")}
      </button>
    </div>
  );
}
