// KPI goal storage + usage counting — web tests (Phase 11).
// In-memory StorageLike; the web vitest environment is node, so
// there is no localStorage here.
import { describe, expect, it } from "vitest";
import {
  createKpiGoalToStore,
  loadKpiGoals,
  removeKpiGoalFromList,
  saveKpiGoals,
  updateKpiGoalInList,
  type StorageLike,
} from "./kpiGoals";

function memoryStorage(): StorageLike {
  const mem = new Map<string, string>();
  return {
    getItem: (key) => mem.get(key) ?? null,
    setItem: (key, value) => {
      mem.set(key, value);
    },
  };
}

describe("kpi goal storage", () => {
  it("round-trips create + save + load, scoped per workspace", () => {
    const store = memoryStorage();
    const created = createKpiGoalToStore(
      { metric: "reach", target: 50_000, periodStart: "2026-12-01", periodEnd: "2026-12-31" },
      "ws_1",
      [],
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    saveKpiGoals(store, "ws_1", [created.goal]);
    expect(loadKpiGoals(store, "ws_1")).toHaveLength(1);
    expect(loadKpiGoals(store, "ws_other")).toHaveLength(0);
    expect(loadKpiGoals(store, "ws_1")[0]?.target).toBe(50_000);
  });

  it("rejects a second goal for the same metric in the same workspace", () => {
    const store = memoryStorage();
    const first = createKpiGoalToStore(
      { metric: "reach", target: 50_000, periodStart: "2026-12-01" },
      "ws_1",
      [],
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = createKpiGoalToStore(
      { metric: "reach", target: 60_000, periodStart: "2026-12-01" },
      "ws_1",
      [first.goal],
    );
    expect(second).toEqual({ ok: false, error: "duplicate_metric" });
  });

  it("rejects an invalid target and keeps the stored list unchanged", () => {
    const store = memoryStorage();
    const bad = createKpiGoalToStore(
      { metric: "followers", target: 0, periodStart: "2026-12-01" },
      "ws_1",
      [],
    );
    expect(bad).toEqual({ ok: false, error: "target_invalid" });
    expect(loadKpiGoals(store, "ws_1")).toHaveLength(0);
  });

  it("edits (same id, new target) and removes a goal", () => {
    const store = memoryStorage();
    const created = createKpiGoalToStore(
      { metric: "followers", target: 1000, periodStart: "2026-12-01", currentValue: 250 },
      "ws_1",
      [],
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const edited = updateKpiGoalInList([created.goal], { ...created.goal, target: 2000 });
    expect(edited[0]?.target).toBe(2000);
    expect(edited[0]?.id).toBe(created.goal.id);
    expect(removeKpiGoalFromList(edited, created.goal.id)).toHaveLength(0);
  });
});
