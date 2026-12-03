// KPI goal storage — web app (Phase 11).
//
// Demo mode: goals live in localStorage, per workspace, in exactly
// the `@social-hub/core` KpiGoal shape the Supabase `kpi_goals`
// table holds (migration 0012), so the list can move to Supabase
// without changing the UI. The migration is code-only until the
// parent applies it in the Supabase dashboard — until then the UI
// says goals are stored in this browser. No follower count is ever
// invented: followers progress uses the goal's hand-entered
// currentValue (see @social-hub/core kpiGoals.ts).
import {
  buildKpiGoal,
  removeKpiGoal,
  validateKpiGoalInput,
  type KpiGoal,
  type KpiGoalInput,
} from "@social-hub/core";
import { browserStorage, type StorageLike } from "./competitors";
import { newId } from "./demo";

export type { KpiGoal, KpiGoalInput };
export type { StorageLike } from "./competitors";

const KPI_GOALS_KEY = "sh_kpi_goals_v1";

export { browserStorage };

function parseStored(raw: string | null): KpiGoal[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as KpiGoal[];
    return Array.isArray(parsed) ? parsed.filter((g) => g && typeof g.id === "string") : [];
  } catch {
    return [];
  }
}

export function loadKpiGoals(storage: StorageLike, workspaceId: string): KpiGoal[] {
  return parseStored(storage.getItem(KPI_GOALS_KEY)).filter((g) => g.workspaceId === workspaceId);
}

export function saveKpiGoals(storage: StorageLike, workspaceId: string, list: KpiGoal[]): void {
  try {
    const all = parseStored(storage.getItem(KPI_GOALS_KEY));
    const others = all.filter((g) => g.workspaceId !== workspaceId);
    storage.setItem(KPI_GOALS_KEY, JSON.stringify([...others, ...list]));
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Build a goal to store: validates first (including the
 * one-goal-per-metric rule against the workspace's existing goals).
 * Returns `{ ok: false, error }` instead of throwing, like the
 * competitor store.
 */
export function createKpiGoalToStore(
  input: KpiGoalInput,
  workspaceId: string,
  existing: KpiGoal[],
): { ok: true; goal: KpiGoal } | { ok: false; error: string } {
  const check = validateKpiGoalInput(input, existing);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true, goal: buildKpiGoal(input, workspaceId, newId("kpi")) };
}

/** Replace one stored goal (edit), keeping the same id. */
export function updateKpiGoalInList(goals: KpiGoal[], updated: KpiGoal): KpiGoal[] {
  return goals.map((g) => (g.id === updated.id ? updated : g));
}

export function removeKpiGoalFromList(goals: KpiGoal[], id: string): KpiGoal[] {
  return removeKpiGoal(goals, id);
}
