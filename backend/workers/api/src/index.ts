// Cloudflare Worker entry — REST API (Phase 11, features 12 + 13).
//
// HTTPS JSON mirror of the MCP server's 6 tools
// (packages/mcp-server/src/tools.ts) plus list accounts:
//   GET  /v1/accounts               read:posts
//   POST /v1/drafts                 write:posts
//   POST /v1/posts                  write:posts (schedule draft or new post)
//   GET  /v1/posts/scheduled       read:posts
//   GET  /v1/metrics                analytics
//   POST /v1/posts/:id/reschedule   write:posts
//   POST /v1/posts/:id/publish-now  publish (needs { confirm: true })
//
// Auth: `Authorization: Bearer shub_…`. The Worker hashes the key,
// looks the hash up in `api_keys` (migration 0018), rejects revoked
// keys, and enforces one scope per endpoint. publish_now hands the
// post to the scheduler as due immediately — this Worker never posts
// to a platform directly (same handoff as the MCP server).
//
// SECRETS (Worker secrets only — never in the repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
//
// Minimal Worker types are declared locally so this package needs no
// @cloudflare/workers-types dependency.
import {
  bearerToken,
  hashApiKey,
  isApiKeyFormat,
  keyHasScope,
  type ApiKeyRow,
  type ApiScope,
} from "./auth";
import { KeyRateLimiter } from "./ratelimit";
import { SupabaseApiStore, type ApiStore } from "./supabaseStore";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export interface ApiDeps {
  lookupKey: (hash: string) => Promise<ApiKeyRow | null>;
  touchKey?: (keyId: string) => Promise<void>;
  store: ApiStore;
  limiter?: KeyRateLimiter;
  now?: () => Date;
}

const VERSION = "0.3.0";

/** Same platform list as the MCP server (tools.ts) — the API mirrors it. */
const VALID_PLATFORMS = ["facebook", "instagram", "youtube", "tiktok", "x", "linkedin"];

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

function err(error: string, code: string, status: number): Response {
  return json({ error, code }, status);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parsePlatforms(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const p of value) {
    if (typeof p !== "string" || !VALID_PLATFORMS.includes(p)) return null;
    out.push(p);
  }
  return out;
}

function parseFutureIso(value: unknown, now: Date): string | null {
  if (typeof value !== "string") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getTime() <= now.getTime()) return null;
  return d.toISOString();
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    return asRecord(parsed);
  } catch {
    return null;
  }
}

/**
 * Authenticate one /v1 request. Returns the key row, or a Response
 * (401/403/429) to send instead. The key value is never logged; the
 * rate limiter is keyed by the key's row id, never the key itself.
 */
async function authenticate(
  request: Request,
  scope: ApiScope,
  deps: ApiDeps,
): Promise<{ key: ApiKeyRow } | Response> {
  const token = bearerToken(request);
  if (!token || !isApiKeyFormat(token)) {
    return err("missing or invalid Authorization header — send: Authorization: Bearer shub_…", "unauthorized", 401);
  }
  const hash = await hashApiKey(token);
  const key = await deps.lookupKey(hash);
  // A hash lookup that misses is the same 401 as a revoked key — the
  // caller cannot tell them apart. (The lookup itself is by hash, so
  // a row only ever comes back for the presented key.)
  if (!key || key.revoked_at) {
    return err("invalid or revoked API key", "unauthorized", 401);
  }
  if (!keyHasScope(key, scope)) {
    return err(`insufficient scope — this endpoint needs '${scope}'`, "forbidden", 403);
  }
  const limiter = deps.limiter ?? new KeyRateLimiter();
  if (!limiter.allow(key.id)) {
    return json(
      { error: "rate_limited: too many requests — wait and retry", code: "rate_limited" },
      429,
      { "Retry-After": String(limiter.retryAfterSeconds(key.id)) },
    );
  }
  if (deps.touchKey) void deps.touchKey(key.id).catch(() => undefined);
  return { key };
}

