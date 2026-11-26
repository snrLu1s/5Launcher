import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api } from "../api";
import type { JobProgress } from "../api/types";

interface RunningJob {
  id: string;
  title: string;
  progress: JobProgress | null;
}

interface JobsState {
  jobs: RunningJob[];
  add: (job: RunningJob) => void;
  update: (progress: JobProgress) => void;
  remove: (id: string) => void;
}

export const useJobs = create<JobsState>((set) => ({
  jobs: [],
  add: (job) => set((state) => ({ jobs: [...state.jobs, job] })),
  update: (progress) =>
    set((state) => ({
      jobs: state.jobs.map((job) => (job.id === progress.jobId ? { ...job, progress } : job)),
    })),
  remove: (id) => set((state) => ({ jobs: state.jobs.filter((job) => job.id !== id) })),
}));

listen<JobProgress>("job://progress", (event) => useJobs.getState().update(event.payload));

/** Runs a backend operation that reports progress under a job id and can be cancelled from the UI. */
export async function runJob<T>(title: string, operation: (jobId: string) => Promise<T>): Promise<T> {
  const id = crypto.randomUUID();
  useJobs.getState().add({ id, title, progress: null });
  try {
    return await operation(id);
  } finally {
    useJobs.getState().remove(id);
  }
}

export function cancelJob(id: string) {
  return api.cancelJob(id);
}
