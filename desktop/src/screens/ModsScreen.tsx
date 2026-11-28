import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpCircle,
  ChevronDown,
  Copy,
  CircleAlert,
  ExternalLink,
  FolderOpen,
  History,
  Layers,
  ListOrdered,
  PackageOpen,
  Pencil,
  Power,
  PowerOff,
  Search,
  Settings2,
  SlidersHorizontal,
  Trash2,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { PackageDetails, Profile, ProfileIssue, ProfileMod, Side } from "../api/types";
import { type MenuItem, useContextMenu } from "../components/ContextMenu";
import { requestInstall } from "../components/InstallDialog";
import { useProfileMenu, useProfiles } from "../components/Sidebar";
import { Segmented } from "../components/Segmented";
import { Button, Card, EmptyState, Icon, IconButton, ModIcon, RowSkeletons, Tag } from "../components/ui";
import { openUpdates } from "../components/UpdatesDialog";
import { fetchPackage, modActions, profileActions, refreshProfiles } from "../lib/actions";
import { errorText } from "../lib/errors";
import { formatDuration } from "../lib/format";
import { type ProfileTab, useUi } from "../stores/ui";
import { ConfigEditor } from "./ConfigEditor";
import { SnapshotsView } from "./SnapshotsView";

const VERSION_MENU_LIMIT = 15;
const TABS: { value: ProfileTab; icon: typeof Layers }[] = [
  { value: "mods", icon: Layers },
  { value: "configs", icon: SlidersHorizontal },
  { value: "snapshots", icon: History },
];

export function ModsScreen() {
  const { t } = useTranslation();
  const { profileId, profileTab, setProfileTab } = useUi();
  const profiles = useProfiles();
  const profile = profiles.data?.find((p) => p.id === profileId);

  if (!profile) {
    return profiles.isPending ? (
      <div className="p-6">
        <RowSkeletons count={4} />
      </div>
    ) : (
      <EmptyState icon={UserRound} title={t("mods.noProfile")} hint={t("mods.noProfileHint")} />
    );
  }

  return (
    <div className="flex h-full animate-enter flex-col">
      <ProfileHeader profile={profile} />
      <div className="border-b border-line px-4 pb-1.5">
        <Segmented
          size="sm"
          items={TABS.map(({ value, icon }) => ({ value, icon, label: t(`profileTabs.${value}`) }))}
          value={profileTab}
          onChange={setProfileTab}
        />
      </div>
      <div key={profileTab} className="min-h-0 flex-1 animate-enter overflow-y-auto">
        {profileTab === "mods" && <ModList profile={profile} />}
        {profileTab === "configs" && <ConfigEditor profile={profile} />}
        {profileTab === "snapshots" && <SnapshotsView profile={profile} />}
      </div>
    </div>
  );
}

