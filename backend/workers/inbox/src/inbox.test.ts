// Inbox Worker tests (Phase 8 — DONE WHEN, mocked).
// No Meta app, no Supabase project, no Cloudflare account: an
// in-memory store + a recording mock DM sender prove the flow —
// one keyword comment → exactly one DM, second identical comment →
// none, opted-out user → none, over cap → none, non-keyword → none.
// Signature tests prove X-Hub-Signature-256 verification.
import { describe, expect, it } from "vitest";
import {
  type AutoReplyLogEntry,
  type AutomationRule,
  type AutomationRun,
  type IncomingComment,
  type InboxProvider,
} from "@social-hub/core";
import { handleIncoming, type DmSenderLookup, type InboxStore } from "./inboxWorker";
import { handleReply } from "./reply";
import { parseMetaWebhook, signMetaBody, verifyMetaSignature } from "./verify";
import worker from "./index";

const NOW = new Date("2026-11-28T12:00:00Z");

function comment(overrides: Partial<IncomingComment> = {}): IncomingComment {
  return {
    id: "cmt_1",
    workspaceId: "ws_1",
    provider: "facebook",
    accountId: "page_1",
    senderId: "psid_1",
    senderName: "Ayesha",
    body: "LINK please!",
    channel: "comment",
    postExternalId: "post_9",
    receivedAt: "2026-11-28T11:00:00Z",
    ...overrides,
  };
}

function rule(overrides: Partial<AutomationRule> = {}): AutomationRule {
  return {
    id: "rule_1",
    workspaceId: "ws_1",
    name: "Link on keyword",
    trigger: "keyword_comment",
    keyword: "link",
    conditions: {},
    actions: [{ kind: "send_dm", text: "Hi {name}, here is the link" }],
    enabled: true,
    ...overrides,
  };
}

/** In-memory InboxStore for tests (mirrors the Supabase store's rules). */
class MemoryInboxStore implements InboxStore {
  messages = new Map<string, IncomingComment>();
  rules: AutomationRule[] = [rule()];
  optOuts = new Set<string>();
  runs: Omit<AutomationRun, "id">[] = [];
  autoReplyLog: Omit<AutoReplyLogEntry, "id">[] = [];
  /** Simulates the workspace live opt-in (Phase 11). The Phase 8
   *  tests assume a workspace that opted in, so the legacy live rule
   *  keeps sending; Phase 11 tests flip this to false. */
  liveEnabled = true;

  async insertMessage(msg: IncomingComment): Promise<boolean> {
    if (this.messages.has(msg.id)) return false;
    this.messages.set(msg.id, msg);
    return true;
  }

  async listRules(workspaceId: string): Promise<AutomationRule[]> {
    return this.rules.filter((r) => r.workspaceId === workspaceId && r.enabled);
  }

  async listOptOuts(): Promise<string[]> {
    return [...this.optOuts];
  }

  async hasDmForComment(_ws: string, commentId: string): Promise<boolean> {
    return this.runs.some(
      (r) => r.triggerRef === commentId && r.action === "send_dm" && r.result.startsWith("dm_sent"),
    );
  }

  async listSentDmsSince(
    _ws: string,
    sinceIso: string,
  ): Promise<{ provider: InboxProvider; senderId: string; sentAt: string }[]> {
    const out: { provider: InboxProvider; senderId: string; sentAt: string }[] = [];
    for (const r of this.runs) {
      if (r.action !== "send_dm" || !r.result.startsWith("dm_sent")) continue;
      if (r.createdAt < sinceIso) continue;
      const msg = this.messages.get(r.triggerRef);
      if (!msg) continue;
      out.push({ provider: msg.provider, senderId: msg.senderId, sentAt: r.createdAt });
    }
    return out;
  }

  async countDmsOnDay(_ws: string, day: string): Promise<number> {
    return this.runs.filter(
      (r) =>
        r.action === "send_dm" &&
        r.result.startsWith("dm_sent") &&
        r.createdAt.slice(0, 10) === day,
    ).length;
  }

  async recordOptOut(_ws: string, provider: InboxProvider, senderId: string): Promise<void> {
    this.optOuts.add(`${provider}:${senderId}`);
  }

  async logRun(run: Omit<AutomationRun, "id">): Promise<void> {
    this.runs.push(run);
  }

