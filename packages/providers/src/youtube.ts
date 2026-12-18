// YouTubeProvider + YouTubeQuotaTracker — YouTube Data API v3
// (Phase 3, Prompt 3.2).
//
// Official docs consulted 2026-11-28 (see docs/API_NOTES.md):
//   POST /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status
//     -> Location header = resumable session URI
//     -> PUT bytes with Content-Range, resume after a drop
//   GET/POST /youtube/v3/thumbnails/set?videoId=… (50 units)
//   GET /youtube/v3/videos?part=statistics&id=… (1 unit)
//   GET /youtube/v3/channels?part=snippet&mine=true (1 unit)
//   Scopes: https://www.googleapis.com/auth/youtube.upload (upload)
//     + https://www.googleapis.com/auth/youtube.readonly (read the
//     channel — channels.list?mine=true needs a READ scope; a token
//     with only youtube.upload gets 403 insufficientPermissions, which
//     broke Connect YouTube on 2026-12-01. Google scopes doc:
//     developers.google.com/identity/protocols/oauth2/scopes#youtube —
//     youtube.upload = "Manage your YouTube videos" only,
//     youtube.readonly = "View your YouTube account".)
//     + https://www.googleapis.com/auth/yt-analytics.readonly (v0.2.7:
//     YouTube Analytics API — watch hours over the last 12 months
//     and per-video views / subscribers gained over the last 28 days
//     for the Growth section; the Data API cannot report either.
//     Tokens granted BEFORE this scope was added lack it and answer
//     403 on Analytics calls — the user must re-connect; prompt=consent
//     is already set, so a fresh connect re-asks for all three scopes.)
//   Scheduling: privacyStatus=private + status.publishAt (ISO 8601);
//     YouTube flips it public at that time.
//   Shorts: a vertical clip up to 3 minutes; YouTube classifies it as a
//     Short (title conventionally carries #Shorts).
//
// QUOTA — current rules (Google revision history, June 2026):
//   videos.insert has its OWN bucket: 100 calls/day, 1 unit each.
//   All other calls share 10,000 units/day (thumbnails.set = 50).
//   Quotas reset at midnight Pacific Time. The old "1,600 units per
//   upload" figure (pre-Dec 2025) is obsolete — do not budget on it.
//   The tracker blocks uploads when the upload bucket is exhausted or
//   when the shared bucket is >=90% used, with a clear Bangla message
//   surfaced by the Settings quota meter (see apps/web).
// Demo mode: fixtures answer the resumable flow; labelled "ডেমো মোড".

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  FirstCommentInput,
  FirstCommentResult,
  MediaInput,
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

/** Default daily YouTube Data API v3 allowances (per Google Cloud project). */
export const YOUTUBE_DAILY_UPLOAD_LIMIT = 100;
export const YOUTUBE_DAILY_UNIT_LIMIT = 10_000;
export const YOUTUBE_UPLOAD_COST_UNITS = 1;
export const YOUTUBE_THUMBNAIL_COST_UNITS = 50;
/** Block uploads once this share of the shared unit budget is used. */
export const YOUTUBE_QUOTA_BLOCK_AT = 0.9;

export interface YouTubeQuotaState {
  /** Day key (UTC date; real reset is midnight Pacific — see note). */
  day: string;
  uploadsToday: number;
  unitsUsedToday: number;
}

export function todayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Tracks a project's YouTube quota use for one day. */
export class YouTubeQuotaTracker {
  private state: YouTubeQuotaState;

  constructor(initial: Partial<YouTubeQuotaState> = {}) {
    this.state = {
      day: initial.day ?? todayKey(),
      uploadsToday: initial.uploadsToday ?? 0,
      unitsUsedToday: initial.unitsUsedToday ?? 0,
    };
  }

  get uploadsToday(): number {
    return this.state.uploadsToday;
  }
  get unitsUsedToday(): number {
    return this.state.unitsUsedToday;
  }
  get uploadsRemaining(): number {
    return Math.max(0, YOUTUBE_DAILY_UPLOAD_LIMIT - this.state.uploadsToday);
  }
  get unitsRemaining(): number {
    return Math.max(0, YOUTUBE_DAILY_UNIT_LIMIT - this.state.unitsUsedToday);
  }
  /** Share (0–1) of the shared unit budget used today. */
  get unitsUsedFraction(): number {
    return this.state.unitsUsedToday / YOUTUBE_DAILY_UNIT_LIMIT;
  }

