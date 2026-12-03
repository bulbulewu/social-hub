// Outbound webhooks — Settings UI data layer (Phase 11).
//
// Live mode: subscriptions + deliveries live in Supabase (migration
// 0017). The browser NEVER selects the signing_secret column — the
// secret is generated here at creation, inserted once, shown once
// from local state, and afterwards only the Workers (service role)
// can read it. Test send goes through the scheduler Worker's
// POST /webhooks/test (the Worker signs with the stored secret).
//
// Demo mode: the same shapes in localStorage (secret included —
// demo data never leaves this browser). Test send POSTs a signed
// `webhook.test` event straight from the browser to the URL the user
// entered, and logs the attempt locally. That is a real request the
// user asked for by pressing the button — automated tests use a
// mocked fetch instead (see webhooks.test.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  WEBHOOK_EVENTS,
  WEBHOOK_TEST_EVENT,
  deliverWebhook,
  generateWebhookSecret,
  isWebhookEvent,
  type WebhookEvent,
  type WebhookSubscription,
} from "@social-hub/core";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";

export { WEBHOOK_EVENTS, generateWebhookSecret, isWebhookEvent };
export type { WebhookEvent };

/** A subscription as the browser sees it — no signing secret. */
export interface WebhookSubscriptionRow {
  id: string;
  workspaceId: string;
  url: string;
  events: WebhookEvent[];
  enabled: boolean;
  createdAt: string;
}

export interface WebhookDeliveryRow {
  id: string;
  subscriptionId: string;
  event: string;
  httpStatus: number | null;
  attempts: number;
  error: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface WebhookTestResult {
  ok: boolean;
  httpStatus: number | null;
  attempts: number;
  error?: string;
}

export interface WebhooksStore {
  listSubscriptions(workspaceId: string): Promise<WebhookSubscriptionRow[]>;
  /**
   * Create a subscription. Returns the secret — show it ONCE and
   * drop it (live mode never returns it again). In demo mode the
   * secret is also returned so the demo test send can sign.
   */
  createSubscription(
    workspaceId: string,
    url: string,
    events: WebhookEvent[],
  ): Promise<{ subscription: WebhookSubscriptionRow; secret: string }>;
  updateSubscription(
    id: string,
    patch: { url?: string; events?: WebhookEvent[]; enabled?: boolean },
  ): Promise<void>;
  deleteSubscription(id: string): Promise<void>;
  listDeliveries(subscriptionId: string): Promise<WebhookDeliveryRow[]>;
  testSend(workspaceId: string, subscriptionId: string): Promise<WebhookTestResult>;
}

// Columns the browser may read — signing_secret is deliberately absent.
const SUBSCRIPTION_COLUMNS = "id,workspace_id,url,events,enabled,created_at";
const DELIVERY_COLUMNS =
  "id,subscription_id,event,http_status,attempts,error,delivered_at,created_at";

interface SubscriptionRow {
  id: string;
  workspace_id: string;
  url: string;
  events: string[] | null;
  enabled: boolean;
  created_at: string;
}

interface DeliveryRow {
  id: string;
  subscription_id: string;
  event: string;
  http_status: number | null;
  attempts: number;
  error: string | null;
  delivered_at: string | null;
  created_at: string;
}

function toRow(r: SubscriptionRow): WebhookSubscriptionRow {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    url: r.url,
    events: (r.events ?? []).filter(isWebhookEvent),
    enabled: r.enabled,
    createdAt: r.created_at,
  };
}

function toDeliveryRow(r: DeliveryRow): WebhookDeliveryRow {
  return {
    id: r.id,
    subscriptionId: r.subscription_id,
    event: r.event,
    httpStatus: r.http_status,
    attempts: r.attempts,
    error: r.error,
    deliveredAt: r.delivered_at,
    createdAt: r.created_at,
  };
}

export function isValidWebhookUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function createLiveWebhooksStore(
  client: SupabaseClient,
  opts: {
    workerUrl?: string;
    fetchImpl?: typeof fetch;
    getToken?: () => Promise<string | null>;
  } = {},
): WebhooksStore {
  const workerUrl = (opts.workerUrl ?? SCHEDULER_WORKER_URL).replace(/\/+$/, "");
  return {
    async listSubscriptions(workspaceId) {
      const { data, error } = await client
        .from("webhook_subscriptions")
        .select(SUBSCRIPTION_COLUMNS)
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: true });
      if (error) throw new Error(error.message);
      return ((data ?? []) as SubscriptionRow[]).map(toRow);
    },

    async createSubscription(workspaceId, url, events) {
      // The secret is generated here, inserted once, and returned
      // for the one-time display — never fetched back afterwards.
      const secret = generateWebhookSecret();
      const { data, error } = await client
        .from("webhook_subscriptions")
        .insert({
          workspace_id: workspaceId,
          url: url.trim(),
          events,
          signing_secret: secret,
          enabled: true,
        })
        .select(SUBSCRIPTION_COLUMNS)
        .single();
      if (error) throw new Error(error.message);
      return { subscription: toRow(data as SubscriptionRow), secret };
    },

    async updateSubscription(id, patch) {
      const body: Record<string, unknown> = {};
      if (patch.url !== undefined) body.url = patch.url.trim();
      if (patch.events !== undefined) body.events = patch.events;
      if (patch.enabled !== undefined) body.enabled = patch.enabled;
      const { error } = await client
        .from("webhook_subscriptions")
        .update(body)
        .eq("id", id);
      if (error) throw new Error(error.message);
    },

    async deleteSubscription(id) {
      const { error } = await client.from("webhook_subscriptions").delete().eq("id", id);
      if (error) throw new Error(error.message);
    },

    async listDeliveries(subscriptionId) {
      const { data, error } = await client
        .from("webhook_deliveries")
        .select(DELIVERY_COLUMNS)
        .eq("subscription_id", subscriptionId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw new Error(error.message);
      return ((data ?? []) as DeliveryRow[]).map(toDeliveryRow);
    },

    async testSend(workspaceId, subscriptionId) {
      const token = opts.getToken
        ? await opts.getToken()
        : (
            await client.auth.getSession()
          ).data.session?.access_token ?? null;
      if (!token) throw new Error("not signed in");
      const fetchImpl = opts.fetchImpl ?? fetch;
      const res = await fetchImpl(`${workerUrl}/webhooks/test`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ subscriptionId, workspaceId }),
      });
      let body: { ok?: boolean; httpStatus?: number | null; attempts?: number; error?: string } = {};
      try {
        body = (await res.json()) as typeof body;
      } catch {
        // Non-JSON error body — fall through to the generic error.
      }
      if (!res.ok) {
        return {
          ok: false,
          httpStatus: null,
          attempts: 0,
          error: body.error ?? `test failed (HTTP ${res.status})`,
        };
      }
      return {
        ok: body.ok ?? false,
        httpStatus: body.httpStatus ?? null,
        attempts: body.attempts ?? 0,
        ...(body.error ? { error: body.error } : {}),
      };
    },
  };
}

