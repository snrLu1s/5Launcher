import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Screen = "mods" | "browse" | "group" | "settings" | "logs";
export type ProfileTab = "mods" | "configs" | "snapshots";

interface UiState {
  screen: Screen;
  profileId: string | null;
  scanlines: boolean;
  discord: boolean;
  toast: string | null;
  renamingProfileId: string | null;
  profileTab: ProfileTab;
  configPath: string | null;
  openConfig: (path: string | null) => void;
  setProfileTab: (tab: ProfileTab) => void;
  setRenamingProfileId: (id: string | null) => void;
  setScreen: (screen: Screen) => void;
  setProfileId: (id: string | null) => void;
  setScanlines: (enabled: boolean) => void;
  setDiscord: (enabled: boolean) => void;
  showToast: (message: string | null) => void;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      screen: "mods",
      profileId: null,
      scanlines: true,
      discord: true,
      toast: null,
      renamingProfileId: null,
      profileTab: "mods",
      configPath: null,
      openConfig: (configPath) => set({ screen: "mods", profileTab: "configs", configPath }),
      setProfileTab: (profileTab) => set({ profileTab }),
      setRenamingProfileId: (renamingProfileId) => set({ renamingProfileId }),
      setScreen: (screen) => set({ screen }),
      setProfileId: (profileId) => set({ profileId, configPath: null }),
      setScanlines: (scanlines) => set({ scanlines }),
      setDiscord: (discord) => set({ discord }),
      showToast: (toast) => set({ toast }),
    }),
    { name: "ui", partialize: (state) => ({ scanlines: state.scanlines, discord: state.discord, profileId: state.profileId }) },
  ),
);
