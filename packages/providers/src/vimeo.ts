// VimeoProvider — Vimeo API 3.4.
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   https://developer.vimeo.com (API reference, version 3.4) via
//     the endpoint table at bollardai.com/resources/vimeo (checked
//     against the official docs) + help.vimeo.com upload guides.
//   Host: https://api.vimeo.com. Every call pins the version with
//     Accept: application/vnd.vimeo.*+json;version=3.4.
//   Endpoints used:
//     GET  /me -> {uri: "/users/{id}", name, link} (account; the
//       private scope reads nonpublic account data).
//     POST /me/videos {upload: {approach: "tus", size}, name,
//       description, privacy: {view}} (scope upload) -> {uri:
//       "/videos/{id}", upload: {upload_link, approach: "tus"}}.
//       The file itself is NEVER posted to the REST API.
//     PATCH {upload_link} (tus resumable protocol): headers
//       Tus-Resumable: 1.0.0, Upload-Offset, Content-Type:
//       application/offset+octet-stream, body = the video bytes.
//     HEAD {upload_link} (Tus-Resumable: 1.0.0) -> Upload-Offset /
//       Upload-Length headers confirm how many bytes Vimeo received
//       (resume point after an interrupted transfer).
//     PATCH /videos/{video_id} {name, description, privacy}
//       (scope edit) — metadata edits after the upload.
//     GET  /videos/{video_id} -> video {uri, name, stats: {plays},
//       metadata: {connections: {likes: {total}, comments:
//       {total}}}} (stats.plays needs the stats scope).
//   OAuth 2.0: authorize https://api.vimeo.com/oauth/authorize
//     (response_type=code, client_id, redirect_uri, scope
//     space-separated, state); token exchange POST
//     https://api.vimeo.com/oauth/access_token with HTTP Basic auth
//     (client_id:client_secret), form-encoded
//     grant_type=authorization_code. Vimeo access tokens do NOT
//     expire and there is no refresh token — refreshToken() is a
//     no-op. A personal access token (same scopes, generated on the
//     developer dashboard) also works for a single owner's automation.
//   Scopes for publishing: public, private, upload, edit (+ stats
//     for plays). video_files (direct file links) needs a
//     Professional+ plan and is NOT requested here.
//   Gate: the API is free to call, but a new app must request
//     upload access in the app settings before the API accepts
//     uploads (Vimeo approves it — can take a few days). The adapter
//     is therefore accessLevel "audit-required".
//   Vimeo is video-only: text-only or image-only posts are rejected
//   with a validation error, and only one video per post.
//   No native scheduling — the Social Hub scheduler publishes at the
//   due time. No per-post publish date is sent.
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const VIMEO_API_BASE = "https://api.vimeo.com";
export const VIMEO_OAUTH_URL = "https://api.vimeo.com/oauth/authorize";
export const VIMEO_TOKEN_URL = "https://api.vimeo.com/oauth/access_token";
export const VIMEO_SCOPES = ["public", "private", "upload", "edit", "stats"];
/** Every Vimeo call pins API version 3.4 via the Accept header. */
export const VIMEO_ACCEPT = "application/vnd.vimeo.*+json;version=3.4";
/** Description guard (same as YouTube's description limit). */
export const VIMEO_DESCRIPTION_LIMIT = 5000;

export type VimeoProviderOptions = BaseProviderOptions;

export class VimeoProvider extends BaseProvider {
  constructor(options: VimeoProviderOptions = {}) {
    super(
      "vimeo",
      { text: false, image: false, video: true, carousel: false, schedulingNative: false },
      options,
    );
  }

