import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { syncApi } from "../api/sync";
import { systemApi } from "../api/system";
import type { Account, CrashReport, GameRun } from "../api/types";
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
  }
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
      if (payload.exited && payload.startedAt && payload.profileId) {
        const profileId = payload.profileId;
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
    }, 15_000);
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
