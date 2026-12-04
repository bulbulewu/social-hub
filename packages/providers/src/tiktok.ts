// TikTokProvider — TikTok Content Posting API (Phase 3, Prompt 3.3).
//
// Official docs consulted 2026-11-28 (see docs/API_NOTES.md):
//   POST https://open.tiktokapis.com/v2/post/publish/inbox/video/init/
//     — "Upload to inbox": needs only the video.upload scope, NO audit.
//     The video lands in the creator's TikTok inbox as a DRAFT; the
//     creator finishes the post in the TikTok app. Max 5 pending shares
//     per creator per 24h.
//   POST https://open.tiktokapis.com/v2/post/publish/video/init/
//     — "Direct Post": needs the video.publish scope AND a passed
//     Content Posting API audit. Until audited, TikTok forces every
//     Direct Post to SELF_ONLY (private), requires the account itself
//     to be private, and caps the app at 5 distinct creators per 24h.
//   POST https://open.tiktokapis.com/v2/post/publish/status/fetch/
//     — poll the publish status.
//   Source: FILE_UPLOAD (the provider uploads the bytes itself — see
//   doPublish). PULL_FROM_URL is NOT used: TikTok only pulls from a
//   domain or URL prefix the app has verified ownership of, and the
//   app's media lives on Supabase Storage
//   (https://<project>.supabase.co/storage/…), which can never be a
//   verified TikTok property — every PULL_FROM_URL publish fails with
//   403 url_ownership_unverified (found 2026-12-04). FILE_UPLOAD has
//   no domain requirement: init returns an upload_url, the bytes go
//   up in sequential PUT chunks, and the video lands in the inbox
//   (or posts directly) once the last chunk is accepted.
//   Media Transfer Guide (fetched 2026-12-04):
//   developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide
//     PUT {upload_url} — Content-Type: video/mp4,
//     Content-Range: bytes {first}-{last}/{total}.
//     total_chunk_count = floor(video_size / chunk_size); each chunk
//     5–64 MB except the final chunk, which may exceed chunk_size
//     (up to 128 MB) to carry trailing bytes; videos under 5 MB go up
//     as a whole with chunk_size equal to the whole size. Chunks are
//     sequential; intermediate PUTs answer 206, the last one 201.
//     The upload_url is valid for one hour after init.
//   Creator info: GET /v2/user/info/?fields=open_id,display_name
//     (fields is a query param; the v2 endpoint is GET-only —
//     POST returns 404, fixed 2026-12-04).
//   Login Kit OAuth (wired live 2026-12-04, mirroring X):
//   authorize GET https://www.tiktok.com/v2/auth/authorize/
//     (client_key, response_type=code, scope, redirect_uri, state,
//     code_challenge + code_challenge_method=S256 — PKCE is required
//     for the web app; the verifier is generated in the web app and
//     sent to the scheduler Worker with the code, like X)
//   token POST https://open.tiktokapis.com/v2/oauth/token/ (form:
//     client_key, client_secret, grant_type=authorization_code |
//     refresh_token, code | refresh_token, redirect_uri,
//     code_verifier) — the client key/secret go in the form body,
//     NOT in a Basic-auth header (unlike X/Pinterest/Vimeo).
//   Access tokens last 24h; the refresh response rotates the
//   refresh token, so the caller persists the new one.
//
// DEFAULT MODE IS INBOX (draft): the app is honest about the audit
// gate instead of publishing private posts the user never asked for.
// Direct mode is only used when the provider is constructed with
// { audited: true } — i.e. after the user's own app passed the audit.
// publish() in inbox mode returns { ok, draft: true } so the UI can
// say "draft sent to your TikTok inbox — finish it in the TikTok app".
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import type { PostInput, ProviderMetrics, PublishResult } from "./types";

const API_BASE = "https://open.tiktokapis.com/v2";

export interface TikTokProviderOptions extends BaseProviderOptions {
  /** "inbox" (draft, default — no audit needed) or "direct" (audit needed). */
  mode?: "inbox" | "direct";
  /** True only after the user's own TikTok app passed the audit. */
  audited?: boolean;
}

export class TikTokProvider extends BaseProvider {
  private readonly mode: "inbox" | "direct";
  private readonly audited: boolean;

  constructor(options: TikTokProviderOptions = {}) {
    super(
      "tiktok",
      { text: false, image: false, video: true, carousel: false, schedulingNative: false },
      options,
    );
    this.mode = options.mode ?? "inbox";
    this.audited = options.audited ?? false;
  }

  get publishMode(): "inbox" | "direct" {
    return this.mode;
  }

