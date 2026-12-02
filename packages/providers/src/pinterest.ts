// PinterestProvider — Pinterest API v5.
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   POST https://api.pinterest.com/v5/pins — create an image, carousel
//     (2–5 images) or video Pin. Body: board_id, title (≤100 chars),
//     description (≤800), link (≤2048), alt_text (≤500), media_source.
//     media_source source_type: "image_url" {url}, "image_base64",
//     "multiple_image_urls" {items: [{url}, …]} (2–5, same aspect
//     ratio), "video_id" {media_id, cover_image_url |
//     cover_image_key_frame_time}.
//   Video Pins: POST /v5/media {media_type: "video"} -> {media_id,
//     upload_url, upload_parameters} -> multipart POST of the file +
//     all upload_parameters to upload_url -> poll GET
//     /v5/media/{media_id} until status "succeeded" -> POST /v5/pins
//     with source_type "video_id".
//   Boards: GET /v5/boards?page_size=25 -> {items: [{id, name, …}]}.
//     Every Pin needs a board_id; the adapter uses the board chosen at
//     connect time (first board by default) or the boardId option.
//   Account: GET /v5/user_account (scope user_accounts:read).
//   Metrics: GET /v5/pins/{pin_id}/analytics?start_date&end_date&
//     metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK (window
//     ≤90 days; response carries all.summary_metrics / daily_metrics).
//   OAuth: https://www.pinterest.com/oauth/ ?client_id&redirect_uri&
//     response_type=code&scope&state; code exchange + refresh at
//     POST /v5/oauth/token with HTTP Basic auth (app id:secret),
//     form-encoded grant_type=authorization_code / refresh_token.
//     Access token 30 days; refresh token 60 days, continuous
//     (each refresh rotates it — the new one is stored).
//   Scopes for publishing: boards:read, boards:write, pins:read,
//     pins:write (+ user_accounts:read to resolve the account).
//
// Access tiers (free, but gated): every app starts on Trial access —
// Pins are visible ONLY to the app owner, 1,000 requests/day,
// 300 Pin/board creates/day. Standard access (public Pins) needs a
// video review of the OAuth flow + live integration. The adapter is
// therefore accessLevel "audit-required": it works in Trial mode but
// nothing it creates is public until Standard access is granted.
//
// Scheduling: the OpenAPI spec (v5.28.0) has NO publish-at field on
// Create Pin — a Pin publishes the moment it is created. (Some
// third-party guides claim a `publish_at` field exists; the spec and
// the majority of 2026 guides say it does not, so this adapter does
// NOT send one.) schedulingNative is false: the Social Hub scheduler
// publishes at the due time instead.
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const PINTEREST_API_BASE = "https://api.pinterest.com/v5";
export const PINTEREST_OAUTH_URL = "https://www.pinterest.com/oauth/";
export const PINTEREST_SCOPES = [
  "boards:read",
  "boards:write",
  "pins:read",
  "pins:write",
  "user_accounts:read",
];
/** Title is the first line of the post body; description is the body. */
export const PINTEREST_TITLE_LIMIT = 100;
export const PINTEREST_DESCRIPTION_LIMIT = 800;
/** Carousel: 2–5 images, same aspect ratio (per the OpenAPI spec). */
export const PINTEREST_CAROUSEL_MIN = 2;
export const PINTEREST_CAROUSEL_MAX = 5;
/** How many times to poll a video upload before giving up. */
const MEDIA_POLL_ATTEMPTS = 5;

export interface PinterestProviderOptions extends BaseProviderOptions {
  /** Board to pin to. Defaults to the first board found at connect time. */
  boardId?: string;
}

interface PinterestMediaRegister {
  media_id: string;
  upload_url: string;
  upload_parameters: Record<string, string>;
}

