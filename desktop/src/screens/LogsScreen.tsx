import { useQuery, useQueryClient } from "@tanstack/react-query";
import { openPath } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { systemApi } from "../api/system";
import type { Finding } from "../api/types";
import { useProfiles } from "../components/Sidebar";
import { Button, Card, EmptyState, RowSkeletons, Tag } from "../components/ui";
import { copyText, refreshProfiles } from "../lib/actions";
import { errorText } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { useUi } from "../stores/ui";

/** A finding as one line of plain language, with everything the log said kept in the excerpt. */
export function useFindingText() {
  const { t } = useTranslation();
  return (finding: Finding) => t(`crash.kind.${finding.kind}`, { ...finding });
}

export function LogsScreen() {
  const { t } = useTranslation();
  const profileId = useUi((state) => state.profileId);
  const profile = useProfiles().data?.find((p) => p.id === profileId);
  const findingText = useFindingText();
  const report = useQuery({
    queryKey: ["crash", profileId],
    queryFn: () => systemApi.analyzeCrash(profileId!),
    enabled: !!profileId,
  });
  const showToast = useUi((state) => state.showToast);
  const data = report.data;

  const openLauncherLogs = async () => openPath(await api.launcherLogDir());
  const copyReport = () => {
    if (!data || !profile) return;
    const lines = data.findings.map((f) => `- ${findingText(f)}${f.modId ? ` [${f.modId}]` : ""}${f.count > 1 ? ` ×${f.count}` : ""}`);
    copyText([`5Launcher · ${profile.name} · ${data.writtenAt ? formatDateTime(data.writtenAt) : ""}`, ...lines].join("\n")).catch(() => {});
  };

  return (
    <div className="max-w-4xl animate-enter space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-2xl font-bold text-signal glow">
          {t("crash.title")}
          {profile && <span className="ml-3 text-base text-ink-dim">{profile.name}</span>}
        </h1>
        <Button size="sm" disabled={!profileId || report.isFetching} onClick={() => report.refetch()}>
          ↻ {t("crash.refresh")}
        </Button>
        <Button size="sm" disabled={!data?.exists} onClick={() => data && openPath(data.logPath).catch((e) => showToast(errorText(e)))}>
          {t("crash.openLog")}
        </Button>
        <Button size="sm" disabled={!data?.findings.length} onClick={copyReport}>
          {t("crash.copyReport")}
        </Button>
        <Button size="sm" onClick={openLauncherLogs}>
          {t("logs.launcherLogs")}
        </Button>
      </div>

      {!profileId && <EmptyState icon="[ LOG ]" title={t("crash.pickProfile")} />}
      {report.isPending && profileId && <RowSkeletons count={3} icon={0} />}
      {report.isError && <EmptyState icon="[ ! ]" title={errorText(report.error)} />}
      {data && !data.exists && <EmptyState icon="[ LOG ]" title={t("crash.noLog")} hint={t("crash.noLogHint")} />}
      {data?.exists && (
        <>
          <p className="text-xs text-ink-dim">
            {t("crash.session", { when: data.writtenAt ? formatDateTime(data.writtenAt) : "—", count: data.pluginsLoaded })}
            {data.playerLogPath && <span className="ml-2 text-ink-faint">+ Player.log</span>}
          </p>
          {data.findings.length === 0 ? (
            <EmptyState icon="[ OK ]" title={t("crash.clean")} hint={t("crash.cleanHint")} />
          ) : (
            <div className="space-y-2">
              {data.findings.map((finding) => (
                <FindingCard key={`${finding.line}-${finding.kind}`} profileId={profileId!} finding={finding} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FindingCard({ profileId, finding }: { profileId: string; finding: Finding }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const showToast = useUi((state) => state.showToast);
  const findingText = useFindingText();
  const [open, setOpen] = useState(false);
  const mods = useQuery({ queryKey: ["profileMods", profileId], queryFn: () => api.profileMods(profileId) });
  const culprit = mods.data?.find((mod) => mod.id === finding.modId);
  const error = finding.severity === "error";

  const disable = async () => {
    if (!culprit) return;
    try {
      await api.setModEnabled(profileId, culprit.id, false);
      showToast(t("crash.modDisabled", { name: culprit.name }));
    } catch (e) {
      showToast(errorText(e));
    }
    refreshProfiles(queryClient, profileId);
  };

  return (
    <Card className={`border-l-2 px-4 py-3 ${error ? "border-l-alarm" : "border-l-signal"}`}>
      <div className="flex items-start gap-3">
        <Tag tone={error ? "alarm" : "signal"}>{t(`crash.severity.${finding.severity}`)}</Tag>
        <div className="min-w-0 flex-1">
          <div className="break-words text-ink">
            {findingText(finding)}
            {finding.count > 1 && <span className="ml-2 text-xs text-signal">×{finding.count}</span>}
          </div>
          {finding.modId && (
            <div className="mt-0.5 text-xs text-ink-dim">
              {t("crash.suspect")} <span className="text-phosphor">{culprit?.name ?? finding.modId}</span>
            </div>
          )}
          <p className="mt-1 text-xs text-ink-faint">{t(`crash.hint.${finding.kind}`)}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          {culprit?.enabled && !culprit.isLoader && (
            <Button size="sm" variant="danger" onClick={disable}>
              {t("crash.disableMod")}
            </Button>
          )}
          <Button size="sm" onClick={() => setOpen(!open)}>
            {open ? t("crash.hideLog") : t("crash.showLog")}
          </Button>
        </div>
      </div>
      {open && (
        <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-all border border-line bg-void/70 p-2 text-[11px] text-ink-dim">
          {`${t("crash.line", { line: finding.line })}\n${finding.excerpt}`}
        </pre>
      )}
    </Card>
  );
}
