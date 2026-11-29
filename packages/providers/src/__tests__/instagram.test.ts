// InstagramProvider tests (Phase 3, Prompt 3.1).
// Mocked HTTP only: the container -> poll -> publish flow is asserted
// request by request. No real Meta API is called.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { InstagramProvider } from "../instagram";
import { GRAPH_HOST } from "../facebook";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello Instagram", ...overrides };
}

function liveProvider() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/media_publish")) {
      return cannedResponse(200, { id: "ig_media_9" });
    }
    if (req.url.includes("/media") && req.method === "POST") {
      return cannedResponse(200, { id: "container_9" });
    }
    if (req.url.includes("fields=status_code")) {
      return cannedResponse(200, { id: "container_9", status_code: "FINISHED" });
    }
    if (req.url.includes("/me/accounts")) {
      return cannedResponse(200, { data: [{ id: "page_1", name: "Test Page" }] });
    }
    if (req.url.includes("instagram_business_account")) {
      return cannedResponse(200, { instagram_business_account: { id: "ig_123" } });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new InstagramProvider({
    http: client,
    credentials: { accessToken: "user-token", clientId: "app-id" },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("InstagramProvider", () => {
  it("publishes a Reel: container -> poll FINISHED -> media_publish", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t1", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("ig_media_9");
    const container = requests.find((r) => r.url === `${GRAPH_HOST}/ig_123/media`);
    expect(container?.method).toBe("POST");
    const containerBody = JSON.parse((container?.body as string) ?? "{}") as Record<string, unknown>;
    expect(containerBody.media_type).toBe("REELS");
    expect(containerBody.video_url).toBe("https://example.invalid/reel.mp4");
    const poll = requests.find((r) => r.url.includes("fields=status_code"));
    expect(poll).toBeDefined();
    const publish = requests.find((r) => r.url.includes("/media_publish"));
    expect(JSON.parse((publish?.body as string) ?? "{}").creation_id).toBe("container_9");
  });

  it("publishes a single image container", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t2", { media: [{ url: "https://example.invalid/pic.jpg", kind: "image" }] }),
    );
    expect(res.ok).toBe(true);
    const container = requests.find((r) => r.url === `${GRAPH_HOST}/ig_123/media`);
    const body = JSON.parse((container?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.image_url).toBe("https://example.invalid/pic.jpg");
    expect(body.media_type).toBeUndefined();
  });

  it("publishes a carousel: child containers then a CAROUSEL parent", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t3", {
        media: [
          { url: "https://example.invalid/a.jpg", kind: "image" },
          { url: "https://example.invalid/b.jpg", kind: "image" },
        ],
      }),
    );
    expect(res.ok).toBe(true);
    const containers = requests.filter((r) => r.url === `${GRAPH_HOST}/ig_123/media`);
    expect(containers.length).toBe(3);
    const parent = JSON.parse((containers[2]?.body as string) ?? "{}") as Record<string, unknown>;
    expect(parent.media_type).toBe("CAROUSEL");
    expect(parent.children).toEqual(["container_9", "container_9"]);
  });

  it("rejects text-only posts (Instagram needs media)", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const res = await provider.publish(postInput("t4"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("fails when the container never finishes (ERROR status)", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/media_publish")) return cannedResponse(200, { id: "x" });
      if (req.url.includes("/media")) return cannedResponse(200, { id: "c1" });
      if (req.url.includes("fields=status_code")) return cannedResponse(200, { status_code: "ERROR" });
      if (req.url.includes("/me/accounts")) {
        return cannedResponse(200, { data: [{ id: "page_1", name: "Test Page" }] });
      }
      if (req.url.includes("instagram_business_account")) {
        return cannedResponse(200, { instagram_business_account: { id: "ig_123" } });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "tok", accountId: "ig_123" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(
      postInput("t5", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("ERROR");
  });

  it("demo mode publishes a Reel from fixtures with no credentials", async () => {
    const provider = new InstagramProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(
      postInput("d1", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_instagram_")).toBe(true);
  });
});

describe("InstagramProvider sendDirectMessage (Phase 8)", () => {
  it("sends a DM to POST /{ig-user-id}/messages", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/me/accounts")) {
        return cannedResponse(200, { data: [{ id: "page_1", name: "Test Page" }] });
      }
      if (req.url.includes("instagram_business_account")) {
        return cannedResponse(200, { instagram_business_account: { id: "ig_123" } });
      }
      if (req.url.includes("/messages")) {
        return cannedResponse(200, { recipient_id: "psid_1", message_id: "mid_ig_9" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "user-token", clientId: "app-id" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.sendDirectMessage({
      id: "dm_ig_1",
      accountId: "ig_123",
      recipientId: "psid_1",
      text: "Hi from IG",
    });
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("mid_ig_9");
    const dm = requests.find((r) => r.url.includes("/messages"));
    expect(dm?.url).toBe(`${GRAPH_HOST}/ig_123/messages`);
    const body = JSON.parse((dm?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.messaging_type).toBe("RESPONSE");
  });
});
