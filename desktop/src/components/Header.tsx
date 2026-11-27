import { useTranslation } from "react-i18next";
import { profileActions } from "../lib/actions";
import { useUnreadTotal } from "../lib/feed";
import { useGame } from "../lib/game";
import { type Screen, useUi } from "../stores/ui";
import { useProfiles } from "./Sidebar";
import { Button } from "./ui";

const TABS: Screen[] = ["mods", "browse", "group", "settings", "logs"];

export function Header() {
  const { t } = useTranslation();
  const { screen, setScreen, profileId } = useUi();
  const profile = useProfiles().data?.find((p) => p.id === profileId);
  const run = useGame((state) => state.run);
  const unread = useUnreadTotal();

  return (
    <header className="flex items-stretch border-b border-line bg-panel/90">
      <nav className="flex flex-1">
        {TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setScreen(tab)}
            className={`relative px-5 py-3.5 text-xs font-bold uppercase tracking-[0.22em] transition-colors duration-150 ${
              screen === tab ? "text-signal glow" : "text-ink-dim hover:bg-panel-hover hover:text-ink"
            }`}
          >
            {t(`nav.${tab}`)}
            {tab === "group" && unread > 0 && (
              <span className="ml-1.5 inline-block min-w-4 bg-signal px-1 text-[10px] leading-4 text-void">{unread > 99 ? "99+" : unread}</span>
            )}
            <span
              className={`absolute inset-x-3 bottom-0 h-0.5 bg-signal shadow-[0_0_10px_rgb(255_138_0/0.8)] transition-transform duration-200 ${
                screen === tab ? "scale-x-100" : "scale-x-0"
              }`}
            />
          </button>
        ))}
      </nav>
      <div className="flex items-center gap-2 px-4">
        <Button disabled={!!run} onClick={() => profileActions.launch(null)}>
          {t("play.vanilla")}
        </Button>
        <Button
          variant="primary"
          className="min-w-36 px-6 py-2 text-sm"
          disabled={!profileId || !!run}
          title={profile ? t("play.withProfile", { name: profile.name }) : undefined}
          onClick={() => profileActions.launch(profileId)}
        >
          {run ? (run.running ? `● ${t("play.inGame")}` : t("play.starting")) : `▶ ${t("play.play")}`}
        </Button>
      </div>
    </header>
  );
}
