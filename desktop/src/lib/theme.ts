import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useUi, type Theme } from "../stores/ui";

export interface VibrancyInfo {
  supported: boolean;
  active: boolean;
  enabled: boolean;
}

export function useVibrancy() {
  return useQuery({ queryKey: ["vibrancy"], queryFn: () => invoke<VibrancyInfo>("window_vibrancy"), staleTime: Infinity });
}

export const setWindowMica = (enabled: boolean) => invoke<void>("set_window_mica", { enabled });

export const THEMES: Theme[] = ["console", "white", "black", "minimal"];

/** Applied before the first render too, so a saved theme never flashes the default one. */
export function applyTheme(theme: Theme, reduceTransparency: boolean, vibrancy: boolean) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.toggleAttribute("data-reduce-transparency", reduceTransparency);
  root.dataset.vibrancy = vibrancy && !reduceTransparency && theme !== "minimal" ? "on" : "off";
}

/** Keeps the page and the native window (Mica tint, title bar) on the same theme. */
export function useThemeSync() {
  const theme = useUi((state) => state.theme);
  const reduce = useUi((state) => state.reduceTransparency);
  const fullMotion = useUi((state) => state.fullMotion);
  const vibrancy = useVibrancy().data?.active ?? false;

  useEffect(() => {
    applyTheme(theme, reduce, vibrancy);
    document.documentElement.toggleAttribute("data-full-motion", fullMotion);
    invoke("set_window_look", { light: theme === "white", material: !reduce && theme !== "minimal" }).catch(() => {});
  }, [theme, reduce, vibrancy, fullMotion]);
}

const initial = useUi.getState();
applyTheme(initial.theme, initial.reduceTransparency, false);
