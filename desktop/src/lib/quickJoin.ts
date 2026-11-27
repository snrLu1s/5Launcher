import { invoke } from "@tauri-apps/api/core";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { syncApi } from "../api/sync";
import type { LobbyInfo } from "../api/types";
import i18n from "../i18n";
import { useUi } from "../stores/ui";
import { errorText, isCancelled } from "./errors";
import { runJob } from "./jobs";
import { afterSync } from "./sync";

interface JoinResult {
  lobby: string;
  state: "joining" | "joined" | "failed";
  message: string;
  at: number;
}

/** Why the join button is off, or null when joining makes sense. */
export function lobbyBlocker(lobby: LobbyInfo): string | null {
  if (lobby.inRound || !lobby.joinable) return i18n.t("quickJoin.inRound");
  if (lobby.max > 0 && lobby.members >= lobby.max) return i18n.t("quickJoin.full");
  return null;
}

const POLL_MS = 2_000;
/** Steam, the game's start-up and the lobby handshake together rarely take longer. */
const GIVE_UP_MS = 150_000;

/**
 * Sync the build, start the game and let the companion mod join from the main menu.
 * The mod reports back the game's own reason if the lobby turns out closed or full.
 */
export async function joinFriend(queryClient: QueryClient, groupId: string, groupName: string, profileId: string, lobby: LobbyInfo, friend: string) {
  const { showToast } = useUi.getState();
  try {
    const status = await syncApi.status(groupId);
    if (!status.upToDate && status.remote) {
      await runJob(i18n.t("group.syncing", { name: groupName }), (jobId) => syncApi.pull(groupId, jobId));
      afterSync(queryClient, groupId, profileId);
    }
    await invoke("companion_request_join", { profileId, lobbyId: lobby.id });
    await api.launchGame(profileId);
    showToast(i18n.t("quickJoin.starting", { name: friend }));
  } catch (error) {
    if (!isCancelled(error)) showToast(errorText(error));
    return;
  }

  const started = Date.now();
  const poll = async () => {
    const result = await invoke<JoinResult | null>("companion_join_result", { profileId }).catch(() => null);
    if (result?.state === "joined") return showToast(i18n.t("quickJoin.joined", { name: friend }));
    if (result?.state === "failed") {
      return showToast(i18n.t("quickJoin.failed", { reason: result.message === "timeout" ? i18n.t("quickJoin.timeout") : result.message }));
    }
    if (Date.now() - started < GIVE_UP_MS) setTimeout(poll, POLL_MS);
  };
  setTimeout(poll, POLL_MS);
}
