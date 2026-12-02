// MastodonProvider — Mastodon (federated, open protocol).
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   https://docs.joinmastodon.org/methods/statuses/
//   https://docs.joinmastodon.org/methods/media/
//   https://docs.joinmastodon.org/methods/accounts/#verify_credentials
//   https://docs.joinmastodon.org/methods/apps/#create
//   Every call goes to the user's OWN instance — there is no central
//   Mastodon API host, so the instance domain is configurable and is
//   NEVER hardcoded (mastodon.social is only an example in the docs).
//   Endpoints used (all under https://{instance}):
//     POST /api/v1/apps {client_name, redirect_uris, scopes, website}
//       -> {client_id, client_secret} (register the app on the instance).
//     GET  /oauth/authorize?client_id&redirect_uri&response_type=code&
//       scope&state (user approves on their own instance).
//     POST /oauth/token (form-encoded, grant_type=authorization_code,
//       client_id, client_secret, redirect_uri, code) -> {access_token}.
//     GET  /api/v1/accounts/verify_credentials -> {id, username, acct,
//       display_name} (Bearer token, scope read:accounts).
//     POST /api/v2/media (multipart file + description, scope
//       write:media) -> MediaAttachment {id, url} — 200 when processed
//       synchronously, 202 with url null while still processing; poll
//       GET /api/v1/media/:id until url is set (206 = still processing).
//     POST /api/v1/statuses {status, media_ids[], visibility,
//       scheduled_at?} (scope write:statuses) -> Status {id,
//       favourites_count, reblogs_count, replies_count}; with
//       scheduled_at it returns a ScheduledStatus {id, scheduled_at,
//       params} instead. scheduled_at must be at least 5 minutes in
//       the future. Idempotency-Key header prevents duplicates.
//     GET  /api/v1/statuses/:id -> Status (metrics: favourites_count,
//       reblogs_count, replies_count — Mastodon has NO view counts).
//   Scopes for publishing: read:accounts, write:statuses, write:media
//     (granular scopes; the coarse `write` also works).
//   Limits: text 500 characters by default (each instance sets its own
//     in GET /api/v2/instance — the adapter uses 500 as the guard);
//     4 attachments per status (4 images, or 1 video/gif/audio, never
//     mixed); rate limit 300 requests / 5 min per account.
//   Tokens: Mastodon user tokens do not expire and there is no refresh
//     endpoint — refreshToken() is a no-op that returns a far-future
//     expiry. A revoked token needs OAuth again.
//   Free: no developer program, no app review, no fee — register the
//   app on your own instance.
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const MASTODON_SCOPES = [
  "read:accounts",
  "write:statuses",
  "write:media",
];
/** Default text limit (500 chars); instances may set their own. */
export const MASTODON_TEXT_LIMIT = 500;
/** Max attachments per status (4 images, or 1 video/gif/audio). */
export const MASTODON_MEDIA_MAX = 4;
/** How many times to poll a processing media attachment. */
const MEDIA_POLL_ATTEMPTS = 5;

export interface MastodonProviderOptions extends BaseProviderOptions {
  /** Instance domain, e.g. "mastodon.social". Also accepted as
   *  credentials.instance. Never defaults to a real instance. */
  instance?: string;
}

