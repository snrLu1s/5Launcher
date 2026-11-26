import { useTranslation } from "react-i18next";
import type { LockDiff } from "../api/types";

export function DiffSummary({ diff, configChanges }: { diff: LockDiff; configChanges: string[] }) {
  const { t } = useTranslation();
  const parts = [
    diff.added.length && t("diff.added", { count: diff.added.length }),
    diff.removed.length && t("diff.removed", { count: diff.removed.length }),
    diff.updated.length && t("diff.updated", { count: diff.updated.length }),
    diff.toggled.length && t("diff.toggled", { count: diff.toggled.length }),
    configChanges.length && t("diff.configs", { count: configChanges.length }),
  ].filter(Boolean);
  return <span>{parts.length ? parts.join(", ") : t("diff.nothing")}</span>;
}

export function DiffList({ diff, configChanges }: { diff: LockDiff; configChanges: string[] }) {
  const { t } = useTranslation();
  const rows: { marker: string; tone: string; text: string }[] = [
    ...diff.added.map((m) => ({ marker: "+", tone: "text-phosphor", text: `${m.id} ${m.version}` })),
    ...diff.updated.map((c) => ({ marker: "~", tone: "text-signal", text: `${c.id} ${c.from} → ${c.to}` })),
    ...diff.toggled.map((c) => ({
      marker: c.enabled ? "●" : "○",
      tone: "text-ink-dim",
      text: `${c.id} ${c.enabled ? t("mods.enabled") : t("mods.disabled")}`,
    })),
    ...diff.removed.map((m) => ({ marker: "−", tone: "text-alarm", text: `${m.id} ${m.version}` })),
    ...configChanges.map((path) => ({ marker: "⚙", tone: "text-ink-dim", text: path })),
  ];
  if (rows.length === 0) return <p className="text-sm text-ink-dim">{t("diff.nothing")}</p>;
  return (
    <ul className="max-h-64 space-y-0.5 overflow-y-auto border border-line bg-void/60 p-2 text-sm">
      {rows.map((row, index) => (
        <li key={index} className={row.tone}>
          {row.marker} {row.text}
        </li>
      ))}
    </ul>
  );
}