  // OAuth 2.0 Authorization Code + PKCE (TikTok Login Kit — see
  // docs/API_NOTES.md). The caller (apps/web platformConnect)
  // generates the code_verifier, hashes it S256 into the challenge,
  // stores the verifier in sessionStorage, and passes the challenge
  // here; the callback then hands the verifier to the scheduler
  // Worker, which sends it in the token exchange — exactly like X.
  // A live authorize URL without a real challenge can never
  // exchange, so refusing here is safer than emitting a placeholder.
  override beginOAuth(redirectUri: string, state?: string, codeChallenge?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    if (!codeChallenge) {
      throw new Error("TikTok OAuth requires a PKCE code_challenge (S256) — generate one first");
    }
    const params = new URLSearchParams({
      client_key: clientId,
      response_type: "code",
      scope: this.mode === "direct" ? "user.info.basic,video.upload,video.publish" : "user.info.basic,video.upload",
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      ...(state ? { state } : {}),
    });
    return `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`;
  }

  protected async doRefreshToken(): Promise<string> {
    if (!this.credentials.refreshToken) {
      throw new Error("no TikTok refresh token — reconnect needed");
    }
    // TikTok's token endpoint takes client_key + client_secret in
    // the form body (Login Kit docs) — NOT HTTP Basic auth. The
    // refresh response rotates the refresh token; the caller
    // persists the new one.
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.credentials.refreshToken,
      client_key: this.credentials.clientId ?? "",
      client_secret: this.credentials.clientSecret ?? "",
    }).toString();
    const res = await this.requestRaw(`${API_BASE}/oauth/token/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
    const body = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (body.access_token) {
      this.credentials = {
        ...this.credentials,
        accessToken: body.access_token,
        refreshToken: body.refresh_token ?? this.credentials.refreshToken,
      };
    }
    // TikTok access tokens last 24h (86,400s).
    return new Date(Date.now() + (body.expires_in ?? 86400) * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    // v2 user-info is GET-only with fields as a query param.
    const { body } = await this.requestJson(
      `${API_BASE}/user/info/?fields=${encodeURIComponent("open_id,display_name")}`,
      { headers: this.authHeaders() },
    );
    const user = (body as { data?: { user?: { open_id?: string; display_name?: string } } }).data?.user;
    if (!user?.open_id) throw new Error("could not resolve the TikTok creator (user/info)");
    return { accountId: user.open_id, displayName: user.display_name ?? user.open_id };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    if (!video) {
      return this.validationResult("TikTok needs a video — text or image-only posts are not supported");
    }
    if (this.mode === "direct" && !this.audited) {
      return {
        ok: false,
        error: {
          kind: "auth",
          message:
            "tiktok: Direct Post needs a passed Content Posting API audit — unaudited apps can only post SELF_ONLY (private) to private accounts, max 5 creators/day. Use inbox draft mode instead.",
          permanent: true,
        },
      };
    }
    const endpoint =
      this.mode === "direct"
        ? `${API_BASE}/post/publish/video/init/`
        : `${API_BASE}/post/publish/inbox/video/init/`;
    // FILE_UPLOAD: the bytes travel from the media URL (Supabase
    // Storage) to TikTok through this Worker — the media host is
    // never sent to TikTok, so no verified domain is needed.
    const videoSize = await this.getVideoSize(video.url);
    const plan = chunkPlan(videoSize);
    const { body } = await this.requestJson(endpoint, {
      method: "POST",
      headers: this.authHeaders(),
      body: {
        post_info:
          this.mode === "direct"
            ? {
                title: post.body.slice(0, 2200),
                privacy_level: "PUBLIC",
                disable_duet: false,
                disable_comment: false,
                disable_stitch: false,
                video_cover_timestamp_ms: 1000,
              }
            : { title: post.body.slice(0, 2200) },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: videoSize,
          chunk_size: plan.chunkSize,
          total_chunk_count: plan.totalChunks,
        },
      },
    });
    const initData = (body as { data?: { publish_id?: string; upload_url?: string } }).data ?? {};
    const publishId = initData.publish_id;
    const uploadUrl = initData.upload_url;
    if (!publishId) throw new Error("TikTok did not return a publish_id");
    if (!uploadUrl) throw new Error("TikTok did not return an upload_url for FILE_UPLOAD");
    await this.uploadChunks(uploadUrl, video.url, videoSize, plan);
    if (this.mode === "inbox") {
      // A draft: the creator finishes it in the TikTok app. Nothing is
      // public yet — the UI must say so (draft: true).
      return { ok: true, externalId: publishId, draft: true, publishedAt: new Date().toISOString() };
    }
    return { ok: true, externalId: publishId, publishedAt: new Date().toISOString() };
  }

  /**
   * Resolve the video's byte size without downloading it: HEAD first
   * (Supabase Storage answers content-length); a 1-byte Range probe
   * as fallback — its Content-Range header carries the total.
   */
  private async getVideoSize(mediaUrl: string): Promise<number> {
    if (this.demoMode) return DEMO_VIDEO_SIZE;
    if (!mediaUrl) {
      throw new Error("could not fetch video bytes: the media item has no URL");
    }
    const head = await this.http(mediaUrl, { method: "HEAD" });
    if (head.ok) {
      const len = Number(head.headers.get("content-length") ?? "");
      if (Number.isFinite(len) && len > 0) return len;
    }
    const probe = await this.http(mediaUrl, {
      method: "GET",
      headers: { Range: "bytes=0-0" },
    });
    if (!probe.ok) {
      throw new Error(`media fetch failed with HTTP ${probe.status} for ${mediaUrl}`);
    }
    const total = Number((probe.headers.get("content-range") ?? "").split("/").pop() ?? "");
    if (Number.isFinite(total) && total > 0) return total;
    throw new Error(`could not determine the video size for ${mediaUrl}`);
  }

  /** Fetch one byte range of the media (never the whole file at once). */
  private async fetchMediaRange(mediaUrl: string, start: number, end: number): Promise<Uint8Array> {
    if (this.demoMode) return new Uint8Array(end - start + 1);
    const res = await this.http(mediaUrl, {
      method: "GET",
      headers: { Range: `bytes=${start}-${end}` },
    });
    if (!res.ok) {
      throw new Error(`media fetch failed with HTTP ${res.status} for ${mediaUrl}`);
    }
    if (!res.arrayBuffer) throw new Error("could not fetch video bytes from media URL");
    return new Uint8Array(await res.arrayBuffer());
  }

  /**
   * Send the video to TikTok's upload_url in sequential chunks.
   * A short chunk is an error, never a silent partial video — the
   * final chunk is the only one allowed to differ from chunk_size,
   * and only by carrying the trailing bytes.
   */
  private async uploadChunks(
    uploadUrl: string,
    mediaUrl: string,
    videoSize: number,
    plan: { chunkSize: number; totalChunks: number },
  ): Promise<void> {
    const mime = videoMimeType(mediaUrl);
    for (let i = 0; i < plan.totalChunks; i += 1) {
      const start = i * plan.chunkSize;
      const end = i === plan.totalChunks - 1 ? videoSize - 1 : start + plan.chunkSize - 1;
      const bytes = await this.fetchMediaRange(mediaUrl, start, end);
      if (bytes.byteLength === 0) {
        throw new Error(`TikTok upload stalled — no bytes fetched for chunk ${i + 1} of ${plan.totalChunks}`);
      }
      if (bytes.byteLength !== end - start + 1) {
        throw new Error(
          `TikTok upload incomplete — chunk ${i + 1} of ${plan.totalChunks} fetched ` +
            `${bytes.byteLength} of ${end - start + 1} bytes`,
        );
      }
      await this.requestRaw(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": mime,
          "Content-Length": String(bytes.byteLength),
          "Content-Range": `bytes ${start}-${end}/${videoSize}`,
        },
        body: bytes,
      });
    }
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    // The Content Posting API has no post-metrics endpoint; video
    // analytics live in the separate Display/Research APIs. Return
    // zeros rather than inventing numbers.
    return {
      externalId,
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}

/** Demo-mode video size: one 10 MB chunk of zero bytes (never fetched). */
const DEMO_VIDEO_SIZE = 10_000_000;

/** Chunk size for FILE_UPLOAD — TikTok's own example size (10 MB). */
const TIKTOK_CHUNK_SIZE = 10_000_000;

/**
 * Chunk plan per TikTok's Media Transfer Guide: total_chunk_count =
 * floor(video_size / chunk_size); a video that fits in one chunk
 * uploads as a whole with chunk_size equal to its size (this also
 * covers the under-5 MB rule). The final chunk carries any trailing
 * bytes, so it may be larger than chunk_size (up to 128 MB).
 */
function chunkPlan(videoSize: number): { chunkSize: number; totalChunks: number } {
  if (videoSize <= TIKTOK_CHUNK_SIZE) return { chunkSize: videoSize, totalChunks: 1 };
  return { chunkSize: TIKTOK_CHUNK_SIZE, totalChunks: Math.floor(videoSize / TIKTOK_CHUNK_SIZE) };
}

/** The app's videos are MP4; .mov is the only other container seen. */
function videoMimeType(mediaUrl: string): string {
  return mediaUrl.split("?")[0]?.toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4";
}
