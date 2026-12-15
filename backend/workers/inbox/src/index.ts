// Cloudflare Worker entry — inbox webhook receiver (Phase 8).
//
// Receives Meta webhooks (Facebook Page feed comments + messaging,
// Instagram comments) and runs the automation rules from
// @social-hub/core: at most one DM per keyword comment, opt-out,
// dedupe, daily cap and messaging-window enforced. See
// src/inboxWorker.ts for the flow; this file only wires env + HTTP.
//
// Routes:
//   GET  /webhook?hub.mode=subscribe&hub.verify_token=<META_VERIFY_TOKEN>&hub.challenge=...
//        Meta's verification handshake — returns the challenge verbatim.
//   POST /webhook — Meta event delivery. Verifies X-Hub-Signature-256
//        against META_APP_SECRET over the RAW body, then handles each
//        parsed comment/message. Always 200 after verification (Meta
//        retries non-200s, which would double-deliver; dedupe in the
//        store makes a retry harmless).
//   POST /reply — manual inbox reply (Phase 9). Bearer
//        INBOX_REPLY_SECRET; body { workspaceId, provider, accountId,
//        recipientId, text, messageId? }. Sends via the provider
//        adapter and marks the thread replied only on success.
//
// SECRETS (Worker secrets only — never in the repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — the Supabase project.
//   META_APP_SECRET   — the Meta app secret (signature verification).
//   META_VERIFY_TOKEN — a random token you invent; paste the same
//                       value into the Meta webhook subscription.
//   META_TOKEN_ENCRYPTION_KEY — decrypts each workspace's own
//                       Meta token (meta_workspace_connections,
//                       migration 0023) for Comment-to-DM replies.
//   META_APP_ID       — the Meta app id (provider client id).
//   Legacy META_PAGE_* / META_IG_* globals are read ONLY as the
//   pre-migration fallback for the workspace that already
//   test-post-verified that exact account. Without a verified
//   per-workspace connection, DMs are logged as "no_sender" —
//   never sent through another workspace's Page.
//
// NOT DEPLOYED: no Cloudflare account exists. Local test harness:
//   pnpm --filter @social-hub/inbox-worker test
//   (mock store + mock sender; see src/*.test.ts)
// Local Worker run (needs wrangler login only for `wrangler dev`):
//   npx wrangler dev --local
//
// Minimal Worker types are declared locally so this package needs no
// @cloudflare/workers-types dependency (same as the scheduler).
import { FacebookProvider, InstagramProvider } from "@social-hub/providers";
import {
  createWebhookNotifier,
  decryptMetaToken,
  type WebhookNotifier,
} from "@social-hub/core";
import { parseMetaWebhook, verifyMetaSignature } from "./verify";
import {
  handleIncoming,
  type DmSender,
  type DmSenderLookup,
  type InboxStore,
} from "./inboxWorker";
import { handleReply, type ReplyInput } from "./reply";
import { SupabaseInboxStore } from "./supabaseStore";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_TOKEN_ENCRYPTION_KEY?: string;
  META_VERIFY_TOKEN?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_PAGE_ID?: string;
  META_IG_ACCESS_TOKEN?: string;
  META_IG_USER_ID?: string;
  /** Bearer token for POST /reply (manual inbox replies). Required. */
  INBOX_REPLY_SECRET?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Per-workspace DM sender resolution (v0.4.0 Phase 1): the token
 * comes from THAT workspace's encrypted meta_workspace_connections
 * row and must match the exact external account. No row / wrong
 * account / undecryptable = no sender (DM logged, never sent
 * through another workspace's Page). Pre-migration fallback: the
 * legacy global token only for the workspace that already
 * test-post-verified that exact account.
 */
function buildSenders(env: Env): { lookup: DmSenderLookup } {
  const cache = new Map<string, DmSender | undefined>();
  const rest = async <T,>(path: string): Promise<{ ok: boolean; rows: T[] }> => {
    const res = await fetch(`${env.SUPABASE_URL!.replace(/\/+$/, "")}/rest/v1/${path}`, {
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY!,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      },
    });
    if (!res.ok) return { ok: false, rows: [] };
    return { ok: true, rows: (await res.json()) as T[] };
  };
  const resolve = async (
    provider: "facebook" | "instagram",
    workspaceId: string,
    accountId: string,
  ): Promise<DmSender | undefined> => {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return undefined;
    let accessToken: string | null = null;
    let pageId: string | undefined;
    const conn = await rest<{
      external_account_id: string;
      token_ciphertext: string;
      token_nonce: string;
      token_key_version: number;
      linked_page_id: string | null;
    }>(
      `meta_workspace_connections?select=external_account_id,token_ciphertext,token_nonce,token_key_version,linked_page_id` +
        `&workspace_id=eq.${encodeURIComponent(workspaceId)}&platform=eq.${provider}`,
    );
    if (conn.ok && conn.rows[0]) {
      const row = conn.rows[0];
      if (row.external_account_id !== accountId) return undefined;
      try {
        accessToken = await decryptMetaToken(
          {
            ciphertext: row.token_ciphertext,
            nonce: row.token_nonce,
            keyVersion: row.token_key_version,
          },
          env.META_TOKEN_ENCRYPTION_KEY,
          { workspaceId, platform: provider, externalAccountId: accountId },
        );
      } catch {
        return undefined;
      }
      pageId = row.linked_page_id ?? undefined;
    } else if (!conn.ok) {
      // Migration 0023 not applied yet: legacy global token only
      // for the already test-post-verified workspace + account.
      const legacyId = provider === "facebook" ? env.META_PAGE_ID : env.META_IG_USER_ID;
      const legacyToken =
        provider === "facebook" ? env.META_PAGE_ACCESS_TOKEN : env.META_IG_ACCESS_TOKEN;
      if (!legacyId || !legacyToken || legacyId !== accountId) return undefined;
      const live = await rest<{ live_verified: boolean }>(
        `platform_live_status?select=live_verified&workspace_id=eq.${encodeURIComponent(workspaceId)}&platform=eq.${provider}`,
      );
      if (!live.rows[0]?.live_verified) return undefined;
      accessToken = legacyToken;
      pageId = env.META_PAGE_ID;
    } else {
      return undefined;
    }
    const credentials = {
      accessToken,
      accountId,
      ...(env.META_APP_ID ? { clientId: env.META_APP_ID } : {}),
      ...(provider === "instagram" && pageId ? { pageId } : {}),
    };
    const adapter =
      provider === "facebook"
        ? new FacebookProvider({ credentials, demoMode: false })
        : new InstagramProvider({ credentials, demoMode: false });
    const connected = await adapter.connect();
    if (!connected.ok) return undefined;
    return { sendDm: (dm) => adapter.sendDirectMessage(dm) };
  };
  return {
    lookup: {
      get: async (provider, context) => {
        const key = `${context.workspaceId}:${provider}:${context.accountId}`;
        if (!cache.has(key)) {
          cache.set(
            key,
            await resolve(provider, context.workspaceId, context.accountId).catch(
              () => undefined,
            ),
          );
        }
        return cache.get(key);
      },
    },
  };
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // -- Manual reply (Phase 9 follow-up) -------------------------------
    // POST /reply — the Inbox UI's reply button, delivered to the
    // platform. Bearer INBOX_REPLY_SECRET (Worker secret, required);
    // body: { workspaceId, provider, accountId, recipientId, text,
    // messageId? }. The reply is sent through the provider adapter
    // and the thread is marked replied only on success.
    if (url.pathname === "/reply") {
      if (request.method !== "POST") {
        return json({ error: "method not allowed" }, 405);
      }
      if (!env.INBOX_REPLY_SECRET) {
        return json({ error: "INBOX_REPLY_SECRET is not configured" }, 500);
      }
      const auth = request.headers.get("Authorization") ?? "";
      if (auth !== `Bearer ${env.INBOX_REPLY_SECRET}`) {
        return json({ error: "unauthorized" }, 401);
      }
      let input: ReplyInput;
      try {
        input = (await request.json()) as ReplyInput;
      } catch {
        return json({ error: "invalid JSON" }, 400);
      }
      if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
        return json({ error: "Supabase is not configured" }, 500);
      }
      const store: InboxStore = new SupabaseInboxStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
      const { lookup: senders } = buildSenders(env);
      const result = await handleReply(store, senders, input);
      if (!result.ok) {
        return json({ error: result.error ?? "reply failed" }, 502);
      }
      return json({ ok: true, externalId: result.externalId, sentAt: result.sentAt });
    }

    if (url.pathname !== "/webhook") {
      return json({ error: "Use /webhook (GET to verify, POST for events) or POST /reply." }, 404);
    }

    // -- Meta verification handshake -------------------------------------
    if (request.method === "GET") {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge");
      if (mode === "subscribe" && token && env.META_VERIFY_TOKEN && token === env.META_VERIFY_TOKEN) {
        return new Response(challenge ?? "", { status: 200 });
      }
      return json({ error: "verification failed" }, 403);
    }

    if (request.method !== "POST") {
      return json({ error: "method not allowed" }, 405);
    }

    // -- Signature verification (raw body, before parsing) ---------------
    if (!env.META_APP_SECRET) {
      return json({ error: "META_APP_SECRET is not configured" }, 500);
    }
    const rawBody = await request.text();
    const signature = request.headers.get("X-Hub-Signature-256");
    const ok = await verifyMetaSignature(rawBody, signature, env.META_APP_SECRET);
    if (!ok) {
      return json({ error: "invalid signature" }, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody) as unknown;
    } catch {
      return json({ error: "invalid JSON" }, 400);
    }

    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return json({ error: "Supabase is not configured" }, 500);
    }
    const store: InboxStore = new SupabaseInboxStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    const { lookup: senders } = buildSenders(env);
    const supabaseStore = store as SupabaseInboxStore;

    // Outbound webhooks (Phase 11, migration 0017): inbox.message_received
    // is dispatched per new message. The notifier resolves as soon as
    // the dispatch is queued via ctx.waitUntil, so a slow receiver
    // never delays Meta's 200; a webhook failure never fails the
    // inbox flow (see inboxWorker.ts).
    const realNotifier = createWebhookNotifier(supabaseStore, { baseDelayMs: 500 });
    const webhooks: WebhookNotifier = {
      notify: async (event, workspaceId, data) => {
        const dispatch = realNotifier.notify(event, workspaceId, data);
        if (ctx) ctx.waitUntil(dispatch);
        else await dispatch;
      },
    };

    // Resolve each entry's account id to a workspace, then handle its
    // comments/messages. Unknown accounts (Page never connected in the
    // app) are skipped — never stored under a wrong workspace.
    const entries = (payload as { entry?: { id?: string }[] }).entry ?? [];
    const results: unknown[] = [];
    for (const entry of entries) {
      const accountId = entry.id ?? "";
      // Re-parse per entry so each comment carries its own workspace.
      const parsed = parseMetaWebhook({ entry: [entry] }, "");
      for (const comment of parsed) {
        const workspaceId = await supabaseStore.workspaceForAccount(comment.provider, accountId);
        if (!workspaceId) {
          results.push({ externalId: comment.id, skipped: "unknown account" });
          continue;
        }
        const result = await handleIncoming(
          store,
          senders,
          { ...comment, workspaceId },
          new Date(),
          webhooks,
        );
        results.push({ externalId: comment.id, stored: result.stored, dmSent: result.dmSent, reason: result.decision.reason });
      }
    }
    // Meta expects a fast 200; delivery is done by now.
    return json({ received: true, results });
  },
};
