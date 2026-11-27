import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minimize2, Minus, X, type LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SPRING } from "../lib/motion";

const appWindow = getCurrentWindow();

/**
 * macOS-style lights in the Windows order: minimize, maximize, close (rightmost). The glyphs only
 * appear while the group is hovered, and the lights turn grey when the window is not focused.
 */
export function WindowControls() {
  const { t } = useTranslation();
  const [focused, setFocused] = useState(true);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    appWindow.isMaximized().then(setMaximized).catch(() => {});
    const focus = appWindow.onFocusChanged(({ payload }) => setFocused(payload));
    const resize = appWindow.onResized(() => {
      appWindow.isMaximized().then(setMaximized).catch(() => {});
    });
    return () => {
      focus.then((unlisten) => unlisten());
      resize.then((unlisten) => unlisten());
    };
  }, []);

  return (
    <div className="group/lights flex items-center gap-2">
      <Light color="#febc2e" glyph={Minus} label={t("window.minimize")} focused={focused} onClick={() => appWindow.minimize()} />
      <Light
        color="#28c840"
        glyph={maximized ? Minimize2 : Maximize2}
        label={maximized ? t("window.restore") : t("window.maximize")}
        focused={focused}
        onClick={() => appWindow.toggleMaximize()}
      />
      <Light color="#ff5f57" glyph={X} label={t("window.close")} focused={focused} onClick={() => appWindow.close()} />
    </div>
  );
}

function Light({
  color,
  glyph: Glyph,
  label,
  focused,
  onClick,
}: {
  color: string;
  glyph: LucideIcon;
  label: string;
  focused: boolean;
  onClick: () => void;
}) {
  return (
    <motion.button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      whileTap={{ scale: 0.85 }}
      transition={SPRING}
      className="flex h-3.5 w-3.5 items-center justify-center rounded-full border border-black/15 shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] group-hover/lights:!bg-[var(--light)]"
      style={{ background: focused ? color : "var(--light-idle)", ["--light" as string]: color }}
    >
      <Glyph size={9} strokeWidth={3} className="text-black/60 opacity-0 transition-opacity duration-150 group-hover/lights:opacity-100" />
    </motion.button>
  );
}
