// WooCommerceProvider — WooCommerce REST API v3.
//
// NOT a social network — a store. This adapter publishes PRODUCT
// ANNOUNCEMENTS to the user's own WooCommerce store: a new product
// (or an update to an existing product when a product id is
// configured). It is labelled a "commerce announcement" target in
// the UI and the docs, never a social post.
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   https://developer.woocommerce.com/docs/apis/rest-api/v3/products/
//   (current docs; the older reference is
//   https://woocommerce.github.io/woocommerce-rest-api-docs/)
//   Every call goes to the user's OWN store — there is no central
//   WooCommerce host, so the store URL is configurable and is NEVER
//   hardcoded. Endpoints used (all under {store}/wp-json/wc/v3):
//     GET  /products?per_page=1&status=publish — connectivity /
//       credential check at connect time (a list call proves the
//       key works; the account id is the store host).
//     POST /products {name, type: "simple", status: "publish",
//       description, images: [{src, alt}]} -> {id, permalink, …}
//       (201 Created). status "publish" makes the product live in
//       the store immediately; type is always "simple" (variable /
//       grouped / external products are out of scope).
//     PUT  /products/{id} {name, description, images} — update an
//       existing product (only when a productId is configured).
//     GET  /products/{id} -> one product (used by nothing yet —
//       there is no social-metrics endpoint to read).
//   Auth: HTTP Basic over HTTPS with the consumer key + consumer
//   secret (Authorization: Basic base64(ck:cs)); keys are generated
//   in WooCommerce → Settings → Advanced → REST API with Read/Write
//   permissions. There is NO OAuth flow for this API — beginOAuth()
//   returns null and the Settings card shows the key steps instead.
//   Keys do not expire and there is no refresh endpoint.
//   Product fields (per the docs): name, slug, type (simple |
//   grouped | external | variable, default simple), status (draft |
//   pending | private | publish, default publish), description,
//   short_description, regular_price (string), images [{id | src,
//   name, alt}], total_sales + average_rating + rating_count
//   (read-only).
//   Metrics: WooCommerce exposes NO social/reach metrics —
//   getMetrics() returns zeros rather than inventing numbers (same
//   honesty rule as Telegram/GBP). Sales and ratings live in the
//   store dashboard, not in this shape.
//   Free: the REST API ships with WooCommerce itself; no review,
//   no fee, no paid tier.
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const WOOCOMMERCE_API_PATH = "/wp-json/wc/v3";
/** Description guard for the Composer (same guard as Vimeo/YouTube). */
export const WOOCOMMERCE_TEXT_LIMIT = 5000;

export interface WooCommerceProviderOptions extends BaseProviderOptions {
  /** Store base URL, e.g. "https://yourstore.com". Also accepted as
   *  credentials.storeUrl. Never defaults to a real store. */
  storeUrl?: string;
  /** REST API consumer key (ck_…). Also accepted as
   *  credentials.consumerKey. */
  consumerKey?: string;
  /** REST API consumer secret (cs_…). Also accepted as
   *  credentials.consumerSecret. */
  consumerSecret?: string;
  /** Existing product id to update instead of creating a new
   *  product. Also accepted as credentials.productId. */
  productId?: string;
}

function normalizeStoreUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return raw.trim().replace(/\/+$/, "");
}

export class WooCommerceProvider extends BaseProvider {
  private readonly storeUrlOption?: string;
  private readonly consumerKeyOption?: string;
  private readonly consumerSecretOption?: string;
  private readonly productIdOption?: string;

  constructor(options: WooCommerceProviderOptions = {}) {
    // The base class treats "no accessToken" as demo mode. WooCommerce
    // has no access token — the consumer key IS the credential — so
    // mirror it into accessToken before super() so a configured store
    // goes live (same trick as Telegram's bot token).
    const credentials = { ...options.credentials };
    const consumerKey = options.consumerKey ?? credentials.consumerKey;
    if (consumerKey && !credentials.accessToken) {
      credentials.accessToken = consumerKey;
    }
    super(
      "woocommerce",
      { text: true, image: true, video: false, carousel: true, schedulingNative: false },
      { ...options, credentials },
    );
    this.storeUrlOption = normalizeStoreUrl(options.storeUrl ?? credentials.storeUrl);
    this.consumerKeyOption = consumerKey;
    this.consumerSecretOption = options.consumerSecret ?? credentials.consumerSecret;
    this.productIdOption = options.productId ?? credentials.productId;
  }

