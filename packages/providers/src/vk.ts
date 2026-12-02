// VkProvider — VKontakte (VK) API.
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   https://vk.com/dev (methods reference) + https://dev.vk.com
//   Every call goes to https://api.vk.com/method/{method} as a POST
//   with form-encoded params, always including `access_token` and
//   `v` (the API version — 5.199, current). Answers are
//   {response: {...}} or {error: {error_code, error_msg}}.
//   OAuth 2.0 (Authorization Code flow):
//     GET https://oauth.vk.com/authorize ?client_id&redirect_uri&
//       scope&response_type=code&v=5.199&display=page
//     GET https://oauth.vk.com/access_token ?client_id&client_secret&
//       redirect_uri&code -> {access_token, expires_in, user_id}.
//     Scopes used: wall (post to a wall), photos (wall photo upload),
//       video (video upload), groups (post to a community wall),
//       offline (the token does not expire — there is no refresh
//       endpoint; the base class's no-op refresh stands).
//   Wall post:
//     wall.post {owner_id?, from_group?, message, attachments?,
//       publish_date?, guid?} -> {response: {post_id}}.
//       owner_id is a community as a NEGATIVE number (-123) or a person
//       as a positive one; from_group=1 posts on behalf of the
//       community (otherwise it appears as the user's personal post on
//       the community wall). publish_date is a Unix timestamp for a
//       scheduled post (must be within 2 weeks) — native scheduling.
//       guid is a unique id to prevent duplicate posts (the adapter
//       sends the post id). Default owner is the token owner.
//       Limit: no more than 50 wall posts per day (per the guides).
//   Photo attachments (3 steps):
//     photos.getWallUploadServer {group_id?} -> {response:
//       {upload_url, album_id}} -> multipart POST the file (field
//       "photo") to upload_url -> {server, photo, hash} ->
//       photos.saveWallPhoto {server, photo, hash} -> {response:
//       [{id, owner_id}]} -> attachment "photo{owner_id}_{id}".
//   Video attachments (2 steps):
//     video.save {name?, description?} -> {response: {video_id,
//       owner_id, upload_url}} -> multipart POST the file (field
//       "video_file") to upload_url -> attachment
//       "video{owner_id}_{video_id}".
//   Account: users.get -> {response: [{id, first_name, last_name}]}.
//   Metrics: wall.getById {posts: ["{owner}_{post}"]} -> {response:
//     {items: [{likes: {count}, comments: {count}, reposts: {count},
//     views: {count}}]}} — VK wall posts DO expose view counts.
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const VK_API_BASE = "https://api.vk.com/method";
export const VK_OAUTH_URL = "https://oauth.vk.com/authorize";
export const VK_TOKEN_URL = "https://oauth.vk.com/access_token";
/** Current VK API version (used on every call as `v`). */
export const VK_API_VERSION = "5.199";
export const VK_SCOPES = ["wall", "photos", "video", "groups", "offline"];
/** Wall post text limit (per the VK docs/guides: 16,384 characters). */
export const VK_TEXT_LIMIT = 16384;
/** VK's own wall limit: at most 50 posts per day on one wall. */
export const VK_WALL_POSTS_PER_DAY = 50;

export interface VkProviderOptions extends BaseProviderOptions {
  /** Wall owner: a community as a negative id ("-123456") or a person
   *  as a positive id ("123456"). When unset, the post goes to the
   *  token owner's own wall. */
  ownerId?: string;
}

