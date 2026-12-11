// Provider registry — one place to look up adapters by platform id
// (Phase 2, Prompt 2.1; real adapters registered in Phase 3).
//
// Two registries:
//  - createDefaultRegistry() — MockProvider for every platform (tests,
//    scheduler dry-runs). No real API is ever called.
//  - createRealRegistry() — the eighteen REAL adapters (Facebook, Instagram,
//    YouTube, X, LinkedIn, TikTok, Pinterest, Threads, Bluesky, Reddit,
//    Google Business, Telegram, Tumblr, VK, Mastodon, Vimeo, WooCommerce,
//    Blogger).
//    With no credentials they run in
//    DEMO mode: recorded fixtures only, labelled "ডেমো মোড" in the UI.
//    Pass credentials (server-side only) to go live per platform.

import type { PlatformId, SocialProvider } from "./types";
import { PLATFORM_IDS } from "./types";
import { MockProvider, type MockBehavior } from "./mock";
import { FacebookProvider } from "./facebook";
import { InstagramProvider } from "./instagram";
import { YouTubeProvider } from "./youtube";
import { XProvider } from "./x";
import { LinkedInProvider } from "./linkedin";
import { TikTokProvider } from "./tiktok";
import { PinterestProvider } from "./pinterest";
import { ThreadsProvider } from "./threads";
import { BlueskyProvider } from "./bluesky";
import { RedditProvider } from "./reddit";
import { GoogleBusinessProvider } from "./googleBusiness";
import { TelegramProvider } from "./telegram";
import { TumblrProvider } from "./tumblr";
import { VkProvider } from "./vk";
import { MastodonProvider } from "./mastodon";
import { VimeoProvider } from "./vimeo";
import { WooCommerceProvider } from "./woocommerce";
import { BloggerSocialProvider } from "./blogger";
import type { BaseProviderOptions } from "./base";

export class ProviderRegistry {
  private readonly providers = new Map<PlatformId, SocialProvider>();

  register(provider: SocialProvider): void {
    this.providers.set(provider.id, provider);
  }

  unregister(id: PlatformId): boolean {
    return this.providers.delete(id);
  }

  get(id: PlatformId): SocialProvider | undefined {
    return this.providers.get(id);
  }

  has(id: PlatformId): boolean {
    return this.providers.has(id);
  }

  list(): SocialProvider[] {
    return PLATFORM_IDS.filter((id) => this.providers.has(id)).map(
      (id) => this.providers.get(id) as SocialProvider,
    );
  }

  get ids(): PlatformId[] {
    return this.list().map((p) => p.id);
  }
}

/** A registry with a MockProvider for every platform. `behavior` overrides
 *  apply to all six (tests usually override one platform afterwards). */
export function createDefaultRegistry(
  behavior?: MockBehavior,
): ProviderRegistry {
  const registry = new ProviderRegistry();
  for (const id of PLATFORM_IDS) {
    registry.register(new MockProvider(id, { behavior, latencyMs: 0 }));
  }
  return registry;
}

export interface RealRegistryOptions {
  /** Per-platform options (credentials, demo mode, TikTok mode, …). */
  perPlatform?: Partial<Record<PlatformId, BaseProviderOptions>>;
  /** TikTok publish mode — "inbox" (draft, default) or "direct" (audit). */
  tiktokMode?: "inbox" | "direct";
  /** True only after the user's own TikTok app passed the audit. */
  tiktokAudited?: boolean;
}

/** A registry with the eighteen REAL adapters. Demo mode by default (no
 *  credentials): fixtures only, never a live platform call. */
export function createRealRegistry(
  options: RealRegistryOptions = {},
): ProviderRegistry {
  const registry = new ProviderRegistry();
  const per = options.perPlatform ?? {};
  registry.register(new FacebookProvider(per.facebook ?? {}));
  registry.register(new InstagramProvider(per.instagram ?? {}));
  registry.register(new YouTubeProvider(per.youtube ?? {}));
  registry.register(new XProvider(per.x ?? {}));
  registry.register(new LinkedInProvider(per.linkedin ?? {}));
  registry.register(
    new TikTokProvider({
      ...(per.tiktok ?? {}),
      mode: options.tiktokMode ?? "inbox",
      audited: options.tiktokAudited ?? false,
    }),
  );
  registry.register(new PinterestProvider(per.pinterest ?? {}));
  registry.register(new ThreadsProvider(per.threads ?? {}));
  registry.register(new BlueskyProvider(per.bluesky ?? {}));
  registry.register(new RedditProvider(per.reddit ?? {}));
  registry.register(new GoogleBusinessProvider(per.google_business ?? {}));
  registry.register(new TelegramProvider(per.telegram ?? {}));
  registry.register(new TumblrProvider(per.tumblr ?? {}));
  registry.register(new VkProvider(per.vk ?? {}));
  registry.register(new MastodonProvider(per.mastodon ?? {}));
  registry.register(new VimeoProvider(per.vimeo ?? {}));
  registry.register(new WooCommerceProvider(per.woocommerce ?? {}));
  registry.register(new BloggerSocialProvider(per.blogger ?? {}));
  return registry;
}
