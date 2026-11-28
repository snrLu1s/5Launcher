import { useTranslation } from "react-i18next";
import { CloudOff } from "lucide-react";
import { Info } from "lucide-react";
import { useEffect } from "react";
import { Icon } from "./ui";
import { useUi } from "../stores/ui";

const VISIBLE_MS = 6000;

export function Toast() {
  const { toast, showToast } = useUi();

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = setTimeout(() => showToast(null), VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [toast, showToast]);

  if (!toast) {
    return null;
  }
  return (
    <button
      key={toast}
      onClick={() => showToast(null)}
      className="glass-strong press fixed bottom-20 right-6 z-50 flex max-w-md animate-pop items-start gap-2.5 break-all rounded-[var(--radius-lg)] px-4 py-3 text-left text-sm text-ink"
    >
      <Icon icon={Info} size={17} className="mt-px text-signal" />
      <span>{toast}</span>
    </button>
  );
}

/** Shown instead of a pile of errors while the sync server is out of reach. */
export function SyncDownNote() {
  const { t } = useTranslation();
  const down = useUi((state) => state.syncDown);
  if (!down) return null;
  return (
    <div className="flex items-center gap-2 border-b border-line bg-panel/60 px-4 py-2 text-xs text-ink-dim">
      <Icon icon={CloudOff} size={14} className="text-ink-faint" />
      {t("errors.syncDownNote")}
    </div>
  );
}
