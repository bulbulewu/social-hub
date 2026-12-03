// Outbound webhooks (Phase 11) — signature, delivery, retry,
// event filtering. All receivers are mocked fetch stubs; no real
// HTTP ever leaves this test.
import { describe, expect, it, vi } from "vitest";
import {
  WEBHOOK_EVENTS,
  buildWebhookBody,
  createWebhookNotifier,
  deliverWebhook,
  dispatchWebhooks,
  generateWebhookSecret,
  isWebhookEvent,
  signWebhookPayload,
  verifyWebhookSignature,
  type WebhookDeliveryInput,
  type WebhookStore,
  type WebhookSubscription,
} from "../webhooks";

const NOW = new Date("2026-12-03T10:00:00Z");

function sub(overrides: Partial<WebhookSubscription> = {}): WebhookSubscription {
  return {
    id: "sub_1",
    workspaceId: "ws_1",
    url: "https://example.invalid/hook",
    events: ["post.published", "post.failed", "inbox.message_received"],
    signingSecret: "whsec_test_secret",
    enabled: true,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}

type StubResponse = { ok: boolean; status: number };
function stubFetch(responses: (StubResponse | Error)[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  let i = 0;
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = responses[Math.min(i, responses.length - 1)] as StubResponse | Error;
    i += 1;
    if (next instanceof Error) throw next;
    return next as StubResponse;
  }) as unknown as typeof fetch;
  return { fn, calls, attempts: () => i };
}

describe("generateWebhookSecret", () => {
  it("is whsec_ prefixed and unique per call", () => {
    const a = generateWebhookSecret();
    const b = generateWebhookSecret();
    expect(a.startsWith("whsec_")).toBe(true);
    expect(a.length).toBeGreaterThan(20);
    expect(a).not.toBe(b);
  });
});

describe("sign / verify", () => {
  it("round-trips: a signature made here verifies here", async () => {
    const body = JSON.stringify(buildWebhookBody("post.published", { postId: "p1" }, NOW.toISOString()));
    const ts = Math.floor(NOW.getTime() / 1000);
    const sig = await signWebhookPayload("secret", body);
    expect(sig.startsWith("sha256=")).toBe(true);
    await expect(
      verifyWebhookSignature("secret", body, ts, sig, { now: NOW }),
    ).resolves.toBe(true);
  });

  it("rejects a tampered body, a wrong secret, and a missing prefix", async () => {
    const body = JSON.stringify(buildWebhookBody("post.published", { postId: "p1" }, NOW.toISOString()));
    const ts = Math.floor(NOW.getTime() / 1000);
    const sig = await signWebhookPayload("secret", body);
    await expect(
      verifyWebhookSignature("secret", body + " ", ts, sig, { now: NOW }),
    ).resolves.toBe(false);
    await expect(
      verifyWebhookSignature("other", body, ts, sig, { now: NOW }),
    ).resolves.toBe(false);
    await expect(
      verifyWebhookSignature("secret", body, ts, sig.replace("sha256=", ""), { now: NOW }),
    ).resolves.toBe(false);
    await expect(
      verifyWebhookSignature("secret", body, ts, null, { now: NOW }),
    ).resolves.toBe(false);
  });

  it("rejects a stale timestamp (replay guard)", async () => {
    const body = JSON.stringify(buildWebhookBody("post.published", { postId: "p1" }, NOW.toISOString()));
    const sig = await signWebhookPayload("secret", body);
    const oldTs = Math.floor(NOW.getTime() / 1000) - 3600;
    await expect(
      verifyWebhookSignature("secret", body, oldTs, sig, { now: NOW }),
    ).resolves.toBe(false);
  });
});

describe("isWebhookEvent", () => {
  it("accepts the three real events and nothing else", () => {
    for (const e of WEBHOOK_EVENTS) expect(isWebhookEvent(e)).toBe(true);
    expect(isWebhookEvent("webhook.test")).toBe(false);
    expect(isWebhookEvent("post.deleted")).toBe(false);
    expect(isWebhookEvent(null)).toBe(false);
  });
});

