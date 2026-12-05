// YouTubeProvider + quota tracker tests (Phase 3, Prompt 3.2).
// Mocked HTTP only: the resumable upload flow (session -> PUT -> video
// id) is asserted request by request. No real Google API is called.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import {
  YouTubeProvider,
  YouTubeQuotaTracker,
  YOUTUBE_DAILY_UPLOAD_LIMIT,
} from "../youtube";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return {
    id,
    postId: `post_${id}`,
    accountId: "acc_1",
    body: "My video\nA great description #test",
    media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }],
    ...overrides,
  };
}

function liveProvider(quota = new YouTubeQuotaTracker()) {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("uploadType=resumable")) {
      return cannedResponse(200, {}, { Location: "https://upload.example.invalid/session-1" });
    }
    if (req.url.includes("session-1")) {
      return cannedResponse(200, { id: "yt_video_9", status: { uploadStatus: "uploaded" } });
    }
    if (req.url.includes("example.invalid/clip.mp4")) {
      // The video bytes themselves (fetchMediaBytes must see a 200).
      return cannedResponse(200, "fake-video-bytes");
    }
    if (req.url.includes("/youtube/v3/channels")) {
      return cannedResponse(200, { items: [{ id: "ch_1", snippet: { title: "Test Channel" } }] });
    }
    if (req.url.includes("/youtube/v3/videos?part=statistics")) {
      return cannedResponse(200, {
        items: [{ statistics: { viewCount: "50", likeCount: "4", commentCount: "1" } }],
      });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const progress: [number, number][] = [];
  const provider = new YouTubeProvider({
    http: client,
    credentials: { accessToken: "yt-token", clientId: "google-client-id" },
    quota,
    onProgress: (u, t) => progress.push([u, t]),
    sleep: async () => {},
  });
  return { provider, requests, progress };
}

