// Supabase store for the inbox Worker (Phase 8).
//
// Same REST pattern as the scheduler's SupabaseStore (Phase 2) and the
// RSS store (Phase 3): service role key from Worker secrets only,
// never in the repo. Tables: inbox_messages, automation_rules,
// automation_runs, inbox_opt_outs (migration 0004).
//
// Dedupe note: insertMessage() first checks for an existing row with
// the same external_id in the workspace, because the unique
// (social_account_id, external_id) constraint does not dedupe when
// social_account_id is NULL (the Page was never connected in the app).
// The run log is the second backstop for DMs: hasDmForComment() only
// counts runs whose result starts with "dm_sent" — a failed send is
// NOT treated as sent, so a redelivery can retry.
import type {
  AutoReplyLogEntry,
  AutoReplySettings,
  AutomationRule,
  AutomationRun,
  IncomingComment,
  InboxProvider,
} from "@social-hub/core";
import type { InboxStore } from "./inboxWorker";
import type {
  WebhookDeliveryInput,
  WebhookStore,
  WebhookSubscription,
} from "@social-hub/core";

interface MessageRow {
  workspace_id: string;
  provider: string;
  social_account_id: string | null;
  external_id: string;
  thread_id: string | null;
  sender_id: string;
  sender_name: string | null;
  body: string;
  channel: string;
  post_external_id: string | null;
  status: string;
  received_at: string;
}

interface RuleRow {
  id: string;
  workspace_id: string;
  name: string;
  trigger: string;
  keyword: string | null;
  conditions: AutomationRule["conditions"];
  actions: AutomationRule["actions"];
  enabled: boolean;
  daily_cap: number | null;
  auto_reply_mode: string | null;
  ai_reply: boolean | null;
}

interface RunRow {
  trigger_ref: string;
  action: string;
  result: string;
  created_at: string;
}

interface OptOutRow {
  provider: string;
  sender_id: string;
}

