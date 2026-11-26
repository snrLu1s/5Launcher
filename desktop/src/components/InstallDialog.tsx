import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { api } from "../api";
import type { InstallPlan, InstallRequest, InstallWarning } from "../api/types";
import { errorText, isCancelled } from "../lib/errors";
import { formatBytes } from "../lib/format";
import { runJob } from "../lib/jobs";
import { useUi } from "../stores/ui";
import { Button, Modal } from "./ui";

interface PendingInstall {
  profileId: string;
  requests: InstallRequest[];
  plan: InstallPlan;
}

const usePendingInstall = create<{ pending: PendingInstall | null; set: (pending: PendingInstall | null) => void }>(
  (set) => ({ pending: null, set: (pending) => set({ pending }) }),
);

export async function requestInstall(profileId: string, requests: InstallRequest[]) {
  try {
    const plan = await api.previewInstall(profileId, requests);
    usePendingInstall.getState().set({ profileId, requests, plan });
  } catch (error) {
    useUi.getState().showToast(errorText(error));
  }
}

function useWarningText() {
  const { t } = useTranslation();
  return (warning: InstallWarning) => {
    switch (warning.kind) {
      case "missingPackage":
        return warning.requiredBy
          ? t("plan.warning.missingPackageFor", { id: warning.id, requiredBy: warning.requiredBy })
          : t("plan.warning.missingPackage", { id: warning.id });
      case "versionUnavailable":
        return t("plan.warning.versionUnavailable", warning);
      case "deprecated":
        return t("plan.warning.deprecated", { id: warning.id });
    }
  };
}

export function InstallDialog() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { pending, set } = usePendingInstall();
  const showToast = useUi((state) => state.showToast);
  const warningText = useWarningText();
  if (!pending) {
    return null;
  }

  const { diff, warnings, downloadBytes } = pending.plan;
  const nothingToDo = diff.added.length + diff.updated.length + diff.removed.length === 0;

  const confirm = async () => {
    set(null);
    const title = pending.requests.map((request) => request.id.split("-").slice(1).join("-")).join(", ");
    try {
      await runJob(title, (jobId) => api.installMods(pending.profileId, pending.requests, jobId));
    } catch (error) {
      if (!isCancelled(error)) {
        showToast(errorText(error));
      }
    } finally {
      queryClient.invalidateQueries({ queryKey: ["profileMods", pending.profileId] });
      queryClient.invalidateQueries({ queryKey: ["profiles"] });
    }
  };

  return (
    <Modal onClose={() => set(null)}>
      <h2 className="mb-4 text-sm uppercase tracking-[0.3em] text-signal glow">{`> ${t("plan.title")}`}</h2>
      {nothingToDo && <p className="text-ink-dim">{t("plan.nothing")}</p>}
      <ChangeList title={t("plan.added")} marker="+" tone="text-phosphor" items={diff.added.map((m) => `${m.id} ${m.version}`)} />
      <ChangeList
        title={t("plan.updated")}
        marker="~"
        tone="text-signal"
        items={diff.updated.map((change) => `${change.id} ${change.from} → ${change.to}`)}
      />
      <ChangeList title={t("plan.removed")} marker="-" tone="text-alarm" items={diff.removed.map((m) => `${m.id} ${m.version}`)} />
      {warnings.length > 0 && (
        <ChangeList title={t("plan.warnings")} marker="!" tone="text-alarm" items={warnings.map(warningText)} />
      )}
      {downloadBytes > 0 && <p className="mt-3 text-xs text-ink-dim">{t("plan.download", { size: formatBytes(downloadBytes) })}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={() => set(null)}>{t("plan.cancel")}</Button>
        <Button variant="primary" onClick={confirm} disabled={nothingToDo}>
          {t("plan.confirm")}
        </Button>
      </div>
    </Modal>
  );
}

function ChangeList({ title, marker, tone, items }: { title: string; marker: string; tone: string; items: string[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <div className="mb-3">
      <div className="mb-1 text-xs uppercase tracking-widest text-ink-dim">
        {title} ({items.length})
      </div>
      <ul className="space-y-0.5 text-sm">
        {items.map((item) => (
          <li key={item} className={tone}>
            {marker} {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
