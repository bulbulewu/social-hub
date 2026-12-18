import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { AuthProvider, useAuth } from "./lib/auth";
import { PostsProvider } from "./lib/posts";
import { QueuesProvider } from "./lib/queuesStore";
import { InboxProvider } from "./lib/inbox";
import { SettingsProvider, useSettings } from "./lib/settings";
import { BrandingProvider } from "./lib/branding";
import { UpdateProvider, useUpdates } from "./lib/updates";
import type { PageId } from "./lib/pages";
import { isPageId } from "./lib/pages";
import { Sidebar } from "./components/Sidebar";
import { CreateWorkspaceModal, TopBar } from "./components/TopBar";
import { DemoBanner } from "./components/ui";
import {
  LicenceGateScreen,
  TrialBanner,
  useEntitlement,
} from "./components/LicenceGate";
import { AuthPage } from "./pages/Auth";
import { DashboardPage } from "./pages/Dashboard";
import { ComposerPage } from "./pages/Composer";
import { AnalyticsPage } from "./pages/Analytics";
import { BioPage } from "./pages/Bio";
import { CalendarPage } from "./pages/Calendar";
import { QueuesPage } from "./pages/Queues";
import { AutomationsPage } from "./pages/Automations";
import { InboxPage } from "./pages/Inbox";
import { SettingsPage } from "./pages/Settings";
import { UpdatesPage, UpdateScreen } from "./pages/Updates";
import { YouTubeCallbackPage } from "./pages/YouTubeCallback";
import { OAuthCallbackPage } from "./pages/OAuthCallback";
import { YOUTUBE_CALLBACK_PATH } from "./lib/youtubeConnect";
import { OAUTH_PLATFORMS, platformCallbackPath } from "./lib/platformConnect";
import { parseSharePath } from "./lib/shareLinks";
import { ShareDashboardPage } from "./pages/ShareDashboard";
import { PrivacyPage } from "./pages/Privacy";
import { TermsPage } from "./pages/Terms";
import { ResetPasswordPage } from "./pages/ResetPassword";
import { RESET_PASSWORD_PATH } from "./lib/passwordReset";
import { LandingPage } from "./pages/Landing";

// Creative Studio (Konva) is heavy — lazy-load it so the main bundle
// stays small; it loads only when the user opens the Media page.
const MediaPage = lazy(() =>
  import("./pages/Media").then((m) => ({ default: m.MediaPage })),
);

// Video Studio is heavy too (FFmpeg.wasm loads on demand inside the
// page) — lazy-load the page the same way.
const VideoPage = lazy(() =>
  import("./pages/Video").then((m) => ({ default: m.VideoPage })),
);

