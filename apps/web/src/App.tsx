import { useState, lazy, Suspense } from "react";
import { AuthProvider, useAuth } from "./lib/auth";
import { PostsProvider } from "./lib/posts";
import { QueuesProvider } from "./lib/queuesStore";
import { InboxProvider } from "./lib/inbox";
import { SettingsProvider, useSettings } from "./lib/settings";
import { BrandingProvider } from "./lib/branding";
import { UpdateProvider, useUpdates } from "./lib/updates";
import type { PageId } from "./lib/pages";
import { Sidebar } from "./components/Sidebar";
import { CreateWorkspaceModal, TopBar } from "./components/TopBar";
import { DemoBanner } from "./components/ui";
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
  const [page, setPage] = useState<PageId>("dashboard");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [wsModalOpen, setWsModalOpen] = useState(false);

  // OAuth callback pages live outside the normal page switch: Google
  // redirects here after the user consents (Vercel rewrites the path to
  // index.html — see vercel.json). This check comes before the auth gate
  // because the callback page handles its own signed-out state.
  if (
    typeof window !== "undefined" &&
    window.location.pathname === YOUTUBE_CALLBACK_PATH
  ) {
    return <YouTubeCallbackPage onNavigate={setPage} />;
  }

  // Same pattern for the Phase 10 OAuth platforms (Tumblr, Pinterest,
  // VK, Vimeo, Google Business, Threads) — one generic callback page
  // parameterized by platform.
  if (typeof window !== "undefined") {
    const callbackPlatform = OAUTH_PLATFORMS.find(
      (p) => window.location.pathname === platformCallbackPath(p),
    );
    if (callbackPlatform) {
      return <OAuthCallbackPage platform={callbackPlatform} onNavigate={setPage} />;
    }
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

  return (
    <div className="flex h-full bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar page={page} onNavigate={setPage} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setSidebarOpen(true)} onCreateWorkspace={() => setWsModalOpen(true)} onNavigate={setPage} />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-5xl space-y-4">
            {mode === "demo" && <DemoBanner />}
            {page === "dashboard" && <DashboardPage onNavigate={setPage} />}
            {page === "composer" && <ComposerPage onNavigate={setPage} />}
            {page === "calendar" && <CalendarPage onNavigate={setPage} />}
            {page === "inbox" && <InboxPage />}
            {page === "media" && (
              <Suspense fallback={<p className="text-sm text-slate-500">{strings.common.loading}</p>}>
                <MediaPage onNavigate={setPage} />
              </Suspense>
            )}
            {page === "video" && (
              <Suspense fallback={<p className="text-sm text-slate-500">{strings.common.loading}</p>}>
                <VideoPage onNavigate={setPage} />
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
