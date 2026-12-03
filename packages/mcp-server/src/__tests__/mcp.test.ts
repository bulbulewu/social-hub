// MCP server tests (Phase 9, Prompt 9.3) — mocked store, no network.
// Proves: auth (hash + constant-time verify + startup refusal),
// publish_now refuses without confirm (and logs the refusal),
// tools work end-to-end over stdio JSON-RPC, rate limiting refuses
// the 31st call in a minute.
import { describe, expect, it } from "vitest";
import { checkStartupAuth, generateToken, hashToken, verifyToken } from "../auth.ts";
import { CallLog, RateLimiter } from "../ratelimit.ts";
import { createMemoryStore, handleToolCall, type ToolContext } from "../tools.ts";
import { serveMcp } from "../server.ts";

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    store: createMemoryStore(),
    limiter: new RateLimiter(30),
    log: new CallLog(),
    now: () => new Date("2026-11-28T12:00:00Z"),
    ...overrides,
  };
}

describe("auth", () => {
  it("hashes, verifies, and rejects a wrong token", () => {
    const token = generateToken();
    expect(token.startsWith("sh_pat_")).toBe(true);
    const hash = hashToken(token);
    expect(verifyToken(token, hash)).toBe(true);
    expect(verifyToken("sh_pat_wrong", hash)).toBe(false);
    expect(verifyToken(token, "deadbeef")).toBe(false);
  });

  it("startup refuses without a hash, without a token, or on mismatch", () => {
    const token = generateToken();
    const hash = hashToken(token);
    expect(checkStartupAuth({})).toContain("HASH");
    expect(checkStartupAuth({ SOCIAL_HUB_MCP_TOKEN_HASH: hash })).toContain("TOKEN");
    expect(
      checkStartupAuth({ SOCIAL_HUB_MCP_TOKEN_HASH: hash, SOCIAL_HUB_MCP_TOKEN: "sh_pat_nope" }),
    ).toContain("does not match");
    expect(
      checkStartupAuth({ SOCIAL_HUB_MCP_TOKEN_HASH: hash, SOCIAL_HUB_MCP_TOKEN: token }),
    ).toBeNull();
  });
});

