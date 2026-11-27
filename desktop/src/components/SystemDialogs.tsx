import { invoke } from "@tauri-apps/api/core";
import { ChevronRight, ShieldAlert } from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import i18n from "../i18n";
import { useGame } from "../lib/game";
import { useFindingText } from "../screens/LogsScreen";
import { useUi } from "../stores/ui";
import { Button, DialogTitle, Icon, Modal, ProgressBar } from "./ui";

export function CrashNoticeDialog() {
  const { t } = useTranslation();
  const { crash, setCrash } = useGame();
  const { setScreen, setProfileId } = useUi();
  const findingText = useFindingText();
  if (!crash) return null;
  const errors = crash.report.findings.filter((finding) => finding.severity === "error");

  const details = () => {
    setProfileId(crash.profileId);
    setScreen("logs");
    setCrash(null);
  };

  return (
    <Modal onClose={() => setCrash(null)} width={600}>
      <h2 className="mb-2 text-sm font-bold uppercase tracking-[0.25em] text-alarm"><span className="term-only">{"> "}</span>{t("crash.noticeTitle")}</h2>
      <p className="mb-3 text-xs text-ink-dim">{t("crash.noticeHint", { count: errors.length })}</p>
      <ul className="space-y-1 border border-line bg-void/60 p-2 text-sm text-alarm">
        {errors.slice(0, 4).map((finding) => (
          <li key={finding.line} className="break-words">
            <Icon icon={ChevronRight} size={13} className="mr-1 inline" />
            {findingText(finding)}
          </li>
        ))}
      </ul>
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={() => setCrash(null)}>{t("common.close")}</Button>
        <Button variant="primary" onClick={details}>
          {t("crash.details")}
        </Button>
      </div>
    </Modal>
  );
}

interface UpdaterState {
  update: Update | null;
  /** Bytes while downloading; `total` is 0 when the server did not say. */
  download: { done: number; total: number } | null;
}

const useUpdater = create<UpdaterState>(() => ({ update: null, download: null }));

/** `manual` reports "you are up to date" and errors; the startup check stays silent. */
export async function checkForUpdate(manual: boolean) {
  const { showToast } = useUi.getState();
  try {
    const update = await check();
    if (update) useUpdater.setState({ update });
    else if (manual) showToast(i18n.t("update.upToDate"));
  } catch (error) {
    if (manual) showToast(i18n.t("update.checkFailed", { message: String(error) }));
  }
}

export function useUpdateCheck() {
  useEffect(() => {
    const timer = setTimeout(() => checkForUpdate(false), 5_000);
    return () => clearTimeout(timer);
  }, []);
}

export function UpdateDialog() {
  const { t } = useTranslation();
  const { update, download } = useUpdater();
  const showToast = useUi((state) => state.showToast);
  const [current, setCurrent] = useState("");
  useEffect(() => {
    getVersion().then(setCurrent).catch(() => {});
  }, []);
  if (!update) return null;

  const install = async () => {
    let total = 0;
    let received = 0;
    useUpdater.setState({ download: { done: 0, total: 0 } });
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        if (event.event === "Progress") {
          received += event.data.chunkLength;
          useUpdater.setState({ download: { done: received, total } });
        }
      });
      // On Windows the installer closes the app itself; elsewhere it has to be restarted.
      await relaunch();
    } catch (error) {
      useUpdater.setState({ download: null });
      showToast(t("update.failed", { message: String(error) }));
    }
  };

  const busy = download !== null;
  const percent = download?.total ? Math.round((download.done / download.total) * 100) : 0;
  return (
    <Modal onClose={() => !busy && useUpdater.setState({ update: null })} width={560}>
      <h2 className="mb-1 text-sm font-bold uppercase tracking-[0.25em] text-signal glow"><span className="term-only">{"> "}</span>{t("update.title", { version: update.version })}</h2>
      <p className="mb-4 text-xs text-ink-dim">{t("update.current", { version: current })}</p>
      {update.body && (
        <pre className="mb-4 max-h-56 overflow-y-auto whitespace-pre-wrap border border-line bg-void/60 p-3 font-[inherit] text-xs text-ink">{update.body}</pre>
      )}
      {download && (
        <div className="mb-4 space-y-1">
          <ProgressBar done={download.done} total={download.total} />
          <p className="text-xs text-ink-dim">{t("update.downloading", { percent })}</p>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button disabled={busy} onClick={() => useUpdater.setState({ update: null })}>
          {t("update.later")}
        </Button>
        <Button variant="primary" disabled={busy} onClick={install}>
          {t("update.install")}
        </Button>
      </div>
    </Modal>
  );
}

interface RepairNotice {
  profiles: number;
  settings: number;
  fromBackup: boolean;
  keptAs: string;
}

let repairNotice: Promise<RepairNotice | null> | null = null;

/** Shown once after launcher.db had to be repaired at start-up, instead of a raw database error. */
export function RepairNoticeDialog() {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<RepairNotice | null>(null);
  useEffect(() => {
    repairNotice ??= invoke<RepairNotice | null>("db_notice").catch(() => null);
    repairNotice.then(setNotice);
  }, []);
  if (!notice) return null;
  return (
    <Modal onClose={() => setNotice(null)} width={560}>
      <DialogTitle tone="alarm" icon={ShieldAlert}>
        {t("repair.title")}
      </DialogTitle>
      <p className="mt-3 text-sm text-ink">
        {notice.fromBackup ? t("repair.fromBackup") : t("repair.salvaged")} {t("repair.counts", { profiles: notice.profiles })}
      </p>
      <p className="mt-2 break-all text-xs text-ink-dim">{t("repair.kept", { file: notice.keptAs })}</p>
      <div className="mt-6 flex justify-end">
        <Button variant="primary" onClick={() => setNotice(null)}>
          {t("common.ok")}
        </Button>
      </div>
    </Modal>
  );
}