function normalizeInstance(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** Build a multipart/form-data body (fields + one file part). */
export function buildMastodonMediaBody(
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

function guessContentType(url: string, kind: "image" | "video"): string {
  const lower = url.split("?")[0].toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return kind === "video" ? "video/mp4" : "image/jpeg";
}

export class MastodonProvider extends BaseProvider {
  private readonly instanceOption?: string;

  constructor(options: MastodonProviderOptions = {}) {
    super(
      "mastodon",
      { text: true, image: true, video: true, carousel: true, schedulingNative: true },
      options,
    );
    this.instanceOption = normalizeInstance(
      options.instance ?? options.credentials?.instance,
    );
  }

  /** The configured instance domain, or "demo.instance" in demo mode. */
  get instance(): string | undefined {
    return this.instanceOption ?? (this.demoMode ? "demo.instance" : undefined);
  }

  private apiBase(): string {
    const instance = this.instance;
    if (!instance) {
      throw new Error(
        "mastodon: no instance configured — set the Mastodon instance domain (e.g. mastodon.social)",
      );
    }
    return `https://${instance}`;
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    const instance = this.instanceOption;
    if (this.demoMode || !clientId || !instance) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: MASTODON_SCOPES.join(" "),
      ...(state ? { state } : {}),
    });
    return `https://${instance}/oauth/authorize?${params.toString()}`;
  }

  /**
   * Mastodon user tokens do not expire and there is no refresh
   * endpoint — a revoked token can only be replaced by OAuth again.
   * Refresh is therefore a no-op returning a far-future expiry.
   */
  protected override async doRefreshToken(): Promise<string> {
    return new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${this.apiBase()}/api/v1/accounts/verify_credentials`, {
      headers: this.authHeaders(),
    });
    const account = body as { id?: string; username?: string; acct?: string; display_name?: string };
    if (!account.id) throw new Error("could not resolve the Mastodon account (verify_credentials)");
    return {
      accountId: String(account.id),
      displayName: account.acct
        ? `@${account.acct}`
        : account.display_name ?? account.username ?? String(account.id),
    };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const media = post.media ?? [];
    const images = media.filter((m) => m.kind === "image");
    const videos = media.filter((m) => m.kind === "video");
    if (media.length > MASTODON_MEDIA_MAX) {
      return this.validationResult(
        `Mastodon statuses hold at most ${MASTODON_MEDIA_MAX} attachments — this post has ${media.length}`,
      );
    }
    if (videos.length > 1 || (videos.length === 1 && images.length > 0)) {
      return this.validationResult(
        "Mastodon allows 4 images, or 1 video — never mixed, never more than one video",
      );
    }
    const status = post.body.slice(0, MASTODON_TEXT_LIMIT);
    if (!status.trim() && media.length === 0) {
      return this.validationResult("Mastodon needs text or media — an empty status cannot be posted");
    }

    const mediaIds: string[] = [];
    for (const item of media) {
      mediaIds.push(await this.uploadMedia(item.url, item.kind, item.altText));
    }

    const scheduledAt = post.scheduledAt;
    const body: Record<string, unknown> = {
      status,
      ...(mediaIds.length > 0 ? { media_ids: mediaIds } : {}),
      visibility: "public",
    };
    if (scheduledAt && new Date(scheduledAt).getTime() > Date.now()) {
      body.scheduled_at = scheduledAt;
    }
    const { body: created } = await this.requestJson(`${this.apiBase()}/api/v1/statuses`, {
      method: "POST",
      headers: {
        ...this.authHeaders(),
        // Mastodon honours Idempotency-Key for up to 1 hour — the post
        // id is the key, so a retry never creates a second status.
        "Idempotency-Key": post.id,
      },
      body,
    });
    const id = (created as { id?: string }).id;
    if (!id) throw new Error("Mastodon did not return a status id");
    return { ok: true, externalId: String(id), publishedAt: new Date().toISOString() };
  }

  /**
   * Media upload cycle (docs: POST /api/v2/media): multipart upload
   * -> 200 (processed) or 202 (url null, still processing) -> poll
   * GET /api/v1/media/:id until url is set (206 = still processing).
   */
  private async uploadMedia(
    mediaUrl: string,
    kind: "image" | "video",
    altText?: string,
  ): Promise<string> {
    const bytes = await this.fetchMediaBytes(mediaUrl);
    const filename = mediaUrl.split("/").pop()?.split("?")[0] || (kind === "video" ? "video.mp4" : "image.jpg");
    const boundary = `----socialhub${Date.now()}${Math.floor(Math.random() * 1e9)}`;
    const multipart = buildMastodonMediaBody(
      altText ? { description: altText } : {},
      { filename, contentType: guessContentType(mediaUrl, kind), bytes },
      boundary,
    );
    const res = await this.requestRaw(`${this.apiBase()}/api/v2/media`, {
      method: "POST",
      headers: {
        ...this.authHeaders(),
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body: multipart,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      parsed = { message: text };
    }
    const attachment = parsed as { id?: string; url?: string | null };
    if (!attachment.id) {
      throw new Error("Mastodon did not return a media attachment id");
    }
    if (attachment.url) return String(attachment.id);
    // 202: still processing — poll until the url appears.
    for (let attempt = 0; attempt < MEDIA_POLL_ATTEMPTS; attempt++) {
      const { body } = await this.requestJson(
        `${this.apiBase()}/api/v1/media/${encodeURIComponent(attachment.id)}`,
        { headers: this.authHeaders() },
      );
      const current = body as { url?: string | null };
      if (current.url) return String(attachment.id);
      if (attempt === MEDIA_POLL_ATTEMPTS - 1) {
        throw new Error("Mastodon media upload did not finish in time — try again later");
      }
      await this.sleep(1000);
    }
    throw new Error("Mastodon media upload did not finish in time — try again later");
  }

  private async fetchMediaBytes(mediaUrl: string): Promise<Uint8Array> {
    if (this.demoMode) return new TextEncoder().encode("demo-media-bytes");
    if (!mediaUrl) {
      throw new Error("could not fetch media bytes: the media item has no URL");
    }
    const res = await this.http(mediaUrl, { method: "GET" });
    if (!res.ok) {
      throw new Error(`media fetch failed with HTTP ${res.status} for ${mediaUrl}`);
    }
    if (res.arrayBuffer) return new Uint8Array(await res.arrayBuffer());
    throw new Error("could not fetch media bytes from media URL");
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const { body } = await this.requestJson(
      `${this.apiBase()}/api/v1/statuses/${encodeURIComponent(externalId)}`,
      { headers: this.authHeaders() },
    );
    const status = body as {
      favourites_count?: number;
      reblogs_count?: number;
      replies_count?: number;
    };
    return {
      externalId,
      // Mastodon exposes no view counts — reach/impressions stay 0.
      reach: 0,
      impressions: 0,
      likes: Number(status.favourites_count ?? 0),
      comments: Number(status.replies_count ?? 0),
      shares: Number(status.reblogs_count ?? 0),
      fetchedAt: new Date().toISOString(),
    };
  }
}
