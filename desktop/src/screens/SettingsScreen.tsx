import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { systemApi } from "../api/system";
import { confirmAction } from "../components/Dialogs";
import { checkForUpdate } from "../components/SystemDialogs";
import { Button, Card, SectionTitle } from "../components/ui";
import { LANGUAGES, setLanguage } from "../i18n";
import { errorText } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { useUi } from "../stores/ui";

export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { scanlines, setScanlines, discord, setDiscord, showToast } = useUi();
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
        <label className="mt-2 flex items-center gap-2">
          <input type="checkbox" className="accent-signal" checked={discord} onChange={(e) => setDiscord(e.target.checked)} />
          {t("settings.discord")}
        </label>
        <p className="ml-6 text-xs text-ink-dim">{t("settings.discordHint")}</p>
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

      <StorageCard />
      <UpdatesCard />
    </div>
  );
}

function StorageCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useUi((state) => state.showToast);
  const usage = useQuery({ queryKey: ["cacheUsage"], queryFn: systemApi.cacheUsage, staleTime: 0 });
  const data = usage.data;
  const clean = useMutation({
    mutationFn: systemApi.cleanCache,
    onSuccess: (result) => {
      queryClient.setQueryData(["cacheUsage"], result.usage);
      showToast(t("settings.cleaned", { size: formatBytes(result.freedBytes) }));
    },
    onError: (error) => showToast(errorText(error)),
  });
  const reclaimable = (data?.unusedBytes ?? 0) + (data?.tempBytes ?? 0);

  const askClean = async () => {
    if (!data) return;
    const ok = await confirmAction({
      title: t("settings.cleanTitle"),
      message: t("settings.cleanMessage", { count: data.unusedPackages, size: formatBytes(reclaimable) }),
      confirmLabel: t("settings.clean"),
      danger: true,
    });
    if (ok) clean.mutate();
  };

  return (
    <Card className="p-5">
      <SectionTitle>{t("settings.storage")}</SectionTitle>
      {!data ? (
        <div className="skeleton h-16 w-full" />
      ) : (
        <div className="space-y-1 text-sm">
          <div>{t("settings.cacheSize", { size: formatBytes(data.archivesBytes + data.extractedBytes), count: data.packages })}</div>
          <div className={data.unusedPackages ? "text-signal" : "text-ink-dim"}>
            {t("settings.unused", { size: formatBytes(data.unusedBytes), count: data.unusedPackages })}
          </div>
          <div className="text-ink-dim">{t("settings.tempSize", { size: formatBytes(data.tempBytes) })}</div>
          <div className="text-ink-dim">{t("settings.logsSize", { size: formatBytes(data.logsBytes) })}</div>
        </div>
      )}
      <p className="mt-2 text-xs text-ink-faint">{t("settings.storageHint")}</p>
      <div className="mt-3 flex gap-2">
        <Button variant="danger" disabled={!reclaimable || clean.isPending} onClick={askClean}>
          {t("settings.clean")}
        </Button>
        <Button disabled={usage.isFetching} onClick={() => usage.refetch()}>
          ↻
        </Button>
      </div>
    </Card>
  );
}

function UpdatesCard() {
  const { t } = useTranslation();
  const version = useQuery({ queryKey: ["appVersion"], queryFn: getVersion, staleTime: Infinity });
  const check = useMutation({ mutationFn: () => checkForUpdate(true) });
  return (
    <Card className="flex items-center gap-3 p-5">
      <div className="flex-1">
        <SectionTitle>{t("settings.updates")}</SectionTitle>
        <span className="text-sm text-ink-dim">{t("settings.version", { version: version.data ?? "…" })}</span>
      </div>
      <Button variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>
        {t("settings.checkUpdates")}
      </Button>
    </Card>
  );
}
