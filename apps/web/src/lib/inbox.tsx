// Inbox store — Phase 8 (Unified Inbox + Automation Rules).
//
// Demo mode (no Supabase tables yet / no Meta app): threads, rules and
// the run log live in localStorage and are clearly labelled "ডেমো" in
// the UI. A "simulate comment" action runs a demo comment through the
// real @social-hub/core rule engine and records the run — the DM it
// "sends" is only an outbound message inside the demo thread, labelled
// demo. No real DM is ever sent from here.
// Live mode: threads/rules/runs are read from the Supabase tables
// (migration 0004 — inbox_messages, automation_rules, automation_runs).
// Those tables exist only once the pending migrations are applied in
// the Supabase dashboard (see docs/PROGRESS.md); until then live mode
// reads empty lists and the UI says so.
//
// Manual replies: the reply you send from the inbox is recorded in the
// thread and the thread is marked replied. Delivering that reply to
// the platform uses the Worker POST /reply route (Phase 9,
// backend/workers/inbox/src/reply.ts) — which needs the Worker
// deployed with INBOX_REPLY_SECRET. In demo mode (and until the
// Worker is deployed) the reply stays in the thread only; the UI
// says so plainly instead of pretending it went out.
// Rule-triggered DMs are different: they go through the inbox Worker
// and the Meta adapters, and are logged in automation_runs.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_DAILY_CAP,
  buildAutoReplyLog,
  defaultAutoReplySettings,
  emptyRuleEngineState,
  evaluateAutoReply,
  type AutoReplyLogEntry,
  type AutoReplyMode,
  type AutomationRule,
  type AutomationRun,
  type IncomingComment,
  type RuleEngineState,
  type SavedReply,
} from "@social-hub/core";
import { appMode, supabase } from "./supabase";
import { useAuth } from "./auth";
import { loadDemoWorkspaces, newId } from "./demo";
import {
  browserDemoStorage,
  migrateLegacyDemoKey,
  readScopedDemo,
  scopedDemoKey,
  writeScopedDemo,
  type DemoStorageLike,
} from "./demoStore";

export type ThreadStatus = "new" | "replied" | "done";

export interface ThreadMessage {
  id: string;
  direction: "in" | "out";
  senderName: string;
  body: string;
  createdAt: string;
  /** True for a demo DM / reply that was never sent to a platform. */
  demo?: boolean;
}

export interface InboxThread {
  id: string;
  provider: "facebook" | "instagram";
  accountId: string;
  senderId: string;
  senderName: string;
  channel: "comment" | "message";
  postExternalId?: string;
  status: ThreadStatus;
  assignedTo: string | null;
  tags: string[];
  messages: ThreadMessage[];
  receivedAt: string;
  aiDraft?: string;
}

const THREADS_KEY = "sh_inbox_threads_v1";
const RULES_KEY = "sh_inbox_rules_v1";
const RUNS_KEY = "sh_inbox_runs_v1";
const REPLIES_KEY = "sh_inbox_replies_v1";
const ENGINE_KEY = "sh_inbox_engine_v1";
// Phase 11 — auto-replies: test-mode log + live opt-in (demo storage).
const AUTOREPLY_LOG_KEY = "sh_auto_reply_log_v1";
const LIVE_KEY = "sh_live_auto_replies_v1";

/** Scoped demo-storage key for one inbox list in one workspace. */
export function inboxDemoKey(base: string, workspaceId: string): string {
  return scopedDemoKey(base, workspaceId);
}

/** The workspace pre-workspace legacy inbox data belongs to: the
 *  first demo workspace when one exists, else the workspace open at
 *  upgrade time. */
export function inboxLegacyOwnerId(workspaceId: string | null): string | null {
  const first = loadDemoWorkspaces()[0]?.id ?? null;
  return first ?? workspaceId;
}

/** All demo-mode inbox lists for one workspace (pure + injectable,
 *  so isolation tests can feed rows from two workspaces into one
 *  store and check only the current workspace's rows come back). */
