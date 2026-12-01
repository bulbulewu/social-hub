// YouTube OAuth connect helpers (web app side).
//
// The client ID is PUBLIC — it appears in the Google authorize URL — so
// it ships as VITE_YOUTUBE_CLIENT_ID. The client SECRET never leaves
// the scheduler Worker (Worker secret YOUTUBE_CLIENT_SECRET); the
// authorization code is exchanged there, and the refresh token is
// stored server-side only (migration 0006). Nothing here ever holds a
// token value.
import { YouTubeProvider } from "@social-hub/providers";

/** Must match the redirect URI registered on the Google OAuth client
 *  (and YOUTUBE_CALLBACK_URL in backend/workers/scheduler/src/youtubeOAuth.ts). */
export const YOUTUBE_CALLBACK_URL =
  "https://social-hub-murex-psi.vercel.app/auth/youtube/callback";

/** Path Google redirects back to after consent. */
export const YOUTUBE_CALLBACK_PATH = "/auth/youtube/callback";

/** Scheduler Worker base URL (Vercel env, with the live worker as fallback). */
export const SCHEDULER_WORKER_URL =
  (import.meta.env.VITE_SCHEDULER_WORKER_URL as string | undefined)?.trim() ||
  "https://social-hub-scheduler.bulbulworka1.workers.dev";

/** The user's own Google OAuth client id, or undefined when not configured. */
export function youtubeClientId(): string | undefined {
  const id = (import.meta.env.VITE_YOUTUBE_CLIENT_ID as string | undefined)?.trim();
  return id || undefined;
}

/** Google authorize URL for the given workspace, or null when the
 *  client id is not configured (the UI then shows the setup steps). */
export function youtubeAuthorizeUrl(workspaceId: string): string | null {
  const clientId = youtubeClientId();
  if (!clientId) return null;
  const provider = new YouTubeProvider({ credentials: { clientId }, demoMode: false });
  return provider.beginOAuth(YOUTUBE_CALLBACK_URL, workspaceId);
}

export interface YouTubeExchangeResult {
  ok: boolean;
  channelTitle?: string;
  error?: string;
  /** Stable machine-readable reason from the Worker (e.g. "no_youtube_channel"). */
  errorCode?: string;
}

/** POST the authorization code to the scheduler Worker (with the
 *  signed-in user's Supabase JWT). The Worker verifies the session and
 *  the workspace, exchanges the code, and stores the refresh token —
 *  the token itself is never returned here. */
export async function exchangeYouTubeCode(input: {
  code: string;
  workspaceId: string;
  accessToken: string;
}): Promise<YouTubeExchangeResult> {
  let res: Response;
  try {
    res = await fetch(`${SCHEDULER_WORKER_URL}/oauth/youtube/callback`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.accessToken}`,
      },
      body: JSON.stringify({ code: input.code, workspaceId: input.workspaceId }),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const body = (await res.json().catch(() => ({}))) as {
    channelTitle?: string;
    error?: string;
    code?: string;
  };
  if (!res.ok)
    return { ok: false, error: body.error ?? `http-${res.status}`, errorCode: body.code };
  return { ok: true, channelTitle: body.channelTitle };
}
