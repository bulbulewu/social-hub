// Live-connect tests for the 11 Phase 10 platforms.
//
// READ-ONLY verification only: each test calls provider.connect(),
// which resolves the account via the platform's profile endpoint
// (Telegram getMe, Bluesky session, /v2/user/info, …) — it NEVER
// publishes, schedules, or sends anything.
//
// Every test is SKIPPED unless its credentials are present in the
// environment, so the suite passes in CI and locally with no
// credentials configured. Run with credentials from .env, e.g.:
//
//   set -a; source ~/workspace/social-hub/.env
//   pnpm --filter @social-hub/providers test -- live-connect
//
// NEVER print or commit credential values: only the platform name,
// ok/fail and the account display name are logged. The env var names
// below are the canonical ones for these platforms (documented in
// docs/API_NOTES.md); add them to ~/workspace/social-hub/.env
// (gitignored) as each developer app is created.
//
// OAuth platforms need a completed OAuth flow first: their client
// id/secret alone is not enough — connect() needs an access token
// (or a refresh token it can exchange). The authorize URL for that
// flow comes from provider.beginOAuth(redirectUri). Token-based
// platforms (Telegram bot token, Bluesky app password, WooCommerce
// REST key) connect directly with the values below.
import { describe, expect, it } from "vitest";
import { createRealRegistry } from "../registry";
import type { BaseProviderOptions } from "../base";
import type { TelegramProviderOptions } from "../telegram";
import type { BlueskyProviderOptions } from "../bluesky";
import type { TumblrProviderOptions } from "../tumblr";
import type { PinterestProviderOptions } from "../pinterest";
import type { MastodonProviderOptions } from "../mastodon";
import type { VkProviderOptions } from "../vk";
import type { GoogleBusinessProviderOptions } from "../googleBusiness";
import type { RedditProviderOptions } from "../reddit";
import type { WooCommerceProviderOptions } from "../woocommerce";
import type { PlatformId } from "../types";

// The providers package has no @types/node: declare the env access
// this file needs (vitest runs on Node, so process.env exists).
declare const process: { env: Record<string, string | undefined> };

type Env = Record<string, string | undefined>;

/** Per-platform live options, typed with each adapter's own
 *  Options interface (the extra fields live there, not on
 *  BaseProviderOptions). Assignable to RealRegistryOptions'
 *  perPlatform because every Options type extends it. */
export interface LivePerPlatformOptions {
  telegram?: TelegramProviderOptions;
  bluesky?: BlueskyProviderOptions;
  tumblr?: TumblrProviderOptions;
  pinterest?: PinterestProviderOptions;
  mastodon?: MastodonProviderOptions;
  vk?: VkProviderOptions;
  vimeo?: BaseProviderOptions;
  google_business?: GoogleBusinessProviderOptions;
  threads?: BaseProviderOptions;
  reddit?: RedditProviderOptions;
  woocommerce?: WooCommerceProviderOptions;
}

const opt = (v: string | undefined): string | undefined =>
  v && v.trim() !== "" ? v.trim() : undefined;

/** Per-platform live options built from environment variables.
 *  Pure function — unit-tested below with fake values, no network. */
