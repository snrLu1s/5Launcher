import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isSyncUnavailable } from "./lib/errors";
import { lazy, StrictMode, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./i18n";
import "./index.css";
import { MotionConfig } from "motion/react";
import { usePointerLight } from "./lib/pointer";
import { useThemeSync } from "./lib/theme";
import { ContextMenuHost } from "./components/ContextMenu";
import { DropZone } from "./components/DropZone";
import { LinkPrompt } from "./components/AuthButtons";
import { AccountDialog } from "./components/AccountDialog";
import { ImportDialog } from "./components/ImportDialog";
import { DialogHost } from "./components/Dialogs";
import { Header } from "./components/Header";
import { InstallDialog } from "./components/InstallDialog";
import { JobBar } from "./components/JobBar";
import { PreflightDialog, SyncNoticeDialog } from "./components/SyncDialogs";
import { CrashNoticeDialog, RepairNoticeDialog, UpdateDialog, useUpdateCheck } from "./components/SystemDialogs";
import { Sidebar } from "./components/Sidebar";
import { Toast } from "./components/Toast";
import { UpdatesDialog } from "./components/UpdatesDialog";
import { useDiscordPresence, useGameWatch } from "./lib/game";
import { useJobs } from "./lib/jobs";
import { useBackgroundListingRefresh } from "./lib/listing";
import { useSyncBackground } from "./lib/sync";
import { HomeScreen } from "./screens/HomeScreen";
import { ModsScreen } from "./screens/ModsScreen";
import { type Screen, useUi } from "./stores/ui";

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => isSyncUnavailable(error) && useUi.setState({ syncDown: true }),
    onSuccess: (_data, query) => query.queryKey[0] === "account" && useUi.getState().syncDown && useUi.setState({ syncDown: false }),
  }),
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 } },
});

// The profile screen is what opens first; the rest load on first visit, with their heavy parts
// (HTML sanitising for readmes, the group screen) kept out of the start-up bundle.
const SCREENS: Record<Screen, React.ComponentType> = {
  home: HomeScreen,
  mods: ModsScreen,
  browse: lazy(() => import("./screens/BrowseScreen").then((m) => ({ default: m.BrowseScreen }))),
  group: lazy(() => import("./screens/GroupScreen").then((m) => ({ default: m.GroupScreen }))),
  settings: lazy(() => import("./screens/SettingsScreen").then((m) => ({ default: m.SettingsScreen }))),
  logs: lazy(() => import("./screens/LogsScreen").then((m) => ({ default: m.LogsScreen }))),
};

/** Marks the page idle while the window is minimised or hidden; CSS pauses every animation then. */
function useIdlePause() {
  useEffect(() => {
    const update = () => document.documentElement.toggleAttribute("data-idle", document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
}

/** The webview's own menu (Reload, Inspect) makes no sense in a launcher; text fields keep it for copy/paste. */
document.addEventListener("contextmenu", (event) => {
  const target = event.target as HTMLElement;
  if (!target.closest("input, textarea")) event.preventDefault();
});

/** Follows the Windows "fewer animations" setting unless the user asked for full motion. */
function MotionRoot({ children }: { children: React.ReactNode }) {
  const full = useUi((state) => state.fullMotion);
  const minimal = useUi((state) => state.theme === "minimal");
  return <MotionConfig reducedMotion={minimal ? "always" : full ? "never" : "user"}>{children}</MotionConfig>;
}

function App() {
  const { screen, scanlines, theme } = useUi();
  useThemeSync();
  usePointerLight();
  useBackgroundListingRefresh();
  useSyncBackground();
  useGameWatch();
  useDiscordPresence();
  useUpdateCheck();
  useIdlePause();
  const Current = SCREENS[screen];
  // The job bar floats over the bottom of the screen; leave room so nothing ends up under it.
  const jobsRunning = useJobs((state) => state.jobs.length > 0);

  return (
    <div className={`app-shell flex h-full gap-2 p-2 ${scanlines && theme === "console" ? "crt" : ""}`}>
      <Sidebar />
      <main className="relative min-w-0 flex-1">
        {/* Content scrolls under the floating glass bars, which is what makes them look like glass. */}
        <div key={screen} className={`absolute inset-0 animate-enter overflow-y-auto rounded-[var(--radius-pane)] pt-[52px] ${jobsRunning ? "pb-16" : "pb-4"}`}>
          <Suspense fallback={null}>
            <Current />
          </Suspense>
        </div>
        <div className="absolute inset-x-0 top-0 z-20">
          <Header />
        </div>
        <div className="absolute inset-x-0 bottom-0 z-20">
          <JobBar />
        </div>
      </main>
      <InstallDialog />
      <UpdatesDialog />
      <ImportDialog />
      <SyncNoticeDialog />
      <PreflightDialog />
      <CrashNoticeDialog />
      <UpdateDialog />
      <RepairNoticeDialog />
      <LinkPrompt />
      <AccountDialog />
      <DropZone />
      <DialogHost />
      <ContextMenuHost />
      <Toast />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionRoot>
        <App />
      </MotionRoot>
    </QueryClientProvider>
  </StrictMode>,
);
