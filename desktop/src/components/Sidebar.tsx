import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Copy, FileDown, FolderOpen, Import, Pencil, Play, Plus, Share2, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Profile } from "../api/types";
import { profileActions, refreshProfiles } from "../lib/actions";
import { errorText, isCancelled } from "../lib/errors";
import { runJob } from "../lib/jobs";
import { useUi } from "../stores/ui";
import { motion } from "motion/react";
import { SPRING_FLOW, useDroplet } from "../lib/motion";
import { useRefraction } from "../lib/refraction";
import { contextMenuHandler, type MenuItem } from "./ContextMenu";
import { WindowControls } from "./WindowControls";
import { openImport } from "./ImportDialog";
import { Button, Icon, IconButton, Skeleton } from "./ui";

export function useProfiles() {
  return useQuery({ queryKey: ["profiles"], queryFn: api.listProfiles });
}

export function useProfileMenu() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const setRenamingProfileId = useUi((state) => state.setRenamingProfileId);

  return (profile: Profile): MenuItem[] => [
    { label: t("play.play"), icon: Play, onSelect: () => profileActions.launch(profile.id) },
    { separator: true },
    { label: t("profiles.rename"), icon: Pencil, onSelect: () => setRenamingProfileId(profile.id) },
    { label: t("profiles.clone"), icon: Copy, onSelect: () => profileActions.clone(profile, queryClient) },
    { label: t("mods.openFolder"), icon: FolderOpen, onSelect: () => profileActions.openFolder(profile) },
    { label: t("profiles.exportCode"), icon: Share2, onSelect: () => profileActions.exportCode(profile) },
    { label: t("profiles.exportFile"), icon: FileDown, onSelect: () => profileActions.exportFile(profile) },
    { separator: true },
    { label: t("profiles.delete"), icon: Trash2, danger: true, onSelect: () => profileActions.remove(profile, queryClient) },
  ];
}

export function Sidebar() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { profileId, setProfileId, setScreen, showToast, renamingProfileId } = useUi();
  const profiles = useProfiles();
  const profileMenu = useProfileMenu();
  const [newName, setNewName] = useState("");
  const glass = useRefraction<HTMLElement>({ strength: 42, band: 26 });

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
    <aside ref={glass.ref} style={glass.style} className="glass flex w-64 shrink-0 flex-col overflow-hidden rounded-[var(--radius-xl)]">
      {glass.filter}
      <div data-tauri-drag-region className="px-4 pb-1 pt-3.5">
        <WindowControls />
      </div>
      <div data-tauri-drag-region className="flex items-center gap-3 px-4 pb-3 pt-2">
        <img src="/logo.png" alt="" draggable={false} className="pointer-events-none h-11 w-11 rounded-xl drop-shadow-[var(--accent-glow)]" />
        <div className="pointer-events-none">
          <div className="font-display text-lg font-bold tracking-[0.12em] text-signal glow">5Launcher</div>
          <div className="text-[10px] uppercase tracking-[0.3em] text-ink-dim">Lethal Company</div>
        </div>
      </div>

      <div className="px-4 pb-2 pt-2 text-[10px] font-bold uppercase tracking-[0.3em] text-ink-faint">{t("profiles.title")}</div>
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
        <Button className="w-full" variant="outline" icon={Import} onClick={openImport}>
          {t("import.button")}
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
          className="min-w-0 flex-1 border border-line-bright px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-signal"
        />
        <IconButton type="submit" variant="primary" icon={Plus} label={t("profiles.new")} disabled={!newName.trim() || create.isPending} />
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
  const droplet = useDroplet(0.5);
  return (
    <motion.button
      onClick={onSelect}
      onContextMenu={onContextMenu}
      {...droplet.handlers}
      style={droplet.style}
      className={`group relative isolate block w-full touch-none rounded-[var(--radius-md)] px-3 py-2 text-left transition-colors duration-200 ${
        active ? "text-signal" : "text-ink hover:bg-panel-hover"
      }`}
    >
      {active && (
        <motion.span layoutId="profile-active" transition={SPRING_FLOW} className="liquid-pill absolute inset-0 -z-10 rounded-[var(--radius-md)]" />
      )}
      <div className={`flex items-center gap-1 truncate font-semibold ${active ? "glow" : ""}`}>
        <Icon
          icon={ChevronRight}
          size={14}
          className={`transition-all duration-300 ${active ? "" : "-ml-1 opacity-0 group-hover:ml-0 group-hover:opacity-60"}`}
        />
        <span className="truncate">{profile.name}</span>
      </div>
      <div className={`pl-[18px] text-xs ${active ? "text-signal/80" : "text-ink-dim"}`}>
        {t("profiles.mods", { count: profile.modCount })}
      </div>
    </motion.button>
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
      className="w-full border border-signal px-3 py-2 font-semibold text-signal outline-none glow-box"
    />
  );
}
