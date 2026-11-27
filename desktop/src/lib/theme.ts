import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useUi, type Theme } from "../stores/ui";

export const THEMES: Theme[] = ["console", "white", "black"];

/** Applied before the first render too, so a saved theme never flashes the default one. */
export function applyTheme(theme: Theme, reduceTransparency: boolean, vibrancy: boolean) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.toggleAttribute("data-reduce-transparency", reduceTransparency);
  root.dataset.vibrancy = vibrancy && !reduceTransparency ? "on" : "off";
}

/** Keeps the page and the native window (Mica tint, title bar) on the same theme. */
export function useThemeSync() {
  const theme = useUi((state) => state.theme);
  const reduce = useUi((state) => state.reduceTransparency);
  const [vibrancy, setVibrancy] = useState(false);

  useEffect(() => {
    invoke<boolean>("window_vibrancy").then(setVibrancy).catch(() => setVibrancy(false));
  }, []);

  useEffect(() => {
    applyTheme(theme, reduce, vibrancy);
    invoke("set_window_look", { light: theme === "white", material: !reduce }).catch(() => {});
  }, [theme, reduce, vibrancy]);
}

const initial = useUi.getState();
applyTheme(initial.theme, initial.reduceTransparency, false);