describe("tools", () => {
  it("create → schedule → list → reschedule flow works", () => {
    const c = ctx();
    const created = handleToolCall("create_draft", { body: "Hello world", platforms: ["facebook"] }, c);
    expect(created.ok).toBe(true);
    const id = (created.data as { id: string }).id;
    const scheduled = handleToolCall(
      "schedule_post",
      { draftId: id, scheduledAt: "2026-11-29T10:00:00Z" },
      c,
    );
    expect(scheduled.ok).toBe(true);
    expect((scheduled.data as { status: string }).status).toBe("scheduled");
    const listed = handleToolCall("list_scheduled", {}, c);
    expect((listed.data as unknown[])).toHaveLength(1);
    const moved = handleToolCall("reschedule", { id, scheduledAt: "2026-11-30T10:00:00Z" }, c);
    expect(moved.ok).toBe(true);
    expect((moved.data as { scheduledAt: string }).scheduledAt).toBe("2026-11-30T10:00:00.000Z");
  });

  it("schedule_post refuses a past time and unknown platforms", () => {
    const c = ctx();
    expect(
      handleToolCall("schedule_post", { body: "x", scheduledAt: "2026-11-28T11:00:00Z" }, c).ok,
    ).toBe(false);
    expect(
      handleToolCall("create_draft", { body: "x", platforms: ["myspace"] }, c).ok,
    ).toBe(false);
  });

  it("publish_now REFUSES without confirm and logs the refusal", () => {
    const c = ctx();
    const created = handleToolCall("create_draft", { body: "Go live", platforms: [] }, c);
    const id = (created.data as { id: string }).id;
    const refused = handleToolCall("publish_now", { id }, c);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("confirm");
    expect(c.log.all.some((e) => e.tool === "publish_now" && e.reason === "publish_refused_no_confirm")).toBe(true);
    // The draft is untouched by the refusal.
    expect(c.store.getDraft(id)?.status).toBe("draft");
    // With confirm it hands off as due-immediately, never a fake publish.
    const confirmed = handleToolCall("publish_now", { id, confirm: true }, c);
    expect(confirmed.ok).toBe(true);
    expect((confirmed.data as { handedOff: boolean }).handedOff).toBe(true);
    expect((confirmed.data as { status: string }).status).toBe("scheduled");
  });

  it("get_metrics with no stored metrics returns zeros and says so", () => {
    const c = ctx();
    const res = handleToolCall("get_metrics", {}, c);
    expect(res.ok).toBe(true);
    expect((res.data as { posts: number }).posts).toBe(0);
    expect((res.data as { note?: string }).note).toContain("No metrics stored yet");
  });

  it("Phase 11: all 16 non-Reddit platforms are accepted by the tools", () => {
    const c = ctx();
    const all = [
      "facebook", "instagram", "youtube", "tiktok", "x", "linkedin",
      "pinterest", "threads", "bluesky", "google_business", "telegram",
      "tumblr", "vk", "mastodon", "vimeo", "woocommerce",
    ];
    const created = handleToolCall("create_draft", { body: "All platforms", platforms: all }, c);
    expect(created.ok).toBe(true);
    expect((created.data as { platforms: string[] }).platforms).toEqual(all);
    const scheduled = handleToolCall(
      "schedule_post",
      { body: "All platforms", platforms: all, scheduledAt: "2026-11-29T10:00:00Z" },
      c,
    );
    expect(scheduled.ok).toBe(true);
  });

  it("Phase 11: reddit is refused everywhere with a clear not-available error", () => {
    const c = ctx();
    const draft = handleToolCall("create_draft", { body: "x", platforms: ["reddit"] }, c);
    expect(draft.ok).toBe(false);
    expect(draft.error).toContain("not available");
    expect(draft.error).toContain("2026-10-31");
    const scheduled = handleToolCall(
      "schedule_post",
      { body: "x", platforms: ["facebook", "reddit"], scheduledAt: "2026-11-29T10:00:00Z" },
      c,
    );
    expect(scheduled.ok).toBe(false);
    expect(scheduled.error).toContain("not available");
    // A draft that somehow already carries reddit can never publish.
    const store = createMemoryStore();
    const legacy = store.createDraft("legacy", ["reddit"]);
    const cc = ctx({ store });
    const refused = handleToolCall("publish_now", { id: legacy.id, confirm: true }, cc);
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("not available");
    expect(store.getDraft(legacy.id)?.status).toBe("draft");
    // Unknown platforms are still refused (generic validation).
    expect(
      handleToolCall("create_draft", { body: "x", platforms: ["myspace"] }, c).ok,
    ).toBe(false);
  });

  it("rate limiter refuses the 31st call in a minute", () => {
    const c = ctx({ limiter: new RateLimiter(2) });
    expect(handleToolCall("list_scheduled", {}, c).ok).toBe(true);
    expect(handleToolCall("list_scheduled", {}, c).ok).toBe(true);
    const third = handleToolCall("list_scheduled", {}, c);
    expect(third.ok).toBe(false);
    expect(third.error).toContain("rate_limited");
    expect(handleToolCall("nope_tool", {}, c).ok).toBe(false);
  });

  it("every tool call is logged", () => {
    const c = ctx();
    handleToolCall("create_draft", { body: "logged" }, c);
    handleToolCall("list_scheduled", {}, c);
    expect(c.log.all).toHaveLength(2);
    expect(c.log.all[0]?.tool).toBe("create_draft");
    expect(c.log.all[0]?.ok).toBe(true);
  });
});

describe("stdio JSON-RPC", () => {
  async function run(lines: string[]): Promise<string[]> {
    const out: string[] = [];
    const c = ctx();
    await serveMcp(
      (async function* (): AsyncIterable<string> {
        for (const l of lines) yield l;
      })(),
      (line) => out.push(line),
      { ...c, store: c.store, limiter: c.limiter, log: c.log },
    );
    return out;
  }

  it("initialize, tools/list and tools/call round-trip; bad JSON gets -32700", async () => {
    const out = await run([
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "create_draft", arguments: { body: "via stdio" } },
      }),
      "not json at all",
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "nope/method" }),
    ]);
    expect(out).toHaveLength(5);
    const init = JSON.parse(out[0] ?? "") as { result: { serverInfo: { name: string } } };
    expect(init.result.serverInfo.name).toBe("social-hub");
    const list = JSON.parse(out[1] ?? "") as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((t) => t.name)).toContain("publish_now");
    const call = JSON.parse(out[2] ?? "") as { result: { isError: boolean } };
    expect(call.result.isError).toBe(false);
    const parseErr = JSON.parse(out[3] ?? "") as { error: { code: number } };
    expect(parseErr.error.code).toBe(-32700);
    const unknown = JSON.parse(out[4] ?? "") as { error: { code: number } };
    expect(unknown.error.code).toBe(-32601);
  });
});
