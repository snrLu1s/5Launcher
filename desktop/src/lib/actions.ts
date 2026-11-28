import type { QueryClient } from "@tanstack/react-query";
import { save } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api";
import type { PackageDetails, Profile, ProfileMod } from "../api/types";
import { confirmAction, showCode } from "../components/Dialogs";
import { requestInstall } from "../components/InstallDialog";
import { launchWithPreflight } from "../components/SyncDialogs";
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
  for (const key of ["profileMods", "report", "snapshots", "configs", "config", "cover"]) {
    queryClient.invalidateQueries({ queryKey: profileId ? [key, profileId] : [key] });
  }
}

export const profileActions = {
  launch: (profileId: string | null) => launchWithPreflight(profileId),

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

const DISCORD_LIMIT = 2000;

/** "Name — version" per line; the Discord flavour is a markdown list that fits one message. */
export function modListText(mods: ProfileMod[], format: "plain" | "discord", title: string) {
  if (format === "plain") return mods.map((mod) => `${mod.name} — ${mod.version}`).join("\n");
  const lines = [`**${title}** (${mods.length})`];
  for (const [index, mod] of mods.entries()) {
    const line = `- ${mod.name} — \`${mod.version}\``;
    const rest = t("menu.andMore", { count: mods.length - index });
    if ([...lines, line, rest].join("\n").length > DISCORD_LIMIT) {
      lines.push(rest);
      break;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

export const bulkActions = {
  copyList: (profile: Profile, format: "plain" | "discord") =>
    attempt(async () => {
      const mods = (await api.profileMods(profile.id)).filter((mod) => !mod.isLoader);
      await navigator.clipboard.writeText(modListText(mods, format, profile.name));
      useUi.getState().showToast(t("menu.listCopied", { count: mods.length }));
    }),

  setAll: (profile: Profile, enabled: boolean, queryClient: QueryClient) =>
    attempt(async () => {
      await api.setAllModsEnabled(profile.id, enabled);
      refreshProfiles(queryClient, profile.id);
    }),

  removeDisabled: (profile: Profile, queryClient: QueryClient) =>
    attempt(async () => {
      const disabled = (await api.profileMods(profile.id)).filter((mod) => !mod.enabled && !mod.isLoader);
      if (disabled.length === 0) {
        useUi.getState().showToast(t("menu.noDisabled"));
        return;
      }
      const names = disabled.map((mod) => `${mod.name} ${mod.version}`).join("\n");
      const ok = await confirmAction({
        title: t("menu.removeDisabledTitle", { count: disabled.length }),
        message: `${names}\n\n${t("menu.removeDisabledHint")}`,
        confirmLabel: t("mods.remove"),
        danger: true,
      });
      if (!ok) return;
      const removed = await api.removeDisabledMods(profile.id);
      useUi.getState().showToast(t("menu.removedDisabled", { count: removed }));
      refreshProfiles(queryClient, profile.id);
    }),
};

export const modActions = {
  toggle: (profileId: string, mod: ProfileMod, queryClient: QueryClient) =>
    attempt(async () => {
      await api.setModEnabled(profileId, mod.id, !mod.enabled);
      refreshProfiles(queryClient, profileId);
    }),

  installVersion: (profileId: string, id: string, version: string) => requestInstall(profileId, [{ id, version }]),

  openOnSite: (url: string | null | undefined) => attempt(async () => url && (await openUrl(url))),

  openFolder: (profileId: string, mod: ProfileMod) =>
    attempt(async () => {
      const paths = await api.modPaths(profileId, mod.id);
      if (!paths.folder) throw { code: "other", message: t("mods.noFolder") };
      await openPath(paths.folder);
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