  async getAutoReplySettings(): Promise<{ liveEnabled: boolean; liveConfirmedAt: string | null }> {
    return { liveEnabled: this.liveEnabled, liveConfirmedAt: this.liveEnabled ? NOW.toISOString() : null };
  }

  async logAutoReply(entry: Omit<AutoReplyLogEntry, "id">): Promise<void> {
    this.autoReplyLog.push(entry);
  }

  async markReplied(messageId: string): Promise<void> {
    this.repliedIds.add(messageId);
  }

  /** Message ids marked replied (test helper). */
  repliedIds = new Set<string>();
}

function mockSenders() {
  const sent: { id: string; recipientId: string; text: string }[] = [];
  const lookup: DmSenderLookup = {
    get: (provider) =>
      provider === "facebook" || provider === "instagram"
        ? {
            sendDm: async (dm) => {
              sent.push({ id: dm.id, recipientId: dm.recipientId, text: dm.text });
              return { ok: true, externalId: `mid_${dm.id}`, sentAt: NOW.toISOString() };
            },
          }
        : undefined,
  };
  return { lookup, sent };
}

describe("handleIncoming — DONE WHEN (mock provider + mock store)", () => {
  it("one keyword comment triggers exactly one DM and the run log shows it", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment(), NOW);
    expect(res.dmSent).toBe(true);
    expect(sent.length).toBe(1);
    expect(sent[0]?.recipientId).toBe("psid_1");
    expect(sent[0]?.text).toContain("Hi Ayesha");
    expect(store.runs.length).toBe(1);
    expect(store.runs[0]?.action).toBe("send_dm");
    expect(store.runs[0]?.result).toContain("dm_sent");
  });

  it("a second identical comment sends no second DM (dedupe)", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    await handleIncoming(store, lookup, comment(), NOW);
    const second = await handleIncoming(store, lookup, comment(), NOW);
    expect(second.stored).toBe(false);
    expect(second.dmSent).toBe(false);
    expect(sent.length).toBe(1);
    expect(store.runs.length).toBe(1);
  });

  it("an opted-out user gets no DM", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    store.optOuts.add("facebook:psid_1");
    const res = await handleIncoming(store, lookup, comment(), NOW);
    expect(res.dmSent).toBe(false);
    expect(res.decision.reason).toBe("opted_out");
    expect(sent.length).toBe(0);
  });

  it("STOP records the opt-out and sends no DM", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment({ body: "STOP please" }), NOW);
    expect(res.dmSent).toBe(false);
    expect(store.optOuts.has("facebook:psid_1")).toBe(true);
    expect(sent.length).toBe(0);
  });

  it("over the daily cap sends no DM", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    // 20 DMs already sent today (the default cap).
    for (let i = 0; i < 20; i++) {
      store.runs.push({
        ruleId: "rule_1",
        workspaceId: "ws_1",
        triggerRef: `cmt_old_${i}`,
        action: "send_dm",
        result: "dm_sent (rule rule_1)",
        createdAt: "2026-11-28T09:00:00Z",
      });
    }
    const res = await handleIncoming(store, lookup, comment(), NOW);
    expect(res.dmSent).toBe(false);
    expect(res.decision.reason).toBe("daily_cap");
    expect(sent.length).toBe(0);
  });

  it("a non-keyword comment sends no DM and logs no run", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment({ body: "Nice photo!" }), NOW);
    expect(res.dmSent).toBe(false);
    expect(res.decision.reason).toBe("no_match");
    expect(sent.length).toBe(0);
    expect(store.runs.length).toBe(0);
  });

  it("a failed DM send is logged as dm_failed and a redelivery can retry", async () => {
    const store = new MemoryInboxStore();
    const failing: DmSenderLookup = {
      get: () => ({
        sendDm: async () => ({ ok: false, error: { kind: "transient" as const, message: "boom" } }),
      }),
    };
    const res = await handleIncoming(store, failing, comment(), NOW);
    expect(res.dmSent).toBe(false);
    expect(store.runs[0]?.result).toContain("dm_failed");
    // The failed send must NOT count as "already sent".
    expect(await store.hasDmForComment("ws_1", "cmt_1")).toBe(false);
  });
});

