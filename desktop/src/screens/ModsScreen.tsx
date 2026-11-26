import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Profile, ProfileMod } from "../api/types";
import { contextMenuHandler, type MenuItem, useContextMenu } from "../components/ContextMenu";
import { requestInstall } from "../components/InstallDialog";
import { useProfileMenu, useProfiles } from "../components/Sidebar";
import { Button, Card, EmptyState, ModIcon, RowSkeletons, Tag } from "../components/ui";
import { fetchPackage, modActions, profileActions } from "../lib/actions";
import { useUi } from "../stores/ui";

const VERSION_MENU_LIMIT = 15;

export function ModsScreen() {
  const { t } = useTranslation();
  const { profileId, setScreen } = useUi();
  const profiles = useProfiles();
  const profile = profiles.data?.find((p) => p.id === profileId);
  const mods = useQuery({
    queryKey: ["profileMods", profileId],
    queryFn: () => api.profileMods(profileId!),
    enabled: !!profile,
  });

  if (!profile) {
    return profiles.isPending ? (
      <div className="p-6">
        <RowSkeletons count={4} />
      </div>
    ) : (
      <EmptyState icon="[ ? ]" title={t("mods.noProfile")} hint={t("mods.noProfileHint")} />
    );
  }

  const installed = mods.data ?? [];
  const loader = installed.filter((mod) => mod.isLoader);
  const regular = installed.filter((mod) => !mod.isLoader);

  return (
    <div className="flex h-full animate-enter flex-col">
      <ProfileHeader profile={profile} modCount={regular.length} />
      <div className="flex-1 space-y-2 overflow-y-auto px-6 py-5">
        {mods.isPending && <RowSkeletons count={4} />}
        {mods.isSuccess && loader.length === 0 && (
          <Card className="flex items-center justify-between border-alarm/60 bg-alarm/10 px-4 py-3 text-alarm">
            <span>{t("errors.loader_missing")}</span>
            <Button variant="danger" onClick={() => requestInstall(profile.id, [{ id: "BepInEx-BepInExPack" }])}>
              BepInExPack
            </Button>
          </Card>
        )}
        {loader.map((mod) => (
          <ModRow key={mod.id} profile={profile} mod={mod} />
        ))}
        {mods.isSuccess && regular.length === 0 && loader.length > 0 && (
          <EmptyState
            icon={"┌─────┐\n│ 0/0 │\n└─────┘"}
            title={t("mods.empty")}
            hint={t("mods.emptyHint")}
            action={
              <Button variant="primary" onClick={() => setScreen("browse")}>
                {t("mods.findMods")}
              </Button>
            }
          />
        )}
        {regular.map((mod) => (
          <ModRow key={mod.id} profile={profile} mod={mod} />
        ))}
      </div>
    </div>
  );
}

function ProfileHeader({ profile, modCount }: { profile: Profile; modCount: number }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const profileMenu = useProfileMenu();
  const setRenamingProfileId = useUi((state) => state.setRenamingProfileId);

  return (
    <div className="border-b border-line bg-panel/50 px-6 py-4" onContextMenu={contextMenuHandler(() => profileMenu(profile))}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold text-signal glow">{profile.name}</h1>
          <div className="mt-1 flex gap-4 text-xs text-ink-dim">
            <span>{t("profiles.mods", { count: modCount })}</span>
            <span>
              {t("mods.lockHash")}: <span className="text-phosphor">{profile.lockHash.slice(0, 12)}</span>
            </span>
          </div>
        </div>
        <Button size="sm" onClick={() => setRenamingProfileId(profile.id)}>
          {t("profiles.rename")}
        </Button>
        <Button size="sm" onClick={() => profileActions.clone(profile, queryClient)}>
          {t("profiles.clone")}
        </Button>
        <Button size="sm" onClick={() => profileActions.openFolder(profile)}>
          {t("mods.openFolder")}
        </Button>
        <Button size="sm" variant="danger" onClick={() => profileActions.remove(profile, queryClient)}>
          {t("profiles.delete")}
        </Button>
      </div>
    </div>
  );
}

