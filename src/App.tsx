import { lazy, Suspense, useEffect, useState } from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  Outlet,
} from "react-router-dom";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import i18n from "@/i18n";
import { AppShell } from "@/components/layout/AppShell";
import { PageTransition } from "@/components/layout/PageTransition";
import { AccountMismatchDialog } from "@/components/AccountMismatchDialog";
import { useLanguageSetting } from "@/hooks/useLanguageSetting";
import { useMoodInboxEvents } from "@/components/mood/MoodInbox";
import { SessionSummaryModal } from "@/components/analytics/SessionSummaryModal";
import { CommandPaletteHost } from "@/components/CommandPaletteHost";
import { GlobalShortcuts } from "@/components/GlobalShortcuts";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PromptHost } from "@/components/prompt/PromptHost";
import { RecapGate } from "@/recap/RecapGate";
import { useAccountMismatchStore } from "@/stores/accountMismatchStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { CURRENT_ONBOARDING_VERSION } from "@/stores/settingsStore";
import { useAutoUpdateCheck } from "@/hooks/useAutoUpdateCheck";
import { useCloudAutoSync } from "@/hooks/useCloudAutoSync";
import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { reportFrontendError } from "@/lib/api";
import { pushNotification } from "@/stores/notificationStore";
import { useReplaysFound } from "@/hooks/useMatchTrack";

const OverlayView = lazy(() =>
  import("@/components/overlay/OverlayView").then((module) => ({
    default: module.OverlayView,
  })),
);
const LivePage = lazy(() =>
  import("@/pages/LivePage").then((module) => ({ default: module.LivePage })),
);
const HistoryPage = lazy(() =>
  import("@/pages/HistoryPage").then((module) => ({
    default: module.HistoryPage,
  })),
);
const MatchDetailPage = lazy(() =>
  import("@/pages/MatchDetailPage").then((module) => ({
    default: module.MatchDetailPage,
  })),
);
const AnalyticsPage = lazy(() =>
  import("@/pages/AnalyticsPage").then((module) => ({
    default: module.AnalyticsPage,
  })),
);
const SettingsPage = lazy(() =>
  import("@/pages/SettingsPage").then((module) => ({
    default: module.SettingsPage,
  })),
);
const ProfilePage = lazy(() =>
  import("@/pages/ProfilePage").then((module) => ({
    default: module.ProfilePage,
  })),
);
const ProConfigsPage = lazy(() =>
  import("@/pages/ProConfigsPage").then((module) => ({
    default: module.ProConfigsPage,
  })),
);
const PlayerDirectoryPage = lazy(() =>
  import("@/pages/PlayerDirectoryPage").then((module) => ({
    default: module.PlayerDirectoryPage,
  })),
);
const PlayerDetailPage = lazy(() =>
  import("@/pages/PlayerDetailPage").then((module) => ({
    default: module.PlayerDetailPage,
  })),
);
const TrainingPacksPage = lazy(() =>
  import("@/pages/TrainingPacksPage").then((module) => ({
    default: module.TrainingPacksPage,
  })),
);
const SessionsPage = lazy(() =>
  import("@/pages/SessionsPage").then((module) => ({
    default: module.SessionsPage,
  })),
);
const SessionDetailPage = lazy(() =>
  import("@/pages/SessionDetailPage").then((module) => ({
    default: module.SessionDetailPage,
  })),
);
const RecordsPage = lazy(() =>
  import("@/pages/RecordsPage").then((module) => ({
    default: module.RecordsPage,
  })),
);
const RecapPage = lazy(() =>
  import("@/pages/RecapPage").then((module) => ({
    default: module.RecapPage,
  })),
);
const StudioPage = lazy(() =>
  import("@/pages/StudioPage").then((module) => ({
    default: module.StudioPage,
  })),
);
const BroadcastPage = lazy(() =>
  import("@/pages/BroadcastPage").then((module) => ({
    default: module.BroadcastPage,
  })),
);
const OnboardingOverlay = lazy(
  () => import("@/components/onboarding/OnboardingOverlay"),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,
      retry: 2,
      refetchOnWindowFocus: false,
    },
  },
});

function AppFallback({ transparent = false }: { transparent?: boolean }) {
  return (
    <div
      className={`min-h-screen ${transparent ? "bg-transparent" : "bg-bg-base"}`}
    />
  );
}

/**
 * Window-scoped background work: update checks and cloud auto-sync only make
 * sense in the main window. Overlay/prompt webviews mount the same bundle, so
 * running them there duplicated network calls per window.
 */
