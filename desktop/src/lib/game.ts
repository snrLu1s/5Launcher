import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { syncApi } from "../api/sync";
import { systemApi } from "../api/system";
import type { Account, CrashReport, GameRun } from "../api/types";
import { api } from "../api";
import type { Profile } from "../api/types";
import { useProfiles } from "../components/Sidebar";
import { useUi } from "../stores/ui";
import { beat } from "./feed";
import { useAccount } from "./sync";

interface GameState {
  run: GameRun | null;
  crash: { profileId: string; report: CrashReport } | null;
  setCrash: (crash: GameState["crash"]) => void;
}

export const useGame = create<GameState>((set) => ({
  run: null,
  crash: null,
  setCrash: (crash) => set({ crash }),
}));

export const isPlaying = () => !!useGame.getState().run?.running;

async function reportCrash(profileId: string) {
  const report = await systemApi.analyzeCrash(profileId);
  if (report.findings.some((finding) => finding.severity === "error")) {
    useGame.getState().setCrash({ profileId, report });
    await api.setProfileCrashed(profileId, true);
  }
}

const TICK_SECONDS = 15;
/** Seconds of the current run spent in a lobby with members of the profile's group. */
let together = 0;

function groupOf(queryClient: QueryClient, profileId: string | null) {
  const profiles = queryClient.getQueryData<Profile[]>(["profiles"]);
  return profiles?.find((profile) => profile.id === profileId)?.groupId ?? null;
}

/** Counts a tick as "together" when the companion puts us in the same lobby as someone from the group. */
async function countTogether(queryClient: QueryClient, profileId: string) {
  const groupId = groupOf(queryClient, profileId);
  const me = queryClient.getQueryData<Account | null>(["account"])?.userId;
  if (!groupId || !me) return;
  const presence = await syncApi.presence(groupId);
  const lobby = presence.find((member) => member.userId === me)?.lobby;
  if (!lobby) return;
  const withFriends = presence.some((member) => member.userId !== me && member.online && member.lobby?.id === lobby.id);
  if (!withFriends) return;
  together += TICK_SECONDS;
  await api.addTogetherTime(profileId, TICK_SECONDS);
}

/** The group's totals on the server; an older server without the endpoint is simply skipped. */
function reportSession(queryClient: QueryClient, profileId: string, startedAt: number) {
  const groupId = groupOf(queryClient, profileId);
  const seconds = Math.floor(Date.now() / 1000) - startedAt;
  if (groupId && seconds > 0) syncApi.addPlaytime(groupId, seconds, together).catch(() => {});
  together = 0;
}

/** Follows the game process: Play turns into "in game", and a session that ended with errors is reported. */
export function useGameWatch() {
  const queryClient = useQueryClient();

  useEffect(() => {
    systemApi.gameState().then((run) => useGame.setState({ run })).catch(() => {});
    const stop = listen<GameRun>("game://state", ({ payload }) => {
      useGame.setState({ run: payload.exited ? null : payload });
      const account = queryClient.getQueryData<Account | null>(["account"]);
      account?.groups.forEach((group) => beat(group.id, queryClient).catch(() => {}));
      if (payload.running) together = 0;
      if (payload.exited && payload.startedAt && payload.profileId) {
        const profileId = payload.profileId;
        reportSession(queryClient, profileId, payload.startedAt);
        queryClient.invalidateQueries({ queryKey: ["profiles"] });
        queryClient.invalidateQueries({ queryKey: ["crash", profileId] });
        reportCrash(profileId).catch(() => {});
      }
    });
    return () => {
      stop.then((unlisten) => unlisten());
    };
  }, [queryClient]);

  // While playing, friends should see a new lobby within seconds, not a minute.
  const running = useGame((state) => !!state.run?.running);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const account = queryClient.getQueryData<Account | null>(["account"]);
      account?.groups.forEach((group) => beat(group.id, queryClient).catch(() => {}));
      const profileId = useGame.getState().run?.profileId;
      if (profileId) countTogether(queryClient, profileId).catch(() => {});
    }, TICK_SECONDS * 1000);
    return () => clearInterval(timer);
  }, [running, queryClient]);
}

/** Discord shows the profile you are on, or what you are playing. Texts follow the UI language. */
export function useDiscordPresence() {
  const { t, i18n } = useTranslation();
  const enabled = useUi((state) => state.discord);
  const selectedId = useUi((state) => state.profileId);
  const run = useGame((state) => state.run);
  const profiles = useProfiles().data;
  const account = useAccount().data;
  const playing = run?.running ? run : null;
  const profileId = playing ? playing.profileId : selectedId;
  const marks = useQuery({
    queryKey: ["configMarks", profileId],
    queryFn: () => syncApi.configMarks(profileId!),
    enabled: !!profileId && enabled,
  });
  const profile = profiles?.find((p) => p.id === profileId);
  const group = account?.groups.find((g) => g.id === marks.data?.groupId);

  const details = playing
    ? profile
      ? t("discord.playing", { name: profile.name })
      : t("discord.vanilla")
    : t("discord.launcher");
  const parts = profile ? [t("import.modCount", { count: profile.modCount }), group && t("discord.group", { name: group.name })] : [];
  const state = parts.filter(Boolean).join(" · ") || null;
  const startedAt = playing?.startedAt ?? null;

  useEffect(() => {
    const presence = enabled ? { details, state, startedAt, button: t("discord.button") } : null;
    systemApi.discordSet(presence).catch(() => {});
  }, [enabled, details, state, startedAt, i18n.language, t]);
}
