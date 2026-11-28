import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Screen = "home" | "mods" | "browse" | "group" | "settings" | "logs";
export type Theme = "console" | "white" | "black" | "minimal";
export type ProfileTab = "mods" | "configs" | "snapshots";

interface UiState {
  screen: Screen;
  profileId: string | null;
  scanlines: boolean;
  theme: Theme;
  reduceTransparency: boolean;
  /** Full animations even when Windows asks for less motion. */
  fullMotion: boolean;
  discord: boolean;
  toast: string | null;
  /** The sync server could not be reached lately; groups wait, the rest of the launcher works. */
  syncDown: boolean;
  renamingProfileId: string | null;
  profileTab: ProfileTab;
  configPath: string | null;
  /** The sort Thunderstore opens with, e.g. from "See all" under Trending. */
  browseSort: import("../api/types").SortOrder;
  /** A package to open straight away, e.g. from Trending on Home. */
  browseSelect: string | null;
  openBrowse: (sort: import("../api/types").SortOrder, select?: string) => void;
  openConfig: (path: string | null) => void;
  setProfileTab: (tab: ProfileTab) => void;
  setRenamingProfileId: (id: string | null) => void;
  setScreen: (screen: Screen) => void;
  setProfileId: (id: string | null) => void;
  setScanlines: (enabled: boolean) => void;
  setTheme: (theme: Theme) => void;
  setReduceTransparency: (enabled: boolean) => void;
  setFullMotion: (enabled: boolean) => void;
  setDiscord: (enabled: boolean) => void;
  showToast: (message: string | null) => void;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      screen: "home",
      browseSort: "popular",
      browseSelect: null,
      openBrowse: (browseSort, select) => set({ screen: "browse", browseSort, browseSelect: select ?? null }),
      profileId: null,
      scanlines: true,
      theme: "console",
      reduceTransparency: false,
      fullMotion: false,
      discord: true,
      toast: null,
      syncDown: false,
      renamingProfileId: null,
      profileTab: "mods",
      configPath: null,
      openConfig: (configPath) => set({ screen: "mods", profileTab: "configs", configPath }),
      setProfileTab: (profileTab) => set({ profileTab }),
      setRenamingProfileId: (renamingProfileId) => set({ renamingProfileId }),
      setScreen: (screen) => set({ screen }),
      setProfileId: (profileId) => set({ profileId, configPath: null }),
      setScanlines: (scanlines) => set({ scanlines }),
      setTheme: (theme) => set({ theme }),
      setReduceTransparency: (reduceTransparency) => set({ reduceTransparency }),
      setFullMotion: (fullMotion) => set({ fullMotion }),
      setDiscord: (discord) => set({ discord }),
      showToast: (toast) => set({ toast }),
    }),
    { name: "ui", partialize: (state) => ({
        scanlines: state.scanlines,
        discord: state.discord,
        theme: state.theme,
        reduceTransparency: state.reduceTransparency,
        fullMotion: state.fullMotion,
        profileId: state.profileId,
      }) },
  ),
);
