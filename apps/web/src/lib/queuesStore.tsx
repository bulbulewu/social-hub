// Queues store — Phase 11 (migration 0010: queues + queue_items).
//
// Demo mode (no Supabase project yet): queues live in localStorage.
// Live mode: the same shape is read/written through the Supabase
// tables. The scheduler Worker drains due queues server-side; this
// store only manages the queue definitions and their ordered items.
//
// Approval is enforced by the Worker, not here: a queued post that
// is not approved yet is skipped at drain time, never auto-approved
// (see backend/workers/scheduler/src/queues.ts). The page still warns
// when an item's post is a draft or pending approval.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { appMode, supabase } from "./supabase";
import { useAuth } from "./auth";
import {
  filterDemoQueuesForWorkspace,
  loadDemoQueues,
  moveQueueItem,
  newQueueId,
  newQueueItemId,
  queueFromRow,
  queueToRow,
  renumberPositions,
  saveDemoQueues,
  sortQueueItems,
  type Queue,
  type QueueInput,
  type QueueItem,
  type SupabaseQueueItemRow,
  type SupabaseQueueRow,
} from "./queues";

export interface QueuesState {
  queues: Queue[];
  canEdit: boolean;
  createQueue: (input: QueueInput) => Promise<Queue | null>;
  updateQueue: (id: string, input: QueueInput) => Promise<void>;
  deleteQueue: (id: string) => Promise<void>;
  setQueueStatus: (id: string, status: "active" | "paused") => Promise<void>;
  addItem: (queueId: string, postId: string) => Promise<void>;
  removeItem: (queueId: string, itemId: string) => Promise<void>;
  moveItem: (queueId: string, itemId: string, direction: -1 | 1) => Promise<void>;
  refresh: () => Promise<void>;
}

const QueuesContext = createContext<QueuesState | null>(null);

