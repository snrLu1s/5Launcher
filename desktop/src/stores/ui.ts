import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Screen = "mods" | "browse" | "group" | "settings" | "logs";

interface UiState {
  screen: Screen;
  profileId: string | null;
  scanlines: boolean;
  toast: string | null;
  renamingProfileId: string | null;
  setRenamingProfileId: (id: string | null) => void;
  setScreen: (screen: Screen) => void;
  setProfileId: (id: string | null) => void;
  setScanlines: (enabled: boolean) => void;
  showToast: (message: string | null) => void;
}

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      screen: "mods",
      profileId: null,
      scanlines: true,
      toast: null,
      renamingProfileId: null,
      setRenamingProfileId: (renamingProfileId) => set({ renamingProfileId }),
      setScreen: (screen) => set({ screen }),
      setProfileId: (profileId) => set({ profileId }),
      setScanlines: (scanlines) => set({ scanlines }),
      showToast: (toast) => set({ toast }),
    }),
    { name: "ui", partialize: (state) => ({ scanlines: state.scanlines, profileId: state.profileId }) },
  ),
);
