import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import {
  ClipboardList,
  Clock,
  Copy,
  Eraser,
  FileDown,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  House,
  ImageMinus,
  ImagePlus,
  Layers,
  type LucideIcon,
  Pencil,
  Play,
  Power,
  PowerOff,
  ScrollText,
  Settings,
  Share2,
  Store,
  Trash2,
  Users,
} from "lucide-react";
import { useUnreadTotal } from "../lib/feed";
import { formatDuration } from "../lib/format";
import { chooseCover, newFolder, useLibrary } from "../lib/library";
import type { Screen } from "../stores/ui";
import { syncApi } from "../api/sync";
import { useAccount } from "../lib/sync";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Profile } from "../api/types";
import { bulkActions, profileActions, refreshProfiles } from "../lib/actions";
import { errorText } from "../lib/errors";
import { useUi } from "../stores/ui";
import { useRefraction } from "../lib/refraction";
import { contextMenuHandler, type MenuItem } from "./ContextMenu";
import { UserAvatar, useAccountDialog } from "./AccountDialog";
import { Icon, Skeleton } from "./ui";

export function useProfiles() {
  return useQuery({ queryKey: ["profiles"], queryFn: api.listProfiles });
}

/** Who may change a profile's build: a profile bound to a group is the owner's and admins' to edit. */
export function useBuildLock() {
  const { t } = useTranslation();
  const groups = useAccount().data?.groups ?? [];
  const details = useQueries({
    queries: groups.map((group) => ({ queryKey: ["group", group.id], queryFn: () => syncApi.group(group.id), staleTime: 60_000 })),
  });
  return (profileId: string): string | undefined => {
    const index = details.findIndex((query) => query.data?.profileId === profileId);
    if (index < 0 || groups[index].role !== "member") return undefined;
    return t("menu.membersOnly", { name: groups[index].name });
  };
}

export function useProfileMenu() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const setRenamingProfileId = useUi((state) => state.setRenamingProfileId);
  const buildLock = useBuildLock();

  const short = (profile: Profile): MenuItem[] => [
    { label: t("play.play"), icon: Play, onSelect: () => profileActions.launch(profile.id) },
    { separator: true },
    { label: t("profiles.rename"), icon: Pencil, onSelect: () => setRenamingProfileId(profile.id) },
    { label: t("mods.openFolder"), icon: FolderOpen, onSelect: () => profileActions.openFolder(profile) },
    { label: t("profiles.exportCode"), icon: Share2, onSelect: () => profileActions.exportCode(profile) },
    { separator: true },
    { label: t("profiles.delete"), icon: Trash2, danger: true, onSelect: () => profileActions.remove(profile, queryClient) },
  ];

  const full = (profile: Profile): MenuItem[] => {
    const locked = buildLock(profile.id);
    const editing = { disabled: !!locked, title: locked };
    const custom = !!queryClient.getQueryData<{ custom: string | null }>(["cover", profile.id])?.custom;
    const { folders, placement, place } = useLibrary.getState();
    const time = profile.playtime;
    const stats = time.seconds >= 60
      ? time.together >= 60
        ? t("stats.menuTogether", { total: formatDuration(time.seconds), together: formatDuration(time.together) })
        : t("stats.menu", { total: formatDuration(time.seconds) })
      : t("stats.none");
    return [
      { label: t("play.play"), icon: Play, onSelect: () => profileActions.launch(profile.id) },
      { label: stats, icon: Clock, disabled: true },
      { separator: true },
      { label: t("profiles.rename"), icon: Pencil, onSelect: () => setRenamingProfileId(profile.id) },
      { label: t("profiles.clone"), icon: Copy, onSelect: () => profileActions.clone(profile, queryClient) },
      { label: t("mods.openFolder"), icon: FolderOpen, onSelect: () => profileActions.openFolder(profile) },
      { label: t("profiles.exportCode"), icon: Share2, onSelect: () => profileActions.exportCode(profile) },
      { label: t("profiles.exportFile"), icon: FileDown, onSelect: () => profileActions.exportFile(profile) },
      {
        label: t("menu.copyList"),
        icon: ClipboardList,
        children: [
          { label: t("menu.plainText"), onSelect: () => bulkActions.copyList(profile, "plain") },
          { label: t("menu.forDiscord"), onSelect: () => bulkActions.copyList(profile, "discord") },
        ],
      },
      { label: t("cover.change"), icon: ImagePlus, onSelect: () => chooseCover(queryClient, profile.id) },
      ...(custom ? [{ label: t("cover.reset"), icon: ImageMinus, onSelect: () => chooseCover(queryClient, profile.id, true) }] : []),
      {
        label: t("library.moveTo"),
        icon: FolderInput,
        children: [
          { label: t("library.noFolder"), checked: !placement[profile.id], onSelect: () => place(profile.id, null) },
          ...folders.map((folder): MenuItem => ({ label: folder.name, icon: Folder, checked: placement[profile.id] === folder.id, onSelect: () => place(profile.id, folder.id) })),
          { separator: true },
          {
            label: t("library.newFolder"),
            icon: FolderPlus,
            onSelect: async () => {
              const id = await newFolder();
              if (id) place(profile.id, id);
            },
          },
        ],
      },
      { separator: true },
      { label: t("menu.enableAll"), icon: Power, ...editing, onSelect: () => bulkActions.setAll(profile, true, queryClient) },
      { label: t("menu.disableAll"), icon: PowerOff, ...editing, onSelect: () => bulkActions.setAll(profile, false, queryClient) },
      { label: t("menu.removeDisabled"), icon: Eraser, ...editing, onSelect: () => bulkActions.removeDisabled(profile, queryClient) },
      { separator: true },
      { label: t("profiles.delete"), icon: Trash2, danger: true, onSelect: () => profileActions.remove(profile, queryClient) },
    ];
  };

  /** Right-click handler: the short menu with "Show more", or the full one with Shift. */
  return (profile: Profile) => contextMenuHandler(() => short(profile), () => full(profile));
}

