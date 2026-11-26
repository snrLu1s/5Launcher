import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Profile } from "../api/types";
import { profileActions, refreshProfiles } from "../lib/actions";
import { errorText, isCancelled } from "../lib/errors";
import { runJob } from "../lib/jobs";
import { useUi } from "../stores/ui";
import { contextMenuHandler, type MenuItem } from "./ContextMenu";
import { openImport } from "./ImportDialog";
import { Button, Skeleton } from "./ui";

export function useProfiles() {
  return useQuery({ queryKey: ["profiles"], queryFn: api.listProfiles });
}

export function useProfileMenu() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const setRenamingProfileId = useUi((state) => state.setRenamingProfileId);

  return (profile: Profile): MenuItem[] => [
    { label: t("play.play"), icon: "▶", onSelect: () => profileActions.launch(profile.id) },
    { separator: true },
    { label: t("profiles.rename"), icon: "✎", onSelect: () => setRenamingProfileId(profile.id) },
    { label: t("profiles.clone"), icon: "⧉", onSelect: () => profileActions.clone(profile, queryClient) },
    { label: t("mods.openFolder"), icon: "▤", onSelect: () => profileActions.openFolder(profile) },
    { label: t("profiles.exportCode"), icon: "⇪", onSelect: () => profileActions.exportCode(profile) },
    { label: t("profiles.exportFile"), icon: "▾", onSelect: () => profileActions.exportFile(profile) },
    { separator: true },
    { label: t("profiles.delete"), icon: "✕", danger: true, onSelect: () => profileActions.remove(profile, queryClient) },
  ];
}

export function Sidebar() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { profileId, setProfileId, setScreen, showToast, renamingProfileId } = useUi();
  const profiles = useProfiles();
  const profileMenu = useProfileMenu();
  const [newName, setNewName] = useState("");

  const select = (profile: Profile) => {
    setProfileId(profile.id);
    setScreen("mods");
    api.setActiveProfile(profile.id).catch(() => {});
  };

  const create = useMutation({
    mutationFn: async (name: string) => {
      const profile = await api.createProfile(name);
      setProfileId(profile.id);
      setScreen("mods");
      await queryClient.invalidateQueries({ queryKey: ["profiles"] });
      await runJob(t("profiles.installingLoader"), (jobId) => api.installMods(profile.id, [], jobId));
      return profile;
    },
    onSuccess: () => setNewName(""),
    onError: (error) => {
      if (!isCancelled(error)) showToast(errorText(error));
    },
    onSettled: () => refreshProfiles(queryClient),
  });

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel/90">
      <div className="flex items-center gap-3 border-b border-line px-4 py-4">
        <img src="/logo.png" alt="" className="h-11 w-11 drop-shadow-[0_0_10px_rgb(255_138_0/0.45)]" />
        <div>
          <div className="text-lg font-bold tracking-[0.2em] text-signal glow">5LAUNCHER</div>
          <div className="text-[10px] uppercase tracking-[0.3em] text-ink-dim">lethal company</div>
        </div>
      </div>

      <div className="px-4 pb-2 pt-4 text-[10px] font-bold uppercase tracking-[0.3em] text-ink-dim">{t("profiles.title")}</div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-2">
        {profiles.isPending && [0, 1, 2].map((index) => <Skeleton key={index} className="h-12" />)}
        {profiles.data?.length === 0 && <p className="px-2 py-2 text-xs leading-relaxed text-ink-dim">{t("profiles.empty")}</p>}
        {profiles.data?.map((profile) =>
          profile.id === renamingProfileId ? (
            <RenameField key={profile.id} profile={profile} />
          ) : (
            <ProfileItem
              key={profile.id}
              profile={profile}
              active={profile.id === profileId}
              onSelect={() => select(profile)}
              onContextMenu={contextMenuHandler(() => profileMenu(profile))}
            />
          ),
        )}
      </nav>

      <div className="border-t border-line px-3 pt-3">
        <Button className="w-full" variant="outline" onClick={openImport}>
          ⇩ {t("import.button")}
        </Button>
      </div>
      <form
        className="flex gap-2 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (newName.trim()) create.mutate(newName.trim());
        }}
      >
        <input
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          placeholder={t("profiles.namePlaceholder")}
          maxLength={48}
          className="min-w-0 flex-1 border border-line-bright bg-void px-2 py-1.5 text-sm text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-signal"
        />
        <Button type="submit" variant="primary" disabled={!newName.trim() || create.isPending} title={t("profiles.new")}>
          +
        </Button>
      </form>
    </aside>
  );
}

function ProfileItem({
  profile,
  active,
  onSelect,
  onContextMenu,
}: {
  profile: Profile;
  active: boolean;
  onSelect: () => void;
  onContextMenu: (event: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      onClick={onSelect}
      onContextMenu={onContextMenu}
      className={`group block w-full border-l-2 px-3 py-2 text-left transition-all duration-150 ${
        active
          ? "border-signal bg-signal/12 text-signal shadow-[inset_0_0_20px_rgb(255_138_0/0.08)]"
          : "border-transparent text-ink hover:border-line-bright hover:bg-panel-hover"
      }`}
    >
      <div className={`truncate font-bold ${active ? "glow" : ""}`}>
        <span className={`mr-1 inline-block transition-transform ${active ? "" : "opacity-0 group-hover:opacity-60"}`}>▸</span>
        {profile.name}
      </div>
      <div className={`pl-4 text-xs ${active ? "text-signal/80" : "text-ink-dim"}`}>
        {t("profiles.mods", { count: profile.modCount })}
      </div>
    </button>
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
      className="w-full border border-signal bg-void px-3 py-2 font-bold text-signal outline-none glow-box"
    />
  );
}
