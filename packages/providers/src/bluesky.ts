// BlueskyProvider — AT Protocol (Bluesky).
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   Everything is XRPC: POST https://<host>/xrpc/<nsid>. Default host
//   https://bsky.social (the Entryway — it forwards to the account's
//   own PDS; a self-hosted account uses its own PDS host instead).
//   Auth is an APP PASSWORD, not OAuth: create one in Bluesky
//   Settings → Privacy and Security → App Passwords (xxxx-xxxx-
//   xxxx-xxxx, revocable, cannot change the account) — NEVER the
//   main account password. No developer program, no app review,
//   no OAuth client registration for your own account. (OAuth with
//   DPoP + PKCE exists for apps where OTHER people sign in —
//   out of scope here; the adapter acts as the owner's account.)
//   POST /xrpc/com.atproto.server.createSession {identifier, password}
//     -> {accessJwt, refreshJwt, did, handle}. The official docs
//     ("Posting via the Bluesky API", atproto.com/blog/create-post,
//     checked 2026-12-02) say the access token "expires after a few
//     minutes" — the session response carries NO expiry, so the
//     adapter NEVER assumes a lifetime: it trusts a token for at most
//     BLUESKY_ACCESS_JWT_MAX_AGE_MS after issue and refreshes +
//     retries once on a 401. (The AT Protocol Python SDK docs say
//     "about two hours" instead — the two official sources disagree,
//     which is exactly why no fixed lifetime is trusted here.)
//   POST /xrpc/com.atproto.server.refreshSession (Bearer = the
//     REFRESH token) -> a new pair; the refresh token is single-use
//     and rotates — store the returned one every time. createSession
//     is rate-limited (30/5 min, 300/day) — refresh instead.
//   Post: POST /xrpc/com.atproto.repo.createRecord
//     {repo: did, collection: "app.bsky.feed.post",
//      record: {$type: "app.bsky.feed.post", text, createdAt,
//               embed?}} -> {uri: "at://did:plc:…/app.bsky.feed.
//               post/<rkey>", cid}.
//   Images: upload each first — POST /xrpc/com.atproto.repo.
//     uploadBlob (raw bytes, Content-Type = the image MIME type)
//     -> {blob: {$type: "blob", ref: {$link}, mimeType, size}} —
//     then embed {$type: "app.bsky.embed.images", images:
//     [{image: blob, alt}]}. Max 4 images/post, each ≤1,000,000
//     bytes (lexicon limit; blobs are deleted if unreferenced).
//   Video: same uploadBlob, then embed {$type:
//     "app.bsky.embed.video", video: blob, alt?}.
//   Account: GET /xrpc/app.bsky.actor.getProfile?actor=<did>.
//   Metrics: GET /xrpc/app.bsky.feed.getPosts?uris=<at-uri>
//     -> {posts: [{likeCount, repostCount, replyCount, quoteCount,
//     …}]}. Bluesky exposes NO view counts — reach/impressions
//     are 0, never invented.
//   Text limit: 300 graphemes, 3000 bytes (lexicon). Facets
//   (tappable links/mentions) need UTF-8 byte offsets — this
//   adapter does NOT build them, so URLs in the text stay plain
//   text. One embed per post: either a video OR up to 4 images.
//   Rate limits (PDS, per account): createRecord costs 3 points
//   against 5,000/hour and 35,000/day. No native scheduling —
//   the Social Hub scheduler publishes at the due time.
// Demo mode: fixtures answer every step; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  ConnectResult,
  MediaInput,
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

/** Default PDS host (Entryway) for accounts Bluesky hosts. */
export const BLUESKY_DEFAULT_HOST = "https://bsky.social";
/** Post text limit (graphemes, per the app.bsky.feed.post lexicon). */
export const BLUESKY_TEXT_LIMIT = 300;
/** Max images in one post (app.bsky.embed.images lexicon). */
export const BLUESKY_IMAGE_MAX = 4;
/** Max bytes per image in an embed (lexicon limit). */
export const BLUESKY_IMAGE_MAX_BYTES = 1_000_000;
/**
 * Longest the adapter trusts an access JWT after it was issued
 * (2 minutes — a conservative reading of the official docs' "a few
 * minutes"; the session response carries no expiry). Anything older
 * is refreshed before use, and a 401 refreshes + retries once, so a
 * lifetime even shorter than this is still handled. Never assume a
 * 2h lifetime: the official docs say "a few minutes".
 */
