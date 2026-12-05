// YouTube Growth preview endpoint tests (scheduler Worker).
// All network calls are mocked — no Google or Supabase is touched.
// Follows the youtubeOAuth.test.ts stub patterns (good-JWT stub,
// membership rows, YouTube channels.list stub).
import { describe, expect, it, vi, afterEach } from "vitest";
import worker, { type Env } from "./index";
import {
  handleYouTubeGrowthPreview,
  parseChannelInput,
  type GrowthPreviewEnv,
} from "./growthPreview";

const SUPABASE_URL = "https://test.supabase.co";
const ENV: GrowthPreviewEnv = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  YOUTUBE_API_KEY: "yt-api-key",
};

function jsonResponse(status: number, body: unknown) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
  };
}

interface StubOptions {
  goodJwt?: string;
  members?: string[];
  channels?: { items: { id: string; snippet?: Record<string, unknown>; statistics?: Record<string, string> }[] } | null;
  channelsStatus?: number;
}

function stubFetch(options: StubOptions = {}) {
  const requests: { url: string; method: string }[] = [];
  const goodJwt = options.goodJwt ?? "good-jwt";
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    requests.push({ url: input, method: init.method ?? "GET" });
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (input === `${SUPABASE_URL}/auth/v1/user`) {
      const auth = headers.Authorization ?? "";
      return auth === `Bearer ${goodJwt}`
        ? jsonResponse(200, { id: "user_1" })
        : jsonResponse(401, { error: "bad jwt" });
    }
    if (input.includes("/rest/v1/workspace_members")) {
      const members = options.members ?? ["user_1"];
      return jsonResponse(200, members.map((user_id) => ({ user_id })));
    }
    if (input.includes("/youtube/v3/channels")) {
      if (options.channelsStatus) {
        return jsonResponse(options.channelsStatus, { error: { code: options.channelsStatus } });
      }
      return jsonResponse(
        200,
        options.channels ?? {
          items: [
            {
              id: "UC0yNmCu6sbwCTj2LHKD_WMA",
              snippet: {
                title: "Voice of Deen Dastaan",
                customUrl: "@VoiceofDeenDastaan",
                thumbnails: { high: { url: "https://example.com/thumb.jpg" } },
              },
              statistics: { subscriberCount: "1234", viewCount: "56789", videoCount: "42" },
            },
          ],
        },
      );
    }
    throw new Error(`unexpected fetch: ${input}`);
  };
  return { fetchImpl, requests };
}

describe("parseChannelInput", () => {
  it("accepts @handle, bare handle, channel URL, handle URL and raw id", () => {
    expect(parseChannelInput("@VoiceofDeenDastaan")).toEqual({ kind: "handle", value: "VoiceofDeenDastaan" });
    expect(parseChannelInput("VoiceofDeenDastaan")).toEqual({ kind: "handle", value: "VoiceofDeenDastaan" });
    expect(parseChannelInput("https://www.youtube.com/@VoiceofDeenDastaan")).toEqual({
      kind: "handle",
      value: "VoiceofDeenDastaan",
    });
    expect(parseChannelInput("https://youtube.com/channel/UC0yNmCu6sbwCTj2LHKD_WMA")).toEqual({
      kind: "channelId",
      value: "UC0yNmCu6sbwCTj2LHKD_WMA",
    });
    expect(parseChannelInput("UC0yNmCu6sbwCTj2LHKD_WMA")).toEqual({
      kind: "channelId",
      value: "UC0yNmCu6sbwCTj2LHKD_WMA",
    });
  });
  it("rejects empty input and free text with spaces", () => {
    expect(parseChannelInput("")).toBeNull();
    expect(parseChannelInput("some random text")).toBeNull();
  });
});

