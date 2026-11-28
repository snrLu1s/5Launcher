import { useQueries, useQuery } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api } from "../api";
import { syncApi } from "../api/sync";
import type { Profile } from "../api/types";
import { promptText } from "../components/Dialogs";
import i18n from "../i18n";
import { useUi } from "../stores/ui";
import { errorText } from "./errors";
import { useAccount } from "./sync";

export type LibrarySort = "lastPlayed" | "name" | "mods" | "playtime";

export interface Folder {
  id: string;
  name: string;
  collapsed: boolean;
}

interface LibraryState {
  /** In the order they are shown. */
  folders: Folder[];
  /** Profile id → folder id; profiles not listed sit outside any folder. */
  placement: Record<string, string>;
  sort: LibrarySort;
  setSort: (sort: LibrarySort) => void;
  addFolder: (name: string) => string;
  renameFolder: (id: string, name: string) => void;
  removeFolder: (id: string) => void;
  moveFolder: (id: string, step: -1 | 1) => void;
  toggleFolder: (id: string) => void;
  place: (profileId: string, folderId: string | null) => void;
}

/** Folders are a view on this computer only, so they live with the other UI preferences. */
export const useLibrary = create<LibraryState>()(
  persist(
    (set) => ({
      folders: [],
      placement: {},
      sort: "lastPlayed",
      setSort: (sort) => set({ sort }),
      addFolder: (name) => {
        const id = crypto.randomUUID();
        set((state) => ({ folders: [...state.folders, { id, name, collapsed: false }] }));
        return id;
      },
      renameFolder: (id, name) => set((state) => ({ folders: state.folders.map((f) => (f.id === id ? { ...f, name } : f)) })),
      removeFolder: (id) =>
        set((state) => ({
          folders: state.folders.filter((f) => f.id !== id),
          placement: Object.fromEntries(Object.entries(state.placement).filter(([, folder]) => folder !== id)),
        })),
      moveFolder: (id, step) =>
        set((state) => {
          const folders = [...state.folders];
          const from = folders.findIndex((f) => f.id === id);
          const to = from + step;
          if (from < 0 || to < 0 || to >= folders.length) return state;
          [folders[from], folders[to]] = [folders[to], folders[from]];
          return { folders };
        }),
      toggleFolder: (id) => set((state) => ({ folders: state.folders.map((f) => (f.id === id ? { ...f, collapsed: !f.collapsed } : f)) })),
      place: (profileId, folderId) =>
        set((state) => {
          const placement = { ...state.placement };
          if (folderId) placement[profileId] = folderId;
          else delete placement[profileId];
          return { placement };
        }),
    }),
    { name: "library" },
  ),
);

export async function newFolder() {
  const name = await promptText({ title: i18n.t("library.newFolder"), label: i18n.t("library.folderName"), confirmLabel: i18n.t("library.create") });
  return name ? useLibrary.getState().addFolder(name) : null;
}

export function sortProfiles(profiles: Profile[], sort: LibrarySort) {
  const byName = (a: Profile, b: Profile) => a.name.localeCompare(b.name);
  const compare: Record<LibrarySort, (a: Profile, b: Profile) => number> = {
    name: byName,
    lastPlayed: (a, b) => (b.playtime.lastPlayed ?? 0) - (a.playtime.lastPlayed ?? 0) || byName(a, b),
    mods: (a, b) => b.modCount - a.modCount || byName(a, b),
    playtime: (a, b) => b.playtime.seconds - a.playtime.seconds || byName(a, b),
  };
  return [...profiles].sort(compare[sort]);
}

export function useCover(profileId: string) {
  return useQuery({ queryKey: ["cover", profileId], queryFn: () => api.profileCover(profileId), staleTime: 5 * 60_000 });
}

export async function chooseCover(queryClient: QueryClient, profileId: string, reset = false) {
  try {
    const path = reset ? null : await open({ multiple: false, filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp"] }] });
    if (!reset && !path) return;
    await api.setProfileCover(profileId, path as string | null);
    queryClient.invalidateQueries({ queryKey: ["cover", profileId] });
  } catch (error) {
    useUi.getState().showToast(errorText(error));
  }
}

/** Group name and the viewer's role for every group profile, from the account and the profiles' own links. */
export function useProfileGroups() {
  const groups = useAccount().data?.groups ?? [];
  return (profile: Profile) => groups.find((group) => group.id === profile.groupId) ?? null;
}

export interface Badges {
  updates: number;
  crashed: boolean;
  outOfSync: boolean;
}

/** What a profile card warns about: pending updates, a crash last time, a group build it does not match. */
export function useBadges(profiles: Profile[]) {
  const reports = useQueries({
    queries: profiles.map((profile) => ({
      queryKey: ["report", profile.id],
      queryFn: () => api.profileReport(profile.id),
      staleTime: 5 * 60_000,
    })),
  });
  const groupIds = [...new Set(profiles.map((profile) => profile.groupId).filter((id): id is string => !!id))];
  const statuses = useQueries({
    queries: groupIds.map((groupId) => ({ queryKey: ["syncStatus", groupId], queryFn: () => syncApi.status(groupId), staleTime: 60_000, retry: false })),
  });
  return (profile: Profile): Badges => {
    const report = reports[profiles.indexOf(profile)]?.data;
    const status = profile.groupId ? statuses[groupIds.indexOf(profile.groupId)]?.data : undefined;
    return {
      updates: report?.updates.length ?? 0,
      crashed: profile.playtime.crashed,
      outOfSync: !!status && !status.upToDate && !!status.remote,
    };
  };
}
