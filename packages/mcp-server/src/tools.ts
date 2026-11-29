// MCP tools — Phase 9, Prompt 9.3.
//
// Tools: create_draft, schedule_post, list_scheduled, get_metrics,
// reschedule, publish_now. The dispatcher validates every argument
// and never throws: bad input returns { ok: false, error }.
//
// publish_now: confirmation is REQUIRED. Without
// `{ confirm: true }` the call is REFUSED, the refusal is logged,
// and nothing changes. With confirmation the post is NOT published
// by this server — it has no platform credentials — it is marked due
// immediately (`scheduledAt = now`, status `scheduled`) so the real
// Cloudflare scheduler publishes it through the provider adapters.
// The result says so plainly (`handedOff: true`).
//
// The store is file-backed by default (FileStore, JSON next to the
// server) so drafts survive restarts; tests use the memory store.
// Metrics come from the store's snapshots (written by the nightly
// metrics job when the store is shared); with none stored the tool
// returns zeros and says so — it never invents numbers.

import { CallLog, RateLimiter } from "./ratelimit.ts";

export interface McpDraft {
  id: string;
  body: string;
  platforms: string[];
  status: "draft" | "scheduled" | "published";
  scheduledAt?: string;
  publishedAt?: string;
  createdAt: string;
}

export interface McpMetricRow {
  postId: string;
  platform: string;
  reach: number;
  engagement: number;
}

export interface McpStore {
  createDraft(body: string, platforms: string[]): McpDraft;
  getDraft(id: string): McpDraft | undefined;
  listScheduled(): McpDraft[];
  updateDraft(draft: McpDraft): void;
  listMetrics(): McpMetricRow[];
}

export function createMemoryStore(): McpStore {
  const drafts = new Map<string, McpDraft>();
  const metrics: McpMetricRow[] = [];
  let n = 0;
  return {
    createDraft(body, platforms) {
      n += 1;
      const draft: McpDraft = {
        id: `mcp_draft_${n}`,
        body,
        platforms,
        status: "draft",
        createdAt: new Date().toISOString(),
      };
      drafts.set(draft.id, draft);
      return { ...draft };
    },
    getDraft(id) {
      const d = drafts.get(id);
      return d ? { ...d } : undefined;
    },
    listScheduled() {
      return [...drafts.values()]
        .filter((d) => d.status === "scheduled")
        .map((d) => ({ ...d }));
    },
    updateDraft(draft) {
      drafts.set(draft.id, { ...draft });
    },
    listMetrics() {
      return metrics.map((m) => ({ ...m }));
    },
  };
}

export const TOOL_NAMES = [
  "create_draft",
  "schedule_post",
  "list_scheduled",
  "get_metrics",
  "reschedule",
  "publish_now",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface ToolContext {
  store: McpStore;
  limiter: RateLimiter;
  log: CallLog;
  now?: () => Date;
}

const VALID_PLATFORMS = ["facebook", "instagram", "youtube", "tiktok", "x", "linkedin"];

function asRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args)
    ? (args as Record<string, unknown>)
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

export function describeTools(): { name: ToolName; description: string; inputSchema: unknown }[] {
  return [
    {
      name: "create_draft",
      description: "Create a draft post. Body is required; platforms is an optional list of facebook|instagram|youtube|tiktok|x|linkedin.",
      inputSchema: { type: "object", properties: { body: { type: "string" }, platforms: { type: "array", items: { type: "string" } } }, required: ["body"] },
    },
    {
      name: "schedule_post",
      description: "Schedule a draft (draftId) or a new post (body) for a future ISO time (scheduledAt).",
      inputSchema: { type: "object", properties: { draftId: { type: "string" }, body: { type: "string" }, platforms: { type: "array", items: { type: "string" } }, scheduledAt: { type: "string" } }, required: ["scheduledAt"] },
    },
    {
      name: "list_scheduled",
      description: "List scheduled posts.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_metrics",
      description: "Get stored post metrics (from the nightly metrics job). Returns zeros with a note when no metrics are stored yet.",
      inputSchema: { type: "object", properties: { postId: { type: "string" } } },
    },
    {
      name: "reschedule",
      description: "Move a scheduled post to a new future ISO time.",
      inputSchema: { type: "object", properties: { id: { type: "string" }, scheduledAt: { type: "string" } }, required: ["id", "scheduledAt"] },
    },
    {
      name: "publish_now",
      description: "Publish a draft NOW — requires { confirm: true }. The post is handed to the scheduler as due immediately; this server never publishes to a platform directly.",
      inputSchema: { type: "object", properties: { id: { type: "string" }, confirm: { type: "boolean" } }, required: ["id", "confirm"] },
    },
  ];
}

