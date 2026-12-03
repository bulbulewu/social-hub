// YouTube OAuth callback page — Google redirects here after the user
// consents (redirect URI /auth/youtube/callback; Vercel rewrites the
// path to index.html — see vercel.json).
//
// The ?code= is single-use: it is read once, the URL is cleaned with
// history.replaceState, and the code is POSTed to the scheduler Worker
// with the signed-in user's Supabase JWT. The Worker exchanges it and
// stores the refresh token server-side — no token ever comes back here.
import { useEffect, useState } from "react";
import { useSettings } from "../lib/settings";
import { supabase } from "../lib/supabase";
import {
  exchangeYouTubeCode,
  YOUTUBE_CALLBACK_PATH,
} from "../lib/youtubeConnect";
import type { PageId } from "../lib/pages";

type Status = "working" | "success" | "denied" | "missing" | "signin" | "failed";

export function YouTubeCallbackPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  const { strings } = useSettings();
  const [status, setStatus] = useState<Status>("working");
  const [detail, setDetail] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const [channel, setChannel] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const workspaceId = params.get("state") ?? "";
    const error = params.get("error");
    // Clean the single-use code out of the address bar immediately.
    window.history.replaceState({}, "", YOUTUBE_CALLBACK_PATH);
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
      const res = await exchangeYouTubeCode({ code, workspaceId, accessToken });
      if (cancelled) return;
      if (res.ok) {
        setChannel(res.channelTitle ?? "");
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

  const t = strings.providers.youtubeCallback;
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
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.title}</h2>
      {status === "working" && (
        <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
          {t.working}
        </p>
      )}
      {status === "success" && (
        <div className="space-y-2">
          <p role="status" className="text-sm font-medium text-green-700 dark:text-green-300">
            {t.success}
          </p>
          {channel && (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {t.channel}: {channel}
            </p>
          )}
          <p className="text-sm text-slate-600 dark:text-slate-300">{t.successDetail}</p>
        </div>
      )}
      {status === "denied" && (
        <div className="space-y-2">
          <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
            {t.denied}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">{t.deniedDetail}</p>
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
          <p className="text-sm text-slate-600 dark:text-slate-300">{t.signinDetail}</p>
        </div>
      )}
      {status === "failed" && (
        <div className="space-y-2">
          <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">
            {errorCode === "no_youtube_channel"
              ? t.failedNoChannel
              : errorCode === "insufficient_youtube_scope"
                ? t.failedInsufficientScope
                : t.failed}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {errorCode === "no_youtube_channel"
              ? t.failedNoChannelDetail
              : errorCode === "insufficient_youtube_scope"
                ? t.failedInsufficientScopeDetail
                : t.failedDetail}
          </p>
          {errorCode !== "no_youtube_channel" &&
            errorCode !== "insufficient_youtube_scope" &&
            detail && (
              <p className="text-xs text-slate-500 dark:text-slate-400">{detail}</p>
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