  canUpload(): boolean {
    return (
      this.state.uploadsToday < YOUTUBE_DAILY_UPLOAD_LIMIT &&
      this.state.unitsUsedToday < YOUTUBE_DAILY_UNIT_LIMIT * YOUTUBE_QUOTA_BLOCK_AT
    );
  }

  /** Bangla/English block reason, or null when uploads are allowed. */
  blockReason(): string | null {
    if (this.state.uploadsToday >= YOUTUBE_DAILY_UPLOAD_LIMIT) {
      return "YouTube-এর আজকের ১০০টি আপলোডের কোটা শেষ — আগামীকাল আবার চেষ্টা করুন। / Today's 100-upload YouTube quota is used up — try again tomorrow.";
    }
    if (this.state.unitsUsedToday >= YOUTUBE_DAILY_UNIT_LIMIT * YOUTUBE_QUOTA_BLOCK_AT) {
      return "YouTube কোটা প্রায় শেষ (৯০% ব্যবহার হয়েছে) — আপলোড বন্ধ আছে, কোটা রিসেট হলে আবার চেষ্টা করুন। / YouTube quota is nearly used (90%) — uploads are paused until the quota resets.";
    }
    return null;
  }

  recordUpload(): void {
    this.state.uploadsToday += 1;
    this.state.unitsUsedToday += YOUTUBE_UPLOAD_COST_UNITS;
  }

  recordCall(costUnits: number): void {
    this.state.unitsUsedToday += costUnits;
  }

  snapshot(): YouTubeQuotaState {
    return { ...this.state };
  }
}

export interface YouTubeProviderOptions extends BaseProviderOptions {
  /** Treat uploads as Shorts (adds #Shorts to the title). */
  shorts?: boolean;
  quota?: YouTubeQuotaTracker;
  /** Called with (uploadedBytes, totalBytes) during the resumable PUT. */
  onProgress?: (uploaded: number, total: number) => void;
}

const UPLOAD_BASE = "https://www.googleapis.com/upload/youtube/v3/videos";
const API_BASE = "https://www.googleapis.com/youtube/v3";
/** Google's OAuth token endpoint — used for the refresh_token grant. */
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
/** Read scope — channels.list?mine=true (channel verification at
 *  connect time AND fetchAccount at publish time) needs it. */
const READONLY_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
/** YouTube Analytics API scope (v0.2.7, Growth section): watch hours
 *  + per-video subscribers gained. Tokens granted before this scope
 *  was added lack it — re-connect (prompt=consent) grants it. */
export const YT_ANALYTICS_SCOPE =
  "https://www.googleapis.com/auth/yt-analytics.readonly";
/** First-comment scope (Phase C): commentThreads.insert needs
 *  youtube.force-ssl. Tokens granted before v0.5.0 lack it — the
 *  first comment then fails with an honest permission error until
 *  the channel reconnects (prompt=consent re-asks for all scopes). */
export const YT_FORCE_SSL_SCOPE =
  "https://www.googleapis.com/auth/youtube.force-ssl";

export class YouTubeProvider extends BaseProvider {
  readonly quota: YouTubeQuotaTracker;
  private readonly shorts: boolean;
  private readonly onProgress?: (uploaded: number, total: number) => void;