export interface DemoInboxLists {
  threads: InboxThread[];
  rules: AutomationRule[];
  runs: AutomationRun[];
  savedReplies: SavedReply[];
  autoReplyLog: AutoReplyLogEntry[];
  liveAutoReplies: boolean;
}

export function loadDemoInboxLists(
  storage: DemoStorageLike,
  workspaceId: string,
  ownerWorkspaceId: string | null,
): DemoInboxLists {
  for (const base of [
    THREADS_KEY,
    RULES_KEY,
    RUNS_KEY,
    REPLIES_KEY,
    AUTOREPLY_LOG_KEY,
    LIVE_KEY,
  ]) {
    migrateLegacyDemoKey(storage, base, ownerWorkspaceId);
  }
  // Threads re-seed when the stored list is empty (the original
  // demo behaviour); rules keep an explicitly emptied list empty.
  const hasThreads =
    storage.getItem(inboxDemoKey(THREADS_KEY, workspaceId)) !== null;
  const threads = hasThreads
    ? readScopedDemo<InboxThread[]>(storage, THREADS_KEY, workspaceId, [])
    : seedThreads();
  const rules = readScopedDemo<AutomationRule[]>(
    storage,
    RULES_KEY,
    workspaceId,
    seedRules(workspaceId),
  );
  const savedReplies = readScopedDemo<SavedReply[]>(
    storage,
    REPLIES_KEY,
    workspaceId,
    [],
  );
  return {
    threads: threads.length > 0 ? threads : seedThreads(),
    rules,
    runs: readScopedDemo<AutomationRun[]>(storage, RUNS_KEY, workspaceId, []),
    savedReplies: savedReplies.length > 0 ? savedReplies : seedReplies(),
    autoReplyLog: readScopedDemo<AutoReplyLogEntry[]>(storage, AUTOREPLY_LOG_KEY, workspaceId, []),
    liveAutoReplies: readScopedDemo<boolean>(storage, LIVE_KEY, workspaceId, false),
  };
}

export function saveDemoInboxLists(
  storage: DemoStorageLike,
  workspaceId: string,
  lists: {
    threads: InboxThread[];
    rules: AutomationRule[];
    runs: AutomationRun[];
    savedReplies?: SavedReply[];
    autoReplyLog?: AutoReplyLogEntry[];
    liveAutoReplies?: boolean;
  },
): void {
  writeScopedDemo(storage, THREADS_KEY, workspaceId, lists.threads);
  writeScopedDemo(storage, RULES_KEY, workspaceId, lists.rules);
  writeScopedDemo(storage, RUNS_KEY, workspaceId, lists.runs);
  if (lists.savedReplies !== undefined) {
    writeScopedDemo(storage, REPLIES_KEY, workspaceId, lists.savedReplies);
  }
  if (lists.autoReplyLog !== undefined) {
    writeScopedDemo(storage, AUTOREPLY_LOG_KEY, workspaceId, lists.autoReplyLog);
  }
  if (lists.liveAutoReplies !== undefined) {
    writeScopedDemo(storage, LIVE_KEY, workspaceId, lists.liveAutoReplies);
  }
}

/** Demo rule-engine state for one workspace (daily caps etc.). */
export function loadDemoEngineState(
  storage: DemoStorageLike,
  workspaceId: string,
  ownerWorkspaceId: string | null,
): RuleEngineState {
  migrateLegacyDemoKey(storage, ENGINE_KEY, ownerWorkspaceId);
  return readScopedDemo<RuleEngineState>(storage, ENGINE_KEY, workspaceId, emptyRuleEngineState());
}

