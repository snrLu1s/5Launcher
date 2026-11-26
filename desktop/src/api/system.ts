import { invoke } from "@tauri-apps/api/core";
import type { CacheUsage, CrashReport, DiscordPresence, GameRun } from "./types";

export const systemApi = {
  analyzeCrash: (profileId: string) => invoke<CrashReport>("analyze_crash", { profileId }),
  cacheUsage: () => invoke<CacheUsage>("cache_usage"),
  cleanCache: () => invoke<{ freedBytes: number; usage: CacheUsage }>("clean_cache"),
  gameState: () => invoke<GameRun | null>("game_state"),
  discordSet: (presence: DiscordPresence | null) => invoke<void>("discord_set", { presence }),
};
