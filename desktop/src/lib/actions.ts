import type { QueryClient } from "@tanstack/react-query";
import { save } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api";
import type { PackageDetails, Profile, ProfileMod } from "../api/types";
import { confirmAction, showCode } from "../components/Dialogs";
import { requestInstall } from "../components/InstallDialog";
import i18n from "../i18n";
import { useUi } from "../stores/ui";
import { errorText, isCancelled } from "./errors";
import { runJob } from "./jobs";

const t = i18n.t.bind(i18n);

function report(error: unknown) {
  if (!isCancelled(error)) useUi.getState().showToast(errorText(error));
}

async function attempt(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    report(error);
  }
}

export function refreshProfiles(queryClient: QueryClient, profileId?: string) {
  queryClient.invalidateQueries({ queryKey: ["profiles"] });
  queryClient.invalidateQueries({ queryKey: profileId ? ["profileMods", profileId] : ["profileMods"] });
}

export const profileActions = {
  launch: (profileId: string | null) =>
    attempt(async () => {
      await api.launchGame(profileId);
      useUi.getState().showToast(t("play.started"));
    }),

  openFolder: (profile: Profile) => attempt(() => openPath(profile.path)),

  clone: (profile: Profile, queryClient: QueryClient) =>
    attempt(async () => {
      const name = t("profiles.cloneName", { name: profile.name }).slice(0, 48);
      const created = await runJob(name, (jobId) => api.cloneProfile(profile.id, name, jobId));
      useUi.getState().setProfileId(created.id);
      refreshProfiles(queryClient);
    }),

  exportCode: (profile: Profile) =>
    attempt(async () => {
      useUi.getState().showToast(t("profiles.exporting"));
      const code = await api.exportProfileCode(profile.id);
      showCode(t("dialogs.codeTitle", { name: profile.name }), code);
    }),

  exportFile: (profile: Profile) =>
    attempt(async () => {
      const safeName = profile.name.replace(/[\/:*?"<>|]/g, "_");
      const path = await save({ defaultPath: `${safeName}.r2z`, filters: [{ name: "r2modman profile", extensions: ["r2z"] }] });
      if (!path) return;
      await api.exportProfileFile(profile.id, path);
      useUi.getState().showToast(t("profiles.exportedFile", { path }));
    }),

  remove: (profile: Profile, queryClient: QueryClient) =>
    attempt(async () => {
      const ok = await confirmAction({
        title: t("profiles.deleteTitle"),
        message: t("profiles.confirmDelete", { name: profile.name }),
        confirmLabel: t("profiles.delete"),
        danger: true,
      });
      if (!ok) return;
      await api.deleteProfile(profile.id);
      queryClient.removeQueries({ queryKey: ["profileMods", profile.id] });
      if (useUi.getState().profileId === profile.id) useUi.getState().setProfileId(null);
      refreshProfiles(queryClient);
    }),
};

export const modActions = {
  toggle: (profileId: string, mod: ProfileMod, queryClient: QueryClient) =>
    attempt(async () => {
      await api.setModEnabled(profileId, mod.id, !mod.enabled);
      refreshProfiles(queryClient, profileId);
    }),

  update: (profileId: string, mod: ProfileMod) =>
    mod.latest ? requestInstall(profileId, [{ id: mod.id, version: mod.latest }]) : Promise.resolve(),

  installVersion: (profileId: string, id: string, version: string) => requestInstall(profileId, [{ id, version }]),

  openOnSite: (url: string | null | undefined) => attempt(async () => url && (await openUrl(url))),

  openFolder: (profileId: string, mod: ProfileMod) =>
    attempt(async () => {
      const paths = await api.modPaths(profileId, mod.id);
      if (!paths.folder) throw { code: "other", message: t("mods.noFolder") };
      await openPath(paths.folder);
    }),

  openConfig: (profileId: string, mod: ProfileMod, profile: Profile | undefined) =>
    attempt(async () => {
      const paths = await api.modPaths(profileId, mod.id);
      if (paths.configs.length > 0) {
        await openPath(paths.configs[0]);
        return;
      }
      useUi.getState().showToast(t("mods.noConfig"));
      if (profile) await openPath(`${profile.path}\\BepInEx\\config`);
    }),

  remove: (profileId: string, mod: ProfileMod, queryClient: QueryClient) =>
    attempt(async () => {
      const ok = await confirmAction({
        title: t("mods.removeTitle"),
        message: t("mods.confirmRemove", { name: mod.name }),
        confirmLabel: t("mods.remove"),
        danger: true,
      });
      if (!ok) return;
      await api.uninstallMod(profileId, mod.id);
      refreshProfiles(queryClient, profileId);
    }),
};

export function fetchPackage(queryClient: QueryClient, fullName: string): Promise<PackageDetails | null> {
  return queryClient
    .fetchQuery({ queryKey: ["package", fullName], queryFn: () => api.packageDetails(fullName), staleTime: 60_000 })
    .catch(() => null);
}

export async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
  useUi.getState().showToast(t("common.copied", { text }));
}