export class SupabaseInboxStore implements InboxStore, WebhookStore {
  private readonly url: string;
  private readonly serviceKey: string;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.url = supabaseUrl.replace(/\/+$/, "");
    this.serviceKey = serviceRoleKey;
  }

  private async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: this.serviceKey,
        Authorization: `Bearer ${this.serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new Error(`Supabase REST ${res.status} on ${path}`);
    }
    return (await res.json()) as T;
  }

  /** Resolve a webhook account id (Page / IG user id) to a workspace. */
  async workspaceForAccount(
    provider: InboxProvider,
    externalAccountId: string,
  ): Promise<string | null> {
    const rows = await this.rest<{ workspace_id: string }[]>(
      `social_accounts?select=workspace_id&provider=eq.${provider}&external_account_id=eq.${encodeURIComponent(externalAccountId)}&status=eq.active`,
    );
    const workspaceIds = [...new Set(rows.map((r) => r.workspace_id))];
    if (workspaceIds.length <= 1) return workspaceIds[0] ?? null;
    // Same external account linked in several workspaces (the old
    // shared-setup bug): route only to the workspace that verified
    // it with a test post; ambiguous = fail closed, never guess.
    try {
      const verified = await this.rest<{ workspace_id: string }[]>(
        `platform_live_status?select=workspace_id&platform=eq.${provider}` +
          `&live_verified=eq.true&workspace_id=in.(${workspaceIds.join(",")})`,
      );
      const verifiedIds = [...new Set(verified.map((r) => r.workspace_id))];
      if (verifiedIds.length === 1) return verifiedIds[0]!;
    } catch {
      // Fall through to ambiguous.
    }
    return null;
  }

  async insertMessage(msg: IncomingComment): Promise<boolean> {
    const existing = await this.rest<{ id: string }[]>(
      `inbox_messages?select=id&workspace_id=eq.${msg.workspaceId}&external_id=eq.${encodeURIComponent(msg.id)}&limit=1`,
    );
    if (existing.length > 0) return false;
    const account = await this.rest<{ id: string }[]>(
      `social_accounts?select=id&workspace_id=eq.${msg.workspaceId}&provider=eq.${msg.provider}&external_account_id=eq.${encodeURIComponent(msg.accountId)}&limit=1`,
    );
    const row: Partial<MessageRow> = {
      workspace_id: msg.workspaceId,
      provider: msg.provider,
      social_account_id: account[0]?.id ?? null,
      external_id: msg.id,
      thread_id: null,
      sender_id: msg.senderId,
      sender_name: msg.senderName || null,
      body: msg.body,
      channel: msg.channel,
      post_external_id: msg.postExternalId ?? null,
      status: "new",
      received_at: msg.receivedAt,
    };
    await this.rest("inbox_messages", { method: "POST", body: JSON.stringify(row) });
    return true;
  }

  async listRules(workspaceId: string): Promise<AutomationRule[]> {
    const rows = await this.rest<RuleRow[]>(
      `automation_rules?select=*&workspace_id=eq.${workspaceId}&enabled=eq.true&order=created_at.asc`,
    );
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      name: r.name,
      trigger: r.trigger as AutomationRule["trigger"],
      keyword: r.keyword ?? undefined,
      conditions: r.conditions ?? {},
      actions: Array.isArray(r.actions) ? r.actions : [],
      enabled: r.enabled,
      dailyCap: r.daily_cap ?? undefined,
      // Pre-Phase 11 rows have no mode (null) — the engine treats
      // them as legacy live rules (migration 0014 backfills 'live').
      autoReplyMode:
        r.auto_reply_mode === "test" || r.auto_reply_mode === "live"
          ? r.auto_reply_mode
          : undefined,
      aiReply: r.ai_reply ?? undefined,
    }));
  }

  /** Phase 11 — the workspace live auto-reply opt-in (default off). */
  async getAutoReplySettings(workspaceId: string): Promise<AutoReplySettings> {
    const rows = await this.rest<{ live_auto_replies_enabled: boolean; live_auto_replies_confirmed_at: string | null }[]>(
      `workspaces?select=live_auto_replies_enabled,live_auto_replies_confirmed_at&id=eq.${encodeURIComponent(workspaceId)}&limit=1`,
    );
    const row = rows[0];
    return {
      liveEnabled: row?.live_auto_replies_enabled ?? false,
      liveConfirmedAt: row?.live_auto_replies_confirmed_at ?? null,
    };
  }

  /** Phase 11 — write one auto-reply log row (migration 0014). */
  async logAutoReply(entry: Omit<AutoReplyLogEntry, "id">): Promise<void> {
    await this.rest("auto_reply_log", {
      method: "POST",
      body: JSON.stringify({
        workspace_id: entry.workspaceId,
        rule_id: entry.ruleId,
        trigger_ref: entry.triggerRef,
        recipient_id: entry.recipientId,
        recipient_name: entry.recipientName,
        provider: entry.provider,
        reply_text: entry.replyText,
        mode: entry.mode,
        status: entry.status,
        reason: entry.reason,
      }),
    });
  }

  async listOptOuts(workspaceId: string): Promise<string[]> {
    const rows = await this.rest<OptOutRow[]>(
      `inbox_opt_outs?select=provider,sender_id&workspace_id=eq.${workspaceId}`,
    );
    return rows.map((r) => `${r.provider}:${r.sender_id}`);
  }

  async hasDmForComment(workspaceId: string, commentId: string): Promise<boolean> {
    const rows = await this.rest<RunRow[]>(
      `automation_runs?select=result&workspace_id=eq.${workspaceId}&trigger_ref=eq.${encodeURIComponent(commentId)}&action=eq.send_dm&result=like.dm_sent*&limit=1`,
    );
    return rows.length > 0;
  }

  async listSentDmsSince(
    workspaceId: string,
    sinceIso: string,
  ): Promise<{ provider: InboxProvider; senderId: string; sentAt: string }[]> {
    // The run log does not store the sender id, so the per-user limit
    // is derived from sent DMs recorded in inbox_messages: rows whose
    // status is 'replied' via a rule are not distinguished from human
    // replies — instead we read the DM runs and join back to the
    // triggering message to get the sender. Simpler and exact: the
    // run's trigger_ref IS the comment id; fetch those messages.
    const runs = await this.rest<RunRow[]>(
      `automation_runs?select=trigger_ref,created_at&workspace_id=eq.${workspaceId}&action=eq.send_dm&result=like.dm_sent*&created_at=gte.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=200`,
    );
    if (runs.length === 0) return [];
    const ids = runs.map((r) => r.trigger_ref);
    const msgs = await this.rest<{ external_id: string; provider: string; sender_id: string }[]>(
      `inbox_messages?select=external_id,provider,sender_id&workspace_id=eq.${workspaceId}&external_id=in.(${ids.map((i) => `"${i}"`).join(",")})`,
    );
    const byId = new Map(msgs.map((m) => [m.external_id, m]));
    const out: { provider: InboxProvider; senderId: string; sentAt: string }[] = [];
    for (const r of runs) {
      const m = byId.get(r.trigger_ref);
      if (!m) continue;
      out.push({ provider: m.provider as InboxProvider, senderId: m.sender_id, sentAt: r.created_at });
    }
    return out;
  }

  async countDmsOnDay(workspaceId: string, day: string): Promise<number> {
    const start = `${day}T00:00:00Z`;
    const end = `${day}T23:59:59.999Z`;
    const rows = await this.rest<RunRow[]>(
      `automation_runs?select=id&workspace_id=eq.${workspaceId}&action=eq.send_dm&result=like.dm_sent*&created_at=gte.${encodeURIComponent(start)}&created_at=lte.${encodeURIComponent(end)}`,
    );
    return rows.length;
  }

  async recordOptOut(workspaceId: string, provider: InboxProvider, senderId: string): Promise<void> {
    await this.rest("inbox_opt_outs", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({ workspace_id: workspaceId, provider, sender_id: senderId }),
    });
  }

  async logRun(run: Omit<AutomationRun, "id">): Promise<void> {
    await this.rest("automation_runs", {
      method: "POST",
      body: JSON.stringify({
        rule_id: run.ruleId,
        workspace_id: run.workspaceId,
        trigger_ref: run.triggerRef,
        action: run.action,
        result: run.result,
      }),
    });
  }

  async markReplied(messageId: string): Promise<void> {
    await this.rest(`inbox_messages?id=eq.${encodeURIComponent(messageId)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "replied" }),
    });
  }

  // -- Outbound webhooks (Phase 11, migration 0017) --------------------
  // Same shape as the scheduler's SupabaseStore: service role only,
  // the browser never reads signing_secret (see the migration comment).
  async listWebhookSubscriptions(workspaceId: string): Promise<WebhookSubscription[]> {
    const rows = await this.rest<SubscriptionRow[]>(
      `webhook_subscriptions?select=id,workspace_id,url,events,signing_secret,enabled,created_at&workspace_id=eq.${encodeURIComponent(workspaceId)}&enabled=eq.true&order=created_at.asc`,
    );
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      url: r.url,
      events: (r.events ?? []).filter((e): e is WebhookSubscription["events"][number] =>
        e === "post.published" || e === "post.failed" || e === "inbox.message_received",
      ),
      signingSecret: r.signing_secret,
      enabled: r.enabled,
      createdAt: r.created_at,
    }));
  }

  async recordWebhookDelivery(delivery: WebhookDeliveryInput): Promise<void> {
    await this.rest("webhook_deliveries", {
      method: "POST",
      body: JSON.stringify({
        subscription_id: delivery.subscriptionId,
        workspace_id: delivery.workspaceId,
        event: delivery.event,
        payload: delivery.payload,
        http_status: delivery.httpStatus,
        attempts: delivery.attempts,
        error: delivery.error ?? null,
        delivered_at: delivery.deliveredAt,
      }),
    });
  }
}

interface SubscriptionRow {
  id: string;
  workspace_id: string;
  url: string;
  events: string[] | null;
  signing_secret: string;
  enabled: boolean;
  created_at: string;
}