function useModMenu(profile: Profile) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  return async (mod: ProfileMod): Promise<MenuItem[]> => {
    const details = await fetchPackage(queryClient, mod.id);
    const versions: MenuItem[] = (details?.versions ?? []).slice(0, VERSION_MENU_LIMIT).map((version) => ({
      label: version.version === mod.version ? `${version.version}  ✓` : version.version,
      disabled: version.version === mod.version,
      onSelect: () => modActions.installVersion(profile.id, mod.id, version.version),
    }));
    const hasUpdate = mod.latest !== null && mod.latest !== mod.version;

    if (mod.isLoader) {
      return [
        { label: t("mods.update"), icon: "↑", disabled: !hasUpdate, onSelect: () => modActions.update(profile.id, mod) },
        { label: t("mods.chooseVersion"), icon: "≡", disabled: versions.length === 0, children: versions },
        { label: t("browse.openOnSite"), icon: "↗", onSelect: () => modActions.openOnSite(mod.packageUrl) },
      ];
    }
    return [
      {
        label: mod.enabled ? t("mods.disable") : t("mods.enable"),
        icon: mod.enabled ? "○" : "●",
        onSelect: () => modActions.toggle(profile.id, mod, queryClient),
      },
      {
        label: hasUpdate ? t("mods.updateTo", { version: mod.latest }) : t("mods.update"),
        icon: "↑",
        disabled: !hasUpdate,
        onSelect: () => modActions.update(profile.id, mod),
      },
      { label: t("mods.chooseVersion"), icon: "≡", disabled: versions.length === 0, children: versions },
      { separator: true },
      { label: t("browse.openOnSite"), icon: "↗", disabled: !mod.packageUrl, onSelect: () => modActions.openOnSite(mod.packageUrl) },
      { label: t("mods.openModFolder"), icon: "▤", onSelect: () => modActions.openFolder(profile.id, mod) },
      { label: t("mods.openConfig"), icon: "⚙", onSelect: () => modActions.openConfig(profile.id, mod, profile) },
      { separator: true },
      { label: t("mods.remove"), icon: "✕", danger: true, onSelect: () => modActions.remove(profile.id, mod, queryClient) },
    ];
  };
}

function ModRow({ profile, mod }: { profile: Profile; mod: ProfileMod }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const modMenu = useModMenu(profile);
  const hasUpdate = mod.latest !== null && mod.latest !== mod.version;

  const openMenu = async (event: React.MouseEvent) => {
    event.preventDefault();
    const { clientX, clientY } = event;
    const items = await modMenu(mod);
    useContextMenu.getState().open(clientX, clientY, items);
  };

  return (
    <Card className="group flex items-center gap-4 px-4 py-3" onContextMenu={openMenu}>
      <div className={`transition-opacity ${mod.enabled ? "" : "opacity-40 grayscale"}`}>
        <ModIcon src={mod.icon} size={44} />
      </div>
      <div className={`min-w-0 flex-1 transition-opacity ${mod.enabled ? "" : "opacity-50"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-bold text-ink">{mod.name}</span>
          <span className="text-xs text-phosphor">{mod.version}</span>
          <span className="text-xs text-ink-faint">· {mod.owner}</span>
          {mod.isLoader && <Tag tone="phosphor">{t("mods.loader")}</Tag>}
          {mod.isDeprecated && <Tag tone="alarm">{t("mods.deprecated")}</Tag>}
          {hasUpdate && <Tag tone="signal">{t("mods.updateAvailable", { version: mod.latest })}</Tag>}
        </div>
        <div className="mt-0.5 truncate text-xs text-ink-dim">{mod.description}</div>
      </div>
      {hasUpdate && (
        <Button size="sm" variant="outline" onClick={() => modActions.update(profile.id, mod)}>
          ↑ {mod.latest}
        </Button>
      )}
      {!mod.isLoader && (
        <>
          <Button
            size="sm"
            variant={mod.enabled ? "phosphor" : "ghost"}
            className="w-16"
            onClick={() => modActions.toggle(profile.id, mod, queryClient)}
          >
            {mod.enabled ? t("mods.enabled") : t("mods.disabled")}
          </Button>
          <Button
            size="sm"
            variant="danger"
            className="opacity-60 group-hover:opacity-100"
            title={t("mods.remove")}
            onClick={() => modActions.remove(profile.id, mod, queryClient)}
          >
            ✕
          </Button>
        </>
      )}
    </Card>
  );
}