// -- Demo mode (localStorage) -------------------------------------------
const DEMO_KEY = "sh_webhooks_demo_v1";

interface DemoData {
  subscriptions: (WebhookSubscriptionRow & { secret: string })[];
  deliveries: (WebhookDeliveryRow & {
    workspaceId: string;
    payload: Record<string, unknown>;
  })[];
}

function emptyDemo(): DemoData {
  return { subscriptions: [], deliveries: [] };
}

function readDemo(storage: Storage): DemoData {
  try {
    const raw = storage.getItem(DEMO_KEY);
    if (!raw) return emptyDemo();
    const parsed = JSON.parse(raw) as DemoData;
    if (!Array.isArray(parsed.subscriptions) || !Array.isArray(parsed.deliveries)) {
      return emptyDemo();
    }
    return parsed;
  } catch {
    return emptyDemo();
  }
}

function writeDemo(storage: Storage, data: DemoData): void {
  try {
    storage.setItem(DEMO_KEY, JSON.stringify(data));
  } catch {
    // Storage blocked — demo data stays in memory for this session.
  }
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `wh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createDemoWebhooksStore(
  storage: Storage,
  opts: { fetchImpl?: typeof fetch } = {},
): WebhooksStore {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return {
    async listSubscriptions(workspaceId) {
      return readDemo(storage)
        .subscriptions.filter((s) => s.workspaceId === workspaceId)
        .map(({ secret: _secret, ...row }) => row);
    },

    async createSubscription(workspaceId, url, events) {
      const data = readDemo(storage);
      const secret = generateWebhookSecret();
      const subscription: WebhookSubscriptionRow = {
        id: newId(),
        workspaceId,
        url: url.trim(),
        events,
        enabled: true,
        createdAt: new Date().toISOString(),
      };
      data.subscriptions.push({ ...subscription, secret });
      writeDemo(storage, data);
      return { subscription, secret };
    },

    async updateSubscription(id, patch) {
      const data = readDemo(storage);
      const sub = data.subscriptions.find((s) => s.id === id);
      if (!sub) return;
      if (patch.url !== undefined) sub.url = patch.url.trim();
      if (patch.events !== undefined) sub.events = patch.events;
      if (patch.enabled !== undefined) sub.enabled = patch.enabled;
      writeDemo(storage, data);
    },

    async deleteSubscription(id) {
      const data = readDemo(storage);
      data.subscriptions = data.subscriptions.filter((s) => s.id !== id);
      data.deliveries = data.deliveries.filter((d) => d.subscriptionId !== id);
      writeDemo(storage, data);
    },

    async listDeliveries(subscriptionId) {
      return readDemo(storage)
        .deliveries.filter((d) => d.subscriptionId === subscriptionId)
        .slice(0, 50);
    },

    async testSend(workspaceId, subscriptionId) {
      const data = readDemo(storage);
      const sub = data.subscriptions.find(
        (s) => s.id === subscriptionId && s.workspaceId === workspaceId,
      );
      if (!sub) throw new Error("subscription not found");
      const full: WebhookSubscription = {
        id: sub.id,
        workspaceId: sub.workspaceId,
        url: sub.url,
        events: sub.events,
        signingSecret: sub.secret,
        enabled: sub.enabled,
        createdAt: sub.createdAt,
      };
      // Browser-side signed test delivery (demo only — the user
      // pressed the button for their own URL). The attempt is logged
      // locally like the Worker's webhook_deliveries rows.
      const result = await deliverWebhook(full, WEBHOOK_TEST_EVENT, {
        subscriptionId,
        workspaceId,
        ping: true,
      }, { fetchImpl, sleep: async () => {} });
      const delivery: WebhookDeliveryRow & {
        workspaceId: string;
        payload: Record<string, unknown>;
      } = {
        id: newId(),
        subscriptionId,
        workspaceId,
        event: WEBHOOK_TEST_EVENT,
        payload: { subscriptionId, workspaceId, ping: true },
        httpStatus: result.status,
        attempts: result.attempts,
        error: result.ok ? null : (result.error ?? "delivery failed"),
        deliveredAt: result.deliveredAt,
        createdAt: new Date().toISOString(),
      };
      const fresh = readDemo(storage);
      fresh.deliveries.unshift(delivery);
      writeDemo(storage, fresh);
      return {
        ok: result.ok,
        httpStatus: result.status,
        attempts: result.attempts,
        ...(result.error ? { error: result.error } : {}),
      };
    },
  };
}
