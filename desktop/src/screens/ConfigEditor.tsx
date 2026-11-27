import { FileCog, FileWarning, House, Repeat2, RotateCcw } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { syncApi } from "../api/sync";
import type { ConfigEntry, ConfigMarks, Profile } from "../api/types";
import { confirmAction } from "../components/Dialogs";
import { Button, EmptyState, Icon, RowSkeletons, Skeleton } from "../components/ui";
import { errorText } from "../lib/errors";
import { useUi } from "../stores/ui";

type Edits = Record<string, string>;
const editKey = (section: string, key: string) => `${section}\u0000${key}`;

export function ConfigEditor({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const { configPath, openConfig } = useUi();
  const [filter, setFilter] = useState("");
  const files = useQuery({ queryKey: ["configs", profile.id], queryFn: () => api.listConfigs(profile.id) });
  const visible = (files.data ?? []).filter((file) => file.path.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-72 shrink-0 flex-col border-r border-line">
        <div className="p-3">
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={t("configs.filter")}
            className="w-full border border-line-bright bg-void px-2 py-1.5 text-sm outline-none placeholder:text-ink-faint focus:border-signal"
          />
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-3">
          {files.isPending && <RowSkeletons count={5} icon={0} />}
          {files.isSuccess && files.data.length === 0 && <p className="px-2 text-xs text-ink-dim">{t("configs.none")}</p>}
          {visible.map((file) => (
            <button
              key={file.path}
              onClick={() => openConfig(file.path)}
              title={file.path}
              className={`block w-full truncate rounded-[10px] border px-3 py-1.5 text-left text-xs transition-colors ${
                file.path === configPath
                  ? "border-signal bg-signal/12 text-signal"
                  : "border-transparent text-ink-dim hover:bg-panel-hover hover:text-ink"
              }`}
            >
              {file.path.replace(/\.cfg$/i, "")}
            </button>
          ))}
        </div>
      </aside>
      <section className="min-w-0 flex-1 overflow-y-auto">
        {configPath ? (
          <ConfigForm key={configPath} profileId={profile.id} path={configPath} />
        ) : (
          <EmptyState icon={FileCog} title={t("configs.pick")} hint={t("configs.pickHint")} />
        )}
      </section>
    </div>
  );
}

function ConfigForm({ profileId, path }: { profileId: string; path: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useUi((state) => state.showToast);
  const [edits, setEdits] = useState<Edits>({});
  const file = useQuery({ queryKey: ["config", profileId, path], queryFn: () => api.readConfig(profileId, path) });
  const marks = useQuery({ queryKey: ["configMarks", profileId], queryFn: () => syncApi.configMarks(profileId) });
  const inGroup = !!marks.data?.groupId;
  const fileLocal = marks.data?.files.includes(path) ?? false;
  const keyLocal = (section: string, key: string) =>
    marks.data?.keys.some((mark) => mark.path === path && mark.section === section && mark.key === key) ?? false;
  const setLocal = async (section: string | null, key: string | null, local: boolean) => {
    try {
      const next: ConfigMarks = await syncApi.setConfigLocal(profileId, path, section, key, local);
      queryClient.setQueryData(["configMarks", profileId], next);
    } catch (error) {
      showToast(errorText(error));
    }
  };

  const dirty = Object.keys(edits).length;
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = useMutation({
    mutationFn: () =>
      api.saveConfig(
        profileId,
        path,
        Object.entries(edits).map(([compound, value]) => {
          const [section, key] = compound.split("\u0000");
          return { section, key, value };
        }),
      ),
    onSuccess: (saved) => {
      queryClient.setQueryData(["config", profileId, path], saved);
      setEdits({});
      showToast(t("configs.saved"));
    },
    onError: (error) => showToast(errorText(error)),
  });

  if (file.isPending) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-6 w-1/3" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (file.isError) {
    return <EmptyState icon={FileWarning} title={errorText(file.error)} />;
  }

  const setValue = (section: string, entry: ConfigEntry, value: string) =>
    setEdits((current) => {
      const next = { ...current };
      if (value === entry.value) delete next[editKey(section, entry.key)];
      else next[editKey(section, entry.key)] = value;
      return next;
    });

  return (
    <div className="pb-24">
      <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-panel/95 px-6 py-3 backdrop-blur">
        <h2 className="min-w-0 flex-1 truncate font-bold text-signal glow">{path}</h2>
        {dirty > 0 && <span className="text-xs text-signal">{t("configs.unsaved", { count: dirty })}</span>}
        {inGroup && (
          <Button
            size="sm"
            variant={fileLocal ? "phosphor" : "ghost"}
            icon={House}
            title={t("configs.localFileHint")}
            onClick={() => setLocal(null, null, !fileLocal)}
          >
            {t("configs.localFile")}
          </Button>
        )}
        <Button
          size="sm"
          disabled={!dirty}
          onClick={async () => {
            const ok = await confirmAction({
              title: t("configs.discardTitle"),
              message: t("configs.discardMessage"),
              confirmLabel: t("configs.discard"),
              danger: true,
            });
            if (ok) setEdits({});
          }}
        >
          {t("configs.discard")}
        </Button>
        <Button size="sm" variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          {t("configs.save")}
        </Button>
      </div>
      {fileLocal && <p className="border-b border-line px-6 py-2 text-xs text-phosphor">{t("configs.fileIsLocal")}</p>}
      <div className="space-y-6 px-6 py-5">
        {file.data.sections.map((section) => (
          <div key={section.name}>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.25em] text-phosphor">{`[${section.name}]`}</h3>
            <div className="space-y-2">
              {section.entries.map((entry) => (
                <EntryRow
                  key={entry.key}
                  entry={entry}
                  value={edits[editKey(section.name, entry.key)] ?? entry.value}
                  changed={editKey(section.name, entry.key) in edits}
                  onChange={(value) => setValue(section.name, entry, value)}
                  local={inGroup && !fileLocal ? keyLocal(section.name, entry.key) : null}
                  onLocal={(local) => setLocal(section.name, entry.key, local)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EntryRow({
  entry,
  value,
  changed,
  onChange,
  local,
  onLocal,
}: {
  entry: ConfigEntry;
  value: string;
  changed: boolean;
  onChange: (value: string) => void;
  local: boolean | null;
  onLocal: (local: boolean) => void;
}) {
  const { t } = useTranslation();
  const isDefault = entry.default !== null && value === entry.default;
  return (
    <div className={`border px-4 py-3 transition-colors ${changed ? "border-signal/60 bg-signal/8" : "border-line bg-panel/60"}`}>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="font-bold text-ink">{entry.key}</div>
          {entry.description && <p className="mt-0.5 whitespace-pre-line text-xs text-ink-dim">{entry.description}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ValueInput entry={entry} value={value} onChange={onChange} />
          {local !== null && (
            <button
              title={local ? t("configs.keyLocal") : t("configs.keyShared")}
              aria-pressed={local}
              onClick={() => onLocal(!local)}
              className={`press rounded-full p-1 ${local ? "text-phosphor glow" : "text-ink-faint opacity-60 hover:text-ink hover:opacity-100"}`}
            >
              <Icon icon={local ? House : Repeat2} size={15} />
            </button>
          )}
          {entry.default !== null && (
            <button
              title={t("configs.resetTo", { value: entry.default })}
              disabled={isDefault}
              onClick={() => onChange(entry.default!)}
              className="press rounded-full p-1 text-ink-faint hover:text-signal disabled:invisible"
            >
              <Icon icon={RotateCcw} size={15} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ValueInput({ entry, value, onChange }: { entry: ConfigEntry; value: string; onChange: (value: string) => void }) {
  const inputClass = "border border-line-bright bg-void px-2 py-1 text-sm text-ink outline-none focus:border-signal";

  if (entry.kind === "boolean") {
    const on = value.toLowerCase() === "true";
    return (
      <button
        role="switch"
        aria-checked={on}
        onClick={() => onChange(on ? "false" : "true")}
        className={`relative h-6 w-12 border transition-colors ${on ? "border-phosphor bg-phosphor/20" : "border-line-bright bg-void"}`}
      >
        <span
          className={`absolute top-0.5 h-4 w-5 transition-all ${on ? "left-6 bg-phosphor shadow-[0_0_8px_color-mix(in_srgb,var(--phosphor)_65%,transparent)]" : "left-0.5 bg-ink-faint"}`}
        />
      </button>
    );
  }
  if (entry.kind === "choice") {
    return (
      <select value={value} onChange={(event) => onChange(event.target.value)} className={inputClass}>
        {!entry.choices.includes(value) && <option value={value}>{value}</option>}
        {entry.choices.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    );
  }
  if (entry.kind === "flags") {
    return <FlagsInput choices={entry.choices} value={value} onChange={onChange} />;
  }
  if ((entry.kind === "integer" || entry.kind === "float") && entry.range) {
    const [min, max] = entry.range;
    const step = entry.kind === "integer" ? 1 : (max - min) / 100 || 0.01;
    return (
      <div className="flex items-center gap-2">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={Number(value) || min}
          onChange={(event) => onChange(event.target.value)}
          className="w-40 accent-signal"
        />
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={`${inputClass} w-24`}
        />
      </div>
    );
  }
  if (entry.kind === "integer" || entry.kind === "float") {
    return (
      <input
        type="number"
        step={entry.kind === "integer" ? 1 : "any"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${inputClass} w-32`}
      />
    );
  }
  return <input value={value} onChange={(event) => onChange(event.target.value)} className={`${inputClass} w-64`} />;
}

function FlagsInput({ choices, value, onChange }: { choices: string[]; value: string; onChange: (value: string) => void }) {
  const selected = useMemo(() => new Set(value.split(",").map((part) => part.trim()).filter(Boolean)), [value]);
  const toggle = (choice: string) => {
    const next = new Set(selected);
    if (next.has(choice)) next.delete(choice);
    else next.add(choice);
    onChange(choices.filter((c) => next.has(c)).join(", "));
  };
  return (
    <div className="flex max-w-md flex-wrap justify-end gap-1">
      {choices.map((choice) => (
        <button
          key={choice}
          onClick={() => toggle(choice)}
          className={`border px-2 py-0.5 text-xs transition-colors ${
            selected.has(choice) ? "border-phosphor bg-phosphor/15 text-phosphor" : "border-line-bright text-ink-dim hover:text-ink"
          }`}
        >
          {choice}
        </button>
      ))}
    </div>
  );
}
