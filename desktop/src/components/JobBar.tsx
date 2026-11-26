import { useTranslation } from "react-i18next";
import { cancelJob, useJobs } from "../lib/jobs";
import { formatBytes } from "../lib/format";
import { Button, ProgressBar } from "./ui";

export function JobBar() {
  const { t } = useTranslation();
  const jobs = useJobs((state) => state.jobs);
  if (jobs.length === 0) {
    return null;
  }

  return (
    <div className="animate-enter border-t border-signal/40 bg-panel px-4 py-2 shadow-[0_-6px_20px_rgb(0_0_0/0.35)]">
      {jobs.map((job) => {
        const progress = job.progress;
        const isBytes = progress?.stage === "download" && progress.detail !== null;
        const counter = progress && progress.total > 0
          ? isBytes
            ? `${formatBytes(progress.done)} / ${formatBytes(progress.total)}`
            : `${progress.done} / ${progress.total}`
          : "";
        return (
          <div key={job.id} className="flex items-center gap-4 py-1">
            <div className="w-64 truncate text-xs font-bold text-phosphor glow">{job.title}</div>
            <div className="w-56 truncate text-xs text-ink-dim">
              {progress ? `${t(`job.stage.${progress.stage}`)} ${progress.detail ?? ""}` : "…"}
            </div>
            <div className="flex-1">
              <ProgressBar done={progress?.done ?? 0} total={progress?.total ?? 0} />
            </div>
            <div className="w-36 text-right text-xs text-ink-dim">{counter}</div>
            <Button size="sm" variant="danger" onClick={() => cancelJob(job.id)}>{t("job.cancel")}</Button>
          </div>
        );
      })}
    </div>
  );
}