function MainWindowHooks() {
  useAutoUpdateCheck();
  useCloudAutoSync();
  useMoodInboxEvents();
  useLanguageSetting();
  useReplaysFound();
  const queryClient = useQueryClient();

  // The backend fills missing per-match MMR after persistence; refresh the
  // views that show it when that finishes.
  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let unlistenSession: UnlistenFn | undefined;
    let disposed = false;
    void listen("match-mmr-enriched", () => {
      void queryClient.invalidateQueries({ queryKey: ["match-detail"] });
      void queryClient.invalidateQueries({ queryKey: ["matches"] });
      void queryClient.invalidateQueries({ queryKey: ["mmr-history"] });
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    void listen<{
      matches: number;
      wins: number;
      losses: number;
      durationSeconds: number;
    }>("session-summary", (event) => {
      const { matches, wins, losses, durationSeconds } = event.payload;
      const minutes = Math.max(1, Math.round(durationSeconds / 60));
      pushNotification({
        type: "info",
        title: i18n.t("common:notifications.sessionSaved.title", { count: matches }),
        message: i18n.t("common:notifications.sessionSaved.message", {
          wins,
          losses,
          duration: `${minutes} min`,
        }),
        href: "/analytics?period=session",
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlistenSession = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
      unlistenSession?.();
    };
  }, [queryClient]);

  return null;
}

/** Shortcuts live inside the router so navigation works. */
function MainWindowShortcuts() {
  return <GlobalShortcuts />;
}

function AppContent() {
  const hasCompletedOnboarding = useSettingsStore(
    (s) =>
      s.hasCompletedOnboarding &&
      s.onboardingVersion >= CURRENT_ONBOARDING_VERSION,
  );
  const completeOnboarding = useSettingsStore((s) => s.completeOnboarding);
  const accountNotice = useAccountMismatchStore((s) => s.mismatch !== null);
  const [isOverlayWindow, setIsOverlayWindow] = useState(false);
  const [isPromptWindow, setIsPromptWindow] = useState(false);
  const [detecting, setDetecting] = useState(true);

  useEffect(() => {
    try {
      const win = getCurrentWindow();
      if (win.label === "overlay") {
        setIsOverlayWindow(true);
        document.documentElement.style.backgroundColor = "transparent";
        document.body.style.backgroundColor = "transparent";
        document.documentElement.classList.add("overlay-window");
      } else if (win.label === "prompt") {
        setIsPromptWindow(true);
        document.documentElement.style.backgroundColor = "transparent";
        document.body.style.backgroundColor = "transparent";
        document.documentElement.classList.add("overlay-window");
      }
    } catch {
      // Running outside Tauri (dev mode in browser) — not an overlay window
    }
    setDetecting(false);
  }, []);

  useEffect(() => {
    const reportWindowError = (event: ErrorEvent) => {
      void reportFrontendError(
        event.message || "Unhandled browser error",
        event.error instanceof Error ? event.error.stack : undefined,
      ).catch(() => undefined);
    };
    const reportRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      void reportFrontendError(
        reason instanceof Error ? reason.message : String(reason),
        reason instanceof Error ? reason.stack : undefined,
      ).catch(() => undefined);
    };
    window.addEventListener("error", reportWindowError);
    window.addEventListener("unhandledrejection", reportRejection);
    return () => {
      window.removeEventListener("error", reportWindowError);
      window.removeEventListener("unhandledrejection", reportRejection);
    };
  }, []);

  // Show nothing while detecting window type to avoid flash
  if (detecting) return null;

  // Overlay window: render only the overlay widget (no sidebar, no routing)
  if (isOverlayWindow) {
    return (
      <Suspense fallback={<AppFallback transparent />}>
        <OverlayView />
      </Suspense>
    );
  }

  // Prompt window: generic focus-taking prompts (mood today), no chrome.
  // Needs the query client for settings + mutations.
  if (isPromptWindow) {
    return (
      <Suspense fallback={<AppFallback transparent />}>
        <PromptHost />
      </Suspense>
    );
  }

  return (
    <BrowserRouter>
      <>
        <MainWindowHooks />
        <MainWindowShortcuts />
        <Suspense fallback={<AppFallback />}>
          <Routes>
            <Route
              element={
                <AppShell>
                  <ErrorBoundary onReset={() => window.location.reload()}>
                    <PageTransition>
                      <Outlet />
                    </PageTransition>
                  </ErrorBoundary>
                </AppShell>
              }
            >
              <Route path="/" element={<LivePage />} />
              <Route path="/history" element={<HistoryPage />} />
              <Route path="/history/:matchId" element={<MatchDetailPage />} />
              <Route path="/analytics" element={<AnalyticsPage />} />
              <Route path="/sessions" element={<SessionsPage />} />
              <Route path="/sessions/:sessionId" element={<SessionDetailPage />} />
              <Route path="/records" element={<RecordsPage />} />
              <Route path="/recap" element={<RecapPage />} />
              <Route path="/studio" element={<StudioPage />} />
              <Route path="/broadcast" element={<BroadcastPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/pro-configs" element={<ProConfigsPage />} />
              <Route path="/pro-configs/:slug" element={<ProConfigsPage />} />
              <Route path="/training-packs" element={<TrainingPacksPage />} />
              <Route path="/training-packs/:packId" element={<TrainingPacksPage />} />
              <Route path="/players" element={<PlayerDirectoryPage />} />
              <Route path="/players/:playerId" element={<PlayerDetailPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </Suspense>

        {!hasCompletedOnboarding && (
          <Suspense fallback={null}>
            <OnboardingOverlay onComplete={completeOnboarding} />
          </Suspense>
        )}

        <AccountMismatchDialog canOpen={hasCompletedOnboarding} />
        <SessionSummaryModal />
        <CommandPaletteHost />
        <RecapGate canOpen={hasCompletedOnboarding && !accountNotice} />
      </>
    </BrowserRouter>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AppErrorBoundary>
        <AppContent />
      </AppErrorBoundary>
    </QueryClientProvider>
  );
}

export default App;