export const BLUESKY_ACCESS_JWT_MAX_AGE_MS = 2 * 60 * 1000;

export interface BlueskyProviderOptions extends BaseProviderOptions {
  /** PDS host for a self-hosted account (default bsky.social). */
  host?: string;
}

type BlobRef = { $type: "blob"; ref: { $link: string }; mimeType: string; size: number };

function mimeFor(url: string, fallback: string): string {
  const lower = url.split("?")[0].toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".mp4")) return "video/mp4";
  return fallback;
}

export class BlueskyProvider extends BaseProvider {
  private readonly host: string;

  constructor(options: BlueskyProviderOptions = {}) {
    // App-password auth: a handle (+ app password) is live material
    // just like an access token — without either, this is demo mode.
    const hasLiveMaterial = Boolean(
      options.credentials?.accessToken ?? options.credentials?.handle,
    );
    super(
      "bluesky",
      { text: true, image: true, video: true, carousel: false, schedulingNative: false },
      { ...options, demoMode: options.demoMode ?? !hasLiveMaterial },
    );
    this.host = (options.host ?? BLUESKY_DEFAULT_HOST).replace(/\/$/, "");
  }

  /** App-password auth has no OAuth authorize URL — connect() logs in
   *  with the handle + app password instead (see below). */
  override beginOAuth(_redirectUri: string, _state?: string): string | null {
    return null;
  }

  /**
   * Live-mode connect: open a session with the handle + app password
   * first (createSession), then resolve the profile. A resumed
   * session (stored access token) is refreshed first when its token
   * may be stale, and a 401 from the profile call refreshes once
   * and retries — the access JWT lives only "a few minutes" per the
   * official docs, so a token that looks fresh can already be dead.
   * The session is only opened here — never per publish
   * (createSession is rate-limited: 30/5 min, 300/day; refresh
   * instead). Demo mode uses the base path.
   */
  override async connect(): Promise<ConnectResult> {
    if (this.demoMode) return super.connect();
    if (!this.credentials.accessToken) {
      const { handle, appPassword } = this.credentials;
      if (!handle || !appPassword) {
        return {
          ok: false,
          error: {
            kind: "auth",
            message:
              "bluesky: no session — set the account handle + app password (Worker secret BSKY_APP_PASSWORD; never the main account password)",
            permanent: true,
          },
        };
      }
      try {
        const { body } = await this.requestJson(
          `${this.host}/xrpc/com.atproto.server.createSession`,
          { method: "POST", body: { identifier: handle, password: appPassword } },
        );
        const session = body as {
          accessJwt?: string;
          refreshJwt?: string;
          did?: string;
          handle?: string;
        };
        if (!session.accessJwt || !session.did) {
          throw new Error("Bluesky did not return a session (accessJwt/did missing)");
        }
        this.credentials = {
          ...this.credentials,
          accessToken: session.accessJwt,
          refreshToken: session.refreshJwt,
          accountId: session.did,
          // The accessJwt lasts only "a few minutes" (official docs,
          // see header) and the session response carries no expiry,
          // so trust it for at most BLUESKY_ACCESS_JWT_MAX_AGE_MS
          // after issue — never a 2h assumption.
          expiresAt: new Date(Date.now() + BLUESKY_ACCESS_JWT_MAX_AGE_MS).toISOString(),
        };
      } catch (err) {
        return { ok: false, error: this.toProviderError(err) };
      }
    } else if (this.credentials.refreshToken && this.sessionMayBeStale()) {
      // Resumed session whose token may already have lapsed — refresh
      // before the profile call instead of failing it with a 401.
      const refreshed = await this.refreshToken();
      if (!refreshed.ok) {
        return {
          ok: false,
          error: refreshed.error ?? {
            kind: "auth",
            message: "bluesky: token expired — reconnect needed",
            permanent: true,
          },
        };
      }
    }
    const first = await super.connect();
    if (first.ok) return first;
    // The PDS rejected the stored token even though it looked fresh
    // (its real lifetime is only "a few minutes") — refresh once and
    // retry the profile call instead of failing the connect.
    if (first.error?.kind !== "auth" || !this.credentials.refreshToken) return first;
    const refreshed = await this.refreshToken();
    if (!refreshed.ok) return first;
    return super.connect();
  }

