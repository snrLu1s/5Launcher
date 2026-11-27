import { useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { api } from "../api";
import type { ImportPreview } from "../api/types";
import { refreshProfiles } from "../lib/actions";
import { errorText, isCancelled } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { runJob } from "../lib/jobs";
import { useUi } from "../stores/ui";
import { Button, Modal, Skeleton, Tag } from "./ui";

type Stage = { kind: "input"; error?: string } | { kind: "loading" } | { kind: "preview"; preview: ImportPreview };

const useImport = create<{ stage: Stage | null; set: (stage: Stage | null) => void }>((set) => ({
  stage: null,
  set: (stage) => set({ stage }),
}));

export function openImport() {
  useImport.getState().set({ kind: "input" });
}

async function loadPreview(load: () => Promise<ImportPreview>) {
  const { set } = useImport.getState();
  set({ kind: "loading" });
  try {
    set({ kind: "preview", preview: await load() });
  } catch (error) {
    set({ kind: "input", error: errorText(error) });
  }
}

export function importFromFile(path: string) {
  return loadPreview(() => api.previewImportFile(path));
}

export function isProfileFile(path: string) {
  return path.toLowerCase().endsWith(".r2z");
}

export function ImportDialog() {
  const { stage, set } = useImport();
  if (!stage) return null;
  return (
    <Modal onClose={() => set(null)} width={620}>
      {stage.kind === "input" && <InputStep error={stage.error} />}
      {stage.kind === "loading" && <LoadingStep />}
      {stage.kind === "preview" && <PreviewStep preview={stage.preview} />}
    </Modal>
  );
}

function Title({ children }: { children: string }) {
  return <h2 className="mb-4 text-sm font-bold uppercase tracking-[0.25em] text-signal glow"><span className="term-only">{"> "}</span>{children}</h2>;
}

function InputStep({ error }: { error?: string }) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const close = () => useImport.getState().set(null);

  const chooseFile = async () => {
    const path = await open({ multiple: false, filters: [{ name: "r2modman profile", extensions: ["r2z"] }] });
    if (typeof path === "string") importFromFile(path);
  };

  return (
    <>
      <Title>{t("import.title")}</Title>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (code.trim()) loadPreview(() => api.previewImportCode(code.trim()));
        }}
      >
        <label className="mb-1 block text-xs uppercase tracking-widest text-ink-dim">{t("import.codeLabel")}</label>
        <div className="flex gap-2">
          <input
            autoFocus
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="0193f2c1-5b2a-7c3d-9e8f-0123456789ab"
            className="min-w-0 flex-1 border border-line-bright bg-void px-3 py-2 text-ink outline-none placeholder:text-ink-faint focus:border-signal"
          />
          <Button type="submit" variant="primary" disabled={!code.trim()}>
            {t("import.load")}
          </Button>
        </div>
      </form>
      <div className="my-5 flex items-center gap-3 text-xs uppercase tracking-widest text-ink-faint">
        <div className="h-px flex-1 bg-line" />
        {t("import.or")}
        <div className="h-px flex-1 bg-line" />
      </div>
      <button
        onClick={chooseFile}
        className="w-full border border-dashed border-line-bright px-4 py-6 text-center text-sm text-ink-dim transition-colors hover:border-signal hover:bg-signal/5 hover:text-ink"
      >
        {t("import.chooseFile")}
        <div className="mt-1 text-xs text-ink-faint">{t("import.dropHint")}</div>
      </button>
      {error && <p className="mt-4 border border-alarm/50 bg-alarm/10 px-3 py-2 text-sm text-alarm">{error}</p>}
      <div className="mt-6 flex justify-end">
        <Button onClick={close}>{t("common.cancel")}</Button>
      </div>
    </>
  );
}

function LoadingStep() {
  const { t } = useTranslation();
  return (
    <>
      <Title>{t("import.title")}</Title>
      <p className="mb-4 text-sm text-ink-dim">{t("import.loading")}</p>
      <div className="space-y-2">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    </>
  );
}

function PreviewStep({ preview }: { preview: ImportPreview }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { setProfileId, setScreen, showToast } = useUi();
  const [name, setName] = useState(preview.suggestedName);
  const close = () => useImport.getState().set(null);
  const missing = preview.mods.filter((mod) => mod.status === "missing");
  const extraWarnings = preview.plan.warnings.filter((warning) => warning.kind === "missingPackage" && warning.requiredBy);

  const confirm = async () => {
    close();
    try {
      const profile = await runJob(t("import.importing", { name }), (jobId) => api.importProfile(preview.token, name.trim(), jobId));
      setProfileId(profile.id);
      setScreen("mods");
      showToast(t("import.done", { name: profile.name }));
    } catch (error) {
      if (!isCancelled(error)) showToast(errorText(error));
    } finally {
      refreshProfiles(queryClient);
    }
  };

  return (
    <>
      <Title>{t("import.previewTitle")}</Title>
      <label className="mb-1 block text-xs uppercase tracking-widest text-ink-dim">{t("import.newName")}</label>
      <input
        value={name}
        maxLength={48}
        onChange={(event) => setName(event.target.value)}
        className="w-full border border-line-bright bg-void px-3 py-2 font-bold text-signal outline-none focus:border-signal"
      />
      {preview.suggestedName !== preview.profileName && (
        <p className="mt-1 text-xs text-ink-dim">{t("import.originalName", { name: preview.profileName })}</p>
      )}

      <div className="mt-4 flex flex-wrap gap-4 text-xs text-ink-dim">
        <span>{t("import.modCount", { count: preview.mods.length })}</span>
        <span>{t("import.configCount", { count: preview.configFiles })}</span>
        <span>{t("plan.download", { size: formatBytes(preview.plan.downloadBytes) })}</span>
      </div>

      <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto border border-line bg-void/60 p-2 text-sm">
        {preview.mods.map((mod) => (
          <li key={mod.id} className="flex items-center gap-2 px-1">
            <span className={mod.status === "missing" ? "text-alarm line-through" : mod.enabled ? "text-ink" : "text-ink-faint"}>
              {mod.id}
            </span>
            <span className="text-xs text-phosphor">{mod.using ?? mod.version}</span>
            {!mod.enabled && <Tag tone="dim">{t("mods.disabled")}</Tag>}
            {mod.status === "missing" && <Tag tone="alarm">{t("import.missing")}</Tag>}
            {mod.status === "replaced" && <Tag tone="signal">{t("import.replaced", { version: mod.version })}</Tag>}
          </li>
        ))}
      </ul>

      {(missing.length > 0 || extraWarnings.length > 0) && (
        <p className="mt-3 border border-alarm/50 bg-alarm/10 px-3 py-2 text-xs text-alarm">
          {t("import.missingWarning", { count: missing.length + extraWarnings.length })}
        </p>
      )}

      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={() => useImport.getState().set({ kind: "input" })}>{t("import.back")}</Button>
        <Button variant="primary" onClick={confirm} disabled={!name.trim()}>
          {t("import.create")}
        </Button>
      </div>
    </>
  );
}
