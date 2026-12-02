// TelegramProvider — Telegram Bot API (current: Bot API 10.5, Nov 2026).
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   https://core.telegram.org/bots/api
//   Every call is HTTPS POST/GET to:
//     https://api.telegram.org/bot<token>/METHOD_NAME
//   The bot token goes in the URL path (NOT an Authorization header).
//   All responses are an envelope {ok: true, result: {...}} — and a
//   failed call can still be HTTP 200 with {ok: false, error_code,
//   description}, so the adapter checks the envelope, not just the
//   HTTP status.
//   Methods used:
//     getMe -> {result: {id, is_bot, first_name, username}} (Bot API
//       10.5 returns BotFullInfo — same id/username fields).
//     sendMessage {chat_id, text} — text is 1–4096 characters after
//       entities parsing. Returns the sent Message.
//     sendPhoto {chat_id, photo, caption?} — photo may be a file_id,
//       an HTTP URL (Telegram fetches it), or a multipart upload; max
//       10 MB. Caption is 0–1024 characters.
//     sendVideo {chat_id, video, caption?} — same URL rule as photos.
//     sendMediaGroup {chat_id, media: [{type: "photo"|"video", media,
//       caption?}, …]} — an album of 2–10 items; the caption goes on
//       the first item. Returns an array of Messages.
//   chat_id is the target channel/group/user: "@username" for a public
//   channel, or the numeric id (private channels are negative, usually
//   starting -100).
//
// Auth (no OAuth, no developer app, no review): create a bot with
// @BotFather (/newbot) — it answers with the token. Make the bot an
// admin of the channel with the "Post messages" right. The token does
// NOT expire; /token in @BotFather replaces it if leaked. Anyone with
// the token controls the bot, so it lives in a Worker secret only.
// Rate limits (per the docs/guides): ~1 message/second per chat,
// ~30/second across chats.
//
// Metrics: the Bot API has NO method that reads a channel post's
// views/likes — getMetrics() returns zeros rather than inventing
// numbers (same honesty rule as LinkedIn/TikTok/GBP).
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const TELEGRAM_API_BASE = "https://api.telegram.org";
/** sendMessage text limit (1–4096 chars after entities parsing). */
export const TELEGRAM_TEXT_LIMIT = 4096;
/** Media caption limit (0–1024 chars after entities parsing). */
export const TELEGRAM_CAPTION_LIMIT = 1024;
/** sendMediaGroup holds 2–10 items. */
export const TELEGRAM_MEDIA_GROUP_MIN = 2;
export const TELEGRAM_MEDIA_GROUP_MAX = 10;

export interface TelegramProviderOptions extends BaseProviderOptions {
  /** Bot token from @BotFather. Also accepted as credentials.botToken. */
  botToken?: string;
  /** Target chat: "@channelusername" or a numeric chat id (e.g. -100123…).
   *  Also accepted as credentials.chatId. */
  chatId?: string;
}

interface TelegramMessage {
  message_id?: number;
  chat?: { id?: number | string; title?: string; username?: string };
}

export class TelegramProvider extends BaseProvider {
  private readonly botTokenOption?: string;
  private readonly chatIdOption?: string;

  constructor(options: TelegramProviderOptions = {}) {
    // The base class treats "no accessToken" as demo mode. Telegram has
    // no access token — the bot token IS the credential — so mirror it
    // into accessToken before super() so a configured bot goes live.
    const credentials = { ...options.credentials };
    const botToken = options.botToken ?? credentials.botToken;
    if (botToken && !credentials.accessToken) {
      credentials.accessToken = botToken;
    }
    super(
      "telegram",
      { text: true, image: true, video: true, carousel: true, schedulingNative: false },
      { ...options, credentials },
    );
    this.botTokenOption = botToken;
    this.chatIdOption = options.chatId ?? credentials.chatId;
  }

  /** The bot token (URL path credential — never an Authorization header). */
  get botToken(): string {
    return this.botTokenOption ?? this.credentials.accessToken ?? "demo-token";
  }

  /** The target chat (channel @username or numeric id). */
  get chatId(): string | undefined {
    return this.chatIdOption;
  }

