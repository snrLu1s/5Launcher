import {
  Download,
  Eraser,
  FolderSearch,
  Gamepad2,
  HardDrive,
  Languages,
  MessageCircle,
  Monitor,
  Rows3,
  UserRound,
  Moon,
  Palette,
  Plug,
  RefreshCw,
  Sun,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { systemApi } from "../api/system";
import { confirmAction } from "../components/Dialogs";
import { checkForUpdate } from "../components/SystemDialogs";
import { Button, Card, Icon, IconButton, SectionTitle, Toggle } from "../components/ui";
import { useAccountDialog } from "../components/AccountDialog";
import { syncApi } from "../api/sync";
import { useAccount } from "../lib/sync";
import { LANGUAGES, setLanguage } from "../i18n";
import { errorText } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { setWindowMica, THEMES, useVibrancy } from "../lib/theme";
import { type Theme, useUi } from "../stores/ui";

export function SettingsScreen() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { discord, setDiscord, showToast } = useUi();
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
      <AccountCard />
      <Card className="p-5">
        <SectionTitle icon={Gamepad2}>{t("settings.game")}</SectionTitle>
        <div className="flex items-center gap-3">
          <code className={`flex-1 truncate ${game.data?.gameDir ? "text-phosphor" : "text-alarm"}`}>
            {game.data?.gameDir ?? t("settings.notFound")}
          </code>
          <Button icon={FolderSearch} onClick={() => chooseFolder.mutate()}>
            {t("settings.choose")}
          </Button>
        </div>
        <div className="mt-2 text-xs text-ink-dim">
          {t("settings.steam")}: {game.data?.steamDir ?? t("settings.steamMissing")}
        </div>
      </Card>

      <Card className="p-5">
        <SectionTitle icon={Plug}>{t("settings.doorstop")}</SectionTitle>
        <p className="mb-3 text-xs text-ink-dim">{t("settings.doorstopHint")}</p>
        <div className="flex items-center gap-3">
          <span className={game.data?.doorstopInstalled ? "text-signal" : "text-ink-dim"}>
            {game.data?.doorstopInstalled ? t("settings.doorstopInstalled") : t("settings.doorstopAbsent")}
          </span>
          <Button
            variant="danger"
            icon={Trash2}
            disabled={!game.data?.doorstopInstalled || removeDoorstop.isPending}
            onClick={() => removeDoorstop.mutate()}
          >
            {t("settings.removeDoorstop")}
          </Button>
        </div>
      </Card>

      <AppearanceCard />

      <Card className="p-5">
        <SectionTitle icon={MessageCircle}>Discord</SectionTitle>
        <Toggle checked={discord} onChange={setDiscord} label={t("settings.discord")} hint={t("settings.discordHint")} />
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
      <SectionTitle icon={HardDrive}>{t("settings.storage")}</SectionTitle>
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
        <Button variant="danger" icon={Eraser} disabled={!reclaimable || clean.isPending} onClick={askClean}>
          {t("settings.clean")}
        </Button>
        <IconButton icon={RefreshCw} label={t("crash.refresh")} disabled={usage.isFetching} onClick={() => usage.refetch()} />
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
        <SectionTitle icon={RefreshCw}>{t("settings.updates")}</SectionTitle>
        <span className="text-sm text-ink-dim">{t("settings.version", { version: version.data ?? "…" })}</span>
      </div>
      <Button variant="outline" icon={Download} disabled={check.isPending} onClick={() => check.mutate()}>
        {t("settings.checkUpdates")}
      </Button>
    </Card>
  );
}

const THEME_ICONS: Record<Theme, LucideIcon> = { console: Monitor, white: Sun, black: Moon, minimal: Rows3 };