const NAV: { value: Screen; icon: LucideIcon }[] = [
  { value: "home", icon: House },
  { value: "mods", icon: Layers },
  { value: "browse", icon: Store },
  { value: "group", icon: Users },
  { value: "logs", icon: ScrollText },
  { value: "settings", icon: Settings },
];

export function Sidebar() {
  const { t } = useTranslation();
  const { screen, setScreen, profileId, setProfileId, renamingProfileId } = useUi();
  const profiles = useProfiles();
  const profileMenu = useProfileMenu();
  const account = useAccount().data;
  const unread = useUnreadTotal();
  const [version, setVersion] = useState("");
  const showAccount = useAccountDialog((state) => state.show);
  const glass = useRefraction<HTMLElement>({ strength: 42, band: 26 });
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  const select = (profile: Profile) => {
    setProfileId(profile.id);
    setScreen("mods");
    api.setActiveProfile(profile.id).catch(() => {});
  };

  return (
    <aside ref={glass.ref} style={glass.style} className="glass app-side flex w-56 shrink-0 flex-col overflow-hidden rounded-[var(--radius-pane)]">
      {glass.filter}
      <div data-tauri-drag-region className="flex items-center gap-2.5 px-3.5 pb-2 pt-3.5">
        <img src="/logo.png" alt="" draggable={false} className="pointer-events-none h-7 w-7 rounded-[var(--radius-btn)]" />
        <div className="pointer-events-none font-display text-[15px] font-bold tracking-[0.04em] text-ink">5Launcher</div>
      </div>

      <nav className="space-y-px px-2 pb-2">
        {NAV.map(({ value, icon }) => (
          <button
            key={value}
            onClick={() => setScreen(value)}
            className={`flex h-8 w-full items-center gap-2.5 rounded-[var(--radius-item)] px-2.5 text-left text-[13.5px] transition-colors duration-100 ${
              screen === value ? "nav-active bg-panel-hover font-semibold text-ink" : "text-ink-dim hover:bg-panel-hover hover:text-ink"
            }`}
          >
            <Icon icon={icon} size={16} className={screen === value ? "text-signal" : ""} />
            <span className="flex-1">{t(`nav.${value}`)}</span>
            {value === "group" && unread > 0 && (
              <span className="rounded-[var(--radius-tag)] bg-signal px-1.5 text-[10px] font-semibold leading-4 text-on-signal">{unread > 99 ? "99+" : unread}</span>
            )}
          </button>
        ))}
      </nav>

      <div className="px-4 pb-1 pt-3 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-ink-faint">{t("profiles.title")}</div>
      <div className="min-h-0 flex-1 space-y-px overflow-y-auto px-2">
        {profiles.isPending && [0, 1, 2].map((index) => <Skeleton key={index} className="h-7" />)}
        {profiles.data?.length === 0 && <p className="px-2 py-1 text-xs text-ink-dim">{t("profiles.empty")}</p>}
        {profiles.data?.map((profile) =>
          profile.id === renamingProfileId ? (
            <RenameField key={profile.id} profile={profile} />
          ) : (
            <button
              key={profile.id}
              onClick={() => select(profile)}
              onContextMenu={profileMenu(profile)}
              className={`flex h-7 w-full items-center gap-2 rounded-[var(--radius-item)] px-2.5 text-left text-[13px] transition-colors duration-100 ${
                profile.id === profileId ? "bg-signal/10 text-ink" : "text-ink-dim hover:bg-panel-hover hover:text-ink"
              }`}
            >
              <span className="flex-1 truncate">{profile.name}</span>
              <span className="text-[11px] text-ink-faint">{profile.modCount}</span>
            </button>
          ),
        )}
      </div>

      <button
        onClick={() => showAccount(true)}
        title={account ? t("account.title") : t("account.signInTitle")}
        className="flex items-center gap-2.5 border-t border-line px-3.5 py-2.5 text-left transition-colors hover:bg-panel-hover"
      >
        <UserAvatar name={account?.nickname ?? "?"} src={account?.avatar} size={28} />
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[13px] font-semibold text-ink">{account?.nickname ?? t("home.notSignedIn")}</div>
          <div className="text-[11px] text-ink-faint">{account ? `v${version}` : t("account.signInShort")}</div>
        </div>
      </button>
    </aside>
  );
}

function RenameField({ profile }: { profile: Profile }) {
  const queryClient = useQueryClient();
  const { setRenamingProfileId, showToast } = useUi();
  const [name, setName] = useState(profile.name);

  const save = async () => {
    if (name.trim() && name.trim() !== profile.name) {
      try {
        await api.renameProfile(profile.id, name.trim());
        refreshProfiles(queryClient);
      } catch (error) {
        showToast(errorText(error));
        return;
      }
    }
    setRenamingProfileId(null);
  };

  return (
    <input
      autoFocus
      value={name}
      maxLength={48}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setName(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") save();
        if (event.key === "Escape") setRenamingProfileId(null);
      }}
      className="w-full border border-signal px-2.5 py-1.5 font-semibold text-ink outline-none"
    />
  );
}
