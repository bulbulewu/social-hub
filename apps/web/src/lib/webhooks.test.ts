// Outbound webhooks — web data layer (Phase 11). Demo store +
// live store with a fake Supabase client; every receiver is a
// mocked fetch, so no real webhook ever leaves this test.
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createDemoWebhooksStore,
  createLiveWebhooksStore,
  isValidWebhookUrl,
} from "./webhooks";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

function stubFetch(status: number) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe("isValidWebhookUrl", () => {
  it("accepts http/https URLs and rejects the rest", () => {
    expect(isValidWebhookUrl("https://example.com/hook")).toBe(true);
    expect(isValidWebhookUrl("http://localhost:3000/hook")).toBe(true);
    expect(isValidWebhookUrl("ftp://example.com/hook")).toBe(false);
    expect(isValidWebhookUrl("not a url")).toBe(false);
    expect(isValidWebhookUrl("")).toBe(false);
  });
});

describe("demo store", () => {
  it("creates a subscription, shows the secret once, and never lists it", async () => {
    const storage = new MemoryStorage();
    const store = createDemoWebhooksStore(storage);
    const { subscription, secret } = await store.createSubscription("ws_1", "https://example.invalid/hook", [
      "post.published",
    ]);
    expect(secret.startsWith("whsec_")).toBe(true);
    const listed = await store.listSubscriptions("ws_1");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toEqual(subscription);
    expect("secret" in (listed[0] as unknown as Record<string, unknown>)).toBe(false);
    expect("signingSecret" in (listed[0] as unknown as Record<string, unknown>)).toBe(false);
    expect(await store.listSubscriptions("ws_other")).toHaveLength(0);
  });

  it("updates, disables and deletes subscriptions", async () => {
    const storage = new MemoryStorage();
    const store = createDemoWebhooksStore(storage);
    const { subscription } = await store.createSubscription("ws_1", "https://example.invalid/a", ["post.failed"]);
    await store.updateSubscription(subscription.id, { enabled: false });
    const [row] = await store.listSubscriptions("ws_1");
    expect(row.enabled).toBe(false);
    await store.updateSubscription(subscription.id, {
      url: "https://example.invalid/b",
      events: ["post.published", "inbox.message_received"],
    });
    const [row2] = await store.listSubscriptions("ws_1");
    expect(row2.url).toBe("https://example.invalid/b");
    expect(row2.events).toEqual(["post.published", "inbox.message_received"]);
    await store.deleteSubscription(subscription.id);
    expect(await store.listSubscriptions("ws_1")).toHaveLength(0);
  });

  it("test send delivers a signed test event and logs it", async () => {
    const storage = new MemoryStorage();
    const { fn, calls } = stubFetch(200);
    const store = createDemoWebhooksStore(storage, { fetchImpl: fn });
    const { subscription } = await store.createSubscription("ws_1", "https://example.invalid/hook", [
      "post.published",
    ]);
    const result = await store.testSend("ws_1", subscription.id);
    expect(result).toMatchObject({ ok: true, httpStatus: 200, attempts: 1 });
    expect(calls).toHaveLength(1);
    const headers = calls[0].init!.headers as Record<string, string>;
    expect(headers["X-Social-Hub-Event"]).toBe("webhook.test");
    expect(headers["X-Social-Hub-Signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    const deliveries = await store.listDeliveries(subscription.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      event: "webhook.test",
      httpStatus: 200,
      attempts: 1,
      deliveredAt: expect.any(String),
    });
  });

  it("test send logs a failing receiver after retries", async () => {
    const storage = new MemoryStorage();
    const { fn, calls } = stubFetch(500);
    const store = createDemoWebhooksStore(storage, { fetchImpl: fn });
    const { subscription } = await store.createSubscription("ws_1", "https://example.invalid/hook", [
      "post.published",
    ]);
    const result = await store.testSend("ws_1", subscription.id);
    expect(result.ok).toBe(false);
    expect(result.httpStatus).toBe(500);
    expect(result.attempts).toBe(3);
    expect(calls).toHaveLength(3);
    const deliveries = await store.listDeliveries(subscription.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].deliveredAt).toBeNull();
    expect(deliveries[0].error).toContain("500");
  });
});

describe("live store", () => {
  function fakeClient(capture: { insertBody?: unknown; selectColumns?: string }) {
    const chain: Record<string, unknown> = {};
    chain.from = vi.fn((_table: string) => chain);
    chain.select = vi.fn((cols: string) => {
      capture.selectColumns = cols;
      return chain;
    });
    chain.eq = vi.fn(() => chain);
    chain.order = vi.fn(() => chain);
    chain.limit = vi.fn(() => chain);
    chain.single = vi.fn(async () => ({
      data: {
        id: "sub_1",
        workspace_id: "ws_1",
        url: "https://example.invalid/hook",
        events: ["post.published"],
        enabled: true,
        created_at: "2026-12-03T10:00:00Z",
      },
      error: null,
    }));
    chain.insert = vi.fn((body: unknown) => {
      capture.insertBody = body;
      return chain;
    });
    chain.update = vi.fn(() => chain);
    chain.delete = vi.fn(() => chain);
    // list queries resolve to the chain itself (awaitable thenable).
    (chain as unknown as { then: unknown }).then = (
      resolve: (v: { data: unknown[]; error: null }) => void,
    ) => resolve({ data: [], error: null });
    const client = {
      ...chain,
      auth: { getSession: async () => ({ data: { session: { access_token: "jwt_1" } } }) },
    };
    return client as unknown as SupabaseClient;
  }

  it("lists subscriptions without ever selecting signing_secret", async () => {
    const capture: { selectColumns?: string } = {};
    const store = createLiveWebhooksStore(fakeClient(capture));
    await store.listSubscriptions("ws_1");
    expect(capture.selectColumns).toBe("id,workspace_id,url,events,enabled,created_at");
    expect(capture.selectColumns).not.toContain("signing_secret");
  });

  it("create inserts a generated secret and returns it for the one-time display", async () => {
    const capture: { insertBody?: unknown } = {};
    const store = createLiveWebhooksStore(fakeClient(capture));
    const { subscription, secret } = await store.createSubscription("ws_1", "https://example.invalid/hook", [
      "post.published",
    ]);
    const body = capture.insertBody as Record<string, unknown>;
    expect(typeof body.signing_secret).toBe("string");
    expect(String(body.signing_secret).startsWith("whsec_")).toBe(true);
    expect(secret).toBe(body.signing_secret);
    expect(subscription.id).toBe("sub_1");
  });

  it("test send POSTs to the Worker with the user's JWT", async () => {
    const { fn, calls } = stubFetch(200);
    // The worker answers with its own JSON body.
    const workerFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, httpStatus: 200, attempts: 1 }),
      };
    }) as unknown as typeof fetch;
    void fn;
    const store = createLiveWebhooksStore(fakeClient({}), {
      workerUrl: "https://worker.invalid",
      fetchImpl: workerFetch,
    });
    const result = await store.testSend("ws_1", "sub_1");
    expect(result).toEqual({ ok: true, httpStatus: 200, attempts: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://worker.invalid/webhooks/test");
    const headers = calls[0].init!.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer jwt_1");
    expect(JSON.parse(calls[0].init!.body as string)).toEqual({
      subscriptionId: "sub_1",
      workspaceId: "ws_1",
    });
  });
});
