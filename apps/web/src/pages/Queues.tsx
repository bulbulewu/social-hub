// Queues page — Phase 11.
//
// Create/edit/delete queues, add posts to a queue, reorder items,
// and see the next run. The scheduler Worker drains due queues
// server-side; this page only manages the definitions.
//
// Approval warning: a queued post that is a draft or pending
// approval will be SKIPPED at drain time, never auto-approved — the
// page says so next to the item, so the user approves it in the
// Composer first.
import { useMemo, useState } from "react";
import { useSettings } from "../lib/settings";
import { usePosts } from "../lib/posts";
import { useQueues } from "../lib/queuesStore";
import {
  computeQueueNextRun,
  nextQueuedItem,
  sortQueueItems,
  validateQueueForm,
  type Queue,
  type QueueFormError,
  type QueueInput,
} from "../lib/queues";
import { DEMO_PLATFORMS, DEMO_PLATFORM_LABELS, type DemoPlatform } from "../lib/demo";
import { COMMON_TIMEZONES, utcToZonedParts } from "../lib/timezone";
import type { QueueCadence } from "@social-hub/core";

const STATUS_STYLES: Record<string, string> = {
  active: "bg-green-200 text-green-900 dark:bg-green-800 dark:text-green-100",
  paused: "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100",
};

const ITEM_STATUS_STYLES: Record<string, string> = {
  queued: "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100",
  scheduled: "bg-blue-200 text-blue-900 dark:bg-blue-800 dark:text-blue-100",
  published: "bg-green-200 text-green-900 dark:bg-green-800 dark:text-green-100",
  failed: "bg-red-200 text-red-900 dark:bg-red-800 dark:text-red-100",
  skipped: "bg-amber-200 text-amber-900 dark:bg-amber-800 dark:text-amber-100",
};

function cadenceSummary(queue: Queue, s: ReturnType<typeof useSettings>["strings"]): string {
  const c = queue.cadence;
  const dayNames = s.analytics.dayNames;
  if (c.type === "daily") return `${s.queues.cadenceSummaryDaily} ${s.queues.atTime} ${c.timeOfDay}`;
  if (c.type === "every_n_days") {
    return `${s.queues.cadenceSummaryEveryNDays} ${c.intervalDays ?? 1} ${s.queues.cadenceSummaryDays} ${s.queues.atTime} ${c.timeOfDay}`;
  }
  const days = (c.daysOfWeek ?? []).map((d) => dayNames[d] ?? String(d)).join(", ");
  return `${s.queues.cadenceSummaryTimesPerWeek} (${days}) ${s.queues.atTime} ${c.timeOfDay}`;
}

function formatNextRun(queue: Queue): string | null {
  // Prefer the stored next run (what the Worker will actually use);
  // fall back to computing it from the cadence (a new queue the
  // Worker has not drained yet).
  const stored = queue.nextRunAt ? new Date(queue.nextRunAt) : null;
  const computed = stored ?? computeQueueNextRun(queue);
  if (!computed) return null;
  const parts = utcToZonedParts(computed.toISOString(), queue.timezone);
  return `${parts.date} ${parts.time}`;
}

function QueueForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: Queue | null;
  onSave: (input: QueueInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { strings } = useSettings();
  const { timezone } = usePosts();
  const [name, setName] = useState(initial?.name ?? "");
  const [platforms, setPlatforms] = useState<DemoPlatform[]>(initial?.platforms ?? []);
  const [cadenceType, setCadenceType] = useState<QueueCadence["type"]>(
    initial?.cadence.type ?? "daily",
  );
  const [timeOfDay, setTimeOfDay] = useState(initial?.cadence.timeOfDay ?? "09:00");
  const [intervalDays, setIntervalDays] = useState(initial?.cadence.intervalDays ?? 3);
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>(initial?.cadence.daysOfWeek ?? [1, 3, 5]);
  const [tz, setTz] = useState(initial?.timezone ?? timezone);
  const [errors, setErrors] = useState<QueueFormError[]>([]);
  const [saving, setSaving] = useState(false);

  const togglePlatform = (p: DemoPlatform) => {
    setPlatforms((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p],
    );
  };
  const toggleDay = (d: number) => {
    setDaysOfWeek((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b),
    );
  };

  const save = async () => {
    const cadence: QueueCadence = {
      type: cadenceType,
      timeOfDay,
      ...(cadenceType === "every_n_days" ? { intervalDays } : {}),
      ...(cadenceType === "times_per_week" ? { daysOfWeek } : {}),
    };
    const input: QueueInput = { name, platforms, cadence, timezone: tz };
    const errs = validateQueueForm(input);
    setErrors(errs);
    if (errs.length > 0) return;
    setSaving(true);
    try {
      await onSave(input);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <label className="block text-sm font-medium">
        {strings.queues.name}
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={strings.queues.namePlaceholder}
          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
        />
      </label>
      <fieldset>
        <legend className="text-sm font-medium">{strings.queues.platforms}</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {DEMO_PLATFORMS.map((p) => (
            <label
              key={p}
              className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs ${
                platforms.includes(p)
                  ? "border-blue-500 bg-blue-100 text-blue-900 dark:bg-blue-900 dark:text-blue-100"
                  : "border-slate-300 dark:border-slate-600"
              }`}
            >
              <input
                type="checkbox"
                checked={platforms.includes(p)}
                onChange={() => togglePlatform(p)}
                className="sr-only"
              />
              {DEMO_PLATFORM_LABELS[p]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          {strings.queues.cadence}
          <select
            value={cadenceType}
            onChange={(e) => setCadenceType(e.target.value as QueueCadence["type"])}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
          >
            <option value="daily">{strings.queues.cadenceDaily}</option>
            <option value="every_n_days">{strings.queues.cadenceEveryNDays}</option>
            <option value="times_per_week">{strings.queues.cadenceTimesPerWeek}</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          {strings.queues.timeOfDay}
          <input
            type="time"
            value={timeOfDay}
            onChange={(e) => setTimeOfDay(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
          />
        </label>
      </div>
      {cadenceType === "every_n_days" && (
        <label className="block text-sm font-medium">
          {strings.queues.intervalDays}
          <input
            type="number"
            min={1}
            value={intervalDays}
            onChange={(e) => setIntervalDays(Math.max(1, Number(e.target.value) || 1))}
            className="mt-1 w-24 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
          />
        </label>
      )}
      {cadenceType === "times_per_week" && (
        <fieldset>
          <legend className="text-sm font-medium">{strings.queues.daysOfWeek}</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {strings.analytics.dayNames.map((dayName, d) => (
              <label
                key={d}
                className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs ${
                  daysOfWeek.includes(d)
                    ? "border-blue-500 bg-blue-100 text-blue-900 dark:bg-blue-900 dark:text-blue-100"
                    : "border-slate-300 dark:border-slate-600"
                }`}
              >
                <input
                  type="checkbox"
                  checked={daysOfWeek.includes(d)}
                  onChange={() => toggleDay(d)}
                  className="sr-only"
                />
                {dayName}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <label className="block text-sm font-medium">
        {strings.queues.timezone}
        <select
          value={tz}
          onChange={(e) => setTz(e.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
        >
          {COMMON_TIMEZONES.map((zone) => (
            <option key={zone.id} value={zone.id}>
              {zone.city} ({zone.id})
            </option>
          ))}
        </select>
      </label>
      {errors.length > 0 && (
        <ul className="space-y-1 text-sm text-red-600 dark:text-red-400">
          {errors.map((e) => (
            <li key={e}>{strings.queues.errors[e]}</li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {strings.queues.saveQueue}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-600"
        >
          {strings.common.cancel}
        </button>
      </div>
    </div>
  );
}

export function QueuesPage() {
  const { strings } = useSettings();
  const { posts } = usePosts();
  const { queues, canEdit, createQueue, updateQueue, deleteQueue, setQueueStatus, addItem, removeItem, moveItem } =
    useQueues();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Queue | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [addPostId, setAddPostId] = useState<string>("");
  const [notice, setNotice] = useState("");

  const selected = useMemo(
    () => queues.find((q) => q.id === selectedId) ?? null,
    [queues, selectedId],
  );
  const byId = useMemo(() => new Map(posts.map((p) => [p.id, p])), [posts]);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (queue: Queue) => {
    setEditing(queue);
    setFormOpen(true);
  };

  const saveForm = async (input: QueueInput) => {
    if (editing) {
      await updateQueue(editing.id, input);
    } else {
      const created = await createQueue(input);
      if (created) setSelectedId(created.id);
    }
    setFormOpen(false);
    setEditing(null);
    setNotice(strings.queues.saved);
  };

  const addSelectedPost = async () => {
    if (!selected || !addPostId) return;
    if (selected.items.some((i) => i.postId === addPostId)) {
      setNotice(strings.queues.alreadyInQueue);
      return;
    }
    await addItem(selected.id, addPostId);
    setAddPostId("");
    setNotice("");
  };

  const availablePosts = useMemo(() => {
    if (!selected) return [];
    const inQueue = new Set(selected.items.map((i) => i.postId));
    return posts.filter((p) => !inQueue.has(p.id));
  }, [posts, selected]);

  const nextUp = selected ? nextQueuedItem(selected) : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">{strings.queues.title}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{strings.queues.subtitle}</p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={openCreate}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white"
          >
            {strings.queues.newQueue}
          </button>
        )}
      </div>

      {notice && <p className="text-sm text-green-700 dark:text-green-400">{notice}</p>}

      {formOpen && (
        <QueueForm
          initial={editing}
          onSave={saveForm}
          onCancel={() => {
            setFormOpen(false);
            setEditing(null);
          }}
        />
      )}

      {queues.length === 0 && !formOpen && (
        <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500 dark:border-slate-600">
          {strings.queues.noQueues}
        </p>
      )}

      <div className="space-y-3">
        {queues.map((queue) => {
          const nextRun = formatNextRun(queue);
          const queuedCount = queue.items.filter((i) => i.status === "queued").length;
          const isOpen = selected?.id === queue.id;
          return (
            <div
              key={queue.id}
              className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900"
            >
              <button
                type="button"
                onClick={() => setSelectedId(isOpen ? null : queue.id)}
                className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
              >
                <span className="font-medium">{queue.name}</span>
                <span className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLES[queue.status] ?? ""}`}
                  >
                    {queue.status === "active" ? strings.queues.active : strings.queues.paused}
                  </span>
                  <span className="text-xs text-slate-500">
                    {queuedCount} {strings.queues.items}
                  </span>
                </span>
              </button>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                {cadenceSummary(queue, strings)} ·{" "}
                {queue.platforms.map((p) => DEMO_PLATFORM_LABELS[p]).join(", ")}
              </p>
              <p className="mt-1 text-sm">
                {strings.queues.nextRun}:{" "}
                {queue.status === "paused" ? (
                  <span className="text-slate-500">{strings.queues.paused}</span>
                ) : nextRun ? (
                  <span className="font-medium">{nextRun}</span>
                ) : (
                  <span className="text-slate-500">{strings.queues.nextRunNotSet}</span>
                )}
                {queue.lastRunAt && (
                  <span className="text-slate-500">
                    {" · "}
                    {strings.queues.lastRun}:{" "}
                    {utcToZonedParts(queue.lastRunAt, queue.timezone).date}{" "}
                    {utcToZonedParts(queue.lastRunAt, queue.timezone).time}
                  </span>
                )}
              </p>
              {canEdit && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => openEdit(queue)}
                    className="rounded-md border border-slate-300 px-2 py-1 text-xs dark:border-slate-600"
                  >
                    {strings.queues.editQueue}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void setQueueStatus(queue.id, queue.status === "active" ? "paused" : "active")
                    }
                    className="rounded-md border border-slate-300 px-2 py-1 text-xs dark:border-slate-600"
                  >
                    {queue.status === "active" ? strings.queues.pause : strings.queues.resume}
                  </button>
                  {confirmDeleteId === queue.id ? (
                    <button
                      type="button"
                      onClick={() => {
                        void deleteQueue(queue.id);
                        setConfirmDeleteId(null);
                        if (selectedId === queue.id) setSelectedId(null);
                      }}
                      className="rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white"
                    >
                      {strings.queues.deleteConfirm}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(queue.id)}
                      className="rounded-md border border-red-300 px-2 py-1 text-xs text-red-600 dark:border-red-700 dark:text-red-400"
                    >
                      {strings.queues.deleteQueue}
                    </button>
                  )}
                </div>
              )}

              {isOpen && selected && (
                <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
                  {sortQueueItems(selected.items).length === 0 && (
                    <p className="text-sm text-slate-500">{strings.queues.noItems}</p>
                  )}
                  {sortQueueItems(selected.items).map((item, index, list) => {
                    const post = byId.get(item.postId);
                    const firstLine = post?.body.split("\n")[0] ?? item.postId;
                    const unapproved =
                      post && (post.status === "draft" || post.status === "pending_approval");
                    return (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-2 rounded-md bg-slate-50 p-2 dark:bg-slate-800"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {index === 0 && item.status === "queued" && (
                              <span className="mr-1 rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800 dark:bg-blue-900 dark:text-blue-100">
                                {strings.queues.nextUp}
                              </span>
                            )}
                            {firstLine}
                          </p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                            <span
                              className={`rounded-full px-1.5 py-0.5 ${ITEM_STATUS_STYLES[item.status] ?? ""}`}
                            >
                              {item.status === "published" || item.status === "failed"
                                ? strings.targetStatus[item.status]
                                : strings.postStatus[post?.status ?? "draft"]}
                            </span>
                            {unapproved && (
                              <span className="text-amber-700 dark:text-amber-400">
                                {strings.queues.needsApproval}
                              </span>
                            )}
                            {item.error && item.status === "skipped" && (
                              <span className="text-amber-700 dark:text-amber-400">{item.error}</span>
                            )}
                          </p>
                        </div>
                        {canEdit && (
                          <span className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              title={strings.queues.moveUp}
                              disabled={index === 0}
                              onClick={() => void moveItem(selected.id, item.id, -1)}
                              className="rounded border border-slate-300 px-1.5 py-0.5 text-xs disabled:opacity-40 dark:border-slate-600"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              title={strings.queues.moveDown}
                              disabled={index === list.length - 1}
                              onClick={() => void moveItem(selected.id, item.id, 1)}
                              className="rounded border border-slate-300 px-1.5 py-0.5 text-xs disabled:opacity-40 dark:border-slate-600"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              title={strings.queues.removeItem}
                              onClick={() => void removeItem(selected.id, item.id)}
                              className="rounded border border-slate-300 px-1.5 py-0.5 text-xs text-red-600 dark:border-slate-600 dark:text-red-400"
                            >
                              ✕
                            </button>
                          </span>
                        )}
                      </div>
                    );
                  })}
                  {canEdit && availablePosts.length > 0 && (
                    <div className="flex gap-2">
                      <select
                        value={addPostId}
                        onChange={(e) => setAddPostId(e.target.value)}
                        className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800"
                      >
                        <option value="">{strings.queues.choosePost}</option>
                        {availablePosts.map((p) => (
                          <option key={p.id} value={p.id}>
                            {(p.body.split("\n")[0] ?? "").slice(0, 80)} —{" "}
                            {strings.postStatus[p.status]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void addSelectedPost()}
                        disabled={!addPostId}
                        className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                      >
                        {strings.queues.addPost}
                      </button>
                    </div>
                  )}
                  {canEdit && availablePosts.length === 0 && (
                    <p className="text-xs text-slate-500">{strings.queues.noItems}</p>
                  )}
                  {nextUp && byId.get(nextUp.postId) && (
                    <p className="text-xs text-slate-500">
                      {strings.queues.nextUp}: {byId.get(nextUp.postId)?.body.split("\n")[0]}
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
