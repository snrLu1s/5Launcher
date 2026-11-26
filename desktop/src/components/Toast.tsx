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
      key={toast}
      onClick={() => showToast(null)}
      className="fixed bottom-16 right-6 z-50 max-w-md animate-enter break-all border border-signal bg-panel px-4 py-3 text-left text-sm text-ink shadow-[0_0_24px_rgb(255_138_0/0.3)]"
    >
      <span className="mr-2 text-signal">{">"}</span>
      {toast}
    </button>
  );
}
