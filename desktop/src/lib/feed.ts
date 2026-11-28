import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { syncApi } from "../api/sync";
import type { GroupEvent } from "../api/types";
import { isPlaying } from "./game";

interface FeedStore {
  /** Newest event id shown per group; kept across restarts. */
  seen: Record<string, number>;
  unread: Record<string, number>;
  markSeen: (groupId: string, eventId: number) => void;
}

export const useFeed = create<FeedStore>()(
  persist(
    (set) => ({
      seen: {},
      unread: {},
      markSeen: (groupId, eventId) =>
        set((state) =>
          eventId <= (state.seen[groupId] ?? 0) && !state.unread[groupId]
            ? state
            : { seen: { ...state.seen, [groupId]: Math.max(eventId, state.seen[groupId] ?? 0) }, unread: { ...state.unread, [groupId]: 0 } },
        ),
    }),
    { name: "feed", partialize: (state) => ({ seen: state.seen }) },
  ),
);

export const useUnreadTotal = () => useFeed((state) => Object.values(state.unread).reduce((sum, n) => sum + n, 0));

/**
 * Presence and the unread counter in one request. A group seen for the first time starts at its
 * newest event, so joining does not greet you with the whole history as unread.
 */
export async function beat(groupId: string, queryClient?: QueryClient) {
  const seen = useFeed.getState().seen[groupId];
  const state = await syncApi.heartbeat(groupId, isPlaying(), seen ?? null);
  if (!state) return;
  if (state.members) queryClient?.setQueryData(["presence", groupId], state.members);
  if (seen === undefined) {
    useFeed.getState().markSeen(groupId, state.latestEvent);
    return;
  }
  useFeed.setState((store) => ({ unread: { ...store.unread, [groupId]: state.unread } }));
  const loaded = queryClient?.getQueryData<{ pages: GroupEvent[][] }>(["events", groupId])?.pages[0]?.[0]?.id ?? 0;
  if (queryClient && state.latestEvent > loaded) queryClient.invalidateQueries({ queryKey: ["events", groupId] });
}
