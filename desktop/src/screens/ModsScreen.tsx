import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ask } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Profile, ProfileMod } from "../api/types";
import { requestInstall } from "../components/InstallDialog";
import { useProfiles } from "../components/Sidebar";
import { Button, Empty, ModIcon } from "../components/ui";
import { errorText, isCancelled } from "../lib/errors";
import { runJob } from "../lib/jobs";
import { useUi } from "../stores/ui";

export function ModsScreen() {
  const { t } = useTranslation();
  const profileId = useUi((state) => state.profileId);
  const profile = useProfiles().data?.find((p) => p.id === profileId);
  const mods = useQuery({
    queryKey: ["profileMods", profileId],
    queryFn: () => api.profileMods(profileId!),
    enabled: !!profile,
  });

  if (!profile) {
    return <Empty>{t("mods.noProfile")}</Empty>;
  }
  const installed = mods.data ?? [];
  const regular = installed.filter((mod) => !mod.isLoader);
  const hasLoader = installed.some((mod) => mod.isLoader);

  return (
    <div className="flex h-full flex-col">
      <ProfileHeader profile={profile} />
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {!hasLoader && mods.isSuccess && (
          <div className="mb-4 flex items-center justify-between border border-alarm/50 px-4 py-3 text-alarm">
            <span>{t("errors.loader_missing")}</span>
            <Button variant="danger" onClick={() => requestInstall(profile.id, [{ id: "BepInEx-BepInExPack" }])}>
              BepInExPack
            </Button>
          </div>
        )}
        {installed.filter((mod) => mod.isLoader).map((mod) => <ModRow key={mod.id} profileId={profile.id} mod={mod} />)}
        {regular.length === 0 && hasLoader && <Empty>{t("mods.empty")}</Empty>}
        {regular.map((mod) => (
          <ModRow key={mod.id} profileId={profile.id} mod={mod} />
        ))}
      </div>
    </div>
  );
}

function ProfileHeader({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { setProfileId, showToast } = useUi();
  const [renaming, setRenaming] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["profiles"] });
  const onError = (error: unknown) => {
    if (!isCancelled(error)) showToast(errorText(error));
  };

  const rename = useMutation({
    mutationFn: (name: string) => api.renameProfile(profile.id, name),
    onSuccess: () => {
      setRenaming(null);
      refresh();
    },
    onError,
  });
  const clone = useMutation({
    mutationFn: () => {
      const name = t("profiles.cloneName", { name: profile.name }).slice(0, 48);
      return runJob(name, (jobId) => api.cloneProfile(profile.id, name, jobId));
    },
    onSuccess: (created) => {
      setProfileId(created.id);
      refresh();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteProfile(profile.id),
    onSuccess: () => {
      setProfileId(null);
      refresh();
    },
    onError,
  });

  return (
    <div className="border-b border-line px-6 py-4">
      <div className="flex items-center gap-3">
        {renaming === null ? (
          <h1 className="flex-1 truncate text-xl text-signal glow">{profile.name}</h1>
        ) : (
          <form
            className="flex flex-1 gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              rename.mutate(renaming);
            }}
          >
            <input
              autoFocus
              value={renaming}
              maxLength={48}
              onChange={(event) => setRenaming(event.target.value)}
              onKeyDown={(event) => event.key === "Escape" && setRenaming(null)}
              className="flex-1 border border-signal bg-void px-2 py-1 outline-none"
            />
            <Button type="submit" variant="primary">
              {t("profiles.save")}
            </Button>
          </form>
        )}
        <Button onClick={() => setRenaming(profile.name)}>{t("profiles.rename")}</Button>
        <Button onClick={() => clone.mutate()} disabled={clone.isPending}>
          {t("profiles.clone")}
        </Button>
        <Button onClick={() => openPath(profile.path)}>{t("mods.openFolder")}</Button>
        <Button
          variant="danger"
          onClick={async () => (await ask(t("profiles.confirmDelete", { name: profile.name }), { kind: "warning" })) && remove.mutate()}
        >
          {t("profiles.delete")}
        </Button>
      </div>
      <div className="mt-1 text-xs text-ink-dim">
        {t("mods.lockHash")}: <span className="text-phosphor-dim">{profile.lockHash.slice(0, 16)}</span>
      </div>
    </div>
  );
}

function ModRow({ profileId, mod }: { profileId: string; mod: ProfileMod }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useUi((state) => state.showToast);
  const done = () => {
    queryClient.invalidateQueries({ queryKey: ["profileMods", profileId] });
    queryClient.invalidateQueries({ queryKey: ["profiles"] });
  };
  const toggle = useMutation({
    mutationFn: () => api.setModEnabled(profileId, mod.id, !mod.enabled),
    onSettled: done,
    onError: (error) => showToast(errorText(error)),
  });
  const remove = useMutation({
    mutationFn: () => api.uninstallMod(profileId, mod.id),
    onSettled: done,
    onError: (error) => showToast(errorText(error)),
  });
  const hasUpdate = mod.latest !== null && mod.latest !== mod.version;

  return (
    <div className={`flex items-center gap-4 border-b border-line/60 py-3 ${mod.enabled ? "" : "opacity-50"}`}>
      <ModIcon src={mod.icon} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate text-ink">{mod.name}</span>
          <span className="text-xs text-ink-dim">{mod.version}</span>
          <span className="text-xs text-ink-dim">· {mod.owner}</span>
          {mod.isLoader && <span className="text-xs text-phosphor">[{t("mods.loader")}]</span>}
          {mod.isDeprecated && <span className="text-xs text-alarm">[{t("mods.deprecated")}]</span>}
          {hasUpdate && <span className="text-xs text-signal">[{t("mods.updateAvailable", { version: mod.latest })}]</span>}
        </div>
        <div className="truncate text-xs text-ink-dim">{mod.description}</div>
      </div>
      {!mod.isLoader && (
        <>
          <Button variant={mod.enabled ? "phosphor" : "ghost"} disabled={toggle.isPending} onClick={() => toggle.mutate()}>
            {mod.enabled ? t("mods.enabled") : t("mods.disabled")}
          </Button>
          <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {t("mods.remove")}
          </Button>
        </>
      )}
    </div>
  );
}
