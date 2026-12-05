// POST /growth/youtube/preview — resolve a channel input to public
// stats (v0.2.7, Workstream B; the web UI's add-channel form calls
// this before confirming a tracked channel).
//
// Auth follows the EXACT pattern of POST /oauth/youtube/callback
// (youtubeOAuth.ts): the caller's Supabase JWT in the Authorization
// header is verified via /auth/v1/user, then workspace membership
// is checked via workspace_members. No JWT or non-member -> 401/403.
//
// Body { workspaceId, input } where input is a handle (@handle or
// bare), a channel URL (youtube.com/@handle or /channel/UC...), or
// a raw UC... id. Input parsing mirrors the web UI's
// parseChannelInput (apps/web/src/lib/youtubeGrowth.ts) so the two
// sides agree on what counts as a handle, URL or id.
//
// Resolution uses the YouTube Data API key (YOUTUBE_API_KEY Worker
// secret — the same key the metrics Worker uses for listening).
// Response: { channelId, handle, title, thumbnailUrl, subscribers,
// totalViews, videoCount } (counts are null when YouTube hides
// them, e.g. hidden subscriber count) or { error } with a plain
// message. No token is ever involved or returned.
import type { YouTubeOAuthEnv } from "./youtubeOAuth";

export interface GrowthPreviewEnv extends YouTubeOAuthEnv {
  YOUTUBE_API_KEY?: string;
}

type FetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

class PreviewError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/;

export interface ParsedChannelInput {
  kind: "channelId" | "handle";
  value: string;
}

/** Same parsing as the web UI's parseChannelInput. */
export function parseChannelInput(input: string): ParsedChannelInput | null {
  const raw = input.trim();
  if (!raw) return null;
  const withoutQuery = raw.split(/[?#]/)[0].replace(/\/+$/, "");
  const channelUrl = withoutQuery.match(
    /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})$/,
  );
  if (channelUrl) return { kind: "channelId", value: channelUrl[1] };
  const handleUrl = withoutQuery.match(
    /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/@([A-Za-z0-9._-]{2,30})$/,
  );
  if (handleUrl) return { kind: "handle", value: handleUrl[1] };
  if (CHANNEL_ID_RE.test(withoutQuery)) return { kind: "channelId", value: withoutQuery };
  const bare = withoutQuery.startsWith("@") ? withoutQuery.slice(1) : withoutQuery;
  if (!withoutQuery.includes("/") && !withoutQuery.includes(" ") && HANDLE_RE.test(bare)) {
    return { kind: "handle", value: bare };
  }
  return null;
}

export interface ChannelPreview {
  channelId: string;
  handle: string | null;
  title: string;
  thumbnailUrl: string | null;
  subscribers: number | null;
  totalViews: number | null;
  videoCount: number | null;
}

function parseCount(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

function pickThumbnail(
  thumbnails: Record<string, { url?: string } | undefined> | undefined,
): string | null {
  if (!thumbnails) return null;
  return (
    thumbnails.maxres?.url ??
    thumbnails.standard?.url ??
    thumbnails.high?.url ??
    thumbnails.medium?.url ??
    thumbnails.default?.url ??
    null
  );
}

async function runPreview(
  env: GrowthPreviewEnv,
  input: { workspaceId: string; input: string; authHeader: string | null },
  fetchImpl: FetchFn,
): Promise<ChannelPreview> {
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const apiKey = env.YOUTUBE_API_KEY;
  if (!supabaseUrl || !serviceKey || !apiKey) {
    throw new PreviewError(500, "YouTube preview is not configured on the server (missing Worker secrets)");
  }
  const { workspaceId, input: rawInput, authHeader } = input;
  if (!workspaceId || !rawInput) {
    throw new PreviewError(400, "workspaceId and input are required");
  }
  const parsed = parseChannelInput(rawInput);
  if (!parsed) {
    throw new PreviewError(
      400,
      "Enter a channel handle (@handle), a youtube.com/@handle or /channel/ link, or a channel ID (UC...)",
    );
  }
  if (!authHeader?.startsWith("Bearer ") || authHeader.length < 10) {
    throw new PreviewError(401, "invalid session — sign in again");
  }

  // 1. Verify the Supabase JWT and get the user id (same as the
  //    YouTube OAuth callback).
  const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: authHeader },
  });
  if (!userRes.ok) {
    throw new PreviewError(401, "invalid session — sign in again");
  }
  const user = (await userRes.json()) as { id?: string };
  if (!user.id) {
    throw new PreviewError(401, "invalid session — sign in again");
  }

  // 2. The user must be a member of the workspace.
  const membersRes = await fetchImpl(
    `${supabaseUrl}/rest/v1/workspace_members?select=user_id&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
    {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
    },
  );
  if (!membersRes.ok) {
    throw new PreviewError(500, `Supabase REST ${membersRes.status} on workspace_members`);
  }
  const members = (await membersRes.json()) as { user_id: string }[];
  if (members.length === 0) {
    throw new PreviewError(403, "not a member of this workspace");
  }

  // 3. Resolve the channel via the Data API key.
  const params = new URLSearchParams({
    part: "snippet,statistics",
    key: apiKey,
  });
  if (parsed.kind === "channelId") params.set("id", parsed.value);
  else params.set("forHandle", parsed.value);
  const chRes = await fetchImpl(`https://www.googleapis.com/youtube/v3/channels?${params.toString()}`);
  if (!chRes.ok) {
    throw new PreviewError(502, `YouTube lookup failed (YouTube API returned ${chRes.status})`);
  }
  const body = (await chRes.json()) as {
    items?: {
      id: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        thumbnails?: Record<string, { url?: string }>;
      };
      statistics?: { subscriberCount?: string; viewCount?: string; videoCount?: string };
    }[];
  };
  const channel = body.items?.[0];
  if (!channel) {
    throw new PreviewError(404, `No YouTube channel found for '${rawInput.trim()}'`);
  }
  return {
    channelId: channel.id,
    handle: channel.snippet?.customUrl ?? null,
    title: channel.snippet?.title ?? channel.id,
    thumbnailUrl: pickThumbnail(channel.snippet?.thumbnails),
    subscribers: parseCount(channel.statistics?.subscriberCount),
    totalViews: parseCount(channel.statistics?.viewCount),
    videoCount: parseCount(channel.statistics?.videoCount),
  };
}

/** POST /growth/youtube/preview handler. Returns {status, body};
 *  the body is the preview or {error} with a plain message. */
export async function handleYouTubeGrowthPreview(
  env: GrowthPreviewEnv,
  input: { workspaceId: string; input: string; authHeader: string | null },
  fetchImpl: FetchFn = fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const preview = await runPreview(env, input, fetchImpl);
    return { status: 200, body: preview as unknown as Record<string, unknown> };
  } catch (err) {
    if (err instanceof PreviewError) {
      return { status: err.status, body: { error: err.message } };
    }
    console.error(
      "youtube growth preview failed:",
      err instanceof Error ? err.message : err,
    );
    return { status: 500, body: { error: "YouTube preview failed — try again" } };
  }
}
