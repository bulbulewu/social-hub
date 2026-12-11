// WooCommerce provider tests.
// Mocked HTTP only; no real store is called. Each test asserts the
// exact endpoint + body the WooCommerce REST API v3 describes
// (developer.woocommerce.com/docs/apis/rest-api/v3/products/ —
// see docs/API_NOTES.md). WooCommerce is a store, not a social
// network: publishing creates/updates a product announcement.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { WooCommerceProvider } from "../woocommerce";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return {
    id,
    postId: `post_${id}`,
    accountId: "acc_1",
    body: "Premium Mug\nHand-made ceramic mug, 350 ml.",
    ...overrides,
  };
}

const IMAGE = { url: "https://example.invalid/mug.jpg", kind: "image" as const, altText: "A ceramic mug" };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };
const STORE = "https://demo.store";
const KEY = "ck_demo_key";
const SECRET = "cs_demo_secret";
const BASIC = `Basic ${btoa(`${KEY}:${SECRET}`)}`;

function live(options: { productId?: string } = {}) {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/products") && req.method === "GET") {
      return cannedResponse(200, [
        { id: 101, name: "Demo Product", permalink: "https://demo.store/product/demo-product/", status: "publish" },
      ]);
    }
    if (req.url.includes("/products/") && req.method === "PUT") {
      const body = (req.jsonBody ?? {}) as { name?: string };
      return cannedResponse(200, {
        id: 101,
        name: body.name ?? "Demo Product",
        permalink: "https://demo.store/product/demo-product/",
        status: "publish",
        total_sales: 0,
      });
    }
    if (req.url.includes("/products") && req.method === "POST") {
      const body = (req.jsonBody ?? {}) as { name?: string };
      return cannedResponse(201, {
        id: 101,
        name: body.name ?? "Demo Product",
        permalink: "https://demo.store/product/demo-product/",
        status: "publish",
        total_sales: 0,
        average_rating: "0.00",
        rating_count: 0,
      });
    }
    return cannedResponse(404, { error: "not mocked" });
  });
  const provider = new WooCommerceProvider({
    http: client,
    storeUrl: STORE,
    consumerKey: KEY,
    consumerSecret: SECRET,
    ...(options.productId ? { productId: options.productId } : {}),
    sleep: async () => {},
  });
  return { provider, requests, client };
}

describe("WooCommerceProvider", () => {
  it("connects by listing products, with Basic auth (key:secret) on the store URL", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("demo.store");
    expect(conn.displayName).toBe("demo.store");
    const list = requests.find((r) => r.url.includes("/products") && r.method === "GET");
    expect(list?.url).toBe(`${STORE}/wp-json/wc/v3/products?per_page=1&status=publish`);
    expect(list?.headers.Authorization).toBe(BASIC);
  });

  it("refuses to connect with no store URL configured (never a hardcoded store)", async () => {
    const { client } = createRecordingClient(() => cannedResponse(404, { error: "not mocked" }));
    const provider = new WooCommerceProvider({
      http: client,
      consumerKey: KEY,
      consumerSecret: SECRET,
      sleep: async () => {},
    });
    expect(provider.storeUrl).toBeUndefined();
    const conn = await provider.connect();
    expect(conn.ok).toBe(false);
    expect(conn.error?.message).toContain("no store URL configured");
  });

  it("creates a new product: POST /products with name/type/status/description/images", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t1", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("101");
    const create = requests.find((r) => r.url.includes("/products") && r.method === "POST");
    expect(create?.url).toBe(`${STORE}/wp-json/wc/v3/products`);
    expect(create?.headers.Authorization).toBe(BASIC);
    const body = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.name).toBe("Premium Mug");
    expect(body.type).toBe("simple");
    expect(body.status).toBe("publish");
    expect(body.description).toBe("Hand-made ceramic mug, 350 ml.");
    expect(body.images).toEqual([{ src: IMAGE.url, alt: "A ceramic mug" }]);
  });

  it("updates an existing product with PUT when a productId is configured", async () => {
    const { provider, requests } = live({ productId: "101" });
    await provider.connect();
    const res = await provider.publish(postInput("t2", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("101");
    const update = requests.find((r) => r.url.includes("/products/101") && r.method === "PUT");
    expect(update?.url).toBe(`${STORE}/wp-json/wc/v3/products/101`);
    const body = JSON.parse((update?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.name).toBe("Premium Mug");
    expect(body.description).toBe("Hand-made ceramic mug, 350 ml.");
    expect(body.images).toEqual([{ src: IMAGE.url, alt: "A ceramic mug" }]);
    // No new-product POST happens in update mode.
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  it("creates a text-only product announcement (name on the first line, rest is the description)", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3"));
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.method === "POST");
    const body = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.name).toBe("Premium Mug");
    expect(body.images).toBeUndefined();
  });

  it("rejects a video attachment (products have no video field)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [VIDEO] }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("rejects an empty body (a product needs a name)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t5", { body: "   " }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("has no OAuth flow — beginOAuth returns null (keys come from the store admin)", () => {
    const { provider } = live();
    expect(provider.beginOAuth("https://example.invalid/callback")).toBeNull();
  });

  it("getMetrics returns zeros — WooCommerce has no social metrics endpoint", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const before = requests.length;
    const metrics = await provider.getMetrics("101");
    expect(metrics.reach).toBe(0);
    expect(metrics.impressions).toBe(0);
    expect(metrics.likes).toBe(0);
    expect(metrics.comments).toBe(0);
    expect(metrics.shares).toBe(0);
    // No HTTP call is made for metrics.
    expect(requests.length).toBe(before);
  });

  it("demo mode creates a product from fixtures with no credentials", async () => {
    const provider = new WooCommerceProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    expect(provider.storeUrl).toBe("https://demo.store");
    await provider.connect();
    const res = await provider.publish(postInput("d1", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("101");
    const metrics = await provider.getMetrics("101");
    expect(metrics.impressions).toBe(0);
  });
});

describe("WooCommerce registry + access", () => {
  it("createRealRegistry registers WooCommerce in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("woocommerce");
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
    const p = registry.get("woocommerce") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags WooCommerce as free and says plainly it is a store, not a social network", () => {
    expect(PROVIDER_ACCESS.woocommerce.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.woocommerce.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.woocommerce.scopes).toEqual([
      "read/write REST API key (Basic auth, no OAuth scopes)",
    ]);
    expect(PROVIDER_ACCESS.woocommerce.gateNote).toContain("NOT a social network");
  });
});