export function liveOptionsFromEnv(env: Env): LivePerPlatformOptions {
  const per: LivePerPlatformOptions = {};

  const telegramToken = opt(env.TELEGRAM_BOT_TOKEN);
  if (telegramToken) {
    per.telegram = {
      botToken: telegramToken,
      chatId: opt(env.TELEGRAM_CHAT_ID),
      credentials: {
        botToken: telegramToken,
        chatId: opt(env.TELEGRAM_CHAT_ID),
      },
    };
  }

  const bskyHandle = opt(env.BLUESKY_HANDLE);
  const bskyPass = opt(env.BLUESKY_APP_PASSWORD);
  if (bskyHandle && bskyPass) {
    per.bluesky = {
      credentials: { handle: bskyHandle, appPassword: bskyPass },
    };
  }

  const tumblrToken = opt(env.TUMBLR_ACCESS_TOKEN);
  if (tumblrToken) {
    per.tumblr = {
      blogId: opt(env.TUMBLR_BLOG_ID),
      credentials: {
        accessToken: tumblrToken,
        refreshToken: opt(env.TUMBLR_REFRESH_TOKEN),
        clientId: opt(env.TUMBLR_CLIENT_ID),
        clientSecret: opt(env.TUMBLR_CLIENT_SECRET),
      },
    };
  }

  const pinToken = opt(env.PINTEREST_ACCESS_TOKEN);
  if (pinToken) {
    per.pinterest = {
      boardId: opt(env.PINTEREST_BOARD_ID),
      credentials: {
        accessToken: pinToken,
        refreshToken: opt(env.PINTEREST_REFRESH_TOKEN),
        clientId: opt(env.PINTEREST_CLIENT_ID),
        clientSecret: opt(env.PINTEREST_CLIENT_SECRET),
      },
    };
  }

  const mastodonInstance = opt(env.MASTODON_INSTANCE);
  const mastodonToken = opt(env.MASTODON_ACCESS_TOKEN);
  if (mastodonInstance && mastodonToken) {
    per.mastodon = {
      instance: mastodonInstance,
      credentials: {
        instance: mastodonInstance,
        accessToken: mastodonToken,
        clientId: opt(env.MASTODON_CLIENT_ID),
        clientSecret: opt(env.MASTODON_CLIENT_SECRET),
      },
    };
  }

  const vkToken = opt(env.VK_ACCESS_TOKEN);
  if (vkToken) {
    per.vk = {
      ownerId: opt(env.VK_OWNER_ID),
      credentials: {
        accessToken: vkToken,
        clientId: opt(env.VK_CLIENT_ID),
        clientSecret: opt(env.VK_CLIENT_SECRET),
      },
    };
  }

  const vimeoToken = opt(env.VIMEO_ACCESS_TOKEN);
  if (vimeoToken) {
    per.vimeo = {
      credentials: {
        accessToken: vimeoToken,
        clientId: opt(env.VIMEO_CLIENT_ID),
        clientSecret: opt(env.VIMEO_CLIENT_SECRET),
      },
    };
  }

  const gbpToken = opt(env.GOOGLE_BUSINESS_ACCESS_TOKEN);
  if (gbpToken) {
    per.google_business = {
      locationName: opt(env.GOOGLE_BUSINESS_LOCATION),
      credentials: {
        accessToken: gbpToken,
        refreshToken: opt(env.GOOGLE_BUSINESS_REFRESH_TOKEN),
        clientId: opt(env.GOOGLE_BUSINESS_CLIENT_ID),
        clientSecret: opt(env.GOOGLE_BUSINESS_CLIENT_SECRET),
      },
    };
  }

  const threadsToken = opt(env.THREADS_ACCESS_TOKEN);
  if (threadsToken) {
    per.threads = {
      credentials: {
        accessToken: threadsToken,
        clientId: opt(env.THREADS_CLIENT_ID),
        // Threads app secret (not the Meta app's main secret).
        clientSecret: opt(env.THREADS_APP_SECRET),
      },
    };
  }

  const redditToken =
    opt(env.REDDIT_ACCESS_TOKEN) ?? opt(env.REDDIT_REFRESH_TOKEN);
  if (redditToken && opt(env.REDDIT_SUBREDDIT)) {
    per.reddit = {
      subreddit: opt(env.REDDIT_SUBREDDIT),
      userAgent: "SocialHub/0.2.0 (live-connect check)",
      credentials: {
        accessToken: opt(env.REDDIT_ACCESS_TOKEN),
        refreshToken: opt(env.REDDIT_REFRESH_TOKEN),
        clientId: opt(env.REDDIT_CLIENT_ID),
        clientSecret: opt(env.REDDIT_CLIENT_SECRET),
      },
    };
  }

  const wooUrl = opt(env.WOOCOMMERCE_STORE_URL);
  const wooKey = opt(env.WOOCOMMERCE_CONSUMER_KEY);
  const wooSecret = opt(env.WOOCOMMERCE_CONSUMER_SECRET);
  if (wooUrl && wooKey && wooSecret) {
    per.woocommerce = {
      storeUrl: wooUrl,
      consumerKey: wooKey,
      consumerSecret: wooSecret,
      productId: opt(env.WOOCOMMERCE_PRODUCT_ID),
      credentials: {
        storeUrl: wooUrl,
        consumerKey: wooKey,
        consumerSecret: wooSecret,
        productId: opt(env.WOOCOMMERCE_PRODUCT_ID),
      },
    };
  }

  return per;
}

const LIVE_PLATFORMS: (keyof LivePerPlatformOptions)[] = [
  "telegram",
  "bluesky",
  "tumblr",
  "pinterest",
  "mastodon",
  "vk",
  "vimeo",
  "google_business",
  "threads",
  "reddit",
  "woocommerce",
];

describe("liveOptionsFromEnv (no network)", () => {
  it("maps Telegram bot token + chat id", () => {
    const per = liveOptionsFromEnv({
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_CHAT_ID: "@chan",
    });
    expect(per.telegram?.credentials?.botToken).toBe("123:abc");
    expect(per.telegram?.credentials?.chatId).toBe("@chan");
    expect(per.bluesky).toBeUndefined();
  });

  it("maps Bluesky handle + app password, and ignores blank values", () => {
    const per = liveOptionsFromEnv({
      BLUESKY_HANDLE: "alice.bsky.social",
      BLUESKY_APP_PASSWORD: "xxxx-xxxx",
      TELEGRAM_BOT_TOKEN: "   ",
    });
    expect(per.bluesky?.credentials?.handle).toBe("alice.bsky.social");
    expect(per.bluesky?.credentials?.appPassword).toBe("xxxx-xxxx");
    expect(per.telegram).toBeUndefined();
  });

  it("maps WooCommerce store + keys, and Mastodon instance + token", () => {
    const per = liveOptionsFromEnv({
      WOOCOMMERCE_STORE_URL: "https://shop.example",
      WOOCOMMERCE_CONSUMER_KEY: "ck_x",
      WOOCOMMERCE_CONSUMER_SECRET: "cs_y",
      MASTODON_INSTANCE: "mastodon.social",
      MASTODON_ACCESS_TOKEN: "tok",
    });
    expect(per.woocommerce?.credentials?.storeUrl).toBe(
      "https://shop.example",
    );
    expect(per.mastodon?.credentials?.instance).toBe("mastodon.social");
    expect(per.reddit).toBeUndefined();
  });

  it("returns empty options when no live credentials are set", () => {
    expect(liveOptionsFromEnv({})).toEqual({});
  });
});

describe("live connect (read-only — skipped without credentials)", () => {
  const per = liveOptionsFromEnv(process.env);

  for (const id of LIVE_PLATFORMS) {
    it.skipIf(!per[id])(
      `${id}: connect() resolves the live account`,
      async () => {
        const registry = createRealRegistry({ perPlatform: per });
        const provider = registry.get(id);
        expect(provider).toBeDefined();
        const conn = await provider!.connect();
        expect(conn.ok).toBe(true);
        // Guard against a false-positive demo connect: a live
        // account id never starts with "demo_".
        expect(conn.accountId).not.toMatch(/^demo_/);
        // Only the display name is logged — never any credential value.
        console.log(`[live-connect] ${id}: ok (${conn.displayName ?? "?"})`);
      },
    );
  }
});