describe("YouTubeProvider", () => {
  it("uploads via the resumable flow and returns the video id", async () => {
    const { provider, requests, progress } = liveProvider();
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("yt_video_9");
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    expect(session?.method).toBe("POST");
    expect(session?.url).toContain("part=snippet,status");
    const meta = JSON.parse((session?.body as string) ?? "{}") as { snippet: { title: string; tags: string[] } };
    expect(meta.snippet.title).toBe("My video");
    expect(meta.snippet.tags).toContain("test");
    const put = requests.find((r) => r.method === "PUT");
    expect(put?.url).toBe("https://upload.example.invalid/session-1");
    expect(progress.length).toBe(1);
    expect(progress[0]?.[0]).toBe(progress[0]?.[1]);
  });

  it("schedules via privacyStatus=private + publishAt", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const future = new Date(Date.now() + 7200_000).toISOString();
    const res = await provider.publish(postInput("t2", { scheduledAt: future }));
    expect(res.ok).toBe(true);
    expect(res.publishedAt).toBe(future);
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    const meta = JSON.parse((session?.body as string) ?? "{}") as { status: { privacyStatus: string; publishAt?: string } };
    expect(meta.status.privacyStatus).toBe("private");
    expect(meta.status.publishAt).toBe(future);
  });

  it("publishes immediately as public when no schedule is given", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    await provider.publish(postInput("t3"));
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    const meta = JSON.parse((session?.body as string) ?? "{}") as { status: { privacyStatus: string } };
    expect(meta.status.privacyStatus).toBe("public");
  });

  it("uses the chosen privacyStatus=private for a due post (no publishAt)", async () => {
    // Bug 2026-12-01: the provider only went private for future-dated
    // posts, so every Worker publish (due posts only) went public.
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(postInput("t7", { youtubePrivacy: "private" }));
    expect(res.ok).toBe(true);
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    const meta = JSON.parse((session?.body as string) ?? "{}") as {
      status: { privacyStatus: string; publishAt?: string };
    };
    expect(meta.status.privacyStatus).toBe("private");
    expect(meta.status.publishAt).toBeUndefined();
  });

  it("uses the chosen privacyStatus=public even when scheduled in the future", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const future = new Date(Date.now() + 7200_000).toISOString();
    const res = await provider.publish(
      postInput("t8", { youtubePrivacy: "public", scheduledAt: future }),
    );
    expect(res.ok).toBe(true);
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    const meta = JSON.parse((session?.body as string) ?? "{}") as {
      status: { privacyStatus: string; publishAt?: string };
    };
    expect(meta.status.privacyStatus).toBe("public");
    // publishAt is only legal with privacyStatus=private.
    expect(meta.status.publishAt).toBeUndefined();
  });

  it("uses the chosen privacyStatus=unlisted", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    await provider.publish(postInput("t9", { youtubePrivacy: "unlisted" }));
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    const meta = JSON.parse((session?.body as string) ?? "{}") as { status: { privacyStatus: string } };
    expect(meta.status.privacyStatus).toBe("unlisted");
  });

  it("keeps private + publishAt for a future post with no explicit choice", async () => {
    // Legacy rule: no choice + future schedule -> private + publishAt.
    const { provider, requests } = liveProvider();
    await provider.connect();
    const future = new Date(Date.now() + 7200_000).toISOString();
    const res = await provider.publish(postInput("t10", { scheduledAt: future }));
    expect(res.ok).toBe(true);
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    const meta = JSON.parse((session?.body as string) ?? "{}") as {
      status: { privacyStatus: string; publishAt?: string };
    };
    expect(meta.status.privacyStatus).toBe("private");
    expect(meta.status.publishAt).toBe(future);
  });

  it("fails loudly when the media URL is unreachable (404)", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t11", { media: [{ url: "https://example.invalid/missing.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("media fetch failed");
  });

  it("fails clearly when the video media item has no URL", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t12", { media: [{ url: "", kind: "video" }] }),
    );
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("has no URL");
  });

  it("rejects text/image-only posts (YouTube needs a video)", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [] }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("records quota use after a successful upload", async () => {
    const quota = new YouTubeQuotaTracker();
    const { provider } = liveProvider(quota);
    await provider.connect();
    await provider.publish(postInput("t5"));
    expect(quota.uploadsToday).toBe(1);
    expect(quota.uploadsRemaining).toBe(YOUTUBE_DAILY_UPLOAD_LIMIT - 1);
  });

  it("blocks uploads when the 100/day upload quota is used up", async () => {
    const quota = new YouTubeQuotaTracker({ uploadsToday: 100 });
    const { provider, requests } = liveProvider(quota);
    await provider.connect();
    const res = await provider.publish(postInput("t6"));
    expect(res.ok).toBe(false);
    expect(res.error?.quotaBlocked).toBe(true);
    expect(res.error?.message).toContain("১০০টি");
    expect(requests.filter((r) => r.url.includes("uploadType=resumable")).length).toBe(0);
  });

  it("blocks uploads when 90% of the shared unit budget is used", async () => {
    const quota = new YouTubeQuotaTracker({ unitsUsedToday: 9500 });
    const { provider } = liveProvider(quota);
    await provider.connect();
    const res = await provider.publish(postInput("t7"));
    expect(res.ok).toBe(false);
    expect(res.error?.quotaBlocked).toBe(true);
  });

  it("reads metrics from videos.list statistics", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const m = await provider.getMetrics("yt_video_9");
    expect(m.reach).toBe(50);
    expect(m.likes).toBe(4);
    expect(m.comments).toBe(1);
  });

  it("requests the upload + readonly + analytics scopes in the OAuth URL", async () => {
    // Regression (2026-12-01): beginOAuth asked for youtube.upload
    // ONLY, so channels.list?mine=true (channel verification at
    // connect time) failed with 403 insufficientPermissions even
    // though the channel existed. The URL must carry both scopes.
    // v0.2.7: the yt-analytics.readonly scope joins them (Growth
    // section — watch hours + per-video subscribers gained).
    const provider = new YouTubeProvider({
      credentials: { clientId: "google-client-id" },
      demoMode: false,
      sleep: async () => {},
    });
    const url = provider.beginOAuth("https://example.invalid/auth/youtube/callback", "ws_1");
    expect(url).not.toBeNull();
    const params = new URL(url!).searchParams;
    const scopes = (params.get("scope") ?? "").split(" ");
    expect(scopes).toContain("https://www.googleapis.com/auth/youtube.upload");
    expect(scopes).toContain("https://www.googleapis.com/auth/youtube.readonly");
    expect(scopes).toContain("https://www.googleapis.com/auth/yt-analytics.readonly");
    expect(params.get("access_type")).toBe("offline");
    expect(params.get("prompt")).toBe("consent");
  });

  it("demo mode uploads from fixtures with no credentials", async () => {
    const provider = new YouTubeProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1"));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_youtube_")).toBe(true);
  });

  it("refreshes the access token with the refresh_token grant (form-encoded)", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("oauth2.googleapis.com/token")) {
        return cannedResponse(200, {
          access_token: "yt-token-2",
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      if (req.url.includes("uploadType=resumable")) {
        return cannedResponse(200, {}, { Location: "https://upload.example.invalid/session-1" });
      }
      if (req.url.includes("session-1")) {
        return cannedResponse(200, { id: "yt_video_9", status: { uploadStatus: "uploaded" } });
      }
      if (req.url.includes("/youtube/v3/channels")) {
        return cannedResponse(200, { items: [{ id: "ch_1", snippet: { title: "Test Channel" } }] });
      }
      if (req.url.includes("example.invalid/clip.mp4")) {
        // The video bytes themselves (fetchMediaBytes must see a 200).
        return cannedResponse(200, "fake-video-bytes");
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new YouTubeProvider({
      http: client,
      // Refresh-token-only credentials, as the scheduler stores them:
      // no access token yet, so demoMode must be forced off.
      credentials: {
        refreshToken: "yt-refresh-1",
        clientId: "google-client-id",
        clientSecret: "google-client-secret",
      },
      demoMode: false,
      sleep: async () => {},
    });
    expect(provider.demoMode).toBe(false);
    const refreshed = await provider.refreshToken();
    expect(refreshed.ok).toBe(true);
    const grant = requests.find((r) => r.url.includes("oauth2.googleapis.com/token"));
    expect(grant?.method).toBe("POST");
    expect(grant?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams((grant?.body as string) ?? "");
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("yt-refresh-1");
    expect(form.get("client_id")).toBe("google-client-id");
    expect(form.get("client_secret")).toBe("google-client-secret");
    // The new access token is used for the upload that follows.
    await provider.connect();
    const res = await provider.publish(postInput("r1"));
    expect(res.ok).toBe(true);
    const session = requests.find((r) => r.url.includes("uploadType=resumable"));
    expect(session?.headers.Authorization).toBe("Bearer yt-token-2");
  });

  it("auto-refreshes an expired token before publishing", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("oauth2.googleapis.com/token")) {
        return cannedResponse(200, { access_token: "yt-token-3", expires_in: 3600 });
      }
      if (req.url.includes("uploadType=resumable")) {
        return cannedResponse(200, {}, { Location: "https://upload.example.invalid/session-1" });
      }
      if (req.url.includes("session-1")) {
        return cannedResponse(200, { id: "yt_video_9", status: { uploadStatus: "uploaded" } });
      }
      if (req.url.includes("/youtube/v3/channels")) {
        return cannedResponse(200, { items: [{ id: "ch_1", snippet: { title: "Test Channel" } }] });
      }
      if (req.url.includes("example.invalid/clip.mp4")) {
        // The video bytes themselves (fetchMediaBytes must see a 200).
        return cannedResponse(200, "fake-video-bytes");
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new YouTubeProvider({
      http: client,
      credentials: {
        accessToken: "yt-token-old",
        refreshToken: "yt-refresh-1",
        clientId: "google-client-id",
        clientSecret: "google-client-secret",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("r2"));
    expect(res.ok).toBe(true);
    expect(requests.some((r) => r.url.includes("oauth2.googleapis.com/token"))).toBe(true);
  });

  it("needs reconnect when the refresh fails (bad grant)", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("oauth2.googleapis.com/token")) {
        return cannedResponse(400, { error: "invalid_grant", error_description: "Bad Request" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new YouTubeProvider({
      http: client,
      credentials: {
        refreshToken: "yt-refresh-bad",
        clientId: "google-client-id",
        clientSecret: "google-client-secret",
      },
      demoMode: false,
      sleep: async () => {},
    });
    const refreshed = await provider.refreshToken();
    expect(refreshed.ok).toBe(false);
    expect(refreshed.error?.kind).toBe("auth");
    expect(provider.needsReconnect).toBe(true);
  });

  it("refuses to refresh without a client secret", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(200, { access_token: "x", expires_in: 3600 }),
    );
    const provider = new YouTubeProvider({
      http: client,
      credentials: { refreshToken: "yt-refresh-1", clientId: "google-client-id" },
      demoMode: false,
      sleep: async () => {},
    });
    const refreshed = await provider.refreshToken();
    expect(refreshed.ok).toBe(false);
    expect(provider.needsReconnect).toBe(true);
  });
});

describe("YouTubeQuotaTracker", () => {
  it("allows uploads when quota is fresh and reports remaining budget", () => {
    const q = new YouTubeQuotaTracker();
    expect(q.canUpload()).toBe(true);
    expect(q.blockReason()).toBeNull();
    expect(q.uploadsRemaining).toBe(100);
    expect(q.unitsRemaining).toBe(10_000);
  });
});
