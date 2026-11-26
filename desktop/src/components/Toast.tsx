import { useEffect } from "react";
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
      onClick={() => showToast(null)}
      className="fixed bottom-6 right-6 z-50 max-w-md border border-signal bg-panel px-4 py-3 text-left text-sm text-ink shadow-[0_0_20px_rgb(255_138_30/0.25)]"
    >
      {toast}
    </button>
  );
}
