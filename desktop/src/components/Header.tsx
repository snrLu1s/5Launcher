import { Gamepad2, Loader2, Play } from "lucide-react";
import { useTranslation } from "react-i18next";
import { profileActions } from "../lib/actions";
import { useGame } from "../lib/game";
import { useRefraction } from "../lib/refraction";
import { useUi } from "../stores/ui";
import { useProfiles } from "./Sidebar";
import { Button, IconButton } from "./ui";
import { WindowControls } from "./WindowControls";

/** The window's title bar: where you are, Play, and the window buttons. Navigation lives in the sidebar. */
export function Header() {
  const { t } = useTranslation();
  const { screen, profileId } = useUi();
  const profile = useProfiles().data?.find((p) => p.id === profileId);
  const run = useGame((state) => state.run);
  const glass = useRefraction<HTMLElement>({ strength: 46, band: 22 });

  return (
    <header ref={glass.ref} style={glass.style} data-tauri-drag-region className="glass app-bar flex h-11 items-center gap-2 rounded-[var(--radius-pane)] px-1.5">
      {glass.filter}
      <div data-tauri-drag-region className="pointer-events-none min-w-0 flex-1 truncate pl-2.5 text-[13px] text-ink-dim">
        {t(`nav.${screen}`)}
        {profile && screen !== "home" && <span className="text-ink-faint"> · {profile.name}</span>}
      </div>
      <IconButton icon={Gamepad2} label={t("play.vanillaHint")} disabled={!!run} onClick={() => profileActions.launch(null)} />
      <Button
        variant="primary"
        className="play min-w-28"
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
