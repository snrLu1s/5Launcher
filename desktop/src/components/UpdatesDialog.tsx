import { ArrowRight } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { api } from "../api";
import type { ModUpdate } from "../api/types";
import { requestInstall } from "./InstallDialog";
import { SafeHtml } from "./SafeHtml";
import { Button, Modal, Skeleton, Icon } from "./ui";

const useUpdates = create<{ open: { profileId: string; updates: ModUpdate[] } | null; set: (open: { profileId: string; updates: ModUpdate[] } | null) => void }>(
  (set) => ({ open: null, set: (open) => set({ open }) }),
);

export function openUpdates(profileId: string, updates: ModUpdate[]) {
  useUpdates.getState().set({ profileId, updates });
}

export function UpdatesDialog() {
  const { open, set } = useUpdates();
  if (!open) return null;
  return <UpdatesList key={open.profileId} profileId={open.profileId} updates={open.updates} onClose={() => set(null)} />;
}

function UpdatesList({ profileId, updates, onClose }: { profileId: string; updates: ModUpdate[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(() => new Set(updates.map((update) => update.id)));
  const [expanded, setExpanded] = useState<string | null>(updates[0]?.id ?? null);

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const confirm = () => {
    onClose();
    requestInstall(
      profileId,
      updates.filter((update) => selected.has(update.id)).map((update) => ({ id: update.id, version: update.latest })),
    );
  };

  return (
    <Modal onClose={onClose} width={760}>
      <h2 className="mb-1 text-sm font-bold uppercase tracking-[0.25em] text-signal glow"><span className="term-only">{"> "}</span>{t("updates.title")}</h2>
      <p className="mb-4 text-xs text-ink-dim">{t("updates.hint")}</p>
      <div className="mb-2 flex gap-2">
        <Button size="sm" onClick={() => setSelected(new Set(updates.map((u) => u.id)))}>
          {t("updates.selectAll")}
        </Button>
        <Button size="sm" onClick={() => setSelected(new Set())}>
          {t("updates.selectNone")}
        </Button>
      </div>
      <div className="space-y-1">
        {updates.map((update) => (
          <div key={update.id} className="glass-card rounded-[var(--radius-md)]">
            <div className="flex items-center gap-3 px-3 py-2">
              <input type="checkbox" className="accent-signal" checked={selected.has(update.id)} onChange={() => toggle(update.id)} />
              <span className="flex-1 truncate font-bold text-ink">{update.id}</span>
              <span className="text-xs text-ink-dim">{update.current}</span>
              <Icon icon={ArrowRight} size={14} className="text-signal" />
              <span className="text-xs font-bold text-phosphor">{update.latest}</span>
              <Button size="sm" onClick={() => setExpanded(expanded === update.id ? null : update.id)}>
                {expanded === update.id ? t("updates.hideChangelog") : t("updates.changelog")}
              </Button>
            </div>
            {expanded === update.id && <Changelog update={update} />}
          </div>
        ))}
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={selected.size === 0} onClick={confirm}>
          {t("updates.apply", { count: selected.size })}
        </Button>
      </div>
    </Modal>
  );
}

function Changelog({ update }: { update: ModUpdate }) {
  const { t } = useTranslation();
  const [owner, name] = [update.id.slice(0, update.id.lastIndexOf("-")), update.id.slice(update.id.lastIndexOf("-") + 1)];
  const changelog = useQuery({
    queryKey: ["document", update.id, update.latest, "changelog"],
    queryFn: () => api.packageDocument(owner, name, update.latest, "changelog"),
    staleTime: Infinity,
  });

  return (
    <div className="max-h-72 overflow-y-auto border-t border-line bg-void/60 px-4 py-2">
      {changelog.isPending && (
        <div className="space-y-2 py-2">
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-3 w-3/4" />
        </div>
      )}
      {changelog.isSuccess && !changelog.data && <p className="py-2 text-xs text-ink-dim">{t("browse.noChangelog")}</p>}
      {changelog.data && (
        <SafeHtml html={changelog.data} className="text-xs" />
      )}
    </div>
  );
}