describe("handleIncoming — Phase 11 auto-replies with test mode (mocked)", () => {
  it("a test-mode rule logs would_send and never calls the sender", async () => {
    const store = new MemoryInboxStore();
    store.rules = [rule({ autoReplyMode: "test", aiReply: true })];
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment(), NOW);
    expect(res.dmSent).toBe(false);
    expect(res.autoReply.outcome).toBe("would_send");
    expect(res.autoReply.reason).toBe("test_mode");
    expect(sent.length).toBe(0);
    expect(store.autoReplyLog.length).toBe(1);
    const entry = store.autoReplyLog[0];
    expect(entry?.status).toBe("would_send");
    expect(entry?.mode).toBe("test");
    expect(entry?.recipientId).toBe("psid_1");
    expect(entry?.recipientName).toBe("Ayesha");
    expect(entry?.replyText).toContain("Hi Ayesha");
    expect(entry?.ruleId).toBe("rule_1");
    // The run log shows the test evaluation too.
    expect(store.runs[0]?.action).toBe("auto_reply_test");
    expect(store.runs[0]?.result).toContain("would_send");
  });

  it("a live rule with the opt-in OFF is blocked and logged, nothing sent", async () => {
    const store = new MemoryInboxStore();
    store.rules = [rule({ autoReplyMode: "live" })];
    store.liveEnabled = false;
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment(), NOW);
    expect(res.dmSent).toBe(false);
    expect(res.autoReply.outcome).toBe("no_send");
    expect(res.autoReply.reason).toBe("live_not_enabled");
    expect(sent.length).toBe(0);
    expect(store.autoReplyLog[0]?.status).toBe("blocked");
    expect(store.autoReplyLog[0]?.reason).toBe("live_not_enabled");
    expect(store.autoReplyLog[0]?.mode).toBe("live");
  });

  it("a live rule with the opt-in ON sends and logs status sent", async () => {
    const store = new MemoryInboxStore();
    store.rules = [rule({ autoReplyMode: "live" })];
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment(), NOW);
    expect(res.dmSent).toBe(true);
    expect(res.autoReply.outcome).toBe("send");
    expect(sent.length).toBe(1);
    expect(store.autoReplyLog[0]?.status).toBe("sent");
    expect(store.autoReplyLog[0]?.mode).toBe("live");
  });

  it("a legacy rule (no mode) without the opt-in is blocked — no silent live send", async () => {
    const store = new MemoryInboxStore();
    store.liveEnabled = false; // default rule() has no autoReplyMode
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment(), NOW);
    expect(res.dmSent).toBe(false);
    expect(res.autoReply.reason).toBe("live_not_enabled");
    expect(sent.length).toBe(0);
  });

  it("test-mode evaluations do not consume the cap: three identical comments all log would_send", async () => {
    const store = new MemoryInboxStore();
    store.rules = [rule({ autoReplyMode: "test" })];
    const { lookup, sent } = mockSenders();
    for (let i = 0; i < 3; i++) {
      const res = await handleIncoming(store, lookup, comment({ id: `cmt_t${i}` }), NOW);
      expect(res.autoReply.outcome).toBe("would_send");
    }
    expect(sent.length).toBe(0);
    expect(store.autoReplyLog.filter((e) => e.status === "would_send").length).toBe(3);
  });

  it("a failed live send logs blocked/send_failed and a redelivery can retry", async () => {
    const store = new MemoryInboxStore();
    store.rules = [rule({ autoReplyMode: "live" })];
    const failing: DmSenderLookup = {
      get: () => ({
        sendDm: async () => ({ ok: false, error: { kind: "transient" as const, message: "boom" } }),
      }),
    };
    const res = await handleIncoming(store, failing, comment(), NOW);
    expect(res.dmSent).toBe(false);
    expect(store.autoReplyLog[0]?.status).toBe("blocked");
    expect(store.autoReplyLog[0]?.reason).toBe("send_failed");
    expect(await store.hasDmForComment("ws_1", "cmt_1")).toBe(false);
  });
});

describe("verifyMetaSignature", () => {
  const SECRET = "test-app-secret";

  it("accepts a correctly signed body", async () => {
    const body = '{"object":"page","entry":[]}';
    const sig = await signMetaBody(body, SECRET);
    expect(await verifyMetaSignature(body, sig, SECRET)).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const body = '{"object":"page","entry":[]}';
    const sig = await signMetaBody(body, SECRET);
    expect(await verifyMetaSignature('{"object":"page","entry":[{"id":"x"}]}', sig, SECRET)).toBe(false);
  });

  it("rejects a wrong secret, a missing header and a malformed header", async () => {
    const body = '{"object":"page"}';
    const sig = await signMetaBody(body, SECRET);
    expect(await verifyMetaSignature(body, sig, "wrong-secret")).toBe(false);
    expect(await verifyMetaSignature(body, null, SECRET)).toBe(false);
    expect(await verifyMetaSignature(body, "not-a-signature", SECRET)).toBe(false);
    expect(await verifyMetaSignature(body, sig, "")).toBe(false);
  });
});

