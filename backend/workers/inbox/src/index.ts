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
//   META_PAGE_ACCESS_TOKEN — (optional, dev/test Page) Page access
//                       token used to send Comment-to-DM replies.
//   META_PAGE_ID      — (with the token) the sending Page id.
//   META_IG_ACCESS_TOKEN / META_IG_USER_ID — same, for Instagram.
//   Without a token for a provider, DMs for that provider are
//   evaluated and logged as "no_sender" — never sent, never lost
//   silently. Per-account tokens (Supabase Vault) are Phase 9
//   hardening; see README.md.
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
import { createWebhookNotifier, type WebhookNotifier } from "@social-hub/core";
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
  META_APP_SECRET?: string;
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
 * Build the DM senders from Worker env. Each provider is connected
 * once (connectAll) before any comment is handled, so sendDm can use
 * the resolved Page / IG account. Providers without a token are
 * simply absent — handleIncoming logs those DMs as "no_sender".
 */
function buildSenders(env: Env): { lookup: DmSenderLookup; connectAll: () => Promise<void> } {
  const senders = new Map<string, DmSender>();
  const providers: { connect(): Promise<unknown> }[] = [];
  if (env.META_PAGE_ACCESS_TOKEN && env.META_PAGE_ID) {
    const fb = new FacebookProvider({
      credentials: { accessToken: env.META_PAGE_ACCESS_TOKEN, accountId: env.META_PAGE_ID },
    });
    providers.push(fb);
    senders.set("facebook", { sendDm: (dm) => fb.sendDirectMessage(dm) });
  }
  if (env.META_IG_ACCESS_TOKEN && env.META_IG_USER_ID) {
    const ig = new InstagramProvider({
      credentials: { accessToken: env.META_IG_ACCESS_TOKEN, accountId: env.META_IG_USER_ID },
    });
    providers.push(ig);
    senders.set("instagram", { sendDm: (dm) => ig.sendDirectMessage(dm) });
  }
  return {
    lookup: { get: (provider) => senders.get(provider) },
    connectAll: async () => {
      for (const p of providers) await p.connect();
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
      const { lookup: senders, connectAll } = buildSenders(env);
      await connectAll();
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
    const { lookup: senders, connectAll } = buildSenders(env);
    await connectAll();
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