export function handleToolCall(
  name: string,
  args: unknown,
  ctx: ToolContext,
): ToolResult {
  const now = ctx.now ? ctx.now() : new Date();
  if (!TOOL_NAMES.includes(name as ToolName)) {
    ctx.log.record(name, false, "unknown_tool");
    return { ok: false, error: `unknown tool: ${name}` };
  }
  if (!ctx.limiter.allow(now.getTime())) {
    ctx.log.record(name, false, "rate_limited");
    return { ok: false, error: "rate_limited: too many tool calls — wait a minute and retry" };
  }
  const a = asRecord(args);
  const store = ctx.store;

  if (name === "create_draft") {
    const body = typeof a.body === "string" ? a.body.trim() : "";
    if (!body) {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "body is required" };
    }
    const platforms = parsePlatforms(a.platforms);
    if (platforms === null) {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "platforms must be an array of known platform ids" };
    }
    const draft = store.createDraft(body, platforms);
    ctx.log.record(name, true);
    return { ok: true, data: draft };
  }

  if (name === "schedule_post") {
    const scheduledAt = parseFutureIso(a.scheduledAt, now);
    if (!scheduledAt) {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "scheduledAt must be a future ISO timestamp" };
    }
    const platforms = parsePlatforms(a.platforms);
    if (platforms === null) {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "platforms must be an array of known platform ids" };
    }
    let draft: McpDraft | undefined;
    if (typeof a.draftId === "string") {
      draft = store.getDraft(a.draftId);
      if (!draft) {
        ctx.log.record(name, false, "validation");
        return { ok: false, error: `no draft with id ${a.draftId}` };
      }
    } else if (typeof a.body === "string" && a.body.trim()) {
      draft = store.createDraft(a.body.trim(), platforms);
    } else {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "schedule_post needs draftId or body" };
    }
    draft = { ...draft, status: "scheduled", scheduledAt };
    store.updateDraft(draft);
    ctx.log.record(name, true);
    return { ok: true, data: draft };
  }

  if (name === "list_scheduled") {
    ctx.log.record(name, true);
    return { ok: true, data: store.listScheduled() };
  }

  if (name === "get_metrics") {
    const rows = store.listMetrics();
    const filtered =
      typeof a.postId === "string" ? rows.filter((r) => r.postId === a.postId) : rows;
    const reach = filtered.reduce((s, r) => s + r.reach, 0);
    const engagement = filtered.reduce((s, r) => s + r.engagement, 0);
    ctx.log.record(name, true);
    return {
      ok: true,
      data: {
        posts: filtered.length,
        reach,
        engagement,
        rows: filtered,
        note:
          filtered.length === 0
            ? "No metrics stored yet — the nightly metrics job writes them. Nothing here is live data."
            : undefined,
      },
    };
  }

  if (name === "reschedule") {
    if (typeof a.id !== "string") {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "id is required" };
    }
    const scheduledAt = parseFutureIso(a.scheduledAt, now);
    if (!scheduledAt) {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "scheduledAt must be a future ISO timestamp" };
    }
    const draft = store.getDraft(a.id);
    if (!draft || draft.status !== "scheduled") {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: `no scheduled post with id ${a.id}` };
    }
    const updated = { ...draft, scheduledAt };
    store.updateDraft(updated);
    ctx.log.record(name, true);
    return { ok: true, data: updated };
  }

  if (name === "publish_now") {
    if (typeof a.id !== "string") {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: "id is required" };
    }
    // Confirmation gate: refuse without an explicit confirm flag.
    if (a.confirm !== true) {
      ctx.log.record(name, false, "publish_refused_no_confirm");
      return {
        ok: false,
        error: "publish_now refused: pass { confirm: true } to confirm publishing this post now",
      };
    }
    const draft = store.getDraft(a.id);
    if (!draft || draft.status === "published") {
      ctx.log.record(name, false, "validation");
      return { ok: false, error: `no publishable draft with id ${a.id}` };
    }
    const handedOff: McpDraft = {
      ...draft,
      status: "scheduled",
      scheduledAt: now.toISOString(),
    };
    store.updateDraft(handedOff);
    ctx.log.record(name, true);
    return {
      ok: true,
      data: {
        ...handedOff,
        handedOff: true,
        note: "Due immediately — the Cloudflare scheduler publishes it through the provider adapters. This server never posts to a platform directly.",
      },
    };
  }

  ctx.log.record(name, false, "unknown_tool");
  return { ok: false, error: `unknown tool: ${name}` };
}