export function saveDemoEngineState(
  storage: DemoStorageLike,
  workspaceId: string,
  state: RuleEngineState,
): void {
  writeScopedDemo(storage, ENGINE_KEY, workspaceId, state);
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function seedThreads(): InboxThread[] {
  const now = new Date().toISOString();
  return [
    {
      id: "thread_demo_fb_ayesha",
      provider: "facebook",
      accountId: "demo_page_1",
      senderId: "demo_psid_ayesha",
      senderName: "Ayesha",
      channel: "comment",
      postExternalId: "demo_post_9",
      status: "new",
      assignedTo: null,
      tags: [],
      messages: [
        { id: "msg_demo_1", direction: "in", senderName: "Ayesha", body: "LINK please!", createdAt: now },
      ],
      receivedAt: now,
    },
    {
      id: "thread_demo_ig_rahim",
      provider: "instagram",
      accountId: "demo_ig_1",
      senderId: "demo_ig_rahim",
      senderName: "Rahim",
      channel: "comment",
      postExternalId: "demo_post_12",
      status: "new",
      assignedTo: null,
      tags: [],
      messages: [
        { id: "msg_demo_2", direction: "in", senderName: "Rahim", body: "price?", createdAt: now },
      ],
      receivedAt: now,
    },
    {
      id: "thread_demo_fb_karim",
      provider: "facebook",
      accountId: "demo_page_1",
      senderId: "demo_psid_karim",
      senderName: "Karim",
      channel: "message",
      status: "replied",
      assignedTo: null,
      tags: [],
      messages: [
        { id: "msg_demo_3", direction: "in", senderName: "Karim", body: "Hi, do you deliver to Dhaka?", createdAt: now },
        { id: "msg_demo_4", direction: "out", senderName: "You", body: "Yes, we deliver all over Dhaka!", createdAt: now, demo: true },
      ],
      receivedAt: now,
    },
  ];
}

function seedRules(workspaceId: string): AutomationRule[] {
  return [
    {
      id: "rule_demo_link",
      workspaceId,
      name: "LINK → DM with the shop link",
      trigger: "keyword_comment",
      keyword: "link",
      conditions: {},
      actions: [{ kind: "send_dm", text: "Hi {name}, here is the link: https://example.com/shop" }],
      enabled: true,
      dailyCap: DEFAULT_DAILY_CAP,
      // Phase 11 — demo rules start in test mode, like new rules.
      autoReplyMode: "test",
    },
  ];
}

function seedReplies(): SavedReply[] {
  return [
    { id: "reply_demo_1", title: "Thanks", body: "Thanks for reaching out! How can I help?" },
    { id: "reply_demo_2", title: "Delivery info", body: "Yes, we deliver all over Bangladesh. Delivery takes 2–3 days." },
  ];
}

export interface InboxState {
  threads: InboxThread[];
  rules: AutomationRule[];
  runs: AutomationRun[];
  savedReplies: SavedReply[];
  /** Phase 11 — auto-reply log: what test mode would have sent,
   *  what live mode sent or blocked (newest last, like runs). */
  autoReplyLog: AutoReplyLogEntry[];
  /** Phase 11 — workspace live auto-reply opt-in. False by default;
   *  live sends are impossible while this is false. */
  liveAutoReplies: boolean;
  /** Phase 11 — turn the live opt-in on/off (two-step confirm in the
   *  UI; this only writes the confirmed choice). */
  setLiveAutoReplies: (enabled: boolean) => Promise<void>;
  /** Phase 11 — switch one rule between test and live mode. */
  setRuleMode: (ruleId: string, mode: AutoReplyMode) => Promise<void>;
  reply: (threadId: string, text: string) => Promise<void>;
  assign: (threadId: string, userId: string | null) => Promise<void>;
  markDone: (threadId: string) => Promise<void>;
  addTag: (threadId: string, tag: string) => Promise<void>;
  setAiDraft: (threadId: string, draft: string | null) => void;
  addRule: (rule: Omit<AutomationRule, "id" | "workspaceId">) => Promise<void>;
  toggleRule: (ruleId: string, enabled: boolean) => Promise<void>;
  deleteRule: (ruleId: string) => Promise<void>;
  addSavedReply: (title: string, body: string) => void;
  deleteSavedReply: (id: string) => void;
  /** Demo-only: run a comment through the real rule engine (mock send). */
  simulateComment: (body: string, senderName: string) => {
    dmSent: boolean;
    wouldSend: boolean;
    reason: string;
    replyText?: string;
  };
  refresh: () => Promise<void>;
}

const InboxContext = createContext<InboxState | null>(null);

interface MessageRow {
  id: string;
  workspace_id: string;
  provider: "facebook" | "instagram";
  social_account_id: string | null;
  external_id: string;
  sender_id: string;
  sender_name: string | null;
  body: string;
  channel: "comment" | "message";
  post_external_id: string | null;
  status: ThreadStatus;
  assigned_to: string | null;
  tags: string[];
  ai_draft: string | null;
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

/** One row of auto_reply_log (migration 0014). */
interface AutoReplyLogRow {
  id: string;
  workspace_id: string;
  rule_id: string | null;
  trigger_ref: string;
  recipient_id: string;
  recipient_name: string | null;
  provider: "facebook" | "instagram";
  reply_text: string | null;
  mode: "test" | "live";
  status: "would_send" | "sent" | "blocked";
  reason: string;
  created_at: string;
}

interface RunRow {
  id: string;
  rule_id: string | null;
  workspace_id: string;
  trigger_ref: string;
  action: string;
  result: string;
  created_at: string;
}

function groupRowsIntoThreads(rows: MessageRow[]): InboxThread[] {
  const byKey = new Map<string, InboxThread>();
  const sorted = [...rows].sort((a, b) => a.received_at.localeCompare(b.received_at));
  for (const r of sorted) {
    const key = `${r.provider}:${r.social_account_id ?? r.external_id}:${r.sender_id}`;
    const existing = byKey.get(key);
    const msg: ThreadMessage = {
      id: r.id,
      direction: "in",
      senderName: r.sender_name ?? "",
      body: r.body,
      createdAt: r.received_at,
    };
    if (!existing) {
      byKey.set(key, {
        id: key,
        provider: r.provider,
        accountId: r.social_account_id ?? "",
        senderId: r.sender_id,
        senderName: r.sender_name ?? "",
        channel: r.channel,
        postExternalId: r.post_external_id ?? undefined,
        status: r.status,
        assignedTo: r.assigned_to,
        tags: r.tags ?? [],
        messages: [msg],
        receivedAt: r.received_at,
        aiDraft: r.ai_draft ?? undefined,
      });
    } else {
      existing.messages.push(msg);
      if (r.status === "done") existing.status = "done";
      else if (r.status === "replied" && existing.status === "new") existing.status = "replied";
    }
  }
  return [...byKey.values()].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

export function InboxProvider({ children }: { children: ReactNode }) {
  const { user, currentWorkspace } = useAuth();
  const workspaceId = currentWorkspace?.id ?? null;

  const [threads, setThreads] = useState<InboxThread[]>([]);
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [savedReplies, setSavedReplies] = useState<SavedReply[]>([]);
  // Phase 11 — auto-reply log + live opt-in (off by default).
  const [autoReplyLog, setAutoReplyLog] = useState<AutoReplyLogEntry[]>([]);
  const [liveAutoReplies, setLiveAutoRepliesState] = useState(false);
  const [engineState, setEngineState] = useState<RuleEngineState>(() =>
    read<RuleEngineState>(ENGINE_KEY, emptyRuleEngineState()),
  );

  // The demo rule-engine state is per workspace: reload it whenever
  // the current workspace changes (the initializer above only knows
  // the legacy global value).
  useEffect(() => {
    if (appMode !== "demo" || !workspaceId) return;
    setEngineState(
      loadDemoEngineState(browserDemoStorage(), workspaceId, inboxLegacyOwnerId(workspaceId)),
    );
  }, [workspaceId]);

  const refresh = useCallback(async () => {
    if (!workspaceId) {
      setThreads([]);
      setRules([]);
      setRuns([]);
      setSavedReplies([]);
      setAutoReplyLog([]);
      setLiveAutoRepliesState(false);
      return;
    }
    if (appMode === "live" && supabase) {
      const { data: msgRows } = await supabase
        .from("inbox_messages")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("received_at", { ascending: false });
      setThreads(groupRowsIntoThreads((msgRows ?? []) as MessageRow[]));
      const { data: ruleRows } = await supabase
        .from("automation_rules")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: true });
      setRules(
        ((ruleRows ?? []) as RuleRow[]).map((r) => ({
          id: r.id,
          workspaceId: r.workspace_id,
          name: r.name,
          trigger: r.trigger as AutomationRule["trigger"],
          keyword: r.keyword ?? undefined,
          conditions: r.conditions ?? {},
          actions: Array.isArray(r.actions) ? r.actions : [],
          enabled: r.enabled,
          dailyCap: r.daily_cap ?? undefined,
          // Pre-Phase 11 rows have no mode — the engine treats them
          // as legacy live rules (migration 0014 backfills 'live').
          autoReplyMode:
            r.auto_reply_mode === "test" || r.auto_reply_mode === "live"
              ? r.auto_reply_mode
              : undefined,
          aiReply: r.ai_reply ?? undefined,
        })),
      );
      const { data: runRows } = await supabase
        .from("automation_runs")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(100);
      setRuns(
        ((runRows ?? []) as RunRow[]).map((r) => ({
          id: r.id,
          ruleId: r.rule_id,
          workspaceId: r.workspace_id,
          triggerRef: r.trigger_ref,
          action: r.action,
          result: r.result,
          createdAt: r.created_at,
        })),
      );
      // Phase 11 — auto-reply log + live opt-in (migration 0014).
      const { data: logRows } = await supabase
        .from("auto_reply_log")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(100);
      setAutoReplyLog(
        ((logRows ?? []) as AutoReplyLogRow[]).map((r) => ({
          id: r.id,
          workspaceId: r.workspace_id,
          ruleId: r.rule_id,
          triggerRef: r.trigger_ref,
          recipientId: r.recipient_id,
          recipientName: r.recipient_name ?? "",
          provider: r.provider,
          replyText: r.reply_text,
          mode: r.mode,
          status: r.status,
          reason: r.reason as AutoReplyLogEntry["reason"],
          createdAt: r.created_at,
        })),
      );
      const { data: wsRow } = await supabase
        .from("workspaces")
        .select("live_auto_replies_enabled")
        .eq("id", workspaceId)
        .single();
      setLiveAutoRepliesState(
        (wsRow as { live_auto_replies_enabled?: boolean } | null)
          ?.live_auto_replies_enabled ?? false,
      );
      // Saved replies are per workspace even in live mode (there is
      // no saved_replies table yet — see the demo-mode note above).
      setSavedReplies(
        loadDemoInboxLists(browserDemoStorage(), workspaceId, inboxLegacyOwnerId(workspaceId))
          .savedReplies,
      );
      return;
    }
    // Demo mode — every list is scoped to the current workspace
    // (see loadDemoInboxLists): switching workspaces never shows
    // another workspace's threads, rules, runs or replies.
    const demo = loadDemoInboxLists(
      browserDemoStorage(),
      workspaceId,
      inboxLegacyOwnerId(workspaceId),
    );
    setThreads(demo.threads);
    setRules(demo.rules);
    setRuns(demo.runs);
    setSavedReplies(demo.savedReplies);
    // Phase 11 — demo auto-reply log + live opt-in (localStorage).
    setAutoReplyLog(demo.autoReplyLog);
    setLiveAutoRepliesState(demo.liveAutoReplies);
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (appMode === "demo" && workspaceId) {
      saveDemoEngineState(browserDemoStorage(), workspaceId, engineState);
    }
  }, [engineState, workspaceId]);

  const persistDemo = useCallback(
    (nextThreads: InboxThread[], nextRules: AutomationRule[], nextRuns: AutomationRun[]) => {
      if (appMode !== "demo" || !workspaceId) return;
      saveDemoInboxLists(browserDemoStorage(), workspaceId, {
        threads: nextThreads,
        rules: nextRules,
        runs: nextRuns,
      });
    },
    [workspaceId],
  );

  const reply = useCallback(
    async (threadId: string, text: string) => {
      const now = new Date().toISOString();
      const out: ThreadMessage = {
        id: newId("msg"),
        direction: "out",
        senderName: "You",
        body: text,
        createdAt: now,
        demo: appMode === "demo",
      };
      setThreads((prev) => {
        const next = prev.map((t) =>
          t.id === threadId
            ? { ...t, status: "replied" as ThreadStatus, messages: [...t.messages, out] }
            : t,
        );
        if (appMode === "demo") persistDemo(next, rules, runs);
        return next;
      });
      if (appMode === "live" && supabase && workspaceId) {
        // Mark the underlying rows replied; the outbound text itself is
        // kept in the app until the Worker /reply route is deployed
        // (the route exists since Phase 9; it needs a deployed Worker
        // + INBOX_REPLY_SECRET to deliver).
        const thread = threads.find((t) => t.id === threadId);
        if (thread) {
          await supabase
            .from("inbox_messages")
            .update({ status: "replied" })
            .eq("workspace_id", workspaceId)
            .eq("sender_id", thread.senderId);
        }
      }
    },
    [persistDemo, rules, runs, threads, workspaceId],
  );

  const assign = useCallback(
    async (threadId: string, userId: string | null) => {
      setThreads((prev) => {
        const next = prev.map((t) => (t.id === threadId ? { ...t, assignedTo: userId } : t));
        if (appMode === "demo") persistDemo(next, rules, runs);
        return next;
      });
      if (appMode === "live" && supabase && workspaceId) {
        const thread = threads.find((t) => t.id === threadId);
        if (thread) {
          await supabase
            .from("inbox_messages")
            .update({ assigned_to: userId })
            .eq("workspace_id", workspaceId)
            .eq("sender_id", thread.senderId);
        }
      }
    },
    [persistDemo, rules, runs, threads, workspaceId],
  );

  const markDone = useCallback(
    async (threadId: string) => {
      setThreads((prev) => {
        const next = prev.map((t) =>
          t.id === threadId ? { ...t, status: "done" as ThreadStatus } : t,
        );
        if (appMode === "demo") persistDemo(next, rules, runs);
        return next;
      });
      if (appMode === "live" && supabase && workspaceId) {
        const thread = threads.find((t) => t.id === threadId);
        if (thread) {
          await supabase
            .from("inbox_messages")
            .update({ status: "done" })
            .eq("workspace_id", workspaceId)
            .eq("sender_id", thread.senderId);
        }
      }
    },
    [persistDemo, rules, runs, threads, workspaceId],
  );

  const addTag = useCallback(
    async (threadId: string, tag: string) => {
      const clean = tag.trim();
      if (!clean) return;
      setThreads((prev) => {
        const next = prev.map((t) =>
          t.id === threadId && !t.tags.includes(clean)
            ? { ...t, tags: [...t.tags, clean] }
            : t,
        );
        if (appMode === "demo") persistDemo(next, rules, runs);
        return next;
      });
    },
    [persistDemo, rules, runs],
  );

  const setAiDraft = useCallback((threadId: string, draft: string | null) => {
    setThreads((prev) =>
      prev.map((t) => (t.id === threadId ? { ...t, aiDraft: draft ?? undefined } : t)),
    );
  }, []);

  const addRule = useCallback(
    async (input: Omit<AutomationRule, "id" | "workspaceId">) => {
      if (!workspaceId) return;
      const rule: AutomationRule = {
        ...input,
        // Phase 11 — a rule without an explicit mode starts in TEST
        // mode: it only logs what would have been sent, never sends.
        autoReplyMode: input.autoReplyMode ?? "test",
        id: appMode === "live" ? crypto.randomUUID() : newId("rule"),
        workspaceId,
      };
      setRules((prev) => {
        const next = [...prev, rule];
        if (appMode === "demo") persistDemo(threads, next, runs);
        return next;
      });
      if (appMode === "live" && supabase) {
        await supabase.from("automation_rules").insert({
          id: rule.id,
          workspace_id: workspaceId,
          name: rule.name,
          trigger: rule.trigger,
          keyword: rule.keyword ?? null,
          conditions: rule.conditions,
          actions: rule.actions,
          enabled: rule.enabled,
          daily_cap: rule.dailyCap ?? DEFAULT_DAILY_CAP,
          auto_reply_mode: rule.autoReplyMode,
          ai_reply: rule.aiReply ?? false,
        });
        await refresh();
      }
    },
    [workspaceId, persistDemo, threads, runs, refresh],
  );

  // Phase 11 — switch one rule between test and live mode. Switching
  // a rule live does NOT send anything by itself: a live send still
  // needs the workspace opt-in (liveAutoReplies) plus the caps.
  const setRuleMode = useCallback(
    async (ruleId: string, mode: AutoReplyMode) => {
      setRules((prev) => {
        const next = prev.map((r) => (r.id === ruleId ? { ...r, autoReplyMode: mode } : r));
        if (appMode === "demo") persistDemo(threads, next, runs);
        return next;
      });
      if (appMode === "live" && supabase) {
        await supabase
          .from("automation_rules")
          .update({ auto_reply_mode: mode })
          .eq("id", ruleId);
      }
    },
    [persistDemo, threads, runs],
  );

  // Phase 11 — write the confirmed live opt-in choice. The UI only
  // calls this after the two-step enable (toggle + confirm with the
  // warning); turning it off is immediate and safe.
  const setLiveAutoReplies = useCallback(
    async (enabled: boolean) => {
      setLiveAutoRepliesState(enabled);
      if (appMode === "demo" && workspaceId) {
        writeScopedDemo(browserDemoStorage(), LIVE_KEY, workspaceId, enabled);
        return;
      }
      if (appMode === "live" && supabase && workspaceId) {
        await supabase
          .from("workspaces")
          .update({
            live_auto_replies_enabled: enabled,
            live_auto_replies_confirmed_at: enabled ? new Date().toISOString() : null,
          })
          .eq("id", workspaceId);
      }
    },
    [workspaceId],
  );

  const toggleRule = useCallback(
    async (ruleId: string, enabled: boolean) => {
      setRules((prev) => {
        const next = prev.map((r) => (r.id === ruleId ? { ...r, enabled } : r));
        if (appMode === "demo") persistDemo(threads, next, runs);
        return next;
      });
      if (appMode === "live" && supabase) {
        await supabase.from("automation_rules").update({ enabled }).eq("id", ruleId);
      }
    },
    [persistDemo, threads, runs],
  );

  const deleteRule = useCallback(
    async (ruleId: string) => {
      setRules((prev) => {
        const next = prev.filter((r) => r.id !== ruleId);
        if (appMode === "demo") persistDemo(threads, next, runs);
        return next;
      });
      if (appMode === "live" && supabase) {
        await supabase.from("automation_rules").delete().eq("id", ruleId);
      }
    },
    [persistDemo, threads, runs],
  );

  const addSavedReply = useCallback(
    (title: string, body: string) => {
      setSavedReplies((prev) => {
        const next = [...prev, { id: newId("reply"), title, body }];
        if (workspaceId) {
          writeScopedDemo(browserDemoStorage(), REPLIES_KEY, workspaceId, next);
        }
        return next;
      });
    },
    [workspaceId],
  );

  const deleteSavedReply = useCallback(
    (id: string) => {
      setSavedReplies((prev) => {
        const next = prev.filter((r) => r.id !== id);
        if (workspaceId) {
          writeScopedDemo(browserDemoStorage(), REPLIES_KEY, workspaceId, next);
        }
        return next;
      });
    },
    [workspaceId],
  );

  const simulateComment = useCallback(
    (body: string, senderName: string) => {
      if (!workspaceId) return { dmSent: false, wouldSend: false, reason: "no_workspace" };
      const now = new Date();
      const incoming: IncomingComment = {
        id: newId("cmt"),
        workspaceId,
        provider: "facebook",
        accountId: "demo_page_1",
        senderId: `demo_psid_${Date.now().toString(36)}`,
        senderName,
        body,
        channel: "comment",
        postExternalId: "demo_post_9",
        receivedAt: now.toISOString(),
      };
      // Phase 11 — demo runs the auto-reply engine: a test-mode rule
      // logs what WOULD have been sent; a live rule only "sends" a
      // mock demo DM when the live opt-in is on. Demo never records
      // engine state (test evaluations are free) and never sends
      // anything to a real platform.
      const settings = liveAutoReplies
        ? { liveEnabled: true, liveConfirmedAt: now.toISOString() }
        : defaultAutoReplySettings();
      const decision = evaluateAutoReply(incoming, rules, engineState, settings, now);
      const matchedRule = rules.find((r) => r.id === decision.ruleId);
      const logEntry: AutoReplyLogEntry = {
        ...buildAutoReplyLog(decision, incoming, matchedRule, now),
        id: newId("arlog"),
        // In demo nothing is ever really sent — even a live "send"
        // decision is logged as would-have-sent.
        status: decision.outcome === "no_send" ? "blocked" : "would_send",
      };
      setAutoReplyLog((prev) => {
        const next = [...prev, logEntry];
        writeScopedDemo(browserDemoStorage(), AUTOREPLY_LOG_KEY, workspaceId, next);
        return next;
      });
      const run: AutomationRun = {
        id: newId("run"),
        ruleId: decision.ruleId ?? null,
        workspaceId,
        triggerRef: incoming.id,
        action:
          decision.outcome === "would_send"
            ? "auto_reply_test"
            : decision.outcome === "send"
              ? "send_dm"
              : "skip",
        result:
          decision.outcome === "would_send"
            ? `would_send (rule ${decision.ruleId}, test mode — nothing sent): ${decision.replyText ?? ""}`
            : decision.outcome === "send"
              ? `demo_dm (rule ${decision.ruleId}, demo only — never sent to a real platform)`
              : `no_dm: ${decision.reason}`,
        createdAt: now.toISOString(),
      };
      const showDemoDm = decision.outcome === "would_send" || decision.outcome === "send";
      const thread: InboxThread = {
        id: `thread_${incoming.id}`,
        provider: "facebook",
        accountId: "demo_page_1",
        senderId: incoming.senderId,
        senderName,
        channel: "comment",
        postExternalId: "demo_post_9",
        status: decision.outcome === "send" ? "replied" : "new",
        assignedTo: null,
        tags: [],
        messages: [
          { id: incoming.id, direction: "in", senderName, body, createdAt: now.toISOString() },
          ...(showDemoDm && decision.replyText
            ? [
                {
                  id: newId("msg"),
                  direction: "out" as const,
                  senderName: "You (demo DM)",
                  body: decision.replyText,
                  createdAt: now.toISOString(),
                  demo: true,
                },
              ]
            : []),
        ],
        receivedAt: now.toISOString(),
      };
      setThreads((prev) => {
        const next = [thread, ...prev];
        persistDemo(next, rules, [...runs, run]);
        return next;
      });
      setRuns((prev) => [...prev, run]);
      return {
        dmSent: decision.outcome === "send",
        wouldSend: decision.outcome === "would_send",
        reason: decision.reason,
        replyText: decision.replyText,
      };
    },
    [workspaceId, rules, engineState, runs, liveAutoReplies, persistDemo],
  );

  const value = useMemo<InboxState>(
    () => ({
      threads,
      rules,
      runs,
      savedReplies,
      autoReplyLog,
      liveAutoReplies,
      setLiveAutoReplies,
      setRuleMode,
      reply,
      assign,
      markDone,
      addTag,
      setAiDraft,
      addRule,
      toggleRule,
      deleteRule,
      addSavedReply,
      deleteSavedReply,
      simulateComment,
      refresh,
    }),
    [
      threads,
      rules,
      runs,
      savedReplies,
      autoReplyLog,
      liveAutoReplies,
      setLiveAutoReplies,
      setRuleMode,
      reply,
      assign,
      markDone,
      addTag,
      setAiDraft,
      addRule,
      toggleRule,
      deleteRule,
      addSavedReply,
      deleteSavedReply,
      simulateComment,
      refresh,
    ],
  );

  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}

export function useInbox(): InboxState {
  const ctx = useContext(InboxContext);
  if (!ctx) throw new Error("useInbox must be used inside InboxProvider");
  return ctx;
}

export function useInboxUserId(): string | null {
  const { user } = useAuth();
  return user?.id ?? null;
}