  constructor(options: YouTubeProviderOptions = {}) {
    super(
      "youtube",
      { text: false, image: false, video: true, carousel: false, schedulingNative: true },
      options,
    );
    this.shorts = options.shorts ?? false;
    this.quota = options.quota ?? new YouTubeQuotaTracker();
    this.onProgress = options.onProgress;
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      // All three scopes: upload for publishing, readonly so the
      // channel can be verified (channels.list?mine=true) at connect
      // time, analytics for watch hours + per-video subscribers
      // gained (Growth section, v0.2.7).
      scope: `${UPLOAD_SCOPE} ${READONLY_SCOPE} ${YT_ANALYTICS_SCOPE} ${YT_FORCE_SSL_SCOPE}`,
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      ...(state ? { state } : {}),
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  /**
   * Live-mode token refresh: the refresh_token grant.
   *
   * Google's token endpoint requires an `application/x-www-form-urlencoded`
   * body (NOT JSON), so this posts the form directly instead of using
   * requestJson. The new access token is stored on the credentials so the
   * next publish uses it; the refresh token itself never changes.
   */
  protected override async doRefreshToken(): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new HttpFailure(
        401,
        "youtube: cannot refresh — client id/secret or refresh token missing",
      );
    }
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    const res = await this.http(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      body = { message: text };
    }
    if (!res.ok) {
      const errBody =
        typeof body === "object" && body !== null
          ? (body as { error?: unknown; error_description?: unknown })
          : {};
      const message =
        typeof errBody.error_description === "string"
          ? errBody.error_description
          : typeof errBody.error === "string"
            ? errBody.error
            : `HTTP ${res.status}`;
      // Google answers 400 for invalid_grant / invalid_client — both are
      // auth failures (revoked or wrong credentials), not validation.
      const status =
        errBody.error === "invalid_grant" || errBody.error === "invalid_client"
          ? 401
          : res.status;
      throw new HttpFailure(status, `youtube: token refresh failed — ${message}`);
    }
    const token = body as { access_token?: string; expires_in?: number };
    if (!token.access_token) {
      throw new Error("youtube: token refresh returned no access token");
    }
    const expiresAt = new Date(
      Date.now() + (token.expires_in ?? 3600) * 1000,
    ).toISOString();
    this.credentials = { ...this.credentials, accessToken: token.access_token };
    return expiresAt;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${API_BASE}/channels?part=snippet&mine=true`, {
      headers: this.authHeaders(),
    });
    const item = (body as { items?: { id: string; snippet?: { title?: string } }[] }).items?.[0];
    if (!item) throw new Error("no YouTube channel found for this Google account");
    this.quota.recordCall(1);
    return { accountId: item.id, displayName: item.snippet?.title ?? item.id };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const blocked = this.quota.blockReason();
    if (blocked) {
      return {
        ok: false,
        error: { kind: "rate_limited", message: `youtube: ${blocked}`, permanent: true, quotaBlocked: true },
      };
    }
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    if (!video) return this.validationResult("YouTube needs a video — text or image-only posts are not supported");
    const image = media.find((m) => m.kind === "image");

    // Title = first line of the post (max 100 chars, YouTube's limit);
    // description = the whole body. Tags = #hashtags found in the body.
    const firstLine = post.body.split("\n")[0]?.trim() || "Untitled video";
    const title = (this.shorts && !firstLine.includes("#Shorts") ? `${firstLine} #Shorts` : firstLine).slice(0, 100);
    const tags = [...post.body.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]).slice(0, 15);

    const scheduledAt = post.scheduledAt ? new Date(post.scheduledAt) : null;
    const isScheduled = scheduledAt !== null && !Number.isNaN(scheduledAt.getTime()) && scheduledAt.getTime() > Date.now();
    // Privacy: an explicit per-post choice from the Composer wins.
    // publishAt is only legal with privacyStatus=private, so it is
    // attached only for a private post scheduled in the future. With
    // no choice, the legacy rule applies (private + publishAt when
    // scheduled, public when due) — the scheduler only ever picks up
    // posts whose scheduled_at has passed, so without a choice a due
    // post still goes public, as before.
    const privacyStatus = post.youtubePrivacy ?? (isScheduled ? "private" : "public");
    const metadata = {
      snippet: { title, description: post.body.slice(0, 5000), tags, categoryId: "22" },
      status: {
        privacyStatus,
        ...(privacyStatus === "private" && isScheduled
          ? { publishAt: scheduledAt.toISOString() }
          : {}),
        selfDeclaredMadeForKids: false,
      },
    };

    // Step 1 — start the resumable session (metadata only, no bytes).
    const session = await this.requestRaw(
      `${UPLOAD_BASE}?uploadType=resumable&part=snippet,status`,
      {
        method: "POST",
        headers: {
          ...this.authHeaders({ "Content-Type": "application/json" }),
          "X-Upload-Content-Type": "video/mp4",
        },
        body: JSON.stringify(metadata),
      },
    );
    const sessionUri = session.headers.get("location");
    if (!sessionUri) throw new Error("YouTube did not return a resumable upload session URI");

    // Step 2 — upload the bytes. In demo mode the fixture answers with a
    // small canned body; live, the media bytes are fetched first.
    const bytes = await this.fetchMediaBytes(video);
    const uploadRes = await this.requestRaw(sessionUri, {
      method: "PUT",
      headers: {
        ...this.authHeaders({ "Content-Type": "video/mp4" }),
        "Content-Length": String(bytes.byteLength),
        "Content-Range": `bytes 0-${bytes.byteLength - 1}/${bytes.byteLength}`,
      },
      body: bytes,
    });
    this.onProgress?.(bytes.byteLength, bytes.byteLength);
    const uploaded = (await uploadRes.json()) as { id?: string };
    const videoId = uploaded.id;
    if (!videoId) throw new Error("YouTube upload finished without a video id");
    this.quota.recordUpload();

    // Optional thumbnail: first image attached to the post (50 units).
    if (image) {
      await this.setThumbnail(videoId, image);
    }

    return {
      ok: true,
      externalId: videoId,
      publishedAt: isScheduled ? scheduledAt.toISOString() : new Date().toISOString(),
    };
  }

  private async fetchMediaBytes(video: MediaInput): Promise<Uint8Array> {
    if (this.demoMode) return new TextEncoder().encode("demo-video-bytes");
    // A media item without a URL can never be fetched — fail loudly
    // instead of uploading garbage bytes (bug 2026-12-01: the web
    // stored only `storagePath`, so `video.url` was undefined and
    // every real publish died here).
    if (!video.url) {
      throw new Error(
        "could not fetch video bytes: the media item has no URL — " +
          "re-attach the video in the Composer so its public URL is stored",
      );
    }
    try {
      const res = await this.http(video.url, { method: "GET", headers: this.authHeaders() });
      // An unreachable URL (404/403, e.g. a private bucket) must fail
      // the publish, not silently upload the error body as video bytes.
      if (!res.ok) {
        throw new Error(`media fetch failed with HTTP ${res.status} for ${video.url}`);
      }
      if (res.arrayBuffer) return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      // A fetch failure is already an Error with a clear message —
      // rethrow it instead of masking it behind the generic one.
      if (err instanceof Error && err.message.startsWith("could not fetch video bytes")) throw err;
      if (err instanceof Error && err.message.startsWith("media fetch failed")) throw err;
      // Fall through to the error below for transport-level failures.
    }
    throw new Error("could not fetch video bytes from media URL — upload needs a reachable video file");
  }

  private async setThumbnail(videoId: string, image: MediaInput): Promise<void> {
    try {
      const res = await this.http(
        `${API_BASE}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
        { method: "POST", headers: this.authHeaders({ "Content-Type": image.url.endsWith(".png") ? "image/png" : "image/jpeg" }) },
      );
      if (res.ok) this.quota.recordCall(YOUTUBE_THUMBNAIL_COST_UNITS);
    } catch {
      // A failed thumbnail must not fail the upload.
    }
  }

  /**
   * First comment (Phase C): commentThreads.insert on the published
   * video (50 quota units). Needs the youtube.force-ssl scope —
   * tokens granted before v0.5.0 lack it and fail honestly with a
   * permission error until the channel reconnects. Note: YouTube
   * may hold the comment for review depending on channel settings;
   * the API still returns the thread id, which is what we record.
   */
  async postFirstComment(input: FirstCommentInput): Promise<FirstCommentResult> {
    return this.doPostFirstComment(input, async (externalId, text) => {
      const { body } = await this.requestJson(
        `${API_BASE}/commentThreads?part=snippet`,
        {
          method: "POST",
          headers: this.authHeaders(),
          body: {
            snippet: {
              videoId: externalId,
              topLevelComment: { snippet: { textOriginal: text } },
            },
          },
        },
      );
      this.quota.recordCall(50);
      return (body as { id?: string }).id;
    });
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const { body } = await this.requestJson(
      `${API_BASE}/videos?part=statistics&id=${encodeURIComponent(externalId)}`,
      { headers: this.authHeaders() },
    );
    this.quota.recordCall(1);
    const stats = (body as { items?: { statistics?: Record<string, string> }[] }).items?.[0]?.statistics ?? {};
    const likes = Number(stats.likeCount ?? 0);
    const comments = Number(stats.commentCount ?? 0);
    return {
      externalId,
      reach: Number(stats.viewCount ?? 0),
      impressions: Number(stats.viewCount ?? 0),
      likes,
      comments,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