  private methodUrl(method: string): string {
    return `${TELEGRAM_API_BASE}/bot${this.botToken}/${method}`;
  }

  /**
   * One Bot API call. Telegram answers {ok, result} — and a failure can
   * arrive as HTTP 200 with ok:false, so the envelope is checked here
   * (requestJson alone would treat that 200 as success). The raw
   * response is parsed here so the platform's `description` survives
   * on non-2xx failures too.
   */
  private async botCall(method: string, body: Record<string, unknown>): Promise<unknown> {
    const res = await this.http(this.methodUrl(method), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      parsed = { message: text };
    }
    const envelope = parsed as { ok?: boolean; result?: unknown; error_code?: number; description?: string };
    if (!res.ok || envelope.ok === false) {
      throw new HttpFailure(
        envelope.error_code ?? res.status,
        `telegram: ${envelope.description ?? `HTTP ${res.status}`}`,
      );
    }
    return envelope.result;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const res = await this.http(this.methodUrl("getMe"), { method: "GET" });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      parsed = { message: text };
    }
    const envelope = parsed as {
      ok?: boolean;
      result?: { id?: number; first_name?: string; username?: string };
      description?: string;
    };
    if (!res.ok || envelope.ok === false) {
      throw new HttpFailure(res.status, `telegram: ${envelope.description ?? "getMe failed"}`);
    }
    const bot = envelope.result;
    if (!bot?.id) throw new Error("could not resolve the Telegram bot (getMe)");
    return {
      accountId: String(bot.id),
      displayName: bot.username ? `@${bot.username}` : (bot.first_name ?? String(bot.id)),
    };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const chatId = this.chatId;
    if (!chatId) {
      return this.validationResult(
        "no Telegram chat configured — set the channel @username or chat id the bot posts to",
      );
    }
    const media = post.media ?? [];
    const images = media.filter((m) => m.kind === "image");
    const videos = media.filter((m) => m.kind === "video");
    const allMedia = [...images, ...videos];
    if (allMedia.length > TELEGRAM_MEDIA_GROUP_MAX) {
      return this.validationResult(
        `Telegram albums hold at most ${TELEGRAM_MEDIA_GROUP_MAX} items — this post has ${allMedia.length}`,
      );
    }
    const text = post.body.slice(0, TELEGRAM_TEXT_LIMIT);
    const caption = text.slice(0, TELEGRAM_CAPTION_LIMIT);

    let result: unknown;
    if (allMedia.length === 0) {
      result = await this.botCall("sendMessage", { chat_id: chatId, text });
    } else if (allMedia.length === 1) {
      const item = allMedia[0];
      result =
        item.kind === "image"
          ? await this.botCall("sendPhoto", { chat_id: chatId, photo: item.url, caption })
          : await this.botCall("sendVideo", { chat_id: chatId, video: item.url, caption });
    } else {
      // Album: 2–10 items, the caption goes on the first item only.
      result = await this.botCall("sendMediaGroup", {
        chat_id: chatId,
        media: allMedia.map((item, i) => ({
          type: item.kind === "image" ? "photo" : "video",
          media: item.url,
          ...(i === 0 ? { caption } : {}),
        })),
      });
    }
    const message = Array.isArray(result) ? (result[0] as TelegramMessage | undefined) : (result as TelegramMessage);
    const messageId = message?.message_id;
    if (messageId === undefined) throw new Error("Telegram did not return a message id");
    // Captions hold at most 1,024 chars — if the post text is longer,
    // the rest goes out as a follow-up text message (same post).
    if (allMedia.length > 0 && text.length > TELEGRAM_CAPTION_LIMIT) {
      await this.botCall("sendMessage", {
        chat_id: chatId,
        text: text.slice(TELEGRAM_CAPTION_LIMIT),
      });
    }
    return { ok: true, externalId: String(messageId), publishedAt: new Date().toISOString() };
  }

  protected async doGetMetrics(_externalId: string): Promise<ProviderMetrics> {
    // The Bot API exposes no way to read a channel post's views/likes.
    return {
      externalId: _externalId,
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