  /** The store base URL, or "https://demo.store" in demo mode. */
  get storeUrl(): string | undefined {
    return this.storeUrlOption ?? (this.demoMode ? "https://demo.store" : undefined);
  }

  /** The product id updates go to (when configured), else new products. */
  get productId(): string | undefined {
    return this.productIdOption;
  }

  private apiBase(): string {
    const storeUrl = this.storeUrl;
    if (!storeUrl) {
      throw new Error(
        "woocommerce: no store URL configured — set your WooCommerce store URL (e.g. https://yourstore.com)",
      );
    }
    return `${storeUrl}${WOOCOMMERCE_API_PATH}`;
  }

  /** WooCommerce REST API auth: Basic base64(consumer_key:secret). */
  private wcHeaders(): Record<string, string> {
    const key = this.consumerKeyOption;
    const secret = this.consumerSecretOption;
    if (key && secret) {
      return { Authorization: `Basic ${btoa(`${key}:${secret}`)}` };
    }
    return this.authHeaders();
  }

  /**
   * WooCommerce REST API keys do not expire and there is no refresh
   * endpoint — a revoked key is replaced in the store admin.
   * Refresh is therefore a no-op returning a far-future expiry.
   */
  protected override async doRefreshToken(): Promise<string> {
    return new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    // A list call proves the store URL + key work. WooCommerce has no
    // "who am I" endpoint, so the store host IS the account identity.
    await this.requestJson(`${this.apiBase()}/products?per_page=1&status=publish`, {
      headers: this.wcHeaders(),
    });
    const host = new URL(this.storeUrl as string).host;
    return { accountId: host, displayName: host };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const media = post.media ?? [];
    const videos = media.filter((m) => m.kind === "video");
    if (videos.length > 0) {
      return this.validationResult(
        "WooCommerce products have no video field — attach images only (or none) for a product announcement",
      );
    }
    const lines = post.body.split("\n").map((l) => l.trim());
    const name = lines[0] ?? "";
    if (!name) {
      return this.validationResult("a product announcement needs a product name on the first line");
    }
    const description = lines.slice(1).join("\n").trim().slice(0, WOOCOMMERCE_TEXT_LIMIT);
    const images = media
      .filter((m) => m.kind === "image")
      .map((m) => ({ src: m.url, ...(m.altText ? { alt: m.altText } : {}) }));

    if (this.productIdOption) {
      // Product UPDATE announcement: rewrite the existing product.
      const { body } = await this.requestJson(
        `${this.apiBase()}/products/${encodeURIComponent(this.productIdOption)}`,
        {
          method: "PUT",
          headers: this.wcHeaders(),
          body: { name, description, ...(images.length > 0 ? { images } : {}) },
        },
      );
      const id = (body as { id?: number }).id;
      if (id === undefined) throw new Error("WooCommerce did not return a product id");
      return { ok: true, externalId: String(id), publishedAt: new Date().toISOString() };
    }

    // New product announcement: a simple product, published live.
    const { body } = await this.requestJson(`${this.apiBase()}/products`, {
      method: "POST",
      headers: this.wcHeaders(),
      body: {
        name,
        type: "simple",
        status: "publish",
        description,
        ...(images.length > 0 ? { images } : {}),
      },
    });
    const id = (body as { id?: number }).id;
    if (id === undefined) throw new Error("WooCommerce did not return a product id");
    return { ok: true, externalId: String(id), publishedAt: new Date().toISOString() };
  }

  protected async doGetMetrics(_externalId: string): Promise<ProviderMetrics> {
    // WooCommerce exposes no social/reach metrics for a product
    // (total_sales / ratings live in the store dashboard, not in a
    // per-post metrics shape) — zeros, never invented numbers.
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
