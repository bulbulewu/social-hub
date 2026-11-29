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
  applyDecision,
  buildRunRecord,
  emptyRuleEngineState,
  evaluateComment,
  type AutomationRule,
  type AutomationRun,
  type IncomingComment,
  type RuleEngineState,
  type SavedReply,
} from "@social-hub/core";
import { appMode, supabase } from "./supabase";
import { useAuth } from "./auth";
import { newId } from "./demo";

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

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore.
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
  simulateComment: (body: string, senderName: string) => { dmSent: boolean; reason: string };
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
  const [engineState, setEngineState] = useState<RuleEngineState>(() =>
    read<RuleEngineState>(ENGINE_KEY, emptyRuleEngineState()),
  );

  const refresh = useCallback(async () => {
    if (!workspaceId) {
      setThreads([]);
      setRules([]);
      setRuns([]);
      setSavedReplies([]);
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
      setSavedReplies(read<SavedReply[]>(REPLIES_KEY, seedReplies()));
      return;
    }
    // Demo mode.
    const seeded = read<InboxThread[]>(THREADS_KEY, []);
    setThreads(seeded.length > 0 ? seeded : seedThreads());
    setRules(read<AutomationRule[]>(RULES_KEY, seedRules(workspaceId)));
    setRuns(read<AutomationRun[]>(RUNS_KEY, []));
    setSavedReplies(read<SavedReply[]>(REPLIES_KEY, seedReplies()));
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (appMode === "demo") write(ENGINE_KEY, engineState);
  }, [engineState]);

  const persistDemo = useCallback(
    (nextThreads: InboxThread[], nextRules: AutomationRule[], nextRuns: AutomationRun[]) => {
      if (appMode !== "demo") return;
      write(THREADS_KEY, nextThreads);
      write(RULES_KEY, nextRules);
      write(RUNS_KEY, nextRuns);
    },
    [],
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
        });
        await refresh();
      }
    },
    [workspaceId, persistDemo, threads, runs, refresh],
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

  const addSavedReply = useCallback((title: string, body: string) => {
    setSavedReplies((prev) => {
      const next = [...prev, { id: newId("reply"), title, body }];
      write(REPLIES_KEY, next);
      return next;
    });
  }, []);

  const deleteSavedReply = useCallback((id: string) => {
    setSavedReplies((prev) => {
      const next = prev.filter((r) => r.id !== id);
      write(REPLIES_KEY, next);
      return next;
    });
  }, []);

  const simulateComment = useCallback(
    (body: string, senderName: string) => {
      if (!workspaceId) return { dmSent: false, reason: "no_workspace" };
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
      const decision = evaluateComment(incoming, rules, engineState, now);
      const nextState: RuleEngineState = JSON.parse(JSON.stringify(engineState)) as RuleEngineState;
      applyDecision(nextState, decision, incoming, now);
      setEngineState(nextState);
      const run: AutomationRun = {
        ...buildRunRecord(decision, incoming, now),
        id: newId("run"),
      };
      const thread: InboxThread = {
        id: `thread_${incoming.id}`,
        provider: "facebook",
        accountId: "demo_page_1",
        senderId: incoming.senderId,
        senderName,
        channel: "comment",
        postExternalId: "demo_post_9",
        status: decision.outcome === "dm" ? "replied" : "new",
        assignedTo: null,
        tags: [],
        messages: [
          { id: incoming.id, direction: "in", senderName, body, createdAt: now.toISOString() },
          ...(decision.outcome === "dm" && decision.dmText
            ? [
                {
                  id: newId("msg"),
                  direction: "out" as const,
                  senderName: "You (demo DM)",
                  body: decision.dmText,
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
      return { dmSent: decision.outcome === "dm", reason: decision.reason };
    },
    [workspaceId, rules, engineState, runs, persistDemo],
  );

  const value = useMemo<InboxState>(
    () => ({
      threads,
      rules,
      runs,
      savedReplies,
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
