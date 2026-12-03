// POST /webhooks/test — send a signed `webhook.test` event to one
// subscription (Phase 11).
//
// The web app's Settings → Webhooks "test send" button calls this
// with the signed-in user's Supabase JWT. The Worker verifies the
// JWT, checks workspace membership, loads the subscription (service
// role — the browser never sees signing_secret), dispatches the test
// event through the shared core dispatcher, and logs the attempt in
// webhook_deliveries. The response tells the UI whether the receiver
// answered 2xx, so the user can verify their endpoint + signature
// check before any real event fires.
//
// Secrets come ONLY from Worker env (SUPABASE_URL /
// SUPABASE_SERVICE_ROLE_KEY); no value is ever hardcoded or logged.
import {
  WEBHOOK_TEST_EVENT,
  dispatchWebhooks,
  type WebhookStore,
} from "@social-hub/core";

export interface WebhookTestEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

type FetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

class WebhookTestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function handleWebhookTest(
  env: WebhookTestEnv,
  input: { subscriptionId: string; workspaceId: string; authHeader: string | null },
  deps: {
    fetchImpl?: FetchFn;
    store?: WebhookStore;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const result = await runTest(env, input, deps);
    return { status: 200, body: result };
  } catch (err) {
    if (err instanceof WebhookTestError) {
      return { status: err.status, body: { error: err.message, ...(err.code ? { code: err.code } : {}) } };
    }
    console.error(
      "webhook test failed:",
      err instanceof Error ? err.message : err,
    );
    return { status: 500, body: { error: "Webhook test failed — try again" } };
  }
}

async function runTest(
  env: WebhookTestEnv,
  input: { subscriptionId: string; workspaceId: string; authHeader: string | null },
  deps: { fetchImpl?: FetchFn; store?: WebhookStore; sleep?: (ms: number) => Promise<void> },
): Promise<Record<string, unknown>> {
  const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new WebhookTestError(500, "Webhook test is not configured on the server (missing Worker secrets)");
  }
  const { subscriptionId, workspaceId, authHeader } = input;
  if (!subscriptionId || !workspaceId) {
    throw new WebhookTestError(400, "subscriptionId and workspaceId are required");
  }
  if (!authHeader?.startsWith("Bearer ") || authHeader.length < 10) {
    throw new WebhookTestError(401, "invalid session — sign in again");
  }
  const fetchImpl = (deps.fetchImpl ?? fetch) as FetchFn;

  // 1. Verify the Supabase JWT and get the user id.
  const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: authHeader },
  });
  if (!userRes.ok) {
    throw new WebhookTestError(401, "invalid session — sign in again");
  }
  const user = (await userRes.json()) as { id?: string };
  if (!user.id) {
    throw new WebhookTestError(401, "invalid session — sign in again");
  }

  // 2. The user must be a member of the workspace.
  const memberRes = await fetchImpl(
    `${supabaseUrl}/rest/v1/workspace_members?select=user_id&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
    {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
    },
  );
  if (!memberRes.ok) {
    throw new WebhookTestError(502, "could not verify workspace membership — try again");
  }
  const members = (await memberRes.json()) as unknown[];
  if (members.length === 0) {
    throw new WebhookTestError(403, "not a member of this workspace");
  }

  // 3. Load the subscription (service role reads signing_secret).
  const store = deps.store;
  if (!store) {
    throw new WebhookTestError(500, "Webhook test is not configured on the server");
  }
  const subscriptions = await store.listWebhookSubscriptions(workspaceId);
  const subscription = subscriptions.find((s) => s.id === subscriptionId);
  if (!subscription) {
    throw new WebhookTestError(404, "webhook subscription not found", "not_found");
  }
  if (!subscription.enabled) {
    throw new WebhookTestError(400, "webhook subscription is disabled — enable it first", "disabled");
  }

  // 4. Dispatch the test event and report the receiver's answer.
  // The dispatcher records the attempt in webhook_deliveries; the
  // recorded row (status / attempts / error) is what the UI shows.
  // (A ref object, not a plain let — TS narrows a let assigned only
  // inside a closure to null.)
  const recordedRef: {
    current: { httpStatus: number | null; attempts: number; error?: string | null } | null;
  } = { current: null };
  const summary = await dispatchWebhooks(
    [subscription],
    WEBHOOK_TEST_EVENT,
    { subscriptionId, workspaceId, ping: true },
    {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: deps.sleep ?? (async () => {}),
      recordDelivery: async (delivery) => {
        recordedRef.current = {
          httpStatus: delivery.httpStatus,
          attempts: delivery.attempts,
          error: delivery.error,
        };
        await store.recordWebhookDelivery(delivery);
      },
    },
  );
  const recorded = recordedRef.current;
  return {
    ok: summary.delivered === 1,
    delivered: summary.delivered,
    failed: summary.failed,
    httpStatus: recorded?.httpStatus ?? null,
    attempts: recorded?.attempts ?? 0,
    ...(recorded?.error ? { error: recorded.error } : {}),
    event: WEBHOOK_TEST_EVENT,
    url: subscription.url,
  };
}