  /**
   * True when the stored access JWT can no longer be trusted: its
   * age is unknown (no expiresAt — e.g. a session restored from
   * storage) or it is past the short window the adapter trusts it
   * for. The 401 retry in connect()/publish() covers lifetimes even
   * shorter than that window.
   */
  private sessionMayBeStale(): boolean {
    const expiresAt = this.credentials.expiresAt;
    if (!expiresAt) return true;
    return new Date(expiresAt).getTime() <= Date.now();
  }

  /**
   * Live-mode token refresh: POST refreshSession with the REFRESH
   * token as the Bearer token (not the access token). The refresh
   * token is single-use — the returned one replaces it.
   */
  protected override async doRefreshToken(): Promise<string> {
    const refreshToken = this.credentials.refreshToken;
    if (!refreshToken) {
      throw new HttpFailure(401, "bluesky: cannot refresh — no refresh token stored");
    }
    const { body } = await this.requestJson(
      `${this.host}/xrpc/com.atproto.server.refreshSession`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${refreshToken}` },
      },
    );
    const session = body as { accessJwt?: string; refreshJwt?: string; did?: string };
    if (!session.accessJwt) {
      throw new Error("bluesky: token refresh returned no access token");
    }
    this.credentials = {
      ...this.credentials,
      accessToken: session.accessJwt,
      ...(session.refreshJwt ? { refreshToken: session.refreshJwt } : {}),
    };
    // Same short trust window as createSession (see header): the
    // access JWT lives only "a few minutes" — never assume 2h.
    return new Date(Date.now() + BLUESKY_ACCESS_JWT_MAX_AGE_MS).toISOString();
  }

  /**
   * Live-mode publish with a 401 retry: the access JWT lives only
   * "a few minutes" (official docs, see header), so a token that
   * looked fresh can still be rejected by the PDS mid-publish. On
   * an auth failure, refresh the session once and retry the publish
   * once; if the refresh fails, the auth error stands with
   * needsReconnect set — never a silent demo success. (The base
   * class already refreshed once when the token was KNOWN expired,
   * so a second refresh is skipped in that case.)
   */
  override async publish(post: PostInput): Promise<PublishResult> {
    if (this.demoMode || !this.connected) return super.publish(post);
    const first = await super.publish(post);
    if (first.ok || first.error?.kind !== "auth") return first;
    if (this.tokenExpired || !this.credentials.refreshToken) return first;
    const refreshed = await this.refreshToken();
    if (!refreshed.ok) return first;
    return super.publish(post);
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const did = this.accountId ?? this.credentials.accountId;
    if (!did) throw new Error("could not resolve the Bluesky account (no DID)");
    const { body } = await this.requestJson(
      `${this.host}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
      { headers: this.authHeaders() },
    );
    const profile = body as { did?: string; handle?: string; displayName?: string };
    if (!profile.did) throw new Error("could not resolve the Bluesky profile");
    return { accountId: profile.did, displayName: profile.displayName ?? profile.handle ?? profile.did };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const did = this.accountId ?? this.credentials.accountId;
    if (!did) return this.validationResult("no Bluesky account connected");
    // Grapheme count, approximated with code points (close enough for
    // the 300 limit; the lexicon counts grapheme clusters).
    if ([...post.body].length > BLUESKY_TEXT_LIMIT) {
      return this.validationResult(
        `Bluesky posts hold at most ${BLUESKY_TEXT_LIMIT} characters — this post has ${[...post.body].length}`,
      );
    }
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    const images = media.filter((m) => m.kind === "image");
    if (video && images.length > 0) {
      return this.validationResult(
        "Bluesky allows one embed per post — attach either a video or up to 4 images, not both",
      );
    }
    if (images.length > BLUESKY_IMAGE_MAX) {
      return this.validationResult(
        `Bluesky posts hold at most ${BLUESKY_IMAGE_MAX} images — this post has ${images.length}`,
      );
    }

    let embed: Record<string, unknown> | undefined;
    if (video) {
      const blob = await this.uploadBlob(video, "video/mp4");
      embed = { $type: "app.bsky.embed.video", video: blob };
    } else if (images.length > 0) {
      const uploaded: { image: BlobRef; alt: string }[] = [];
      for (const img of images) {
        const blob = await this.uploadBlob(img, "image/jpeg");
        uploaded.push({ image: blob, alt: img.altText ?? "" });
      }
      embed = { $type: "app.bsky.embed.images", images: uploaded };
    }

    // Facets (tappable links/mentions) are NOT built here — URLs in
    // the text stay plain text. See docs/API_NOTES.md.
    const record: Record<string, unknown> = {
      $type: "app.bsky.feed.post",
      text: post.body,
      createdAt: new Date().toISOString(),
      ...(embed ? { embed } : {}),
    };
    const { body } = await this.requestJson(`${this.host}/xrpc/com.atproto.repo.createRecord`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { repo: did, collection: "app.bsky.feed.post", record },
    });
    const uri = (body as { uri?: string }).uri;
    if (!uri) throw new Error("Bluesky did not return a post URI");
    return { ok: true, externalId: uri, publishedAt: new Date().toISOString() };
  }

  /** Upload one media blob; returns the blob reference for the embed. */
  private async uploadBlob(media: MediaInput, fallbackMime: string): Promise<BlobRef> {
    const bytes = await this.fetchMediaBytes(media);
    if (media.kind === "image" && bytes.byteLength > BLUESKY_IMAGE_MAX_BYTES) {
      throw new Error(
        `Bluesky images hold at most ${BLUESKY_IMAGE_MAX_BYTES / 1_000_000} MB in an embed — this image is ${(bytes.byteLength / 1_000_000).toFixed(1)} MB`,
      );
    }
    const mime = mimeFor(media.url, fallbackMime);
    const res = await this.requestRaw(`${this.host}/xrpc/com.atproto.repo.uploadBlob`, {
      method: "POST",
      headers: { ...this.authHeaders(), "Content-Type": mime },
      body: bytes,
    });
    const uploaded = (await res.json()) as { blob?: BlobRef };
    if (!uploaded.blob) throw new Error("Bluesky did not return a blob reference");
    return uploaded.blob;
  }

  private async fetchMediaBytes(media: MediaInput): Promise<Uint8Array> {
    if (this.demoMode) return new TextEncoder().encode("demo-media-bytes");
    if (!media.url) {
      throw new Error("could not fetch media bytes: the media item has no URL");
    }
    const res = await this.http(media.url, { method: "GET", headers: this.authHeaders() });
    if (!res.ok) {
      throw new Error(`media fetch failed with HTTP ${res.status} for ${media.url}`);
    }
    if (res.arrayBuffer) return new Uint8Array(await res.arrayBuffer());
    throw new Error("could not fetch media bytes from media URL");
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const { body } = await this.requestJson(
      `${this.host}/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(externalId)}`,
      { headers: this.authHeaders() },
    );
    const post = (body as { posts?: { likeCount?: number; repostCount?: number; replyCount?: number }[] }).posts?.[0];
    return {
      externalId,
      // Bluesky exposes no view counts — reach/impressions stay 0.
      reach: 0,
      impressions: 0,
      likes: post?.likeCount ?? 0,
      comments: post?.replyCount ?? 0,
      shares: post?.repostCount ?? 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
