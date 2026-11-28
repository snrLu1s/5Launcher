import { useQuery, type QueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Account } from "../api/types";
import i18n from "../i18n";
import { useUi } from "../stores/ui";
import { errorText } from "./errors";

export type Provider = "telegram" | "discord";

type Progress = { status: "pending" } | { status: "done"; account: Account } | { status: "failed"; message: string };

const POLL_MS = 2_000;

interface AuthState {
  /** The provider whose browser sign-in is under way, so its button can show it. */
  pending: Provider | null;
  cancelled: boolean;
  /** Old nickname-only accounts are asked once to link Telegram or Discord. */
  linkAsked: boolean;
  setLinkAsked: () => void;
}

export const useAuth = create<AuthState>()(
  persist(
    (set) => ({ pending: null, cancelled: false, linkAsked: false, setLinkAsked: () => set({ linkAsked: true }) }),
    { name: "auth", partialize: (state) => ({ linkAsked: state.linkAsked }) },
  ),
);

export function useProviders() {
  return useQuery({ queryKey: ["authProviders"], queryFn: () => invoke<Provider[]>("sync_auth_providers"), staleTime: 10 * 60_000 });
}

export function cancelSignIn() {
  useAuth.setState({ pending: null, cancelled: true });
}

/**
 * Opens the provider's sign-in page in the browser and waits for the server to finish it.
 * With `link` the provider is attached to the account this device already has.
 */
export async function signIn(queryClient: QueryClient, provider: Provider, link = false) {
  const { showToast } = useUi.getState();
  useAuth.setState({ pending: provider, cancelled: false });
  try {
    const start = await invoke<{ loginId: string; url: string; expiresAt: number }>("sync_auth_start", { provider, link });
    await openUrl(start.url);
    while (Date.now() / 1000 < start.expiresAt) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (useAuth.getState().cancelled) return;
      const progress = await invoke<Progress>("sync_auth_poll", { loginId: start.loginId });
      if (progress.status === "pending") continue;
      if (progress.status === "failed") {
        showToast(progress.message || i18n.t("auth.failed"));
        return;
      }
      queryClient.setQueryData(["account"], progress.account);
      queryClient.invalidateQueries({ queryKey: ["account"] });
      showToast(link ? i18n.t("auth.linked", { provider: i18n.t(`auth.${provider}`) }) : i18n.t("auth.welcome", { name: progress.account.nickname }));
      return;
    }
    showToast(i18n.t("auth.timeout"));
  } catch (error) {
    showToast(errorText(error));
  } finally {
    useAuth.setState({ pending: null });
  }
}