function Shell() {
  const { strings } = useSettings();
  const { user, mode } = useAuth();
  const { result } = useUpdates();
  const entitlement = useEntitlement();
  const [page, setPage] = useState<PageId>("dashboard");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [wsModalOpen, setWsModalOpen] = useState(false);

  // Browser Back/Forward support (2026-12-03): the app is a SPA with
  // no URL routing, so every internal page change pushes a history
  // entry carrying the page id (the URL never changes). Back/Forward
  // then restore the previous page from history state instead of
  // exiting the app to about:blank. On initial load with no history
  // state, Back exiting the app is normal browser behavior.
  const pageRef = useRef<PageId>("dashboard");
  useEffect(() => {
    if (typeof window === "undefined") return;
    // Do not seed history state on the OAuth callback or public share
    // pages — those entries are managed by the callback pages
    // themselves, and Back from a share link should leave the page.
    const path = window.location.pathname;
    const onSpecialPath =
      path === YOUTUBE_CALLBACK_PATH ||
      path === "/" ||
      path === "/login" ||
      path === "/privacy" ||
      path === "/terms" ||
      path === RESET_PASSWORD_PATH ||
      OAUTH_PLATFORMS.some((p) => path === platformCallbackPath(p)) ||
      parseSharePath(path) !== null;
    if (!onSpecialPath) {
      window.history.replaceState({ page: "dashboard" }, "");
    }
    const onPopState = (event: PopStateEvent) => {
      const next = (event.state as { page?: unknown } | null)?.page;
      if (isPageId(next)) {
        pageRef.current = next;
        setPage(next);
      }
      // No valid page in state (e.g. the entry before the app loaded):
      // do nothing and let the browser leave the app, as normal.
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // The single navigation entry point for the whole Shell: every
  // Sidebar / TopBar / in-page navigation goes through here so it
  // pushes a history entry. Clicking the current page pushes nothing
  // (pageRef also guards rapid double-clicks).
  const navigate = (next: PageId) => {
    if (next === pageRef.current) return;
    pageRef.current = next;
    setPage(next);
    if (typeof window !== "undefined") {
      window.history.pushState({ page: next }, "");
    }
  };

  // OAuth callback pages live outside the normal page switch: Google
  // redirects here after the user consents (Vercel rewrites the path to
  // index.html — see vercel.json). This check comes before the auth gate
  // because the callback page handles its own signed-out state.
  if (
    typeof window !== "undefined" &&
    window.location.pathname === YOUTUBE_CALLBACK_PATH
  ) {
    return <YouTubeCallbackPage onNavigate={navigate} />;
  }

  // Same pattern for the Phase 10 OAuth platforms (Tumblr, Pinterest,
  // VK, Vimeo, Google Business, Threads) — one generic callback page
  // parameterized by platform.
  if (typeof window !== "undefined") {
    const callbackPlatform = OAUTH_PLATFORMS.find(
      (p) => window.location.pathname === platformCallbackPath(p),
    );
    if (callbackPlatform) {
      return <OAuthCallbackPage platform={callbackPlatform} onNavigate={navigate} />;
    }
  }

  // Public privacy policy (Pinterest etc. require a public
  // privacy-policy URL before an app can connect): /privacy renders
  // with NO login and NO app chrome, like the share page above.
  if (
    typeof window !== "undefined" &&
    window.location.pathname === "/privacy"
  ) {
    return <PrivacyPage />;
  }

  // Public terms of service (TikTok etc. require a public terms URL
  // before an app can connect): /terms renders with NO login and NO
  // app chrome, like /privacy above.
  if (
    typeof window !== "undefined" &&
    window.location.pathname === "/terms"
  ) {
    return <TermsPage />;
  }

  // Password reset (v0.2.6): /reset-password renders with NO login and
  // NO app chrome — the user arrives here from the Supabase recovery
  // email while signed out, so this check must come before the auth
  // gate below. The page handles its own signed-out state (it verifies
  // the recovery session from the URL hash).
  if (
    typeof window !== "undefined" &&
    window.location.pathname === RESET_PASSWORD_PATH
  ) {
    return <ResetPasswordPage />;
  }

  // Public landing page: / renders the marketing page with NO login
  // and NO app chrome when signed out; signed-in users fall through
  // to the app below. The sign-in button links to /login, which the
  // auth gate below renders as the sign-in screen.
  if (
    typeof window !== "undefined" &&
    window.location.pathname === "/" &&
    !user
  ) {
    return <LandingPage />;
  }

  // Public share route (Phase 11): /share/:token renders the
  // read-only client dashboard with NO login and NO app chrome.
  // This check comes before the auth gate, like the OAuth
  // callbacks above; the page verifies the token itself.
  if (typeof window !== "undefined") {
    const shareToken = parseSharePath(window.location.pathname);
    if (shareToken !== null) {
      return <ShareDashboardPage token={shareToken} />;
    }
  }

  if (!user) return <AuthPage />;

  // Below minSupported: the Update screen replaces normal use (Phase 4.1).
  if (result?.blocked) return <UpdateScreen />;

  // Trial / activation gate (v0.5.1): live-mode non-owner users need
  // an active trial or lifetime key before the main app. The owner
  // always passes; demo mode is ungated. Workspaces/data untouched.
  if (entitlement.checking) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {strings.licence.checking}
        </p>
      </div>
    );
  }
  if (!entitlement.decision.allowed) {
    return <LicenceGateScreen state={entitlement} />;
  }

  // h-dvh (not h-full): the app always spans the phone's visible viewport,
  // even when the WebView's initial containing block resolves shorter than
  // the screen — a short h-full chain left a blank band below the last card
  // on the installed app. overflow-x-clip: no descendant can ever make the
  // document horizontally scrollable (the old TopBar did exactly that).
  return (
    <div className="flex h-dvh overflow-x-clip bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar page={page} onNavigate={navigate} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setSidebarOpen(true)} onCreateWorkspace={() => setWsModalOpen(true)} onNavigate={navigate} />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-5xl space-y-4">
            {mode === "demo" && <DemoBanner />}
            <TrialBanner state={entitlement} />
            {page === "dashboard" && <DashboardPage onNavigate={navigate} />}
            {page === "composer" && <ComposerPage onNavigate={navigate} />}
            {page === "calendar" && <CalendarPage onNavigate={navigate} />}
            {page === "inbox" && <InboxPage />}
            {page === "media" && (
              <Suspense fallback={<p className="text-sm text-slate-500">{strings.common.loading}</p>}>
                <MediaPage onNavigate={navigate} />
              </Suspense>
            )}
            {page === "video" && (
              <Suspense fallback={<p className="text-sm text-slate-500">{strings.common.loading}</p>}>
                <VideoPage onNavigate={navigate} />
              </Suspense>
            )}
            {page === "analytics" && <AnalyticsPage />}
            {page === "bio" && <BioPage />}
            {page === "automations" && <AutomationsPage />}
            {page === "queues" && <QueuesPage />}
            {page === "settings" && <SettingsPage />}
            {page === "updates" && <UpdatesPage />}
          </div>
        </main>
      </div>
      {wsModalOpen && <CreateWorkspaceModal onClose={() => setWsModalOpen(false)} />}
    </div>
  );
}

export default function App() {
  return (
    <SettingsProvider>
      <BrandingProvider>
      <AuthProvider>
        <PostsProvider>
          <QueuesProvider>
          <InboxProvider>
            <UpdateProvider>
              <Shell />
            </UpdateProvider>
          </InboxProvider>
          </QueuesProvider>
        </PostsProvider>
      </AuthProvider>
      </BrandingProvider>
    </SettingsProvider>
  );
}
