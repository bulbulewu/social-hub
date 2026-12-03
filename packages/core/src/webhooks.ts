// Outbound webhooks (Phase 11) — shared by the scheduler Worker
// (post.published / post.failed), the inbox Worker
// (inbox.message_received) and the web UI (secret generation).
//
// Pure + environment-agnostic: delivery runs against any fetch
// implementation and any WebhookStore (Supabase REST in production,
// in-memory in tests). Signing is HMAC-SHA256 over the raw JSON
// body, sent as `X-Social-Hub-Signature: sha256=<hex>` with
// `X-Social-Hub-Event` and `X-Social-Hub-Timestamp` headers, so a
// receiver can verify a delivery exactly like a Stripe/GitHub
// webhook. A failed webhook NEVER throws into the caller:
// dispatchWebhooks catches per subscription, records the attempt,
// and the publish/inbox flow continues untouched.

export const WEBHOOK_EVENTS = [
  "post.published",
  "post.failed",
  "inbox.message_received",
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Test event — sent by POST /webhooks/test only, never subscribed to. */
export const WEBHOOK_TEST_EVENT = "webhook.test" as const;

export type WebhookDispatchEvent = WebhookEvent | typeof WEBHOOK_TEST_EVENT;

export function isWebhookEvent(value: unknown): value is WebhookEvent {
  return (
    typeof value === "string" &&
    (WEBHOOK_EVENTS as readonly string[]).includes(value)
  );
}

export interface WebhookSubscription {
  id: string;
  workspaceId: string;
  url: string;
  events: WebhookEvent[];
  /** Server-side only: the Workers read it to sign; the browser
   *  shows it once at creation and never fetches it again. */
  signingSecret: string;
  enabled: boolean;
  createdAt: string;
}

export interface WebhookDeliveryInput {
  subscriptionId: string;
  workspaceId: string;
  event: WebhookDispatchEvent;
  /** Payload summary (the event's data object), not the signed body. */
  payload: Record<string, unknown>;
  httpStatus: number | null;
  attempts: number;
  error?: string | null;
  deliveredAt: string | null;
}

export interface WebhookDelivery extends WebhookDeliveryInput {
  id: string;
  createdAt: string;
}

/** What a Worker needs to load subscriptions + log deliveries. */
export interface WebhookStore {
  listWebhookSubscriptions(workspaceId: string): Promise<WebhookSubscription[]>;
  recordWebhookDelivery(delivery: WebhookDeliveryInput): Promise<void>;
}

/** A notifier resolves when the dispatch has been accepted (queued),
 *  not when every delivery finished — so the inbox flow never waits
 *  on a slow receiver. The scheduler's notifier awaits the real
 *  dispatch instead (a cron can wait); both share this type. */
export interface WebhookNotifier {
  notify(
    event: WebhookDispatchEvent,
    workspaceId: string,
    data: Record<string, unknown>,
  ): Promise<void>;
}

export const WEBHOOK_SIGNATURE_HEADER = "X-Social-Hub-Signature";
export const WEBHOOK_EVENT_HEADER = "X-Social-Hub-Event";
export const WEBHOOK_TIMESTAMP_HEADER = "X-Social-Hub-Timestamp";

/** Signatures older than this are rejected on verify (replay guard). */
export const WEBHOOK_SIGNATURE_TOLERANCE_SEC = 300;

/** A random per-subscription secret, shown once at creation. */
export function generateWebhookSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `whsec_${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body),
  );
  return toHex(sig);
}

/** `sha256=<hex>` over the raw body — the receiver recomputes it. */
export async function signWebhookPayload(
  secret: string,
  rawBody: string,
): Promise<string> {
  return `sha256=${await hmacSha256Hex(secret, rawBody)}`;
}

function timingSafeEqual(a: string, b: string): boolean {
  // Constant-time compare on equal-length strings so a wrong guess
  // leaks nothing about how many leading characters matched.
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verify a received delivery: the signature must match the raw body
 * AND the timestamp must be fresh (default 5 minutes). A stale or
 * tampered delivery is rejected even with a valid-looking signature.
 */
export async function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  timestamp: string | number,
  signature: string | null,
  opts: { toleranceSec?: number; now?: Date } = {},
): Promise<boolean> {
  if (!signature || !signature.startsWith("sha256=")) return false;
  const ts = typeof timestamp === "string" ? Number(timestamp) : timestamp;
  if (!Number.isFinite(ts)) return false;
  const nowSec = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSec - ts) > (opts.toleranceSec ?? WEBHOOK_SIGNATURE_TOLERANCE_SEC)) {
    return false;
  }
  const expected = await signWebhookPayload(secret, rawBody);
  return timingSafeEqual(expected, signature);
}

export interface WebhookBody {
  event: WebhookDispatchEvent;
  deliveredAt: string;
  data: Record<string, unknown>;
}

/** The JSON body every delivery carries. */
export function buildWebhookBody(
  event: WebhookDispatchEvent,
  data: Record<string, unknown>,
  deliveredAt: string,
): WebhookBody {
  return { event, deliveredAt, data };
}

export interface DeliverWebhookDeps {
  fetchImpl?: typeof fetch;
  /** Injectable sleep (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable clock (tests pass a fixed time). */
  now?: () => Date;
  /** Max POST attempts per delivery (default 3). */
  maxAttempts?: number;
  /** Base backoff delay in ms (default 1000, doubled per attempt). */
  baseDelayMs?: number;
}

export interface WebhookDeliveryResult {
  ok: boolean;
  /** HTTP status of the last attempt (null = never reached the server). */
  status: number | null;
  attempts: number;
  error?: string;
  deliveredAt: string | null;
}

const defaultSleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

function isRetryableStatus(status: number): boolean {
  // 5xx + 429: the receiver may recover — retry. Any other 4xx is
  // the receiver refusing the delivery for good (bad URL, bad auth).
  return status === 429 || status >= 500;
}

/**
 * POST one signed delivery, retrying transient failures with
 * exponential backoff. Returns the outcome — never throws, so a
 * dead receiver cannot break the publish/inbox flow.
 */
export async function deliverWebhook(
  subscription: WebhookSubscription,
  event: WebhookDispatchEvent,
  data: Record<string, unknown>,
  deps: DeliverWebhookDeps = {},
): Promise<WebhookDeliveryResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ? deps.now() : new Date();
  const maxAttempts = deps.maxAttempts ?? 3;
  const baseDelayMs = deps.baseDelayMs ?? 1000;

  const deliveredAt = now.toISOString();
  const body = buildWebhookBody(event, data, deliveredAt);
  const rawBody = JSON.stringify(body);
  const timestamp = Math.floor(now.getTime() / 1000);
  const signature = await signWebhookPayload(subscription.signingSecret, rawBody);

  let lastStatus: number | null = null;
  let lastError = "";
  let attemptsMade = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsMade = attempt;
    try {
      const res = await fetchImpl(subscription.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [WEBHOOK_EVENT_HEADER]: event,
          [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
          [WEBHOOK_SIGNATURE_HEADER]: signature,
        },
        body: rawBody,
      });
      lastStatus = res.status;
      if (res.ok) {
        return { ok: true, status: res.status, attempts: attempt, deliveredAt };
      }
      lastError = `receiver returned HTTP ${res.status}`;
      if (!isRetryableStatus(res.status)) break;
    } catch (err) {
      // Network error / DNS / timeout: retryable, never fatal.
      lastStatus = null;
      lastError = err instanceof Error ? err.message : "network error";
    }
    if (attempt < maxAttempts) {
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  return {
    ok: false,
    status: lastStatus,
    attempts: attemptsMade,
    error: lastError,
    deliveredAt: null,
  };
}

export interface DispatchWebhooksDeps extends DeliverWebhookDeps {
  recordDelivery: (delivery: WebhookDeliveryInput) => Promise<void>;
}

export interface WebhookDispatchSummary {
  attempted: number;
  delivered: number;
  failed: number;
}

/**
 * Fan a webhook event out to every enabled subscription that opted
 * into it. Each subscription is isolated: one receiver failing (or
 * the log write failing) never affects the others, and this function
 * never throws — the caller keeps publishing / receiving.
 */
export async function dispatchWebhooks(
  subscriptions: WebhookSubscription[],
  event: WebhookDispatchEvent,
  data: Record<string, unknown>,
  deps: DispatchWebhooksDeps,
): Promise<WebhookDispatchSummary> {
  const summary: WebhookDispatchSummary = { attempted: 0, delivered: 0, failed: 0 };
  // A test event is explicitly requested for one subscription
  // (POST /webhooks/test), so it bypasses the event filter — real
  // events only go to subscriptions that opted into them.
  const targets = subscriptions.filter(
    (s) => s.enabled && (event === WEBHOOK_TEST_EVENT || s.events.includes(event as WebhookEvent)),
  );
  for (const sub of targets) {
    summary.attempted += 1;
    let result: WebhookDeliveryResult;
    try {
      result = await deliverWebhook(sub, event, data, deps);
    } catch (err) {
      // deliverWebhook should not throw; this is the last backstop.
      result = {
        ok: false,
        status: null,
        attempts: 0,
        error: err instanceof Error ? err.message : "delivery failed",
        deliveredAt: null,
      };
    }
    if (result.ok) summary.delivered += 1;
    else summary.failed += 1;
    try {
      await deps.recordDelivery({
        subscriptionId: sub.id,
        workspaceId: sub.workspaceId,
        event,
        payload: data,
        httpStatus: result.status,
        attempts: result.attempts,
        error: result.ok ? null : (result.error ?? "delivery failed"),
        deliveredAt: result.deliveredAt,
      });
    } catch {
      // The log write must never fail the dispatch (or the caller).
    }
  }
  return summary;
}

/**
 * Build the notifier a Worker wires into the scheduler / inbox flow:
 * loads the workspace's subscriptions, dispatches, and logs every
 * attempt through the store. Never throws.
 */
export function createWebhookNotifier(
  store: WebhookStore,
  deps: Omit<DispatchWebhooksDeps, "recordDelivery"> = {},
): WebhookNotifier {
  return {
    async notify(event, workspaceId, data): Promise<void> {
      let subscriptions: WebhookSubscription[] = [];
      try {
        subscriptions = await store.listWebhookSubscriptions(workspaceId);
      } catch {
        // Cannot load subscriptions — skip silently, never break the flow.
        return;
      }
      try {
        await dispatchWebhooks(subscriptions, event, data, {
          ...deps,
          recordDelivery: (delivery) => store.recordWebhookDelivery(delivery),
        });
      } catch {
        // dispatchWebhooks never throws; this is the last backstop.
      }
    },
  };
}
