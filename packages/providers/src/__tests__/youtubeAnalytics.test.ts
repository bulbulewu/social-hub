// YouTubeAnalyticsClient tests (v0.2.7, Growth section).
// Mocked HTTP only — no Google API is called. A 403 (token granted
// before the yt-analytics.readonly scope was added) must degrade to
// null / an empty map, never throw.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient, type HttpClient } from "../http";
import {
  YouTubeAnalyticsClient,
  YT_ANALYTICS_MAX_VIDEOS_PER_CALL,
} from "../youtubeAnalytics";

function analyticsRows(rows: unknown[][]) {
  return {
    kind: "youtube#channelListResponse",
    columnHeaders: [
      { name: "video", columnType: "DIMENSION" },
      { name: "views", columnType: "METRIC" },
      { name: "subscribersGained", columnType: "METRIC" },
    ],
    rows,
  };
}

describe("YouTubeAnalyticsClient.getWatchHours12m", () => {
  it("returns minutes/60 for the last 365 days", async () => {
    const { client, requests } = createRecordingClient(() =>
      cannedResponse(200, {
        columnHeaders: [{ name: "estimatedMinutesWatched", columnType: "METRIC" }],
        rows: [[6000]],
      }),
    );
    const api = new YouTubeAnalyticsClient({ http: client });
    expect(await api.getWatchHours12m("yt-access")).toBe(100);
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]!.url);
    expect(url.hostname).toBe("youtubeanalytics.googleapis.com");
    expect(url.pathname).toBe("/v2/reports");
    expect(url.searchParams.get("ids")).toBe("channel==MINE");
    expect(url.searchParams.get("metrics")).toBe("estimatedMinutesWatched");
    expect(requests[0]!.headers.Authorization).toBe("Bearer yt-access");
    // 365-day window ending today.
    const start = new Date(url.searchParams.get("startDate")!);
    const end = new Date(url.searchParams.get("endDate")!);
    expect(end.toISOString().slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
    expect(Math.round((end.getTime() - start.getTime()) / 86_400_000)).toBe(365);
  });

  it("returns null on 403 — token lacks the analytics scope (never throws)", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(403, { error: { message: "insufficientPermissions" } }),
    );
    const api = new YouTubeAnalyticsClient({ http: client });
    expect(await api.getWatchHours12m("yt-access-old-scope")).toBeNull();
  });

  it("returns null on a network error", async () => {
    const failing: HttpClient = async () => {
      throw new Error("network down");
    };
    const api = new YouTubeAnalyticsClient({ http: failing });
    expect(await api.getWatchHours12m("yt-access")).toBeNull();
  });

  it("returns null when the response has no rows", async () => {
    const { client } = createRecordingClient(() => cannedResponse(200, { rows: [] }));
    const api = new YouTubeAnalyticsClient({ http: client });
    expect(await api.getWatchHours12m("yt-access")).toBeNull();
  });
});

describe("YouTubeAnalyticsClient.getVideoStats28d", () => {
  it("returns per-video views + subs gained over 28 days", async () => {
    const { client, requests } = createRecordingClient((req) => {
      const url = new URL(req.url);
      const filter = url.searchParams.get("filters") ?? "";
      const videoId = filter.split("==")[1] ?? "";
      const stats: Record<string, [number, number]> = {
        vid_1: [120, 5],
        vid_2: [340, 12],
      };
      const [views, subs] = stats[videoId] ?? [0, 0];
      return cannedResponse(200, analyticsRows([[videoId, views, subs]]));
    });
    const api = new YouTubeAnalyticsClient({ http: client });
    const out = await api.getVideoStats28d("yt-access", ["vid_1", "vid_2"]);
    expect(out.get("vid_1")).toEqual({ views28d: 120, subsGained28d: 5 });
    expect(out.get("vid_2")).toEqual({ views28d: 340, subsGained28d: 12 });
    expect(requests).toHaveLength(2);
    const url = new URL(requests[0]!.url);
    expect(url.searchParams.get("dimensions")).toBe("video");
    expect(url.searchParams.get("metrics")).toBe("views,subscribersGained");
    expect(url.searchParams.get("filters")).toBe("video==vid_1");
    const start = new Date(url.searchParams.get("startDate")!);
    const end = new Date(url.searchParams.get("endDate")!);
    expect(Math.round((end.getTime() - start.getTime()) / 86_400_000)).toBe(28);
  });

  it("skips a video that 403s and still returns the others", async () => {
    const { client, requests } = createRecordingClient((req) => {
      const url = new URL(req.url);
      if ((url.searchParams.get("filters") ?? "").includes("vid_bad")) {
        return cannedResponse(403, { error: { message: "insufficientPermissions" } });
      }
      return cannedResponse(200, analyticsRows([["vid_ok", 50, 2]]));
    });
    const api = new YouTubeAnalyticsClient({ http: client });
    const out = await api.getVideoStats28d("yt-access", ["vid_bad", "vid_ok"]);
    expect(out.has("vid_bad")).toBe(false);
    expect(out.get("vid_ok")).toEqual({ views28d: 50, subsGained28d: 2 });
    expect(requests).toHaveLength(2);
  });

  it("returns an empty map on 403 for every video", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(403, { error: { message: "insufficientPermissions" } }),
    );
    const api = new YouTubeAnalyticsClient({ http: client });
    const out = await api.getVideoStats28d("yt-access", ["vid_1"]);
    expect(out.size).toBe(0);
  });

  it("returns an empty map on a network error", async () => {
    const failing: HttpClient = async () => {
      throw new Error("network down");
    };
    const api = new YouTubeAnalyticsClient({ http: failing });
    const out = await api.getVideoStats28d("yt-access", ["vid_1", "vid_2"]);
    expect(out.size).toBe(0);
  });

  it("returns an empty map without calling the API for empty ids", async () => {
    const { client, requests } = createRecordingClient(() =>
      cannedResponse(200, analyticsRows([])),
    );
    const api = new YouTubeAnalyticsClient({ http: client });
    const out = await api.getVideoStats28d("yt-access", []);
    expect(out.size).toBe(0);
    expect(requests).toHaveLength(0);
  });

  it("bounds the call to the first 10 video ids", async () => {
    const { client, requests } = createRecordingClient((req) => {
      const url = new URL(req.url);
      const videoId = (url.searchParams.get("filters") ?? "").split("==")[1] ?? "";
      return cannedResponse(200, analyticsRows([[videoId, 1, 0]]));
    });
    const api = new YouTubeAnalyticsClient({ http: client });
    const ids = Array.from({ length: 12 }, (_, i) => `vid_${i + 1}`);
    const out = await api.getVideoStats28d("yt-access", ids);
    expect(out.size).toBe(YT_ANALYTICS_MAX_VIDEOS_PER_CALL);
    expect(requests).toHaveLength(YT_ANALYTICS_MAX_VIDEOS_PER_CALL);
    expect(out.has("vid_11")).toBe(false);
    expect(out.has("vid_12")).toBe(false);
  });
});
