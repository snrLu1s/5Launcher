import { FileDown, FileX2 } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { importFromFile, isProfileFile } from "./ImportDialog";
import { Icon } from "./ui";

/** Accepts `.r2z` profiles dropped anywhere on the window. */
export function DropZone() {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "valid" | "invalid">("idle");

  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "enter") {
        setState(payload.paths.some(isProfileFile) ? "valid" : "invalid");
      } else if (payload.type === "leave") {
        setState("idle");
      } else if (payload.type === "drop") {
        setState("idle");
        const file = payload.paths.find(isProfileFile);
        if (file) importFromFile(file);
      }
    });
    return () => {
      unlisten.then((stop) => stop());
    };
  }, []);

  if (state === "idle") return null;
  const valid = state === "valid";
  return (
    <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-void/80 p-10">
      <div
        className={`flex h-full w-full animate-enter flex-col items-center justify-center border-2 border-dashed ${
          valid ? "border-signal bg-signal/8 text-signal" : "border-alarm/70 bg-alarm/5 text-alarm"
        }`}
      >
        <Icon icon={valid ? FileDown : FileX2} size={56} className="glow" />
        <p className="mt-4 text-lg font-bold uppercase tracking-[0.2em] glow">
          {valid ? t("import.dropHere") : t("import.dropWrongType")}
        </p>
      </div>
    </div>
  );
}