describe("parseMetaWebhook", () => {
  it("parses a Facebook feed comment and an Instagram comment", () => {
    const rows = parseMetaWebhook(
      {
        object: "page",
        entry: [
          {
            id: "page_1",
            time: 1794000000,
            changes: [
              {
                field: "feed",
                value: {
                  item: "comment",
                  comment_id: "cmt_9",
                  sender_id: "psid_9",
                  sender_name: "Rahim",
                  message: "LINK please",
                  post_id: "post_9",
                },
              },
            ],
          },
          {
            id: "ig_1",
            time: 1794000000,
            changes: [
              {
                field: "comments",
                value: { id: "ig_cmt_1", text: "price?", from: { id: "ig_user_1", username: "rahim" } },
              },
            ],
          },
        ],
      },
      "ws_1",
    );
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatchObject({ id: "cmt_9", provider: "facebook", senderId: "psid_9", body: "LINK please" });
    expect(rows[1]).toMatchObject({ id: "ig_cmt_1", provider: "instagram", senderId: "ig_user_1" });
  });

  it("ignores unknown payload shapes", () => {
    expect(parseMetaWebhook(null, "ws_1")).toEqual([]);
    expect(parseMetaWebhook({ entry: [{ changes: [{ field: "feed", value: { item: "like" } }] }] }, "ws_1")).toEqual([]);
  });
});

