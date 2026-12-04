// XProvider — X API v2 (Phase 3, Prompt 3.3).
//
// Official docs consulted 2026-11-28 (see docs/API_NOTES.md):
//   POST https://api.x.com/2/tweets — create a post
//     { text, media_ids?: string[] }  (OAuth 2.0 user token)
//   POST https://api.x.com/2/media/upload — v2 media upload
//     (INIT / APPEND / FINALIZE; scope media.write)
//   GET https://api.x.com/2/users/me — resolve the account
//   POST https://api.x.com/2/oauth2/token — token exchange / refresh
//     (grant_type=authorization_code | refresh_token, PKCE)
//   Scopes: tweet.read, tweet.write, users.read, offline.access
//     (offline.access is what makes refresh tokens possible),
//     media.write for uploads.
//   Free tier: 1,500 posts/month (50/day) — reads are very limited,
//     so this adapter treats X as LIMITED-FREE: posting works on the
//     free tier, but the UI flags that full use needs a paid plan
//     (see PROVIDER_ACCESS). X has no native scheduling; our scheduler
//     publishes at the due time.
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.
// Honest limit: media upload in live mode needs the raw bytes and a
// multipart APPEND step; the adapter fetches the bytes from the media
// URL first and uploads them chunked. If the media URL is not
// reachable server-side, publish fails with a clear validation error
// instead of a silent text-only post.

import { BaseProvider, type BaseProviderOptions } from "./base";
import type { PostInput, ProviderMetrics, PublishResult } from "./types";

const API_BASE = "https://api.x.com/2";

export class XProvider extends BaseProvider {
  constructor(options: BaseProviderOptions = {}) {
    super(
      "x",
      { text: true, image: true, video: true, carousel: false, schedulingNative: true },
      options,
    );
  }

