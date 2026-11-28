import { TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { Button, DialogTitle, Modal } from "./ui";

type Dialog =
  | { kind: "confirm"; title: string; message: string; confirmLabel: string; danger: boolean; resolve: (ok: boolean) => void }
  | { kind: "code"; title: string; code: string }
  | { kind: "prompt"; title: string; label: string; value: string; confirmLabel: string; resolve: (value: string | null) => void };

const useDialog = create<{ dialog: Dialog | null; set: (dialog: Dialog | null) => void }>((set) => ({
  dialog: null,
  set: (dialog) => set({ dialog }),
}));

export function confirmAction(options: { title: string; message: string; confirmLabel: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) =>
    useDialog.getState().set({ kind: "confirm", danger: false, ...options, resolve }),
  );
}

/** Asks for one line of text, e.g. a name; resolves to null when cancelled. */
export function promptText(options: { title: string; label: string; value?: string; confirmLabel: string }) {
  return new Promise<string | null>((resolve) => useDialog.getState().set({ kind: "prompt", value: "", ...options, resolve }));
}

export function showCode(title: string, code: string) {
  useDialog.getState().set({ kind: "code", title, code });
}

export function DialogHost() {
  const { dialog, set } = useDialog();
  if (!dialog) return null;
  if (dialog.kind === "prompt") return <PromptDialog dialog={dialog} onDone={() => set(null)} />;
  if (dialog.kind === "confirm") {
    const finish = (ok: boolean) => {
      set(null);
      dialog.resolve(ok);
    };
    return <ConfirmDialog dialog={dialog} onFinish={finish} />;
  }
  return <CodeDialog title={dialog.title} code={dialog.code} onClose={() => set(null)} />;
}

function ConfirmDialog({
  dialog,
  onFinish,
}: {
  dialog: Extract<Dialog, { kind: "confirm" }>;
  onFinish: (ok: boolean) => void;
}) {
  const { t } = useTranslation();
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);

  return (
    <Modal onClose={() => onFinish(false)} width={460}>
      <DialogTitle tone={dialog.danger ? "alarm" : "signal"} icon={dialog.danger ? TriangleAlert : undefined}>
        {dialog.title}
      </DialogTitle>
      <p className="max-h-64 overflow-y-auto whitespace-pre-line text-sm leading-relaxed text-ink">{dialog.message}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button ref={cancelRef} onClick={() => onFinish(false)}>
          {t("common.cancel")}
        </Button>
        <Button variant={dialog.danger ? "danger" : "primary"} onClick={() => onFinish(true)}>
          {dialog.confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

function CodeDialog({ title, code, onClose }: { title: string; code: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
  };

  return (
    <Modal onClose={onClose} width={520}>
      <h2 className="mb-3 text-sm font-bold uppercase tracking-[0.25em] text-signal glow"><span className="term-only">{"> "}</span>{title}</h2>
      <p className="mb-3 text-xs text-ink-dim">{t("dialogs.codeHint")}</p>
      <code className="block select-all border border-phosphor/50 bg-void px-3 py-3 text-center text-base text-phosphor glow">
        {code}
      </code>
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.close")}</Button>
        <Button variant="primary" onClick={copy}>
          {copied ? t("dialogs.copied") : t("dialogs.copy")}
        </Button>
      </div>
    </Modal>
  );
}

function PromptDialog({ dialog, onDone }: { dialog: Extract<Dialog, { kind: "prompt" }>; onDone: () => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(dialog.value);
  const finish = (result: string | null) => {
    dialog.resolve(result);
    onDone();
  };
  return (
    <Modal onClose={() => finish(null)} width={400}>
      <DialogTitle>{dialog.title}</DialogTitle>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) finish(value.trim());
        }}
      >
        <label className="mb-1 block text-xs text-ink-dim">{dialog.label}</label>
        <input
          autoFocus
          value={value}
          maxLength={48}
          onChange={(event) => setValue(event.target.value)}
          className="h-8 w-full border border-line-bright px-2.5 text-sm text-ink outline-none focus:border-signal"
        />
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" onClick={() => finish(null)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!value.trim()}>
            {dialog.confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