  private vimeoHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { ...this.authHeaders(), Accept: VIMEO_ACCEPT, ...extra };
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: VIMEO_SCOPES.join(" "),
      ...(state ? { state } : {}),
    });
    return `${VIMEO_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Vimeo access tokens do not expire and there is no refresh token —
   * a revoked token can only be replaced by OAuth again. Refresh is
   * therefore a no-op returning a far-future expiry.
   */
  protected override async doRefreshToken(): Promise<string> {
    return new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${VIMEO_API_BASE}/me`, {
      headers: this.vimeoHeaders(),
    });
    const account = body as { uri?: string; name?: string };
    if (!account.uri) throw new Error("could not resolve the Vimeo account (/me)");
    const id = account.uri.split("/").filter(Boolean).pop();
    if (!id) throw new Error("could not resolve the Vimeo account (/me)");
    return { accountId: id, displayName: account.name ?? id };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const media = post.media ?? [];
    const videos = media.filter((m) => m.kind === "video");
    const images = media.filter((m) => m.kind === "image");
    if (videos.length === 0) {
      return this.validationResult(
        "Vimeo is video-only — attach a video to publish here (text-only or image-only posts are not supported)",
      );
    }
    if (videos.length > 1 || images.length > 0) {
      return this.validationResult("Vimeo takes exactly one video per post — no second video, no images alongside it");
    }
    const video = videos[0];
    const bytes = await this.fetchMediaBytes(video.url);
    const title = post.body.split("\n")[0]?.trim() || "Untitled video";
    const description = post.body.slice(0, VIMEO_DESCRIPTION_LIMIT);

    // Step 1: create the video object — Vimeo answers with the tus
    // upload link (the bytes themselves go there, not to the API).
    const { body: created } = await this.requestJson(`${VIMEO_API_BASE}/me/videos`, {
      method: "POST",
      headers: this.vimeoHeaders(),
      body: {
        upload: { approach: "tus", size: bytes.byteLength },
        name: title,
        description,
        privacy: { view: "anybody" },
      },
    });
    const createdVideo = created as {
      uri?: string;
      upload?: { upload_link?: string; approach?: string };
    };
    const videoId = createdVideo.uri?.split("/").filter(Boolean).pop();
    const uploadLink = createdVideo.upload?.upload_link;
    if (!videoId || !uploadLink) {
      throw new Error("Vimeo did not return a video id / upload link");
    }

    // Step 2: transfer the bytes with the tus resumable protocol
    // (single PATCH from offset 0 — the file is already in memory,
    // same as the other adapters' upload flows).
    await this.requestRaw(uploadLink, {
      method: "PATCH",
      headers: {
        ...this.authHeaders(),
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "0",
        "Content-Type": "application/offset+octet-stream",
      },
      body: bytes,
    });

    // Step 3: verify Vimeo received every byte (HEAD returns the
    // confirmed Upload-Offset). A short upload is an error, never a
    // silent partial video.
    const head = await this.requestRaw(uploadLink, {
      method: "HEAD",
      headers: { ...this.authHeaders(), "Tus-Resumable": "1.0.0" },
    });
    const offset = Number(head.headers.get("Upload-Offset") ?? "0");
    if (offset < bytes.byteLength) {
      throw new Error(
        `Vimeo upload incomplete — ${offset} of ${bytes.byteLength} bytes received (resume from the confirmed offset and retry)`,
      );
    }
    return { ok: true, externalId: videoId, publishedAt: new Date().toISOString() };
  }

  private async fetchMediaBytes(mediaUrl: string): Promise<Uint8Array> {
    if (this.demoMode) return new TextEncoder().encode("demo-video-bytes");
    if (!mediaUrl) {
      throw new Error("could not fetch video bytes: the media item has no URL");
    }
    const res = await this.http(mediaUrl, { method: "GET" });
    if (!res.ok) {
      throw new Error(`media fetch failed with HTTP ${res.status} for ${mediaUrl}`);
    }
    if (res.arrayBuffer) return new Uint8Array(await res.arrayBuffer());
    throw new Error("could not fetch video bytes from media URL");
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const { body } = await this.requestJson(
      `${VIMEO_API_BASE}/videos/${encodeURIComponent(externalId)}`,
      { headers: this.vimeoHeaders() },
    );
    const video = body as {
      stats?: { plays?: number };
      metadata?: {
        connections?: { likes?: { total?: number }; comments?: { total?: number } };
      };
    };
    const plays = Number(video.stats?.plays ?? 0);
    return {
      externalId,
      // Plays are the only view signal Vimeo exposes here (same
      // mapping as YouTube: views count as both reach + impressions).
      reach: plays,
      impressions: plays,
      likes: Number(video.metadata?.connections?.likes?.total ?? 0),
      comments: Number(video.metadata?.connections?.comments?.total ?? 0),
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