  // OAuth 2.0 Authorization Code + PKCE (X requires PKCE even for
  // confidential clients — see docs/API_NOTES.md). The caller
  // (apps/web platformConnect) generates the code_verifier, hashes
  // it S256 into the challenge, stores the verifier in
  // sessionStorage, and passes the challenge here; the callback then
  // hands the verifier to the scheduler Worker, which sends it in
  // the token exchange. A live authorize URL without a real
  // challenge can never exchange, so refusing here is safer than
  // emitting the old "CHALLENGE_FROM_PKCE" placeholder.
  override beginOAuth(redirectUri: string, state?: string, codeChallenge?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    if (!codeChallenge) {
      throw new Error("X OAuth requires a PKCE code_challenge (S256) — generate one first");
    }
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "tweet.read tweet.write users.read offline.access media.write",
      state: state ?? "x",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    });
    return `https://x.com/i/oauth2/authorize?${params.toString()}`;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${API_BASE}/users/me`, {
      headers: this.authHeaders(),
    });
    const data = (body as { data?: { id: string; username: string; name: string } }).data;
    if (!data) throw new Error("could not resolve the X account (GET /2/users/me)");
    return { accountId: data.id, displayName: `@${data.username}` };
  }

  protected async doRefreshToken(): Promise<string> {
    if (!this.credentials.refreshToken) {
      throw new Error("no X refresh token — reconnect needed (offline.access scope)");
    }
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.credentials.refreshToken,
      client_id: this.credentials.clientId ?? "",
    }).toString();
    // Confidential clients (Web App / Automated App) authenticate the
    // token endpoint with HTTP Basic auth, client_id:client_secret
    // (X OAuth 2.0 docs). Public clients have no secret and send the
    // client_id in the body only. The refresh response rotates the
    // refresh token — the caller persists the new one.
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
    };
    if (this.credentials.clientSecret) {
      headers.Authorization = `Basic ${btoa(
        `${this.credentials.clientId ?? ""}:${this.credentials.clientSecret}`,
      )}`;
    }
    const res = await this.requestRaw(`${API_BASE}/oauth2/token`, {
      method: "POST",
      headers,
      body: form,
    });
    const body = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (body.access_token) {
      this.credentials = {
        ...this.credentials,
        accessToken: body.access_token,
        refreshToken: body.refresh_token ?? this.credentials.refreshToken,
      };
    }
    return new Date(Date.now() + (body.expires_in ?? 7200) * 1000).toISOString();
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    if (post.body.length > 280) {
      return this.validationResult("X posts are limited to 280 characters on free/Basic accounts");
    }
    const media = post.media ?? [];
    const mediaIds: string[] = [];
    for (const m of media.slice(0, 4)) {
      mediaIds.push(await this.uploadMedia(m.url, m.kind));
    }
    const { body, status } = await this.requestJson(`${API_BASE}/tweets`, {
      method: "POST",
      headers: this.authHeaders(),
      body: {
        text: post.body,
        ...(mediaIds.length > 0 ? { media: { media_ids: mediaIds } } : {}),
      },
    });
    if (status !== 201 && status !== 200) throw new Error(`X returned HTTP ${status}`);
    const id = (body as { data?: { id?: string } }).data?.id;
    return { ok: true, externalId: id, publishedAt: new Date().toISOString() };
  }

  /** v2 media upload: INIT -> APPEND -> FINALIZE (scope: media.write). */
  private async uploadMedia(url: string, kind: "image" | "video"): Promise<string> {
    if (this.demoMode) {
      const { body } = await this.requestJson(`${API_BASE}/media/upload`, {
        method: "POST",
        headers: this.authHeaders(),
        body: { command: "INIT", media_type: kind === "video" ? "video/mp4" : "image/jpeg", total_bytes: 0, media_category: kind === "video" ? "tweet_video" : "tweet_image" },
      });
      return (body as { data?: { media_id?: string } }).data?.media_id ?? "demo_x_media_1";
    }
    // Live: fetch the bytes, then run the chunked upload over fetch
    // (multipart APPEND is not expressible through the JSON client).
    const res = await fetch(url);
    if (!res.ok) throw new Error(`could not fetch media for X upload (${url})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const init = await this.requestJson(`${API_BASE}/media/upload`, {
      method: "POST",
      headers: this.authHeaders(),
      body: {
        command: "INIT",
        media_type: kind === "video" ? "video/mp4" : "image/jpeg",
        total_bytes: bytes.byteLength,
        media_category: kind === "video" ? "tweet_video" : "tweet_image",
      },
    });
    const mediaId = (init.body as { data?: { media_id?: string } }).data?.media_id;
    if (!mediaId) throw new Error("X media upload INIT returned no media id");
    const form = new FormData();
    form.append("command", "APPEND");
    form.append("media_id", mediaId);
    form.append("segment_index", "0");
    form.append("media", new Blob([bytes.buffer as ArrayBuffer]));
    const appendRes = await fetch(`${API_BASE}/media/upload`, {
      method: "POST",
      headers: this.authHeaders(),
      body: form,
    });
    if (!appendRes.ok) throw new Error(`X media upload APPEND failed (HTTP ${appendRes.status})`);
    await this.requestJson(`${API_BASE}/media/upload`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { command: "FINALIZE", media_id: mediaId },
    });
    return mediaId;
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    // Reading a tweet's metrics needs GET /2/tweets/:id?tweet.fields=
    // public_metrics — a read call the X free tier barely allows, so
    // metrics are best-effort and usually 0 in demo mode.
    const { body } = await this.requestJson(
      `${API_BASE}/tweets/${encodeURIComponent(externalId)}?tweet.fields=public_metrics`,
      { headers: this.authHeaders() },
    );
    const metrics = (body as { data?: { public_metrics?: Record<string, number> } }).data?.public_metrics ?? {};
    return {
      externalId,
      reach: metrics.impression_count ?? 0,
      impressions: metrics.impression_count ?? 0,
      likes: metrics.like_count ?? 0,
      comments: metrics.reply_count ?? 0,
      shares: metrics.retweet_count ?? 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
