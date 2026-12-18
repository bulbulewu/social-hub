// First comment (Phase C, v0.5.0) — mocked HTTP only, exact
// endpoint/body asserted per platform. No real API is called.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { FacebookProvider, GRAPH_HOST } from "../facebook";
import { InstagramProvider } from "../instagram";
import { YouTubeProvider } from "../youtube";
import { LinkedInProvider } from "../linkedin";
import { supportsFirstComment, FIRST_COMMENT_PLATFORMS } from "../types";

describe("supportsFirstComment", () => {
  it("is true only for facebook/instagram/youtube/linkedin", () => {
    expect([...FIRST_COMMENT_PLATFORMS]).toEqual([
      "facebook",
      "instagram",
      "youtube",
      "linkedin",
    ]);
    for (const p of ["facebook", "instagram", "youtube", "linkedin"]) {
      expect(supportsFirstComment(p)).toBe(true);
    }
    for (const p of ["tiktok", "x", "telegram", "threads", "bluesky", "reddit"]) {
      expect(supportsFirstComment(p)).toBe(false);
    }
  });
});

describe("FacebookProvider.postFirstComment", () => {
  it("POSTs /{post-id}/comments with the message, idempotent on id", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/page_1?fields=id,name")) {
        return cannedResponse(200, { id: "page_1", name: "Page" });
      }
      if (req.url.includes("/comments")) return cannedResponse(200, { id: "c_1" });
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "page-token", accountId: "page_1" },
      sleep: async () => {},
    });
    await provider.connect();
    const input = { id: "target_1", externalId: "page_1_post_9", text: "#tag" };
    const res = await provider.postFirstComment(input);
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("c_1");
    const call = requests.find((r) => r.url.includes("/comments"));
    expect(call?.method).toBe("POST");
    expect(call?.url).toBe(`${GRAPH_HOST}/page_1_post_9/comments`);
    expect(JSON.parse((call?.body as string) ?? "{}").message).toBe("#tag");
    // Idempotent: same key returns the cached result, no second call.
    const again = await provider.postFirstComment(input);
    expect(again.externalId).toBe("c_1");
    expect(requests.filter((r) => r.url.includes("/comments"))).toHaveLength(1);
  });

  it("maps a permission failure to an honest error (never fake success)", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/page_1?fields=id,name")) {
        return cannedResponse(200, { id: "page_1", name: "Page" });
      }
      return cannedResponse(403, {
        error: { message: "(#200) Permissions error", code: 200 },
      });
    });
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "page-token", accountId: "page_1" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.postFirstComment({
      id: "t2",
      externalId: "p9",
      text: "hi",
    });
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("Permissions");
  });
});

describe("InstagramProvider.postFirstComment", () => {
  it("POSTs /{media-id}/comments", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/ig_1?fields=id,username")) {
        return cannedResponse(200, { id: "ig_1", username: "page" });
      }
      if (req.url.includes("/comments")) return cannedResponse(200, { id: "ig_c1" });
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "ig-token", accountId: "ig_1" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.postFirstComment({
      id: "t1",
      externalId: "media_9",
      text: "#ig",
    });
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("ig_c1");
    const call = requests.find((r) => r.url.includes("/comments"));
    expect(call?.url).toBe(`${GRAPH_HOST}/media_9/comments`);
    expect(JSON.parse((call?.body as string) ?? "{}").message).toBe("#ig");
  });
});

describe("YouTubeProvider.postFirstComment", () => {
  it("POSTs commentThreads.insert with videoId + textOriginal", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/channels?part=snippet&mine=true")) {
        return cannedResponse(200, {
          items: [{ id: "chan_1", snippet: { title: "Chan" } }],
        });
      }
      if (req.url.includes("/commentThreads")) {
        return cannedResponse(200, { id: "thread_1" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new YouTubeProvider({
      http: client,
      credentials: { accessToken: "yt-token", accountId: "chan_1" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.postFirstComment({
      id: "t1",
      externalId: "video_9",
      text: "first!",
    });
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("thread_1");
    const call = requests.find((r) => r.url.includes("/commentThreads"));
    expect(call?.url).toContain("commentThreads?part=snippet");
    const body = JSON.parse((call?.body as string) ?? "{}") as {
      snippet: { videoId: string; topLevelComment: { snippet: { textOriginal: string } } };
    };
    expect(body.snippet.videoId).toBe("video_9");
    expect(body.snippet.topLevelComment.snippet.textOriginal).toBe("first!");
  });

  it("beginOAuth asks for the force-ssl scope (first comment)", () => {
    const provider = new YouTubeProvider({
      credentials: { accessToken: "t", clientId: "cid" },
    });
    const url = provider.beginOAuth("https://example.invalid/cb");
    expect(decodeURIComponent(url ?? "")).toContain("youtube.force-ssl");
  });
});

describe("LinkedInProvider.postFirstComment", () => {
  it("POSTs /rest/socialActions/{urn}/comments as the member", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/v2/userinfo")) {
        return cannedResponse(200, { sub: "member1", name: "Member" });
      }
      if (req.url.includes("/socialActions/")) {
        return cannedResponse(201, { id: "urn:li:comment:1" });
      }
      return cannedResponse(404, { message: "not mocked" });
    });
    const provider = new LinkedInProvider({
      http: client,
      credentials: { accessToken: "li-token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.postFirstComment({
      id: "t1",
      externalId: "urn:li:share:123",
      text: "first",
    });
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("urn:li:comment:1");
    const call = requests.find((r) => r.url.includes("/socialActions/"));
    expect(call?.url).toBe(
      "https://api.linkedin.com/rest/socialActions/urn%3Ali%3Ashare%3A123/comments",
    );
    const body = JSON.parse((call?.body as string) ?? "{}") as {
      actor: string;
      message: { text: string };
    };
    expect(body.actor).toBe("urn:li:person:member1");
    expect(body.message.text).toBe("first");
  });
});
