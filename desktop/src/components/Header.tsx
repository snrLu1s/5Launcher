import { Gamepad2, Layers, Loader2, Play, ScrollText, Settings, Store, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { profileActions } from "../lib/actions";
import { useUnreadTotal } from "../lib/feed";
import { useGame } from "../lib/game";
import { useRefraction } from "../lib/refraction";
import { type Screen, useUi } from "../stores/ui";
import { Segmented } from "./Segmented";
import { useProfiles } from "./Sidebar";
import { Button, IconButton } from "./ui";
import { WindowControls } from "./WindowControls";

const TABS: { value: Screen; icon: typeof Layers }[] = [
  { value: "mods", icon: Layers },
  { value: "browse", icon: Store },
  { value: "group", icon: Users },
  { value: "logs", icon: ScrollText },
  { value: "settings", icon: Settings },
];

export function Header() {
  const { t } = useTranslation();
  const { screen, setScreen, profileId } = useUi();
  const profile = useProfiles().data?.find((p) => p.id === profileId);
  const run = useGame((state) => state.run);
  const unread = useUnreadTotal();
  const glass = useRefraction<HTMLElement>({ strength: 46, band: 22 });

  const items = TABS.map(({ value, icon }) => ({
    value,
    icon,
    label: t(`nav.${value}`),
    badge:
      value === "group" && unread > 0 ? (
        <span className="rounded-[var(--radius-tag)] bg-signal px-1.5 text-[10px] leading-4 text-on-signal">{unread > 99 ? "99+" : unread}</span>
      ) : null,
  }));

  return (
    <header ref={glass.ref} style={glass.style} data-tauri-drag-region className="glass app-bar flex items-center gap-2 rounded-[var(--radius-pane)] px-1.5 py-1.5">
      {glass.filter}
      <nav>
        <Segmented items={items} value={screen} onChange={setScreen} />
      </nav>
      {/* Empty space in the bar moves the window; a double click maximizes it. */}
      <div data-tauri-drag-region className="h-10 flex-1 self-stretch" />
      <IconButton
        icon={Gamepad2}
        label={t("play.vanillaHint")}
        className="h-9 w-9"
        disabled={!!run}
        onClick={() => profileActions.launch(null)}
      />
      <Button
        variant="primary"
        className="play h-9 min-w-32 px-5 text-sm"
        icon={run ? (run.running ? Gamepad2 : Loader2) : Play}
        disabled={!profileId || !!run}
        title={profile ? t("play.withProfile", { name: profile.name }) : undefined}
        onClick={() => profileActions.launch(profileId)}
      >
        {run ? (run.running ? t("play.inGame") : t("play.starting")) : t("play.play")}
      </Button>
      <div className="pl-1.5 pr-2">
        <WindowControls />
      </div>
    </header>
  );
}
