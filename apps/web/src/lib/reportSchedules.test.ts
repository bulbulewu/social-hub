// Scheduled reports — web storage tests (Phase 11). Demo mode only
// (no Supabase keys in tests): schedules and archives live in an
// in-memory store, same shape as the Supabase rows.
import { describe, expect, it } from "vitest";
import {
  addDemoArchive,
  deleteSchedule,
  loadArchives,
  loadSchedules,
  saveSchedule,
  type DemoArchive,
} from "./reportSchedules";
import type { StorageLike } from "./competitors";

function memoryStorage(): StorageLike {
  const mem = new Map<string, string>();
  return {
    getItem: (key) => mem.get(key) ?? null,
    setItem: (key, value) => {
      mem.set(key, value);
    },
  };
}

const INPUT = {
  name: "Weekly analytics",
  formats: "pdf_csv" as const,
  frequency: "weekly" as const,
  dayOfWeek: 1,
  hourUtc: 2,
  destination: { kind: "archive" as const },
};

describe("report schedule storage (demo mode)", () => {
  it("creates, lists, updates and deletes a schedule", async () => {
    const storage = memoryStorage();
    const created = await saveSchedule("ws-1", INPUT, undefined, storage);
    expect(created.id).toBeTruthy();
    expect(created.workspaceId).toBe("ws-1");
    expect(created.nextRunAt).toBeTruthy();
    expect(created.formats).toBe("pdf_csv");

    const listed = await loadSchedules("ws-1", storage);
    expect(listed).toHaveLength(1);
    // Another workspace sees nothing.
    expect(await loadSchedules("ws-2", storage)).toHaveLength(0);

    const updated = await saveSchedule(
      "ws-1",
      { ...INPUT, name: "Renamed", frequency: "daily" },
      created.id,
      storage,
    );
    expect(updated.id).toBe(created.id);
    expect(updated.name).toBe("Renamed");
    expect(updated.frequency).toBe("daily");
    expect((await loadSchedules("ws-1", storage))).toHaveLength(1);

    await deleteSchedule("ws-1", created.id, storage);
    expect(await loadSchedules("ws-1", storage)).toHaveLength(0);
  });

  it("rejects invalid input with the core error code", async () => {
    const storage = memoryStorage();
    await expect(
      saveSchedule("ws-1", { ...INPUT, name: "  " }, undefined, storage),
    ).rejects.toThrow("name_required");
    await expect(
      saveSchedule(
        "ws-1",
        { ...INPUT, destination: { kind: "email", email: "nope" } },
        undefined,
        storage,
      ),
    ).rejects.toThrow("email_invalid");
    expect(await loadSchedules("ws-1", storage)).toHaveLength(0);
  });

  it("keeps a demo archive list, newest first", async () => {
    const storage = memoryStorage();
    const base: DemoArchive = {
      id: "a1",
      scheduleId: "s1",
      workspaceId: "ws-1",
      filename: "report.csv",
      format: "csv",
      storagePath: "ws-1/s1/report.csv",
      periodLabel: "2026-12-01 – 2026-12-06",
      deliveredVia: "archive",
      status: "ok",
      generatedAt: "2026-12-07T02:00:00Z",
      content: "post_id,reach\np1,1000\n",
    };
    addDemoArchive(base, storage);
    addDemoArchive({ ...base, id: "a2", generatedAt: "2026-12-08T02:00:00Z" }, storage);
    const archives = await loadArchives("ws-1", storage);
    expect(archives.map((a) => a.id)).toEqual(["a2", "a1"]);
    expect(await loadArchives("ws-2", storage)).toHaveLength(0);
  });
});
