// POST /webhooks/test (Phase 11) — JWT + membership checks, then a
// signed test delivery to the subscription's URL. All HTTP is mocked.
import { describe, expect, it } from "vitest";
import { handleWebhookTest } from "./webhookTest";
import type { WebhookDeliveryInput, WebhookStore, WebhookSubscription } from "@social-hub/core";

const SUPABASE_URL = "https://example.supabase.co";
const ENV = { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "service-key" };
const NOW = new Date("2026-12-03T10:00:00Z");

function subscription(overrides: Partial<WebhookSubscription> = {}): WebhookSubscription {
  return {
    id: "sub_1",
    workspaceId: "ws_1",
    url: "https://example.invalid/hook",
    events: ["post.published"],
    signingSecret: "whsec_test_secret",
    enabled: true,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}

type StubResponse = { ok: boolean; status: number; body: unknown };

function routingFetch(opts: {
  userOk?: boolean;
  member?: boolean;
  receiverStatus?: number;
}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = (async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    let res: StubResponse;
    if (input === `${SUPABASE_URL}/auth/v1/user`) {
      res = opts.userOk === false
        ? { ok: false, status: 401, body: { error: "bad token" } }
        : { ok: true, status: 200, body: { id: "user_1" } };
    } else if (input.startsWith(`${SUPABASE_URL}/rest/v1/workspace_members`)) {
      res = { ok: true, status: 200, body: opts.member === false ? [] : [{ user_id: "user_1" }] };
    } else if (input === "https://example.invalid/hook") {
      const status = opts.receiverStatus ?? 200;
      res = { ok: status >= 200 && status < 300, status, body: {} };
    } else {
      throw new Error(`unexpected fetch: ${input}`);
    }
    return {
      ok: res.ok,
      status: res.status,
      json: async () => res.body,
      text: async () => JSON.stringify(res.body),
    };
  }) as unknown as NonNullable<Parameters<typeof handleWebhookTest>[2]>["fetchImpl"];
  return { fn, calls };
}

function fakeStore(subs: WebhookSubscription[]) {
  const recorded: WebhookDeliveryInput[] = [];
  const store: WebhookStore = {
    listWebhookSubscriptions: async (ws) => subs.filter((s) => s.workspaceId === ws),
    recordWebhookDelivery: async (d) => {
      recorded.push(d);
    },
  };
  return { store, recorded };
}

describe("handleWebhookTest", () => {
  it("delivers a signed test event and reports the receiver's 200", async () => {
    const { fn, calls } = routingFetch({});
    const { store, recorded } = fakeStore([subscription()]);
    const result = await handleWebhookTest(
      ENV,
      { subscriptionId: "sub_1", workspaceId: "ws_1", authHeader: "Bearer jwt" },
      { fetchImpl: fn, store },
    );
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, delivered: 1, httpStatus: 200, attempts: 1 });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ event: "webhook.test", subscriptionId: "sub_1", httpStatus: 200 });
    // The receiver got a signed webhook.test body.
    const receiverCall = calls.find((c) => c.url === "https://example.invalid/hook");
    expect(receiverCall).toBeDefined();
    const headers = receiverCall!.init!.headers as Record<string, string>;
    expect(headers["X-Social-Hub-Event"]).toBe("webhook.test");
    expect(headers["X-Social-Hub-Signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(JSON.parse(receiverCall!.init!.body as string).event).toBe("webhook.test");
  });

  it("rejects an invalid session (401) and a non-member (403)", async () => {
    const badSession = routingFetch({ userOk: false });
    const { store } = fakeStore([subscription()]);
    const unauth = await handleWebhookTest(
      ENV,
      { subscriptionId: "sub_1", workspaceId: "ws_1", authHeader: "Bearer bad" },
      { fetchImpl: badSession.fn, store },
    );
    expect(unauth.status).toBe(401);

    const nonMember = routingFetch({ member: false });
    const forbidden = await handleWebhookTest(
      ENV,
      { subscriptionId: "sub_1", workspaceId: "ws_1", authHeader: "Bearer jwt" },
      { fetchImpl: nonMember.fn, store },
    );
    expect(forbidden.status).toBe(403);
  });

  it("404s an unknown subscription and 400s a disabled one", async () => {
    const { fn } = routingFetch({});
    const { store } = fakeStore([subscription()]);
    const missing = await handleWebhookTest(
      ENV,
      { subscriptionId: "nope", workspaceId: "ws_1", authHeader: "Bearer jwt" },
      { fetchImpl: fn, store },
    );
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("not_found");

    const { store: store2 } = fakeStore([subscription({ enabled: false })]);
    const disabled = await handleWebhookTest(
      ENV,
      { subscriptionId: "sub_1", workspaceId: "ws_1", authHeader: "Bearer jwt" },
      { fetchImpl: fn, store: store2 },
    );
    expect(disabled.status).toBe(400);
    expect(disabled.body.code).toBe("disabled");
  });

  it("reports a failing receiver (ok:false, attempts exhausted, logged)", async () => {
    const { fn } = routingFetch({ receiverStatus: 500 });
    const { store, recorded } = fakeStore([subscription()]);
    const result = await handleWebhookTest(
      ENV,
      { subscriptionId: "sub_1", workspaceId: "ws_1", authHeader: "Bearer jwt" },
      { fetchImpl: fn, store },
    );
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: false, failed: 1, httpStatus: 500, attempts: 3 });
    expect(recorded).toHaveLength(1);
    expect(recorded[0].deliveredAt).toBeNull();
  });

  it("500s when Supabase is not configured", async () => {
    const { fn } = routingFetch({});
    const { store } = fakeStore([subscription()]);
    const result = await handleWebhookTest(
      {},
      { subscriptionId: "sub_1", workspaceId: "ws_1", authHeader: "Bearer jwt" },
      { fetchImpl: fn, store },
    );
    expect(result.status).toBe(500);
  });
});
