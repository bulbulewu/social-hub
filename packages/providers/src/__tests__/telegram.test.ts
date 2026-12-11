// Telegram provider tests.
// Mocked HTTP only; no real Telegram call is made. Each test asserts
// the exact endpoint + body the official Bot API describes
// (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { TelegramProvider } from "../telegram";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };
const BOT_TOKEN = "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11";
const CHAT_ID = "@demo_channel";

function live() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/getMe")) {
      return cannedResponse(200, {
        ok: true,
        result: { id: 123456789, is_bot: true, first_name: "Demo Bot", username: "demo_bot" },
      });
    }
    if (req.url.includes("/sendMessage")) {
      return cannedResponse(200, {
        ok: true,
        result: { message_id: 101, chat: { id: -1001234567890, title: "Demo Channel", type: "channel" } },
      });
    }
    if (req.url.includes("/sendPhoto")) {
      return cannedResponse(200, {
        ok: true,
        result: { message_id: 102, chat: { id: -1001234567890, title: "Demo Channel", type: "channel" } },
      });
    }
    if (req.url.includes("/sendVideo")) {
      return cannedResponse(200, {
        ok: true,
        result: { message_id: 103, chat: { id: -1001234567890, title: "Demo Channel", type: "channel" } },
      });
    }
    if (req.url.includes("/sendMediaGroup")) {
      return cannedResponse(200, {
        ok: true,
        result: [
          { message_id: 104, chat: { id: -1001234567890, title: "Demo Channel", type: "channel" } },
          { message_id: 105, chat: { id: -1001234567890, title: "Demo Channel", type: "channel" } },
        ],
      });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new TelegramProvider({
    http: client,
    botToken: BOT_TOKEN,
    chatId: CHAT_ID,
    sleep: async () => {},
  });
  return { provider, requests, client };
}

describe("TelegramProvider", () => {
  it("resolves the bot via getMe, with the token in the URL path (no Authorization header)", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("123456789");
    expect(conn.displayName).toBe("@demo_bot");
    const getMe = requests.find((r) => r.url.includes("/getMe"));
    expect(getMe?.url).toBe(`https://api.telegram.org/bot${BOT_TOKEN}/getMe`);
    expect(getMe?.headers.Authorization).toBeUndefined();
  });

  it("sends text via POST /bot<token>/sendMessage with chat_id + text", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("101");
    const send = requests.find((r) => r.url.includes("/sendMessage"));
    expect(send?.url).toBe(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`);
    const body = JSON.parse((send?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.chat_id).toBe(CHAT_ID);
    expect(body.text).toBe("Hello world");
  });

  it("sends a photo via sendPhoto with the URL + caption", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t2", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("102");
    const send = requests.find((r) => r.url.includes("/sendPhoto"));
    const body = JSON.parse((send?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.chat_id).toBe(CHAT_ID);
    expect(body.photo).toBe(IMAGE.url);
    expect(body.caption).toBe("Hello world");
  });

  it("sends a video via sendVideo", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("103");
    const send = requests.find((r) => r.url.includes("/sendVideo"));
    const body = JSON.parse((send?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.video).toBe(VIDEO.url);
  });

  it("sends 2–10 items as one album via sendMediaGroup, caption on the first item only", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const media = [
      { url: "https://example.invalid/pic1.jpg", kind: "image" as const },
      { url: "https://example.invalid/pic2.jpg", kind: "image" as const },
      { url: "https://example.invalid/clip.mp4", kind: "video" as const },
    ];
    const res = await provider.publish(postInput("t4", { media }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("104"); // first message of the album
    const send = requests.find((r) => r.url.includes("/sendMediaGroup"));
    const body = JSON.parse((send?.body as string) ?? "{}") as {
      media?: { type?: string; media?: string; caption?: string }[];
    };
    expect(body.media).toHaveLength(3);
    expect(body.media?.[0]).toEqual({ type: "photo", media: media[0].url, caption: "Hello world" });
    expect(body.media?.[1]).toEqual({ type: "photo", media: media[1].url });
    expect(body.media?.[2]).toEqual({ type: "video", media: media[2].url });
  });

  it("rejects more than 10 media items (album max)", async () => {
    const { provider } = live();
    await provider.connect();
    const media = Array.from({ length: 11 }, (_, n) => ({
      url: `https://example.invalid/pic${n}.jpg`,
      kind: "image" as const,
    }));
    const res = await provider.publish(postInput("t5", { media }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("refuses to publish with no chat configured", async () => {
    const provider = new TelegramProvider({
      http: live().client,
      botToken: BOT_TOKEN,
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t6"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("splits text over the 1,024-char caption limit: media caption + follow-up message", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const longText = "x".repeat(1500);
    const res = await provider.publish(postInput("t7", { body: longText, media: [IMAGE] }));
    expect(res.ok).toBe(true);
    const photo = requests.find((r) => r.url.includes("/sendPhoto"));
    const photoBody = JSON.parse((photo?.body as string) ?? "{}") as Record<string, unknown>;
    expect((photoBody.caption as string).length).toBe(1024);
    const followUp = requests.filter((r) => r.url.includes("/sendMessage"));
    expect(followUp).toHaveLength(1);
    const followBody = JSON.parse((followUp[0]?.body as string) ?? "{}") as Record<string, unknown>;
    expect((followBody.text as string).length).toBe(1500 - 1024);
  });

  it("surfaces a Telegram failure envelope (HTTP 200, ok:false) instead of pretending success", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/getMe")) {
        return cannedResponse(200, {
          ok: true,
          result: { id: 123456789, is_bot: true, first_name: "Demo Bot", username: "demo_bot" },
        });
      }
      if (req.url.includes("/sendMessage")) {
        return cannedResponse(200, {
          ok: false,
          error_code: 403,
          description: "Forbidden: bot was blocked by the user",
        });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new TelegramProvider({
      http: client,
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t8"));
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("Forbidden: bot was blocked by the user");
  });

  it("demo mode posts from fixtures with no credentials", async () => {
    const provider = new TelegramProvider({ chatId: CHAT_ID, sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const text = await provider.publish(postInput("d1"));
    expect(text.ok).toBe(true);
    expect(text.externalId).toBe("101");
    const photo = await provider.publish(postInput("d2", { media: [IMAGE] }));
    expect(photo.ok).toBe(true);
    expect(photo.externalId).toBe("102");
    const album = await provider.publish(
      postInput("d3", { media: [IMAGE, { url: "https://example.invalid/pic2.jpg", kind: "image" as const }] }),
    );
    expect(album.ok).toBe(true);
    expect(album.externalId).toBe("104");
    const metrics = await provider.getMetrics("101");
    expect(metrics.impressions).toBe(0);
  });
});

describe("Telegram registry + access", () => {
  it("createRealRegistry registers Telegram in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("telegram");
    expect(registry.ids).toEqual([
      "facebook",
      "instagram",
      "youtube",
      "tiktok",
      "x",
      "linkedin",
      "pinterest",
      "threads",
      "bluesky",
      "reddit",
      "google_business",
      "telegram",
      "tumblr",
      "vk",
      "mastodon",
      "vimeo",
      "woocommerce",
      "blogger",
    ]);
    const p = registry.get("telegram") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Telegram as free (bot token, no OAuth, no review)", () => {
    expect(PROVIDER_ACCESS.telegram.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.telegram.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.telegram.scopes).toEqual(["bot-token (no OAuth scopes)"]);
    expect(PROVIDER_ACCESS.telegram.setupPortal).toContain("BotFather");
  });
});
