import { useTranslation } from "react-i18next";
import { api } from "../api";
import { errorText } from "../lib/errors";
import { type Screen, useUi } from "../stores/ui";
import { Button } from "./ui";

const TABS: Screen[] = ["mods", "browse", "group", "settings", "logs"];

export function Header() {
  const { t } = useTranslation();
  const { screen, setScreen, profileId, showToast } = useUi();

  const launch = async (withMods: boolean) => {
    try {
      await api.launchGame(withMods ? profileId : null);
      showToast(t("play.started"));
    } catch (error) {
      showToast(errorText(error));
    }
  };

  return (
    <header className="flex items-center border-b border-line bg-panel">
      <nav className="flex flex-1">
        {TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setScreen(tab)}
            className={`border-b-2 px-5 py-3 text-xs uppercase tracking-[0.25em] transition-colors ${
              screen === tab ? "border-signal text-signal glow" : "border-transparent text-ink-dim hover:text-ink"
            }`}
          >
            {t(`nav.${tab}`)}
          </button>
        ))}
      </nav>
      <div className="flex gap-2 px-4">
        <Button onClick={() => launch(false)}>{t("play.vanilla")}</Button>
        <Button variant="primary" className="px-6 font-bold" disabled={!profileId} onClick={() => launch(true)}>
          {`▶ ${t("play.play")}`}
        </Button>
      </div>
    </header>
  );
}