export function createHandler(deps: ApiDeps): (request: Request) => Promise<Response> {
  const now = deps.now ?? (() => new Date());
  const store = deps.store;

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname;

    // Health — no auth, read-only.
    if ((path === "/" || path === "/health") && request.method === "GET") {
      return json({ ok: true, service: "social-hub-api", version: VERSION });
    }
    if (path === "/" || path === "/health") {
      return err("method not allowed — use GET", "method_not_allowed", 405);
    }

    if (!path.startsWith("/v1/")) {
      return err("not found — see GET / for the API", "not_found", 404);
    }

    // GET /v1/accounts — read:posts
    if (path === "/v1/accounts") {
      if (request.method !== "GET") return err("method not allowed — use GET", "method_not_allowed", 405);
      const auth = await authenticate(request, "read:posts", deps);
      if (auth instanceof Response) return auth;
      try {
        const accounts = await store.listAccounts(auth.key.workspace_id);
        return json({ ok: true, accounts });
      } catch (e) {
        return err(e instanceof Error ? e.message : "store failed", "internal", 500);
      }
    }

    // POST /v1/drafts — write:posts
    if (path === "/v1/drafts") {
      if (request.method !== "POST") return err("method not allowed — use POST", "method_not_allowed", 405);
      const auth = await authenticate(request, "write:posts", deps);
      if (auth instanceof Response) return auth;
      const body = await readBody(request);
      if (body === null) return err("invalid JSON body", "validation", 400);
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (!text) return err("body is required", "validation", 400);
      const platforms = parsePlatforms(body.platforms);
      if (platforms === null) {
        return err("platforms must be an array of known platform ids", "validation", 400);
      }
      try {
        const draft = await store.createDraft(auth.key.workspace_id, text, platforms);
        return json({ ok: true, draft }, 201);
      } catch (e) {
        return err(e instanceof Error ? e.message : "store failed", "internal", 500);
      }
    }

    // POST /v1/posts — schedule a draft or a new post — write:posts
    if (path === "/v1/posts") {
      if (request.method !== "POST") return err("method not allowed — use POST", "method_not_allowed", 405);
      const auth = await authenticate(request, "write:posts", deps);
      if (auth instanceof Response) return auth;
      const body = await readBody(request);
      if (body === null) return err("invalid JSON body", "validation", 400);
      const scheduledAt = parseFutureIso(body.scheduledAt, now());
      if (!scheduledAt) {
        return err("scheduledAt must be a future ISO timestamp", "validation", 400);
      }
      const platforms = parsePlatforms(body.platforms);
      if (platforms === null) {
        return err("platforms must be an array of known platform ids", "validation", 400);
      }
      try {
        let postId: string;
        if (typeof body.draftId === "string") {
          const draft = await store.getPost(auth.key.workspace_id, body.draftId);
          if (!draft) return err(`no draft with id ${body.draftId}`, "validation", 400);
          if (draft.status === "published") {
            return err(`draft ${body.draftId} is already published`, "validation", 400);
          }
          postId = draft.id;
        } else if (typeof body.body === "string" && body.body.trim()) {
          const draft = await store.createDraft(auth.key.workspace_id, body.body.trim(), platforms);
          postId = draft.id;
        } else {
          return err("schedule needs draftId or body", "validation", 400);
        }
        const post = await store.schedulePost(auth.key.workspace_id, postId, scheduledAt);
        return json({ ok: true, post });
      } catch (e) {
        return err(e instanceof Error ? e.message : "store failed", "internal", 500);
      }
    }

    // GET /v1/posts/scheduled — read:posts
    if (path === "/v1/posts/scheduled") {
      if (request.method !== "GET") return err("method not allowed — use GET", "method_not_allowed", 405);
      const auth = await authenticate(request, "read:posts", deps);
      if (auth instanceof Response) return auth;
      try {
        const posts = await store.listScheduled(auth.key.workspace_id);
        return json({ ok: true, posts });
      } catch (e) {
        return err(e instanceof Error ? e.message : "store failed", "internal", 500);
      }
    }

    // GET /v1/metrics — analytics (?postId= optional)
    if (path === "/v1/metrics") {
      if (request.method !== "GET") return err("method not allowed — use GET", "method_not_allowed", 405);
      const auth = await authenticate(request, "analytics", deps);
      if (auth instanceof Response) return auth;
      try {
        const postId = url.searchParams.get("postId") ?? undefined;
        const rows = await store.listMetrics(auth.key.workspace_id, postId);
        const reach = rows.reduce((s, r) => s + r.reach, 0);
        const engagement = rows.reduce((s, r) => s + r.likes + r.comments + r.shares, 0);
        return json({
          ok: true,
          metrics: { posts: new Set(rows.map((r) => r.post_id)).size, reach, engagement, rows },
        });
      } catch (e) {
        return err(e instanceof Error ? e.message : "store failed", "internal", 500);
      }
    }

    // POST /v1/posts/:id/reschedule — write:posts
    // POST /v1/posts/:id/publish-now — publish (needs { confirm: true })
    const postAction = path.match(/^\/v1\/posts\/([^/]+)\/(reschedule|publish-now)$/);
    if (postAction) {
      const [, postId, action] = postAction as unknown as [string, string, string];
      if (request.method !== "POST") return err("method not allowed — use POST", "method_not_allowed", 405);
      const scope: ApiScope = action === "publish-now" ? "publish" : "write:posts";
      const auth = await authenticate(request, scope, deps);
      if (auth instanceof Response) return auth;
      const body = await readBody(request);
      if (body === null) return err("invalid JSON body", "validation", 400);
      try {
        if (action === "reschedule") {
          const scheduledAt = parseFutureIso(body.scheduledAt, now());
          if (!scheduledAt) {
            return err("scheduledAt must be a future ISO timestamp", "validation", 400);
          }
          const post = await store.getPost(auth.key.workspace_id, postId);
          if (!post || post.status !== "scheduled") {
            return err(`no scheduled post with id ${postId}`, "not_found", 404);
          }
          const updated = await store.schedulePost(auth.key.workspace_id, postId, scheduledAt);
          return json({ ok: true, post: updated });
        }
        // publish-now: confirmation gate, same as the MCP server.
        if (body.confirm !== true) {
          return err(
            "publish-now refused: pass { confirm: true } to confirm publishing this post now",
            "validation",
            400,
          );
        }
        const post = await store.getPost(auth.key.workspace_id, postId);
        if (!post || post.status === "published") {
          return err(`no publishable post with id ${postId}`, "not_found", 404);
        }
        const handedOff = await store.publishNow(auth.key.workspace_id, postId, now().toISOString());
        return json({
          ok: true,
          post: {
            ...handedOff,
            handedOff: true,
            note: "Due immediately — the Cloudflare scheduler publishes it through the provider adapters. This Worker never posts to a platform directly.",
          },
        });
      } catch (e) {
        return err(e instanceof Error ? e.message : "store failed", "internal", 500);
      }
    }

    return err("not found — unknown endpoint", "not_found", 404);
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return json(
        {
          error: "API is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
          code: "not_configured",
        },
        500,
      );
    }
    const store = new SupabaseApiStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    const handler = createHandler({
      store,
      lookupKey: (hash) => store.lookupKeyByHash(hash),
      touchKey: (keyId) => store.touchKey(keyId),
    });
    return handler(request);
  },
};