describe("worker fetch — verification handshake + signature gate", () => {
  const env = {
    SUPABASE_URL: "https://example.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    META_APP_SECRET: "test-app-secret",
    META_VERIFY_TOKEN: "verify-me",
  };

  it("answers the Meta verification handshake with the challenge", async () => {
    const res = await worker.fetch(
      new Request("https://worker.invalid/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=CHALLENGE_1"),
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("CHALLENGE_1");
  });

  it("rejects a handshake with the wrong verify token", async () => {
    const res = await worker.fetch(
      new Request("https://worker.invalid/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x"),
      env,
    );
    expect(res.status).toBe(403);
  });

  it("rejects a POST with a bad signature before touching Supabase", async () => {
    const res = await worker.fetch(
      new Request("https://worker.invalid/webhook", {
        method: "POST",
        headers: { "X-Hub-Signature-256": "sha256=deadbeef" },
        body: '{"object":"page","entry":[]}',
      }),
      env,
    );
    expect(res.status).toBe(401);
  });
});

describe("handleReply — manual inbox replies (Phase 9 follow-up)", () => {
  it("sends the reply through the provider and marks the thread replied", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    await store.insertMessage(comment());
    const res = await handleReply(
      store,
      lookup,
      {
        workspaceId: "ws_1",
        provider: "facebook",
        accountId: "page_1",
        recipientId: "psid_1",
        text: "Thanks for asking!",
        messageId: "cmt_1",
      },
      NOW,
    );
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("mid_reply_cmt_1");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("Thanks for asking!");
    expect(store.repliedIds.has("cmt_1")).toBe(true);
  });

  it("no sender registered → no_sender, thread stays unreplied", async () => {
    const store = new MemoryInboxStore();
    const emptyLookup: DmSenderLookup = { get: () => undefined };
    const res = await handleReply(store, emptyLookup, {
      workspaceId: "ws_1",
      provider: "facebook",
      accountId: "page_1",
      recipientId: "psid_1",
      text: "Hi",
      messageId: "cmt_1",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("no_sender");
    expect(store.repliedIds.size).toBe(0);
  });

  it("empty text and over-long text are rejected before any send", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    const base = {
      workspaceId: "ws_1",
      provider: "facebook" as const,
      accountId: "page_1",
      recipientId: "psid_1",
    };
    expect((await handleReply(store, lookup, { ...base, text: "   " })).ok).toBe(false);
    expect(
      (await handleReply(store, lookup, { ...base, text: "x".repeat(2001) })).ok,
    ).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("a failed send does NOT mark the thread replied (retry possible)", async () => {
    const store = new MemoryInboxStore();
    const failing: DmSenderLookup = {
      get: () => ({
        sendDm: async () => ({ ok: false, error: { kind: "transient", message: "platform down" } }),
      }),
    };
    const res = await handleReply(store, failing, {
      workspaceId: "ws_1",
      provider: "facebook",
      accountId: "page_1",
      recipientId: "psid_1",
      text: "Hi",
      messageId: "cmt_1",
    });
    expect(res.ok).toBe(false);
    expect(store.repliedIds.size).toBe(0);
  });
});

describe("worker fetch — POST /reply auth gate", () => {
  const env = {
    SUPABASE_URL: "https://example.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    META_APP_SECRET: "app-secret",
    META_VERIFY_TOKEN: "verify-token",
    INBOX_REPLY_SECRET: "reply-secret",
  };

  it("refuses /reply without the Bearer secret", async () => {
    const res = await worker.fetch(
      new Request("https://worker.invalid/reply", {
        method: "POST",
        body: JSON.stringify({
          workspaceId: "ws_1",
          provider: "facebook",
          accountId: "page_1",
          recipientId: "psid_1",
          text: "Hi",
        }),
      }),
      env,
    );
    expect(res.status).toBe(401);
  });

  it("refuses /reply when no secret is configured at all", async () => {
    const { INBOX_REPLY_SECRET: _dropped, ...noSecret } = env;
    const res = await worker.fetch(
      new Request("https://worker.invalid/reply", {
        method: "POST",
        headers: { Authorization: "Bearer reply-secret" },
        body: JSON.stringify({
          workspaceId: "ws_1",
          provider: "facebook",
          accountId: "page_1",
          recipientId: "psid_1",
          text: "Hi",
        }),
      }),
      noSecret,
    );
    expect(res.status).toBe(500);
  });
});

describe("handleIncoming outbound webhooks (Phase 11)", () => {
  type Notified = { event: string; workspaceId: string; data: Record<string, unknown> };
  function recordingNotifier() {
    const notified: Notified[] = [];
    return {
      notified,
      notifier: {
        notify: async (event: string, workspaceId: string, data: Record<string, unknown>) => {
          notified.push({ event, workspaceId, data });
        },
      },
    };
  }

  it("notifies inbox.message_received once per new message", async () => {
    const store = new MemoryInboxStore();
    const { lookup } = mockSenders();
    const { notified, notifier } = recordingNotifier();
    const res = await handleIncoming(store, lookup, comment(), NOW, notifier as never);
    expect(res.stored).toBe(true);
    expect(notified).toHaveLength(1);
    expect(notified[0].event).toBe("inbox.message_received");
    expect(notified[0].workspaceId).toBe("ws_1");
    expect(notified[0].data).toMatchObject({
      messageId: "cmt_1",
      provider: "facebook",
      senderId: "psid_1",
      body: "LINK please!",
      channel: "comment",
    });
  });

  it("does not notify for a redelivered (deduped) message", async () => {
    const store = new MemoryInboxStore();
    const { lookup } = mockSenders();
    const { notified, notifier } = recordingNotifier();
    await handleIncoming(store, lookup, comment(), NOW, notifier as never);
    const second = await handleIncoming(store, lookup, comment(), NOW, notifier as never);
    expect(second.stored).toBe(false);
    expect(notified).toHaveLength(1);
  });

  it("a throwing notifier never breaks storing or the DM flow", async () => {
    const store = new MemoryInboxStore();
    const { lookup, sent } = mockSenders();
    const res = await handleIncoming(store, lookup, comment(), NOW, {
      notify: async () => {
        throw new Error("webhook endpoint down");
      },
    });
    expect(res.stored).toBe(true);
    expect(res.dmSent).toBe(true);
    expect(sent.length).toBe(1);
  });

  it("notifies even when no rule matches the message", async () => {
    const store = new MemoryInboxStore();
    const { lookup } = mockSenders();
    const { notified, notifier } = recordingNotifier();
    const res = await handleIncoming(
      store,
      lookup,
      comment({ body: "Nice photo!" }),
      NOW,
      notifier as never,
    );
    expect(res.stored).toBe(true);
    expect(res.dmSent).toBe(false);
    expect(notified).toHaveLength(1);
    expect(notified[0].event).toBe("inbox.message_received");
  });
});
