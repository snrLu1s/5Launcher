import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { create } from "zustand";
import { syncApi } from "../api/sync";
import type { Account, SyncStatus } from "../api/types";
import i18n from "../i18n";
import { useUi } from "../stores/ui";
import { refreshProfiles } from "./actions";
import { errorText, isCancelled } from "./errors";
import { isPlaying } from "./game";
import { runJob } from "./jobs";

const HEARTBEAT_MS = 60_000;
const CHECK_MS = 5 * 60_000;

/** After the bound profile changed: re-read everything derived from it and tell the group right away. */
export function afterSync(queryClient: QueryClient, groupId: string, profileId?: string | null) {
  refreshProfiles(queryClient, profileId ?? undefined);
  for (const key of ["syncStatus", "group", "presence", "history"]) queryClient.invalidateQueries({ queryKey: [key, groupId] });
  queryClient.invalidateQueries({ queryKey: ["account"] });
  syncApi
    .heartbeat(groupId, isPlaying())
    .then(() => queryClient.invalidateQueries({ queryKey: ["presence", groupId] }))
    .catch(() => {});
}

export function useAccount() {
  return useQuery({ queryKey: ["account"], queryFn: syncApi.account, staleTime: 60_000, retry: 1 });
}

export type SyncNotice =
  | { kind: "applied"; groupId: string; groupName: string; status: SyncStatus }
  | { kind: "available"; groupId: string; groupName: string; status: SyncStatus };

interface SyncUiState {
  joinCode: string | null;
  notice: SyncNotice | null;
  setJoinCode: (code: string | null) => void;
  setNotice: (notice: SyncNotice | null) => void;
}

export const useSyncUi = create<SyncUiState>((set) => ({
  joinCode: null,
  notice: null,
  setJoinCode: (joinCode) => set({ joinCode }),
  setNotice: (notice) => set({ notice }),
}));

/** `5launcher://join/ABCD2345` → `ABCD2345`. */
export function joinCodeFromUrl(url: string): string | null {
  const match = /^5launcher:\/\/join\/([A-Za-z0-9]{4,16})\/?$/i.exec(url.trim());
  return match ? match[1].toUpperCase() : null;
}

function openJoin(url: string | null) {
  const code = url ? joinCodeFromUrl(url) : null;
  if (!code) return;
  useSyncUi.getState().setJoinCode(code);
  useUi.getState().setScreen("group");
}

/**
 * Members just follow the group: a newer build is applied on its own and then shown.
 * Owners and admins are asked first, since they may have local edits they have not published yet.
 */
export async function checkGroups(account: Account, queryClient: QueryClient) {
  for (const group of account.groups) {
    let status: SyncStatus;
    try {
      status = await syncApi.status(group.id);
    } catch {
      continue;
    }
    if (status.upToDate || !status.remote) continue;
    if (group.role === "member") {
      try {
        await runJob(i18n.t("group.syncing", { name: group.name }), (jobId) => syncApi.pull(group.id, jobId));
        useSyncUi.getState().setNotice({ kind: "applied", groupId: group.id, groupName: group.name, status });
      } catch (error) {
        if (!isCancelled(error)) useUi.getState().showToast(errorText(error));
      } finally {
        afterSync(queryClient, group.id, status.profileId);
      }
    } else if (status.remote.rev > status.appliedRev) {
      useSyncUi.getState().setNotice({ kind: "available", groupId: group.id, groupName: group.name, status });
    }
    return;
  }
}

export function useSyncBackground() {
  const queryClient = useQueryClient();
  const account = useAccount().data;
  const groupIds = account?.groups.map((group) => group.id).join(",") ?? "";

  useEffect(() => {
    invoke<string | null>("take_launch_link").then(openJoin).catch(() => {});
    const stop = listen<string>("launcher://link", (event) => openJoin(event.payload));
    return () => {
      stop.then((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    if (!account || !groupIds) return;
    const beat = () => account.groups.forEach((group) => syncApi.heartbeat(group.id, isPlaying()).catch(() => {}));
    const check = () => checkGroups(account, queryClient);
    beat();
    check();
    const heartbeat = setInterval(beat, HEARTBEAT_MS);
    const checker = setInterval(check, CHECK_MS);
    return () => {
      clearInterval(heartbeat);
      clearInterval(checker);
    };
    // Re-run only when the set of groups changes, not on every account refetch.
  }, [groupIds]);
}

export function diffCounts(status: { diff: SyncStatus["diff"]; configChanges: string[] }) {
  return {
    added: status.diff.added.length,
    removed: status.diff.removed.length,
    updated: status.diff.updated.length + status.diff.toggled.length,
    configs: status.configChanges.length,
  };
}
