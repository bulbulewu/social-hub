// Generic OAuth callback page for the Phase 10 OAuth platforms
// (Tumblr, Pinterest, VK, Vimeo, Google Business, Threads).
// Mirrors pages/YouTubeCallback.tsx exactly in structure and styling.
//
// The ?code= is single-use: it is read once, the URL is cleaned with
// history.replaceState, and the code is POSTed to the scheduler Worker
// with the signed-in user's Supabase JWT. The Worker exchanges it and
// stores the token server-side — no token ever comes back here.
//
// Reddit has no callback page: no new Data API keys are possible.
import { useEffect, useState } from "react";
import { PLATFORM_NAMES } from "@social-hub/providers";
import { useSettings } from "../lib/settings";
import { supabase } from "../lib/supabase";
import {
  exchangePlatformCode,
  platformCallbackPath,
  takePkceCodeVerifier,
  type OAuthPlatformId,
  type PkcePlatformId,
} from "../lib/platformConnect";
import type { PageId } from "../lib/pages";

type Status = "working" | "success" | "denied" | "missing" | "signin" | "failed";

/** Fill the {platform} placeholder in an i18n string. */
function withPlatform(text: string, platform: OAuthPlatformId): string {
  return text.replaceAll("{platform}", PLATFORM_NAMES[platform]);
}

export function OAuthCallbackPage({
  platform,
  onNavigate,
}: {
  platform: OAuthPlatformId;
  onNavigate: (page: PageId) => void;
}) {
  const { strings } = useSettings();
  const [status, setStatus] = useState<Status>("working");
  const [detail, setDetail] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [account, setAccount] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const workspaceId = params.get("state") ?? "";
    const error = params.get("error");
    // Clean the single-use code out of the address bar immediately.
    window.history.replaceState({}, "", platformCallbackPath(platform));
    if (error) {
      setDetail(error);
      setStatus("denied");
      return;
    }
    if (!code || !workspaceId) {
      setStatus("missing");
      return;
    }
    if (!supabase) {
      setStatus("signin");
      return;
    }
    let cancelled = false;
    void (async () => {
      const { data } = await supabase.auth.getSession();
      const accessToken = data.session?.access_token;
      if (!accessToken) {
        if (!cancelled) setStatus("signin");
        return;
      }
      const res = await exchangePlatformCode(platform, {
        code,
        workspaceId,
        accessToken,
        // X and TikTok require PKCE: the verifier generated at
        // authorize time is taken out of sessionStorage (single-use)
        // and sent with the code so the Worker can complete the
        // exchange.
        ...(platform === "x" || platform === "tiktok"
          ? { codeVerifier: takePkceCodeVerifier(platform as PkcePlatformId, workspaceId) }
          : {}),
      });
      if (cancelled) return;
      if (res.ok) {
        setAccount(res.displayName ?? "");
        setStatus("success");
      } else {
        setDetail(res.error ?? "");
        setErrorCode(res.errorCode ?? "");
        setStatus("failed");
      }
    })();
    return () => {
      cancelled = true;
    };
    // Run once on mount — the ?code= is single-use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const t = strings.providers.oauthCallback;
  const backToSettings = () => {
    // Leave the callback path first — otherwise Shell would render
    // this page again on the next render. Mark the entry as the
    // dashboard so browser Back from Settings returns there (the
    // app's history entries carry { page }, see App.tsx).
    window.history.replaceState({ page: "dashboard" }, "", "/");
    onNavigate("settings");
  };
  return (
    <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {withPlatform(t.title, platform)}
      </h2>
      {status === "working" && (
        <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
          {t.working}
        </p>
      )}
      {status === "success" && (
        <div className="space-y-2">
          <p role="status" className="text-sm font-medium text-green-700 dark:text-green-300">
            {withPlatform(t.success, platform)}
          </p>
          {account && (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {t.account}: {account}
            </p>
          )}
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {withPlatform(t.successDetail, platform)}
          </p>
        </div>
      )}
      {status === "denied" && (
        <div className="space-y-2">
          <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
            {t.denied}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {withPlatform(t.deniedDetail, platform)}
          </p>
          {detail && (
            <p className="text-xs text-slate-500 dark:text-slate-400">{detail}</p>
          )}
        </div>
      )}
      {status === "missing" && (
        <div className="space-y-2">
          <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
            {t.missing}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">{t.missingDetail}</p>
        </div>
      )}
      {status === "signin" && (
        <div className="space-y-2">
          <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
            {t.signin}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {withPlatform(t.signinDetail, platform)}
          </p>
        </div>
      )}
      {status === "failed" && (
        <div className="space-y-2">
          <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
            {t.failed}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">{t.failedDetail}</p>
          {detail && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {errorCode ? `${errorCode}: ${detail}` : detail}
            </p>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={backToSettings}
        className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
      >
        {t.backToSettings}
      </button>
    </div>
  );
}

// Thin per-platform wrappers — App.tsx routes each
// /auth/<platform>/callback path to its wrapper.
export function TumblrCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="tumblr" onNavigate={onNavigate} />;
}

export function PinterestCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="pinterest" onNavigate={onNavigate} />;
}

export function VkCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="vk" onNavigate={onNavigate} />;
}

export function VimeoCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="vimeo" onNavigate={onNavigate} />;
}

export function GoogleBusinessCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="google_business" onNavigate={onNavigate} />;
}

export function ThreadsCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="threads" onNavigate={onNavigate} />;
}

export function XCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="x" onNavigate={onNavigate} />;
}

export function TikTokCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  return <OAuthCallbackPage platform="tiktok" onNavigate={onNavigate} />;
}