function ModList({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const setScreen = useUi((state) => state.setScreen);
  const mods = useQuery({ queryKey: ["profileMods", profile.id], queryFn: () => api.profileMods(profile.id) });
  const report = useQuery({ queryKey: ["report", profile.id], queryFn: () => api.profileReport(profile.id) });

  const installed = mods.data ?? [];
  const loader = installed.filter((mod) => mod.isLoader);
  const regular = installed.filter((mod) => !mod.isLoader);
  const issues = report.data?.issues ?? [];
  const updates = report.data?.updates ?? [];
  const latestById = new Map(updates.map((update) => [update.id, update.latest]));

  return (
    <div className="mod-list space-y-1 px-4 py-3">
      {updates.length > 0 && (
        <Card className="flex items-center gap-3 border-signal/50 bg-signal/8 px-3 py-2">
          <Icon icon={ArrowUpCircle} size={18} className="text-signal" />
          <span className="flex-1 text-sm text-ink">{t("updates.available", { count: updates.length })}</span>
          <Button size="sm" variant="primary" onClick={() => openUpdates(profile.id, updates)}>
            {t("updates.review")}
          </Button>
        </Card>
      )}
      {issues.length > 0 && <IssuesPanel issues={issues} />}
      {mods.isPending && <RowSkeletons count={4} />}
      {mods.isSuccess && loader.length === 0 && (
        <Card className="flex items-center justify-between border-alarm/50 bg-alarm/8 px-3 py-2 text-alarm">
          <span>{t("errors.loader_missing")}</span>
          <Button variant="danger" onClick={() => requestInstall(profile.id, [{ id: "BepInEx-BepInExPack" }])}>
            BepInExPack
          </Button>
        </Card>
      )}
      {loader.map((mod) => (
        <ModRow key={mod.id} profile={profile} mod={mod} latest={latestById.get(mod.id)} issues={issuesFor(issues, mod.id)} />
      ))}
      {mods.isSuccess && regular.length === 0 && loader.length > 0 && (
        <EmptyState
          icon={PackageOpen}
          title={t("mods.empty")}
          hint={t("mods.emptyHint")}
          action={
            <Button variant="primary" icon={Search} onClick={() => setScreen("browse")}>
              {t("mods.findMods")}
            </Button>
          }
        />
      )}
      {regular.map((mod) => (
        <ModRow key={mod.id} profile={profile} mod={mod} latest={latestById.get(mod.id)} issues={issuesFor(issues, mod.id)} />
      ))}
    </div>
  );
}

function issuesFor(issues: ProfileIssue[], id: string) {
  return issues.filter((issue) => ("id" in issue ? issue.id === id : issue.mods.includes(id)));
}

export function useIssueText() {
  const { t } = useTranslation();
  return (issue: ProfileIssue) => {
    switch (issue.kind) {
      case "deprecated":
        return t("issues.deprecated", { id: issue.id });
      case "missingDependency":
        return t("issues.missingDependency", issue);
      case "outdatedDependency":
        return t("issues.outdatedDependency", issue);
      case "disabledDependency":
        return t("issues.disabledDependency", issue);
      case "duplicateFile":
        return t("issues.duplicateFile", { file: issue.file, mods: issue.mods.join(", ") });
      case "sameName":
        return t("issues.sameName", { name: issue.name, mods: issue.mods.join(", ") });
    }
  };
}

function IssuesPanel({ issues }: { issues: ProfileIssue[] }) {
  const { t } = useTranslation();
  const issueText = useIssueText();
  const [open, setOpen] = useState(false);
  return (
    <Card className="border-alarm/40 bg-alarm/6 px-3 py-2">
      <button className="flex w-full items-center gap-3 text-left" onClick={() => setOpen(!open)}>
        <Icon icon={CircleAlert} size={18} className="text-alarm" />
        <span className="flex-1 text-sm text-ink">{t("issues.found", { count: issues.length })}</span>
        <Icon icon={ChevronDown} size={16} className={`text-ink-dim transition-transform duration-300 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ul className="mt-2 space-y-1 border-t border-alarm/30 pt-2 text-xs text-ink">
          {issues.map((issue, index) => (
            <li key={index} className="flex gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-alarm" />
              {issueText(issue)}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ProfileHeader({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const profileMenu = useProfileMenu();
  const setRenamingProfileId = useUi((state) => state.setRenamingProfileId);

  return (
    <div className="px-4 pb-2 pt-3" onContextMenu={profileMenu(profile)}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[22px] font-bold leading-tight text-ink">{profile.name}</h1>
          <div className="mt-0.5 flex gap-4 text-xs text-ink-dim">
            <span>{t("profiles.mods", { count: profile.modCount })}</span>
            {profile.playtime.seconds >= 60 && (
              <span>
                {t("stats.profileLine", { total: formatDuration(profile.playtime.seconds) })}
                {profile.playtime.together >= 60 && ` · ${t("stats.profileTogether", { together: formatDuration(profile.playtime.together) })}`}
              </span>
            )}
            <span>
              {t("mods.lockHash")}: <span className="text-phosphor">{profile.lockHash.slice(0, 12)}</span>
            </span>
          </div>
        </div>
        <Button size="sm" icon={Pencil} onClick={() => setRenamingProfileId(profile.id)}>
          {t("profiles.rename")}
        </Button>
        <Button size="sm" icon={Copy} onClick={() => profileActions.clone(profile, queryClient)}>
          {t("profiles.clone")}
        </Button>
        <Button size="sm" icon={FolderOpen} onClick={() => profileActions.openFolder(profile)}>
          {t("mods.openFolder")}
        </Button>
        <Button size="sm" variant="danger" icon={Trash2} onClick={() => profileActions.remove(profile, queryClient)}>
          {t("profiles.delete")}
        </Button>
      </div>
    </div>
  );
}

function useModMenu(profile: Profile) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { openConfig, showToast } = useUi();

  const setSide = async (mod: ProfileMod, side: Side | null) => {
    try {
      await api.setModSide(profile.id, mod.id, side);
    } catch (error) {
      showToast(errorText(error));
    }
    refreshProfiles(queryClient, profile.id);
  };

  const openModConfig = async (mod: ProfileMod) => {
    try {
      const paths = await api.modConfigPaths(profile.id, mod.id);
      if (paths.length === 0) showToast(t("mods.noConfig"));
      openConfig(paths[0] ?? null);
    } catch (error) {
      showToast(errorText(error));
    }
  };

  // Opens at once from cached data; versions load in the background for the next time.
  return (mod: ProfileMod, latest: string | undefined): MenuItem[] => {
    const details = queryClient.getQueryData<PackageDetails | null>(["package", mod.id]);
    if (!details) fetchPackage(queryClient, mod.id);
    const versions: MenuItem[] = (details?.versions ?? []).slice(0, VERSION_MENU_LIMIT).map((version) => ({
      label: version.version,
      checked: version.version === mod.version,
      disabled: version.version === mod.version,
      onSelect: () => modActions.installVersion(profile.id, mod.id, version.version),
    }));
    const update: MenuItem = {
      label: latest ? t("mods.updateTo", { version: latest }) : t("mods.update"),
      icon: ArrowUpCircle,
      disabled: !latest,
      onSelect: () => latest && modActions.installVersion(profile.id, mod.id, latest),
    };

    if (mod.isLoader) {
      return [
        update,
        { label: t("mods.chooseVersion"), icon: ListOrdered, disabled: versions.length === 0, children: versions },
        { label: t("browse.openOnSite"), icon: ExternalLink, onSelect: () => modActions.openOnSite(mod.packageUrl) },
      ];
    }
    const sideItem = (side: Side | null, label: string): MenuItem => {
      const current = side === null ? !mod.sideOverridden : mod.sideOverridden && mod.side === side;
      return { label, checked: current, onSelect: () => setSide(mod, side) };
    };
    return [
      {
        label: mod.enabled ? t("mods.disable") : t("mods.enable"),
        icon: mod.enabled ? PowerOff : Power,
        onSelect: () => modActions.toggle(profile.id, mod, queryClient),
      },
      update,
      { label: t("mods.chooseVersion"), icon: ListOrdered, disabled: versions.length === 0, children: versions },
      {
        label: t("sides.menu"),
        icon: UserRound,
        children: [sideItem(null, t("sides.auto")), sideItem("all", t("sides.all")), sideItem("client", t("sides.client"))],
      },
      { separator: true },
      { label: t("browse.openOnSite"), icon: ExternalLink, disabled: !mod.packageUrl, onSelect: () => modActions.openOnSite(mod.packageUrl) },
      { label: t("mods.openModFolder"), icon: FolderOpen, onSelect: () => modActions.openFolder(profile.id, mod) },
      { label: t("mods.openConfig"), icon: Settings2, onSelect: () => openModConfig(mod) },
      { separator: true },
      { label: t("mods.remove"), icon: Trash2, danger: true, onSelect: () => modActions.remove(profile.id, mod, queryClient) },
    ];
  };
}

function ModRow({
  profile,
  mod,
  latest,
  issues,
}: {
  profile: Profile;
  mod: ProfileMod;
  latest: string | undefined;
  issues: ProfileIssue[];
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const modMenu = useModMenu(profile);
  const issueText = useIssueText();
  const problems = issues.filter((issue) => issue.kind !== "deprecated");

  const openMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const { clientX, clientY } = event;
    useContextMenu.getState().open(clientX, clientY, modMenu(mod, latest));
  };

  return (
    <Card className="mod-row group flex items-center gap-3 px-3 py-2" onContextMenu={openMenu}>
      <div className={`transition-opacity ${mod.enabled ? "" : "opacity-40 grayscale"}`}>
        <ModIcon src={mod.icon} size={36} />
      </div>
      <div className={`min-w-0 flex-1 transition-opacity ${mod.enabled ? "" : "opacity-50"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[13.5px] font-semibold text-ink">{mod.name}</span>
          <span className="text-xs text-phosphor">{mod.version}</span>
          <span className="text-xs text-ink-faint">· {mod.owner}</span>
          {mod.isLoader && <Tag tone="phosphor">{t("mods.loader")}</Tag>}
          {!mod.isLoader && (
            <span title={mod.sideOverridden ? t("sides.manual") : t("sides.fromCategories")}>
              <Tag tone={mod.side === "client" ? "dim" : "phosphor"}>
                {t(`sides.${mod.side}Short`)}
                {mod.sideOverridden ? "*" : ""}
              </Tag>
            </span>
          )}
          {mod.isDeprecated && <Tag tone="alarm">{t("mods.deprecated")}</Tag>}
          {latest && <Tag tone="signal">{t("mods.updateAvailable", { version: latest })}</Tag>}
          {problems.length > 0 && (
            <span title={problems.map(issueText).join("\n")}>
              <Tag tone="alarm">
                <Icon icon={CircleAlert} size={11} />
                {problems.length}
              </Tag>
            </span>
          )}
        </div>
        <div className="mt-0.5 truncate text-xs text-ink-dim">{mod.description}</div>
      </div>
      {latest && (
        <Button size="sm" variant="outline" icon={ArrowUpCircle} onClick={() => modActions.installVersion(profile.id, mod.id, latest)}>
          {latest}
        </Button>
      )}
      {!mod.isLoader && (
        <>
          <Button
            size="sm"
            variant={mod.enabled ? "phosphor" : "ghost"}
            icon={mod.enabled ? Power : PowerOff}
            className="min-w-[72px]"
            onClick={() => modActions.toggle(profile.id, mod, queryClient)}
          >
            {mod.enabled ? t("mods.enabled") : t("mods.disabled")}
          </Button>
          <IconButton
            variant="danger"
            icon={Trash2}
            label={t("mods.remove")}
            className="opacity-60 group-hover:opacity-100"
            onClick={() => modActions.remove(profile.id, mod, queryClient)}
          />
        </>
      )}
    </Card>
  );
}
