import { History, RotateCcw, Trash2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import type { Profile, Snapshot } from "../api/types";
import { confirmAction } from "../components/Dialogs";
import { Button, Card, EmptyState, IconButton, RowSkeletons, Tag } from "../components/ui";
import { refreshProfiles } from "../lib/actions";
import { errorText, isCancelled } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { runJob } from "../lib/jobs";
import { useUi } from "../stores/ui";

export function SnapshotsView({ profile }: { profile: Profile }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useUi((state) => state.showToast);
  const snapshots = useQuery({ queryKey: ["snapshots", profile.id], queryFn: () => api.listSnapshots(profile.id) });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["snapshots", profile.id] });
    queryClient.invalidateQueries({ queryKey: ["configs", profile.id] });
    queryClient.invalidateQueries({ queryKey: ["config", profile.id] });
    queryClient.invalidateQueries({ queryKey: ["report", profile.id] });
    refreshProfiles(queryClient, profile.id);
  };

  const restore = async (snapshot: Snapshot) => {
    const ok = await confirmAction({
      title: t("snapshots.restoreTitle"),
      message: t("snapshots.restoreMessage", { when: formatDateTime(snapshot.createdAt) }),
      confirmLabel: t("snapshots.restore"),
    });
    if (!ok) return;
    try {
      await runJob(t("snapshots.restoring"), (jobId) => api.restoreSnapshot(profile.id, snapshot.id, jobId));
      showToast(t("snapshots.restored", { when: formatDateTime(snapshot.createdAt) }));
    } catch (error) {
      if (!isCancelled(error)) showToast(errorText(error));
    } finally {
      refresh();
    }
  };

  const remove = async (snapshot: Snapshot) => {
    const ok = await confirmAction({
      title: t("snapshots.deleteTitle"),
      message: t("snapshots.deleteMessage", { when: formatDateTime(snapshot.createdAt) }),
      confirmLabel: t("snapshots.delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSnapshot(profile.id, snapshot.id);
    } catch (error) {
      showToast(errorText(error));
    }
    refresh();
  };

  if (snapshots.isPending) {
    return (
      <div className="p-6">
        <RowSkeletons count={3} icon={0} />
      </div>
    );
  }
  if (!snapshots.data?.length) {
    return <EmptyState icon={History} title={t("snapshots.none")} hint={t("snapshots.noneHint")} />;
  }

  return (
    <div className="space-y-2 px-6 py-5">
      <p className="mb-3 text-xs text-ink-dim">{t("snapshots.hint")}</p>
      {snapshots.data.map((snapshot, index) => (
        <Card key={snapshot.id} className="flex items-center gap-4 px-4 py-3">
          <div className="w-40 shrink-0 font-bold text-ink">{formatDateTime(snapshot.createdAt)}</div>
          <Tag tone={snapshot.reason === "rollback" ? "signal" : "dim"}>{t(`snapshots.reason.${snapshot.reason}`)}</Tag>
          <div className="flex-1 text-xs text-ink-dim">
            {t("profiles.mods", { count: snapshot.modCount })} · <span className="text-phosphor">{snapshot.lockHash.slice(0, 12)}</span>
            {snapshot.lockHash === profile.lockHash && <span className="ml-2 text-phosphor">{t("snapshots.sameAsNow")}</span>}
            {index === 0 && <span className="ml-2 text-signal">{t("snapshots.latest")}</span>}
          </div>
          <Button size="sm" variant="outline" icon={RotateCcw} onClick={() => restore(snapshot)}>
            {t("snapshots.restore")}
          </Button>
          <IconButton variant="danger" icon={Trash2} label={t("snapshots.delete")} onClick={() => remove(snapshot)} />
        </Card>
      ))}
    </div>
  );
}
