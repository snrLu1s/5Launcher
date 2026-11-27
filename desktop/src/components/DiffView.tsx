import { ArrowUpCircle, Minus, Plus, Power, PowerOff, Settings2, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LockDiff } from "../api/types";
import { Icon } from "./ui";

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
  const rows: { marker: LucideIcon; tone: string; text: string }[] = [
    ...diff.added.map((m) => ({ marker: Plus, tone: "text-phosphor", text: `${m.id} ${m.version}` })),
    ...diff.updated.map((c) => ({ marker: ArrowUpCircle, tone: "text-signal", text: `${c.id} ${c.from} → ${c.to}` })),
    ...diff.toggled.map((c) => ({
      marker: c.enabled ? Power : PowerOff,
      tone: "text-ink-dim",
      text: `${c.id} ${c.enabled ? t("mods.enabled") : t("mods.disabled")}`,
    })),
    ...diff.removed.map((m) => ({ marker: Minus, tone: "text-alarm", text: `${m.id} ${m.version}` })),
    ...configChanges.map((path) => ({ marker: Settings2, tone: "text-ink-dim", text: path })),
  ];
  if (rows.length === 0) return <p className="text-sm text-ink-dim">{t("diff.nothing")}</p>;
  return (
    <ul className="max-h-64 space-y-1 overflow-y-auto rounded-[var(--radius-md)] border border-line bg-panel/50 p-2.5 text-sm">
      {rows.map((row, index) => (
        <li key={index} className={`flex items-center gap-2 ${row.tone}`}>
          <Icon icon={row.marker} size={14} />
          <span className="min-w-0 break-all">{row.text}</span>
        </li>
      ))}
    </ul>
  );
}
