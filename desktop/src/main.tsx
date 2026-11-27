import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n";
import "./index.css";
import { MotionConfig } from "motion/react";
import { usePointerLight } from "./lib/pointer";
import { useThemeSync } from "./lib/theme";
import { ContextMenuHost } from "./components/ContextMenu";
import { DropZone } from "./components/DropZone";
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
import { useBackgroundListingRefresh } from "./lib/listing";
import { useSyncBackground } from "./lib/sync";
import { BrowseScreen } from "./screens/BrowseScreen";
import { ModsScreen } from "./screens/ModsScreen";
import { GroupScreen } from "./screens/GroupScreen";
import { LogsScreen } from "./screens/LogsScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { type Screen, useUi } from "./stores/ui";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30_000 } },
});

const SCREENS: Record<Screen, () => React.JSX.Element> = {
  mods: ModsScreen,
  browse: BrowseScreen,
  group: GroupScreen,
  settings: SettingsScreen,
  logs: LogsScreen,
};

/** The webview's own menu (Reload, Inspect) makes no sense in a launcher; text fields keep it for copy/paste. */
document.addEventListener("contextmenu", (event) => {
  const target = event.target as HTMLElement;
  if (!target.closest("input, textarea")) event.preventDefault();
});

/** Follows the Windows "fewer animations" setting unless the user asked for full motion. */
function MotionRoot({ children }: { children: React.ReactNode }) {
  const full = useUi((state) => state.fullMotion);
  return <MotionConfig reducedMotion={full ? "never" : "user"}>{children}</MotionConfig>;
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
  const Current = SCREENS[screen];

  return (
    <div className={`flex h-full gap-2.5 p-2.5 ${scanlines && theme === "console" ? "crt" : ""}`}>
      <Sidebar />
      <main className="relative min-w-0 flex-1">
        {/* Content scrolls under the floating glass bars, which is what makes them look like glass. */}
        <div key={screen} className="absolute inset-0 animate-enter overflow-y-auto rounded-[var(--radius-xl)] pb-4 pt-[68px]">
          <Current />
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