export function QueuesProvider({ children }: { children: ReactNode }) {
  const { user, currentWorkspace } = useAuth();
  const [queues, setQueues] = useState<Queue[]>([]);

  const workspaceId = currentWorkspace?.id ?? null;
  const role = currentWorkspace?.role ?? "viewer";
  const canEdit = role === "owner" || role === "editor" || role === "approver";

  // -- Loaders ------------------------------------------------------------
  const loadLiveQueues = useCallback(async (wsId: string): Promise<Queue[]> => {
    if (!supabase) return [];
    const { data: queueRows, error } = await supabase
      .from("queues")
      .select("*")
      .eq("workspace_id", wsId)
      .order("created_at", { ascending: true });
    if (error || !queueRows) return [];
    const ids = (queueRows as SupabaseQueueRow[]).map((r) => r.id);
    let itemRows: SupabaseQueueItemRow[] = [];
    if (ids.length > 0) {
      const { data: items } = await supabase
        .from("queue_items")
        .select("*")
        .in("queue_id", ids)
        .order("position", { ascending: true });
      itemRows = (items ?? []) as SupabaseQueueItemRow[];
    }
    return (queueRows as SupabaseQueueRow[]).map((r) => queueFromRow(r, itemRows));
  }, []);

  const refresh = useCallback(async () => {
    if (!workspaceId) {
      setQueues([]);
      return;
    }
    if (appMode === "live") {
      setQueues(await loadLiveQueues(workspaceId));
      return;
    }
    setQueues(filterDemoQueuesForWorkspace(loadDemoQueues(), workspaceId));
  }, [workspaceId, loadLiveQueues]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // -- Demo-mode persistence ----------------------------------------------
  const applyLocal = useCallback(
    (mutate: (list: Queue[]) => Queue[]) => {
      setQueues((prev) => {
        const next = mutate(prev);
        if (appMode === "demo") {
          const others = loadDemoQueues().filter(
            (q) => q.workspaceId && q.workspaceId !== workspaceId,
          );
          saveDemoQueues([...next, ...others]);
        }
        return next;
      });
    },
    [workspaceId],
  );

  // -- Mutations ------------------------------------------------------------
  const createQueue = useCallback(
    async (input: QueueInput): Promise<Queue | null> => {
      if (!workspaceId || !user) return null;
      const now = new Date().toISOString();
      const id = appMode === "live" ? crypto.randomUUID() : newQueueId();
      const queue: Queue = {
        id,
        workspaceId,
        name: input.name.trim(),
        platforms: input.platforms,
        cadence: input.cadence,
        timezone: input.timezone,
        status: "active",
        nextRunAt: null,
        lastRunAt: null,
        createdBy: user.id,
        createdAt: now,
        updatedAt: now,
        items: [],
      };
      if (appMode === "live" && supabase) {
        const { error } = await supabase.from("queues").insert({
          id,
          workspace_id: workspaceId,
          ...queueToRow(queue),
          created_by: user.id,
        });
        if (error) return null;
        await refresh();
        return queue;
      }
      applyLocal((prev) => [...prev, queue]);
      return queue;
    },
    [workspaceId, user, applyLocal, refresh],
  );

  const updateQueue = useCallback(
    async (id: string, input: QueueInput): Promise<void> => {
      if (appMode === "live" && supabase) {
        // Edit keeps the queue's status: a paused queue stays paused.
        await supabase
          .from("queues")
          .update({
            name: input.name.trim(),
            platforms: input.platforms,
            cadence_type: input.cadence.type,
            time_of_day: input.cadence.timeOfDay,
            interval_days: input.cadence.intervalDays ?? null,
            days_of_week: input.cadence.daysOfWeek ?? null,
            timezone: input.timezone,
            updated_at: new Date().toISOString(),
          })
          .eq("id", id);
        await refresh();
        return;
      }
      applyLocal((prev) =>
        prev.map((q) =>
          q.id === id
            ? {
                ...q,
                name: input.name.trim(),
                platforms: input.platforms,
                cadence: input.cadence,
                timezone: input.timezone,
                updatedAt: new Date().toISOString(),
              }
            : q,
        ),
      );
    },
    [applyLocal, refresh],
  );

  const deleteQueue = useCallback(
    async (id: string): Promise<void> => {
      if (appMode === "live" && supabase) {
        await supabase.from("queues").delete().eq("id", id);
        await refresh();
        return;
      }
      applyLocal((prev) => prev.filter((q) => q.id !== id));
    },
    [applyLocal, refresh],
  );

  const setQueueStatus = useCallback(
    async (id: string, status: "active" | "paused"): Promise<void> => {
      if (appMode === "live" && supabase) {
        await supabase
          .from("queues")
          .update({ status, updated_at: new Date().toISOString() })
          .eq("id", id);
        await refresh();
        return;
      }
      applyLocal((prev) =>
        prev.map((q) =>
          q.id === id ? { ...q, status, updatedAt: new Date().toISOString() } : q,
        ),
      );
    },
    [applyLocal, refresh],
  );

  const addItem = useCallback(
    async (queueId: string, postId: string): Promise<void> => {
      const queue = queues.find((q) => q.id === queueId);
      if (!queue) return;
      if (queue.items.some((i) => i.postId === postId)) return;
      const position = queue.items.length;
      if (appMode === "live" && supabase) {
        const { error } = await supabase.from("queue_items").insert({
          queue_id: queueId,
          post_id: postId,
          position,
          status: "queued",
        });
        if (error) return;
        await refresh();
        return;
      }
      const now = new Date().toISOString();
      const item: QueueItem = {
        id: newQueueItemId(),
        queueId,
        postId,
        position,
        status: "queued",
        createdAt: now,
        updatedAt: now,
      };
      applyLocal((prev) =>
        prev.map((q) => (q.id === queueId ? { ...q, items: [...q.items, item] } : q)),
      );
    },
    [queues, applyLocal, refresh],
  );

  const removeItem = useCallback(
    async (queueId: string, itemId: string): Promise<void> => {
      if (appMode === "live" && supabase) {
        await supabase.from("queue_items").delete().eq("id", itemId);
        // Renumber the survivors so positions stay 0..n-1.
        const queue = queues.find((q) => q.id === queueId);
        if (queue) {
          const survivors = renumberPositions(
            sortQueueItems(queue.items.filter((i) => i.id !== itemId)),
          );
          for (const item of survivors) {
            await supabase
              .from("queue_items")
              .update({ position: item.position })
              .eq("id", item.id);
          }
        }
        await refresh();
        return;
      }
      applyLocal((prev) =>
        prev.map((q) =>
          q.id === queueId
            ? {
                ...q,
                items: renumberPositions(
                  sortQueueItems(q.items.filter((i) => i.id !== itemId)),
                ),
              }
            : q,
        ),
      );
    },
    [queues, applyLocal, refresh],
  );

  const moveItem = useCallback(
    async (queueId: string, itemId: string, direction: -1 | 1): Promise<void> => {
      const queue = queues.find((q) => q.id === queueId);
      if (!queue) return;
      const next = moveQueueItem(queue.items, itemId, direction);
      if (appMode === "live" && supabase) {
        for (const item of next) {
          await supabase
            .from("queue_items")
            .update({ position: item.position })
            .eq("id", item.id);
        }
        await refresh();
        return;
      }
      applyLocal((prev) =>
        prev.map((q) => (q.id === queueId ? { ...q, items: next } : q)),
      );
    },
    [queues, applyLocal, refresh],
  );

  const value = useMemo<QueuesState>(
    () => ({
      queues,
      canEdit,
      createQueue,
      updateQueue,
      deleteQueue,
      setQueueStatus,
      addItem,
      removeItem,
      moveItem,
      refresh,
    }),
    [
      queues,
      canEdit,
      createQueue,
      updateQueue,
      deleteQueue,
      setQueueStatus,
      addItem,
      removeItem,
      moveItem,
      refresh,
    ],
  );

  return <QueuesContext.Provider value={value}>{children}</QueuesContext.Provider>;
}

export function useQueues(): QueuesState {
  const ctx = useContext(QueuesContext);
  if (!ctx) throw new Error("useQueues must be used inside QueuesProvider");
  return ctx;
}
