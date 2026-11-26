import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { Button, Card, SectionTitle } from "../components/ui";
import { LANGUAGES, setLanguage } from "../i18n";
import { errorText } from "../lib/errors";
import { useUi } from "../stores/ui";

export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { scanlines, setScanlines, showToast } = useUi();
  const game = useQuery({ queryKey: ["gameInfo"], queryFn: api.gameInfo });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["gameInfo"] });

  const chooseFolder = useMutation({
    mutationFn: async () => {
      const path = await open({ directory: true });
      if (typeof path === "string") await api.setGameDir(path);
    },
    onSuccess: refresh,
    onError: (error) => showToast(errorText(error)),
  });
  const removeDoorstop = useMutation({
    mutationFn: api.removeDoorstop,
    onSuccess: refresh,
    onError: (error) => showToast(errorText(error)),
  });

  return (
    <div className="max-w-3xl animate-enter space-y-4 p-6">
      <Card className="p-5">
        <SectionTitle>{t("settings.game")}</SectionTitle>
        <div className="flex items-center gap-3">
          <code className={`flex-1 truncate ${game.data?.gameDir ? "text-phosphor" : "text-alarm"}`}>
            {game.data?.gameDir ?? t("settings.notFound")}
          </code>
          <Button onClick={() => chooseFolder.mutate()}>{t("settings.choose")}</Button>
        </div>
        <div className="mt-2 text-xs text-ink-dim">
          {t("settings.steam")}: {game.data?.steamDir ?? t("settings.steamMissing")}
        </div>
      </Card>

      <Card className="p-5">
        <SectionTitle>{t("settings.doorstop")}</SectionTitle>
        <p className="mb-3 text-xs text-ink-dim">{t("settings.doorstopHint")}</p>
        <div className="flex items-center gap-3">
          <span className={game.data?.doorstopInstalled ? "text-signal" : "text-ink-dim"}>
            {game.data?.doorstopInstalled ? t("settings.doorstopInstalled") : t("settings.doorstopAbsent")}
          </span>
          <Button
            variant="danger"
            disabled={!game.data?.doorstopInstalled || removeDoorstop.isPending}
            onClick={() => removeDoorstop.mutate()}
          >
            {t("settings.removeDoorstop")}
          </Button>
        </div>
      </Card>

      <Card className="p-5">
        <SectionTitle>{t("settings.interface")}</SectionTitle>
        <label className="flex items-center gap-2">
          <input type="checkbox" className="accent-signal" checked={scanlines} onChange={(e) => setScanlines(e.target.checked)} />
          {t("settings.scanlines")}
        </label>
        <div className="mt-3 flex items-center gap-2">
          <span className="text-ink-dim">{t("settings.language")}:</span>
          {LANGUAGES.map((language) => (
            <Button
              key={language}
              size="sm"
              variant={i18n.language === language ? "outline" : "ghost"}
              onClick={() => setLanguage(language)}
            >
              {language}
            </Button>
          ))}
        </div>
      </Card>
    </div>
  );
}
