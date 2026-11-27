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
