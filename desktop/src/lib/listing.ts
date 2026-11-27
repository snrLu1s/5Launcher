import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { create } from "zustand";
import { api } from "../api";
import i18n from "../i18n";
import { useUi } from "../stores/ui";
import { errorText, isCancelled } from "./errors";
import { runJob, useJobs } from "./jobs";

const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

const useRefreshState = create<{ running: boolean; jobId: string | null; setRunning: (running: boolean) => void }>((set) => ({
  running: false,
  jobId: null,
  setRunning: (running) => set(running ? { running } : { running, jobId: null }),
}));

/** Chunks stored so far while the listing downloads, for the "8 of 26" indicator. */
export function useListingProgress() {
  const jobId = useRefreshState((state) => state.jobId);
  return useJobs((state) => state.jobs.find((job) => job.id === jobId)?.progress ?? null);
}

export function useListingRefresh() {
  const queryClient = useQueryClient();
  const { running, setRunning } = useRefreshState();

  const start = useCallback(async () => {
    if (useRefreshState.getState().running) {
      return;
    }
    setRunning(true);
    try {
      const result = await runJob(i18n.t("browse.refresh"), (jobId) => {
        useRefreshState.setState({ jobId });
        return api.refreshListing(jobId);
      });
      if (result.changed) {
        await queryClient.invalidateQueries();
      }
    } catch (error) {
      if (!isCancelled(error)) useUi.getState().showToast(errorText(error));
    } finally {
      setRunning(false);
    }
  }, [queryClient, setRunning]);

  return { running, start };
}

/** Keeps the local Thunderstore cache fresh: once at startup, then hourly. */
export function useBackgroundListingRefresh() {
  const { start } = useListingRefresh();
  useEffect(() => {
    start();
    const timer = setInterval(start, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [start]);
}