/** Build a multipart/form-data body (S3-style upload_parameters + file). */
export function buildMultipartBody(
  fields: Record<string, string>,
  file: { filename: string; contentType: string; bytes: Uint8Array },
  boundary: string,
): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushText = (s: string) => chunks.push(encoder.encode(s));
  for (const [name, value] of Object.entries(fields)) {
    pushText(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    );
  }
  pushText(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
  );
  chunks.push(file.bytes);
  pushText(`\r\n--${boundary}--\r\n`);
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export class PinterestProvider extends BaseProvider {
  private readonly boardIdOption?: string;
  private boardId: string | null = null;

  constructor(options: PinterestProviderOptions = {}) {
    super(
      "pinterest",
      { text: false, image: true, video: true, carousel: true, schedulingNative: false },
      options,
    );
    this.boardIdOption = options.boardId;
  }

  /** The board Pins go to (chosen board, or the first board at connect). */
  get board(): string | null {
    return this.boardIdOption ?? this.boardId;
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: PINTEREST_SCOPES.join(","),
      ...(state ? { state } : {}),
    });
    return `${PINTEREST_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Live-mode token refresh: the refresh_token grant. Pinterest wants
   * an `application/x-www-form-urlencoded` body with HTTP Basic auth
   * (app id:secret) — NOT a JSON body, NOT credentials in the body.
   * Each refresh rotates the refresh token; the new one is stored.
   */
  protected override async doRefreshToken(): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new HttpFailure(
        401,
        "pinterest: cannot refresh — client id/secret or refresh token missing",
      );
    }
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    const res = await this.http(`${PINTEREST_API_BASE}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      },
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
      throw new HttpFailure(res.status, `pinterest: token refresh failed — ${message}`);
    }
    const token = body as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!token.access_token) {
      throw new Error("pinterest: token refresh returned no access token");
    }
    this.credentials = {
      ...this.credentials,
      accessToken: token.access_token,
      // Continuous refresh tokens rotate on every use — keep the new one.
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    };
    return new Date(Date.now() + (token.expires_in ?? 30 * 24 * 60 * 60) * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${PINTEREST_API_BASE}/user_account`, {
      headers: this.authHeaders(),
    });
    const account = body as { username?: string };
    if (!account.username) throw new Error("could not resolve the Pinterest account (user_account)");
    // Resolve the default board now: every Pin needs a board_id, and
    // the scheduler never calls connect() per publish — cache it.
    if (!this.boardIdOption) {
      this.boardId = await this.fetchFirstBoardId();
    }
    return { accountId: account.username, displayName: account.username };
  }

  /** First board id from GET /v5/boards (page_size 25), or null. */
  private async fetchFirstBoardId(): Promise<string | null> {
    const { body } = await this.requestJson(`${PINTEREST_API_BASE}/boards?page_size=25`, {
      headers: this.authHeaders(),
    });
    const items = (body as { items?: { id?: string }[] }).items ?? [];
    return items[0]?.id ?? null;
  }

  private async resolveBoardId(): Promise<string | null> {
    if (this.boardIdOption) return this.boardIdOption;
    if (this.boardId) return this.boardId;
    this.boardId = await this.fetchFirstBoardId();
    return this.boardId;
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const boardId = await this.resolveBoardId();
    if (!boardId) {
      return this.validationResult(
        "no Pinterest board found — create a board on Pinterest first, then connect again",
      );
    }
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    const images = media.filter((m) => m.kind === "image");
    if (!video && images.length === 0) {
      return this.validationResult("Pinterest needs an image or a video — text-only Pins are not supported");
    }
    if (!video && images.length > PINTEREST_CAROUSEL_MAX) {
      return this.validationResult(
        `Pinterest carousels hold at most ${PINTEREST_CAROUSEL_MAX} images — this post has ${images.length}`,
      );
    }
    const title = (post.body.split("\n")[0]?.trim() || "Untitled Pin").slice(0, PINTEREST_TITLE_LIMIT);
    const description = post.body.slice(0, PINTEREST_DESCRIPTION_LIMIT);

    let mediaSource: Record<string, unknown>;
    if (video) {
      mediaSource = await this.uploadVideoMedia(video.url, images[0]?.url);
    } else if (images.length === 1) {
      mediaSource = { source_type: "image_url", url: images[0].url };
    } else {
      // 2–5 images: one carousel Pin.
      mediaSource = {
        source_type: "multiple_image_urls",
        items: images.map((img) => ({ url: img.url })),
      };
    }

    const { body } = await this.requestJson(`${PINTEREST_API_BASE}/pins`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { board_id: boardId, title, description, media_source: mediaSource },
    });
    const id = (body as { id?: string }).id;
    if (!id) throw new Error("Pinterest did not return a Pin id");
    return { ok: true, externalId: id, publishedAt: new Date().toISOString() };
  }

  /**
   * Video Pin upload cycle (docs: "Creating video Pins"):
   * register -> multipart upload to the pre-signed URL -> poll until
   * "succeeded" -> media_source {source_type: "video_id", media_id,
   * cover}. Cover = the first attached image, else a 1s keyframe.
   */
  private async uploadVideoMedia(
    videoUrl: string,
    coverImageUrl?: string,
  ): Promise<Record<string, unknown>> {
    const { body } = await this.requestJson(`${PINTEREST_API_BASE}/media`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { media_type: "video" },
    });
    const reg = body as PinterestMediaRegister;
    if (!reg.media_id || !reg.upload_url) {
      throw new Error("Pinterest did not return a media upload URL");
    }
    const bytes = await this.fetchMediaBytes(videoUrl);
    const boundary = `----socialhub${Date.now()}${Math.floor(Math.random() * 1e9)}`;
    const multipart = buildMultipartBody(reg.upload_parameters ?? {}, {
      filename: "video.mp4",
      contentType: "video/mp4",
      bytes,
    }, boundary);
    await this.requestRaw(reg.upload_url, {
      method: "POST",
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
      body: multipart,
    });
    // Poll until the upload is processed.
    for (let attempt = 0; attempt < MEDIA_POLL_ATTEMPTS; attempt++) {
      const { body: statusBody } = await this.requestJson(
        `${PINTEREST_API_BASE}/media/${encodeURIComponent(reg.media_id)}`,
        { headers: this.authHeaders() },
      );
      const status = (statusBody as { status?: string }).status;
      if (status === "succeeded") break;
      if (status === "failed") {
        throw new Error("Pinterest video upload failed (media status: failed)");
      }
      if (attempt === MEDIA_POLL_ATTEMPTS - 1) {
        throw new Error("Pinterest video upload did not finish in time — try again later");
      }
      await this.sleep(1000);
    }
    return {
      source_type: "video_id",
      media_id: reg.media_id,
      ...(coverImageUrl
        ? { cover_image_url: coverImageUrl }
        : { cover_image_key_frame_time: 1000 }),
    };
  }

  private async fetchMediaBytes(videoUrl: string): Promise<Uint8Array> {
    if (this.demoMode) return new TextEncoder().encode("demo-video-bytes");
    if (!videoUrl) {
      throw new Error("could not fetch video bytes: the media item has no URL");
    }
    const res = await this.http(videoUrl, { method: "GET", headers: this.authHeaders() });
    if (!res.ok) {
      throw new Error(`media fetch failed with HTTP ${res.status} for ${videoUrl}`);
    }
    if (res.arrayBuffer) return new Uint8Array(await res.arrayBuffer());
    throw new Error("could not fetch video bytes from media URL");
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    // Pin analytics: 30-day window (max 90 days back from today).
    const end = new Date();
    const start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const { body } = await this.requestJson(
      `${PINTEREST_API_BASE}/pins/${encodeURIComponent(externalId)}/analytics` +
        `?start_date=${fmt(start)}&end_date=${fmt(end)}` +
        `&metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK`,
      { headers: this.authHeaders() },
    );
    const totals = sumPinAnalytics(body);
    return {
      externalId,
      reach: totals.IMPRESSION,
      impressions: totals.IMPRESSION,
      // Pinterest has no "likes" — saves are the closest engagement
      // signal, and there is no saves field on ProviderMetrics.
      likes: totals.SAVE,
      comments: 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}

/**
 * Sum a Pin analytics response. Shape (per the v5 docs):
 * { all: { summary_metrics: {IMPRESSION, SAVE, …} } } or
 * { all: { daily_metrics: [{IMPRESSION, SAVE, …}, …] } }.
 * Unknown shapes read as zeros rather than invented numbers.
 */
export interface PinTotals {
  IMPRESSION: number;
  SAVE: number;
  PIN_CLICK: number;
  OUTBOUND_CLICK: number;
}

export function sumPinAnalytics(body: unknown): PinTotals {
  const zero: PinTotals = { IMPRESSION: 0, SAVE: 0, PIN_CLICK: 0, OUTBOUND_CLICK: 0 };
  const all =
    typeof body === "object" && body !== null
      ? (body as { all?: unknown }).all
      : undefined;
  if (typeof all !== "object" || all === null) return zero;
  const a = all as {
    summary_metrics?: Record<string, number>;
    daily_metrics?: Record<string, number>[];
  };
  const pick = (row: Record<string, number> | undefined) => ({
    IMPRESSION: Number(row?.IMPRESSION ?? 0),
    SAVE: Number(row?.SAVE ?? 0),
    PIN_CLICK: Number(row?.PIN_CLICK ?? 0),
    OUTBOUND_CLICK: Number(row?.OUTBOUND_CLICK ?? 0),
  });
  if (a.summary_metrics) return pick(a.summary_metrics);
  if (Array.isArray(a.daily_metrics)) {
    return a.daily_metrics.reduce<PinTotals>(
      (acc, row) => {
        const p = pick(row);
        return {
          IMPRESSION: acc.IMPRESSION + p.IMPRESSION,
          SAVE: acc.SAVE + p.SAVE,
          PIN_CLICK: acc.PIN_CLICK + p.PIN_CLICK,
          OUTBOUND_CLICK: acc.OUTBOUND_CLICK + p.OUTBOUND_CLICK,
        };
      },
      { ...zero },
    );
  }
  return zero;
}
