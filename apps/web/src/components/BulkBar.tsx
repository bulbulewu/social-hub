// BulkBar — Phase 11: bulk operations with 1-hour rollback.
// Shared by the Composer (post list) and the Calendar (chips): the
// user selects several posts, sees a summary of what will change
// (and what will be refused, with the reason), confirms, and then
// gets an Undo banner with a live countdown until the 1-hour window
// closes. All wording comes from strings.bulk — never hardcoded.
import { useEffect, useMemo, useState } from "react";
import { useSettings } from "../lib/settings";
import { usePosts } from "../lib/posts";
import {
  planBulkDelete,
  planBulkReschedule,
  undoRemainingMs,
  type BulkOperation,
  type BulkRefusal,
} from "@social-hub/core";
import { zonedWallToUtc } from "../lib/timezone";
import type { Post } from "../lib/demo";

type BulkAction = "reschedule" | "delete";

function formatCountdown(ms: number, lang: "bn" | "en"): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  const text = `${pad(minutes)}:${pad(seconds)}`;
  if (lang === "bn") {
    return text.replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)] ?? d);
  }
  return text;
}

export function BulkBar({
  selected,
  onClear,
}: {
  selected: Post[];
  onClear: () => void;
}) {
  const { strings, lang } = useSettings();
  const { timezone, bulkReschedule, bulkDelete, undoBulk, activeBulkOperation } = usePosts();
  const [action, setAction] = useState<BulkAction | null>(null);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [allowPublished, setAllowPublished] = useState(false);
  const [result, setResult] = useState<{
    applied: number;
    refused: BulkRefusal[];
    kind: BulkAction;
  } | null>(null);
  const [undoFailed, setUndoFailed] = useState(false);
  const [undoDone, setUndoDone] = useState(false);
  // Ticks once a second so the undo countdown stays live.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const selectedIds = useMemo(() => selected.map((p) => p.id), [selected]);

  // Live plan for the action being confirmed — the summary the user
  // sees before committing (N will change, M refused and why).
  const plan = useMemo(() => {
    if (action === "reschedule") {
      if (!date || !time) return null;
      let iso: string;
      try {
        iso = zonedWallToUtc(date, time, timezone);
      } catch {
        return null;
      }
      return planBulkReschedule(selected, selectedIds, iso, now);
    }
    if (action === "delete") {
      return planBulkDelete(selected, selectedIds, { allowPublished }, now);
    }
    return null;
  }, [action, date, time, timezone, selected, selectedIds, allowPublished, now]);

  const undoRemaining = activeBulkOperation ? undoRemainingMs(activeBulkOperation, now) : 0;

  const resetAction = () => {
    setAction(null);
    setDate("");
    setTime("");
    setAllowPublished(false);
  };

  const runReschedule = async () => {
    if (!date || !time) return;
    let iso: string;
    try {
      iso = zonedWallToUtc(date, time, timezone);
    } catch {
      return;
    }
    const res = await bulkReschedule(selectedIds, iso);
    setResult({ applied: res.applied.length, refused: res.refused, kind: "reschedule" });
    resetAction();
    onClear();
  };

  const runDelete = async () => {
    const res = await bulkDelete(selectedIds, { allowPublished });
    setResult({ applied: res.applied.length, refused: res.refused, kind: "delete" });
    resetAction();
    onClear();
  };

  const runUndo = async (op: BulkOperation) => {
    setUndoFailed(false);
    const ok = await undoBulk(op.id);
    if (ok) {
      setUndoDone(true);
      setResult(null);
    } else {
      setUndoFailed(true);
    }
  };

  const refusalLabel = (r: BulkRefusal): string => {
    switch (r.reason) {
      case "publishing":
        return strings.bulkOps.refusedPublishing;
      case "published":
        return strings.bulkOps.refusedPublished;
      case "not_found":
        return strings.bulkOps.refusedNotFound;
      case "past_time":
        return strings.bulkOps.refusedPastTime;
    }
  };

  if (selected.length === 0 && !activeBulkOperation && !result && !undoDone) return null;

  return (
    <div className="space-y-3">
      {selected.length > 0 && (
        <section className="rounded-2xl border border-blue-300 bg-blue-50 p-4 text-sm dark:border-blue-800 dark:bg-blue-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium text-blue-900 dark:text-blue-100">
              {selected.length} {strings.bulkOps.selected}
            </p>
            <button
              type="button"
              onClick={() => {
                onClear();
                setResult(null);
                resetAction();
              }}
              className="text-xs font-medium text-blue-700 underline dark:text-blue-300"
            >
              {strings.bulkOps.clearSelection}
            </button>
          </div>
          <ul className="mt-2 space-y-0.5 text-xs text-slate-600 dark:text-slate-300">
            {selected.slice(0, 3).map((p) => (
              <li key={p.id} className="truncate">
                • {p.body.split("\n")[0]?.slice(0, 80) || "—"}
              </li>
            ))}
            {selected.length > 3 && <li>… +{selected.length - 3}</li>}
          </ul>

          {action === null && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setAction("reschedule")}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                {strings.bulkOps.reschedule}
              </button>
              <button
                type="button"
                onClick={() => setAction("delete")}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
              >
                {strings.bulkOps.delete}
              </button>
            </div>
          )}

          {action === "reschedule" && (
            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap gap-2">
                <label className="text-xs">
                  <span className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {strings.bulkOps.newDate}
                  </span>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                  />
                </label>
                <label className="text-xs">
                  <span className="mb-1 block font-medium text-slate-700 dark:text-slate-200">
                    {strings.bulkOps.newTime}
                  </span>
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2 py-1.5 dark:border-slate-600 dark:bg-slate-800"
                  />
                </label>
              </div>
              {plan && (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {plan.willChange.length} {strings.bulkOps.willChange}
                  {plan.refused.length > 0 && (
                    <> · {plan.refused.length} {strings.bulkOps.refused}</>
                  )}
                </p>
              )}
              {plan && plan.refused.length > 0 && (
                <ul className="space-y-0.5 text-xs text-amber-700 dark:text-amber-300">
                  {plan.refused.map((r) => (
                    <li key={`${r.postId}-${r.reason}`}>
                      {selected.find((p) => p.id === r.postId)?.body.split("\n")[0]?.slice(0, 40) ?? r.postId}
                      {" — "}
                      {refusalLabel(r)}
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void runReschedule()}
                  disabled={!date || !time || (plan?.willChange.length ?? 0) === 0}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {strings.bulkOps.confirmReschedule}
                </button>
                <button
                  type="button"
                  onClick={resetAction}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium dark:border-slate-600"
                >
                  {strings.common.cancel}
                </button>
              </div>
              {(!date || !time) && (
                <p className="text-xs text-slate-500 dark:text-slate-400">{strings.bulkOps.pickTimeFirst}</p>
              )}
            </div>
          )}

          {action === "delete" && (
            <div className="mt-3 space-y-2">
              {plan && (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {plan.willChange.length} {strings.bulkOps.willDelete}
                  {plan.refused.length > 0 && (
                    <> · {plan.refused.length} {strings.bulkOps.refused}</>
                  )}
                </p>
              )}
              {plan && plan.refused.some((r) => r.reason === "published") && (
                <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                  {strings.bulkOps.deletePublishedWarning}
                </p>
              )}
              {plan && plan.refused.length > 0 && (
                <ul className="space-y-0.5 text-xs text-amber-700 dark:text-amber-300">
                  {plan.refused.map((r) => (
                    <li key={`${r.postId}-${r.reason}`}>
                      {selected.find((p) => p.id === r.postId)?.body.split("\n")[0]?.slice(0, 40) ?? r.postId}
                      {" — "}
                      {refusalLabel(r)}
                    </li>
                  ))}
                </ul>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={allowPublished}
                  onChange={(e) => setAllowPublished(e.target.checked)}
                />
                {strings.bulkOps.deletePublishedConfirm}
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void runDelete()}
                  disabled={(plan?.willChange.length ?? 0) === 0}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {strings.bulkOps.confirmDelete}
                </button>
                <button
                  type="button"
                  onClick={resetAction}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium dark:border-slate-600"
                >
                  {strings.common.cancel}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {result && (
        <p role="status" className="rounded-lg border border-green-300 bg-green-50 px-4 py-2 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200">
          {result.applied}{" "}
          {result.kind === "reschedule" ? strings.bulkOps.rescheduleDone : strings.bulkOps.deleteDone}
          {result.refused.length > 0 && (
            <>
              {" "}
              {result.refused.length} {strings.bulkOps.partialDone}
            </>
          )}
        </p>
      )}

      {activeBulkOperation && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm dark:border-amber-800 dark:bg-amber-950">
          <span className="text-amber-900 dark:text-amber-100">
            {strings.bulkOps.undoExpiresIn}: {formatCountdown(undoRemaining, lang)}
            {" · "}
            {activeBulkOperation.appliedCount}{" "}
            {activeBulkOperation.kind === "reschedule"
              ? strings.bulkOps.willChange
              : strings.bulkOps.willDelete}
          </span>
          <button
            type="button"
            onClick={() => void runUndo(activeBulkOperation)}
            className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700"
          >
            {strings.bulkOps.undo}
          </button>
        </div>
      )}

      {undoDone && (
        <p role="status" className="text-sm text-green-700 dark:text-green-300">
          {strings.bulkOps.undoDone}
        </p>
      )}
      {undoFailed && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {strings.bulkOps.undoExpired}
        </p>
      )}
    </div>
  );
}