describe("handleYouTubeGrowthPreview", () => {
  it("resolves a handle via forHandle and returns public stats", async () => {
    const { fetchImpl, requests } = stubFetch();
    const result = await handleYouTubeGrowthPreview(
      ENV,
      { workspaceId: "ws_1", input: "@VoiceofDeenDastaan", authHeader: "Bearer good-jwt" },
      fetchImpl as never,
    );
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      channelId: "UC0yNmCu6sbwCTj2LHKD_WMA",
      handle: "@VoiceofDeenDastaan",
      title: "Voice of Deen Dastaan",
      thumbnailUrl: "https://example.com/thumb.jpg",
      subscribers: 1234,
      totalViews: 56789,
      videoCount: 42,
    });
    const channelsCall = requests.find((r) => r.url.includes("/youtube/v3/channels"));
    expect(channelsCall?.url).toContain("forHandle=VoiceofDeenDastaan");
    expect(channelsCall?.url).toContain("key=yt-api-key");
  });

  it("resolves a channel URL by id, not by handle", async () => {
    const { fetchImpl, requests } = stubFetch();
    const result = await handleYouTubeGrowthPreview(
      ENV,
      {
        workspaceId: "ws_1",
        input: "https://www.youtube.com/channel/UC0yNmCu6sbwCTj2LHKD_WMA",
        authHeader: "Bearer good-jwt",
      },
      fetchImpl as never,
    );
    expect(result.status).toBe(200);
    const channelsCall = requests.find((r) => r.url.includes("/youtube/v3/channels"));
    expect(channelsCall?.url).toContain("id=UC0yNmCu6sbwCTj2LHKD_WMA");
    expect(channelsCall?.url).not.toContain("forHandle");
  });

  it("returns null counts when YouTube hides them", async () => {
    const { fetchImpl } = stubFetch({
      channels: {
        items: [
          {
            id: "UCAAAA",
            snippet: { title: "Hidden Subs", thumbnails: {} },
            statistics: { viewCount: "10", videoCount: "1" },
          },
        ],
      },
    });
    const result = await handleYouTubeGrowthPreview(
      ENV,
      { workspaceId: "ws_1", input: "UCAAAAAAAAAAAAAAAAAAAAAA", authHeader: "Bearer good-jwt" },
      fetchImpl as never,
    );
    expect(result.status).toBe(200);
    expect(result.body.subscribers).toBeNull();
    expect(result.body.handle).toBeNull();
    expect(result.body.totalViews).toBe(10);
  });

  it("404 with a plain message when no channel matches", async () => {
    const { fetchImpl } = stubFetch({ channels: { items: [] } });
    const result = await handleYouTubeGrowthPreview(
      ENV,
      { workspaceId: "ws_1", input: "@NoSuchChannel", authHeader: "Bearer good-jwt" },
      fetchImpl as never,
    );
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: "No YouTube channel found for '@NoSuchChannel'" });
  });

  it("400 for an unparseable input", async () => {
    const { fetchImpl } = stubFetch();
    const result = await handleYouTubeGrowthPreview(
      ENV,
      { workspaceId: "ws_1", input: "some random text", authHeader: "Bearer good-jwt" },
      fetchImpl as never,
    );
    expect(result.status).toBe(400);
    expect(typeof result.body.error).toBe("string");
  });

  it("401 for a bad JWT and 403 for a non-member", async () => {
    const { fetchImpl } = stubFetch();
    const badJwt = await handleYouTubeGrowthPreview(
      ENV,
      { workspaceId: "ws_1", input: "@VoiceofDeenDastaan", authHeader: "Bearer wrong-jwt" },
      fetchImpl as never,
    );
    expect(badJwt.status).toBe(401);
    const { fetchImpl: fetch2 } = stubFetch({ members: [] });
    const nonMember = await handleYouTubeGrowthPreview(
      ENV,
      { workspaceId: "ws_1", input: "@VoiceofDeenDastaan", authHeader: "Bearer good-jwt" },
      fetch2 as never,
    );
    expect(nonMember.status).toBe(403);
  });

  it("500 when YOUTUBE_API_KEY is not configured", async () => {
    const { fetchImpl } = stubFetch();
    const env = { ...ENV, YOUTUBE_API_KEY: undefined };
    const result = await handleYouTubeGrowthPreview(
      env,
      { workspaceId: "ws_1", input: "@VoiceofDeenDastaan", authHeader: "Bearer good-jwt" },
      fetchImpl as never,
    );
    expect(result.status).toBe(500);
  });

  it("502 when the YouTube API errors", async () => {
    const { fetchImpl } = stubFetch({ channelsStatus: 403 });
    const result = await handleYouTubeGrowthPreview(
      ENV,
      { workspaceId: "ws_1", input: "@VoiceofDeenDastaan", authHeader: "Bearer good-jwt" },
      fetchImpl as never,
    );
    expect(result.status).toBe(502);
  });
});

describe("POST /growth/youtube/preview route (worker fetch)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is registered on the worker and answers with the preview", async () => {
    const { fetchImpl } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const env: Env = {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: "service-key",
      YOUTUBE_API_KEY: "yt-api-key",
    };
    const res = await worker.fetch(
      new Request("https://worker.test/growth/youtube/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer good-jwt" },
        body: JSON.stringify({ workspaceId: "ws_1", input: "@VoiceofDeenDastaan" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.channelId).toBe("UC0yNmCu6sbwCTj2LHKD_WMA");
    expect(body.subscribers).toBe(1234);
  });

  it("400s without workspaceId/input at the route level", async () => {
    const { fetchImpl } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    const env: Env = {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: "service-key",
      YOUTUBE_API_KEY: "yt-api-key",
    };
    const res = await worker.fetch(
      new Request("https://worker.test/growth/youtube/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: "ws_1" }),
      }),
      env,
    );
    expect(res.status).toBe(400);
  });
});