describe("deliverWebhook", () => {
  const data = { postId: "p1" };

  it("POSTs a signed JSON body with the event headers", async () => {
    const { fn, calls } = stubFetch([{ ok: true, status: 200 }]);
    const result = await deliverWebhook(sub(), "post.published", data, {
      fetchImpl: fn,
      sleep: async () => {},
      now: () => NOW,
    });
    expect(result).toEqual({ ok: true, status: 200, attempts: 1, deliveredAt: NOW.toISOString() });
    expect(calls).toHaveLength(1);
    const init = calls[0].init!;
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Social-Hub-Event"]).toBe("post.published");
    expect(headers["X-Social-Hub-Timestamp"]).toBe(String(Math.floor(NOW.getTime() / 1000)));
    expect(headers["X-Social-Hub-Signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    const body = init.body as string;
    // The signature on the wire verifies against the body on the wire.
    await expect(
      verifyWebhookSignature("whsec_test_secret", body, headers["X-Social-Hub-Timestamp"], headers["X-Social-Hub-Signature"], { now: NOW }),
    ).resolves.toBe(true);
    expect(JSON.parse(body)).toEqual({
      event: "post.published",
      deliveredAt: NOW.toISOString(),
      data,
    });
  });

  it("retries a 500 then succeeds, and does not retry a 400", async () => {
    const retry = stubFetch([{ ok: false, status: 500 }, { ok: true, status: 200 }]);
    const ok = await deliverWebhook(sub(), "post.published", data, {
      fetchImpl: retry.fn,
      sleep: async () => {},
      now: () => NOW,
    });
    expect(ok.ok).toBe(true);
    expect(ok.attempts).toBe(2);

    const bad = stubFetch([{ ok: false, status: 400 }, { ok: true, status: 200 }]);
    const failed = await deliverWebhook(sub(), "post.published", data, {
      fetchImpl: bad.fn,
      sleep: async () => {},
      now: () => NOW,
    });
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe(400);
    expect(failed.attempts).toBe(1);
    expect(bad.attempts()).toBe(1);
  });

  it("retries network errors up to maxAttempts, then reports failure", async () => {
    const net = stubFetch([new Error("ECONNREFUSED")]);
    const result = await deliverWebhook(sub(), "post.failed", data, {
      fetchImpl: net.fn,
      sleep: async () => {},
      now: () => NOW,
      maxAttempts: 3,
      baseDelayMs: 1,
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBeNull();
    expect(result.attempts).toBe(3);
    expect(result.error).toContain("ECONNREFUSED");
    expect(net.attempts()).toBe(3);
  });

  it("backs off exponentially between attempts", async () => {
    const delays: number[] = [];
    const net = stubFetch([new Error("down")]);
    await deliverWebhook(sub(), "post.failed", data, {
      fetchImpl: net.fn,
      sleep: async (ms) => {
        delays.push(ms);
      },
      now: () => NOW,
      maxAttempts: 3,
      baseDelayMs: 100,
    });
    expect(delays).toEqual([100, 200]);
  });
});

describe("dispatchWebhooks", () => {
  const recordDelivery = vi.fn(async (_d: WebhookDeliveryInput) => {});

  it("only delivers to enabled subscriptions that opted into the event", async () => {
    const { fn, calls } = stubFetch([{ ok: true, status: 200 }]);
    recordDelivery.mockClear();
    const subs = [
      sub({ id: "yes", events: ["post.published"] }),
      sub({ id: "wrong-event", url: "https://example.invalid/other", events: ["post.failed"] }),
      sub({ id: "disabled", url: "https://example.invalid/off", enabled: false }),
    ];
    const summary = await dispatchWebhooks(subs, "post.published", { postId: "p1" }, {
      fetchImpl: fn,
      sleep: async () => {},
      now: () => NOW,
      recordDelivery,
    });
    expect(summary).toEqual({ attempted: 1, delivered: 1, failed: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://example.invalid/hook");
    expect(recordDelivery).toHaveBeenCalledTimes(1);
    expect(recordDelivery.mock.calls[0][0]).toMatchObject({
      subscriptionId: "yes",
      event: "post.published",
      httpStatus: 200,
      attempts: 1,
      deliveredAt: NOW.toISOString(),
    });
  });

  it("logs a failed delivery and keeps delivering to the next subscription", async () => {
    const { fn } = stubFetch([
      { ok: false, status: 500 },
      { ok: false, status: 500 },
      { ok: false, status: 500 },
      { ok: true, status: 200 },
    ]);
    recordDelivery.mockClear();
    const subs = [
      sub({ id: "down", url: "https://example.invalid/down" }),
      sub({ id: "up", url: "https://example.invalid/up" }),
    ];
    const summary = await dispatchWebhooks(subs, "inbox.message_received", { messageId: "m1" }, {
      fetchImpl: fn,
      sleep: async () => {},
      now: () => NOW,
      recordDelivery,
    });
    expect(summary).toEqual({ attempted: 2, delivered: 1, failed: 1 });
    expect(recordDelivery).toHaveBeenCalledTimes(2);
    expect(recordDelivery.mock.calls[0][0]).toMatchObject({
      subscriptionId: "down",
      httpStatus: 500,
      attempts: 3,
      deliveredAt: null,
    });
    expect(recordDelivery.mock.calls[0][0].error).toContain("500");
  });

  it("never throws when the log write itself fails", async () => {
    const { fn } = stubFetch([{ ok: true, status: 200 }]);
    const summary = await dispatchWebhooks([sub()], "post.published", {}, {
      fetchImpl: fn,
      sleep: async () => {},
      now: () => NOW,
      recordDelivery: async () => {
        throw new Error("log down");
      },
    });
    expect(summary).toEqual({ attempted: 1, delivered: 1, failed: 0 });
  });

  it("delivers a test event to the requested subscription even without the event listed", async () => {
    const { fn, calls } = stubFetch([{ ok: true, status: 200 }]);
    recordDelivery.mockClear();
    const summary = await dispatchWebhooks(
      [sub({ events: ["post.published"] })],
      "webhook.test",
      { ping: true },
      { fetchImpl: fn, sleep: async () => {}, now: () => NOW, recordDelivery },
    );
    expect(summary).toEqual({ attempted: 1, delivered: 1, failed: 0 });
    expect(calls).toHaveLength(1);
  });
});

describe("createWebhookNotifier", () => {
  it("loads subscriptions, dispatches, and records through the store", async () => {
    const { fn, calls } = stubFetch([{ ok: true, status: 200 }]);
    const recorded: WebhookDeliveryInput[] = [];
    const store: WebhookStore = {
      listWebhookSubscriptions: async (ws) => {
        expect(ws).toBe("ws_1");
        return [sub()];
      },
      recordWebhookDelivery: async (d) => {
        recorded.push(d);
      },
    };
    const notifier = createWebhookNotifier(store, {
      fetchImpl: fn,
      sleep: async () => {},
      now: () => NOW,
    });
    await notifier.notify("post.published", "ws_1", { postId: "p1" });
    expect(calls).toHaveLength(1);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].event).toBe("post.published");
  });

  it("never throws when the store cannot load subscriptions", async () => {
    const store: WebhookStore = {
      listWebhookSubscriptions: async () => {
        throw new Error("db down");
      },
      recordWebhookDelivery: async () => {},
    };
    const notifier = createWebhookNotifier(store);
    await expect(
      notifier.notify("post.published", "ws_1", { postId: "p1" }),
    ).resolves.toBeUndefined();
  });
});