/** Build a multipart body with one file part (VK upload servers). */
export function buildVkUploadBody(
  file: { fieldName: string; filename: string; contentType: string; bytes: Uint8Array },
  boundary: string,
): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ),
  );
  chunks.push(file.bytes);
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export class VkProvider extends BaseProvider {
  private readonly ownerIdOption?: string;

  constructor(options: VkProviderOptions = {}) {
    super(
      "vk",
      { text: true, image: true, video: true, carousel: true, schedulingNative: true },
      options,
    );
    this.ownerIdOption = options.ownerId ?? options.credentials?.ownerId;
  }

  /** The wall posts go to (negative = community, positive = person). */
  get ownerId(): string | undefined {
    return this.ownerIdOption;
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: VK_SCOPES.join(","),
      response_type: "code",
      display: "page",
      v: VK_API_VERSION,
      ...(state ? { state } : {}),
    });
    return `${VK_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * One VK API call. VK wants form-encoded POST params with
   * access_token + v on every call, and answers {response} or
   * {error: {error_code, error_msg}}.
   */
  private async vkCall(
    method: string,
    params: Record<string, string | number | undefined> = {},
  ): Promise<unknown> {
    const form = new URLSearchParams({
      access_token: this.demoMode ? "demo-token" : (this.credentials.accessToken ?? ""),
      v: VK_API_VERSION,
    });
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) form.append(key, String(value));
    }
    const res = await this.http(`${VK_API_BASE}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      parsed = { message: text };
    }
    const envelope = parsed as {
      response?: unknown;
      error?: { error_code?: number; error_msg?: string };
    };
    if (!res.ok || envelope.error) {
      throw new HttpFailure(
        envelope.error?.error_code ?? res.status,
        `vk: ${envelope.error?.error_msg ?? `HTTP ${res.status}`}`,
      );
    }
    return envelope.response;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const response = (await this.vkCall("users.get")) as
      | { id?: number; first_name?: string; last_name?: string }[]
      | undefined;
    const user = Array.isArray(response) ? response[0] : undefined;
    if (!user?.id) throw new Error("could not resolve the VK user (users.get)");
    return {
      accountId: String(user.id),
      displayName: [user.first_name, user.last_name].filter(Boolean).join(" ") || String(user.id),
    };
  }

  /** The wall owner id for this post (option, else the token owner). */
  private resolveOwnerId(): string | undefined {
    return this.ownerIdOption ?? this.accountId ?? this.credentials.accountId;
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const ownerId = this.resolveOwnerId();
    const media = post.media ?? [];
    const attachments: string[] = [];
    for (const item of media) {
      if (item.kind === "image") {
        attachments.push(await this.uploadWallPhoto(item.url, ownerId));
      } else {
        attachments.push(await this.uploadWallVideo(item.url));
      }
    }
    const params: Record<string, string | number | undefined> = {
      message: post.body.slice(0, VK_TEXT_LIMIT),
      // guid prevents duplicate posts if the scheduler retries.
      guid: post.id,
      ...(ownerId ? { owner_id: ownerId } : {}),
      // A negative owner id is a community — post on its behalf.
      ...(ownerId?.startsWith("-") ? { from_group: 1 } : {}),
      ...(attachments.length > 0 ? { attachments: attachments.join(",") } : {}),
    };
    // Native scheduling: a future scheduledAt becomes publish_date
    // (Unix seconds, must be within 2 weeks).
    if (post.scheduledAt) {
      const when = Math.floor(new Date(post.scheduledAt).getTime() / 1000);
      if (when > Math.floor(Date.now() / 1000)) params.publish_date = when;
    }
    const response = (await this.vkCall("wall.post", params)) as { post_id?: number } | undefined;
    if (!response?.post_id) throw new Error("VK did not return a post id");
    // VK identifies a wall post as "{owner}_{post}" (e.g. "-123_456").
    const owner = ownerId ?? this.accountId ?? "0";
    return {
      ok: true,
      externalId: `${owner}_${response.post_id}`,
      publishedAt: new Date().toISOString(),
    };
  }

  /**
   * Wall photo upload: getWallUploadServer -> multipart upload (field
   * "photo") -> saveWallPhoto -> "photo{owner_id}_{id}".
   */
  private async uploadWallPhoto(imageUrl: string, ownerId?: string): Promise<string> {
    const server = (await this.vkCall("photos.getWallUploadServer", {
      ...(ownerId?.startsWith("-") ? { group_id: ownerId.slice(1) } : {}),
    })) as { upload_url?: string } | undefined;
    if (!server?.upload_url) throw new Error("VK did not return a photo upload URL");
    const bytes = await this.fetchMediaBytes(imageUrl);
    const boundary = `----socialhub${Date.now()}${Math.floor(Math.random() * 1e9)}`;
    const multipart = buildVkUploadBody(
      { fieldName: "photo", filename: "photo.jpg", contentType: "image/jpeg", bytes },
      boundary,
    );
    const uploadRes = await this.requestRaw(server.upload_url, {
      method: "POST",
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
      body: multipart,
    });
    const upload = JSON.parse(await uploadRes.text()) as {
      server?: number;
      photo?: string;
      hash?: string;
    };
    if (upload.server === undefined || !upload.photo || !upload.hash) {
      throw new Error("VK photo upload did not return server/photo/hash");
    }
    const saved = (await this.vkCall("photos.saveWallPhoto", {
      server: upload.server,
      photo: upload.photo,
      hash: upload.hash,
      ...(ownerId?.startsWith("-") ? { group_id: ownerId.slice(1) } : {}),
    })) as { id?: number; owner_id?: number }[] | undefined;
    const photo = Array.isArray(saved) ? saved[0] : undefined;
    if (!photo?.id || photo.owner_id === undefined) {
      throw new Error("VK did not return a saved photo id");
    }
    return `photo${photo.owner_id}_${photo.id}`;
  }

  /**
   * Wall video upload: video.save -> multipart upload (field
   * "video_file") -> "video{owner_id}_{video_id}".
   */
  private async uploadWallVideo(videoUrl: string): Promise<string> {
    const saved = (await this.vkCall("video.save", {
      name: "Social Hub video",
    })) as { video_id?: number; owner_id?: number; upload_url?: string } | undefined;
    if (!saved?.video_id || saved.owner_id === undefined || !saved.upload_url) {
      throw new Error("VK did not return a video upload URL");
    }
    const bytes = await this.fetchMediaBytes(videoUrl);
    const boundary = `----socialhub${Date.now()}${Math.floor(Math.random() * 1e9)}`;
    const multipart = buildVkUploadBody(
      { fieldName: "video_file", filename: "video.mp4", contentType: "video/mp4", bytes },
      boundary,
    );
    await this.requestRaw(saved.upload_url, {
      method: "POST",
      headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
      body: multipart,
    });
    return `video${saved.owner_id}_${saved.video_id}`;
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
    // Wall posts are identified as "{owner}_{post}" (see doPublish).
    const response = (await this.vkCall("wall.getById", { posts: externalId })) as
      | { items?: { likes?: { count?: number }; comments?: { count?: number }; reposts?: { count?: number }; views?: { count?: number } }[] }
      | undefined;
    const item = response?.items?.[0];
    return {
      externalId,
      reach: Number(item?.views?.count ?? 0),
      impressions: Number(item?.views?.count ?? 0),
      likes: Number(item?.likes?.count ?? 0),
      comments: Number(item?.comments?.count ?? 0),
      shares: Number(item?.reposts?.count ?? 0),
      fetchedAt: new Date().toISOString(),
    };
  }
}