/** A miniature window painted with the theme's own variables, so it previews the real colours. */
function ThemeTile({ theme, active, onSelect }: { theme: Theme; active: boolean; onSelect: () => void }) {
  const { t } = useTranslation();
  const surface = { background: "var(--glass-strong)", border: "1px solid var(--glass-edge)" };
  return (
    <button
      onClick={onSelect}
      aria-pressed={active}
      className={`press flex flex-1 flex-col gap-2 rounded-[var(--radius-md)] border p-2 text-left ${
        active ? "border-signal bg-signal/10" : "border-line hover:border-line-bright"
      }`}
    >
      <div data-theme={theme} className="h-20 overflow-hidden rounded-[10px] p-1.5" style={{ background: "var(--bg-solid)" }}>
        <div className="flex h-full gap-1">
          <div className="w-1/4 rounded-md" style={surface} />
          <div className="flex flex-1 flex-col gap-1">
            <div className="h-3 rounded-full" style={surface} />
            <div className="flex-1 rounded-md p-1.5" style={{ background: "var(--panel)", border: "1px solid var(--glass-edge)" }}>
              <div className="h-1.5 w-2/3 rounded-full" style={{ background: "var(--ink)" }} />
              <div className="mt-1 h-1.5 w-1/3 rounded-full" style={{ background: "var(--ink-faint)" }} />
              <div className="mt-1.5 h-2.5 w-8 rounded-full" style={{ background: "var(--signal)" }} />
            </div>
          </div>
        </div>
      </div>
      <span className={`flex items-center gap-1.5 text-sm ${active ? "text-signal" : "text-ink"}`}>
        <Icon icon={THEME_ICONS[theme]} size={15} />
        {t(`settings.themes.${theme}`)}
      </span>
    </button>
  );
}

function AppearanceCard() {
  const { t, i18n } = useTranslation();
  const { theme, setTheme, scanlines, setScanlines, reduceTransparency, setReduceTransparency, fullMotion, setFullMotion } = useUi();
  const vibrancy = useVibrancy();
  return (
    <Card className="p-5">
      <SectionTitle icon={Palette}>{t("settings.interface")}</SectionTitle>
      <div className="flex gap-3">
        {THEMES.map((option) => (
          <ThemeTile key={option} theme={option} active={theme === option} onSelect={() => setTheme(option)} />
        ))}
      </div>
      <div className="mt-4 space-y-1">
        <Toggle
          checked={reduceTransparency}
          onChange={setReduceTransparency}
          label={t("settings.reduceTransparency")}
          hint={t("settings.reduceTransparencyHint")}
        />
        <Toggle checked={fullMotion} onChange={setFullMotion} label={t("settings.fullMotion")} hint={t("settings.fullMotionHint")} />
        {theme === "console" && <Toggle checked={scanlines} onChange={setScanlines} label={t("settings.scanlines")} />}
        {vibrancy.data?.supported && (
          <Toggle
            checked={vibrancy.data.enabled}
            onChange={async (enabled) => {
              await setWindowMica(enabled);
              vibrancy.refetch();
            }}
            label={t("settings.mica")}
            hint={vibrancy.data.enabled !== vibrancy.data.active ? t("settings.micaRestart") : t("settings.micaHint")}
          />
        )}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Icon icon={Languages} size={16} className="text-ink-dim" />
        <span className="text-ink-dim">{t("settings.language")}:</span>
        {LANGUAGES.map((language) => (
          <Button key={language} size="sm" variant={i18n.language === language ? "outline" : "ghost"} onClick={() => setLanguage(language)}>
            {language === "ru" ? "Русский" : "English"}
          </Button>
        ))}
      </div>
    </Card>
  );
}

/** Signing out keeps the account; deleting removes it and everything of it from the server. */
function AccountCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useUi((state) => state.showToast);
  const account = useAccount().data;
  if (!account) return null;

  const remove = async () => {
    const ok = await confirmAction({
      title: t("account.deleteTitle"),
      message: t("account.deleteMessage", { name: account.nickname }),
      confirmLabel: t("account.delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await syncApi.deleteAccount();
      queryClient.setQueryData(["account"], null);
      queryClient.removeQueries({ queryKey: ["group"] });
      showToast(t("account.deleted"));
    } catch (error) {
      showToast(errorText(error));
    }
  };

  return (
    <Card className="p-5">
      <SectionTitle icon={UserRound}>{t("account.title")}</SectionTitle>
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex-1 text-sm text-ink">{account.nickname}</span>
        <Button onClick={() => useAccountDialog.getState().show(true)}>{t("account.edit")}</Button>
        <Button variant="danger" icon={Trash2} onClick={remove}>
          {t("account.delete")}
        </Button>
      </div>
      <p className="mt-2 text-xs text-ink-dim">{t("account.deleteHint")}</p>
    </Card>
  );
}
