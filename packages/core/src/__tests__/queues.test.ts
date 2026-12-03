// Content queues — cadence math (Phase 11). Pure functions, no I/O.
import { describe, expect, it } from "vitest";
import {
  computeNextRun,
  validateQueueCadence,
  type QueueCadence,
} from "../queues";

const TZ = "Asia/Dhaka";

describe("validateQueueCadence", () => {
  it("accepts all three cadence types", () => {
    expect(
      validateQueueCadence({ type: "daily", timeOfDay: "09:00" }),
    ).toEqual([]);
    expect(
      validateQueueCadence({
        type: "every_n_days",
        timeOfDay: "18:30",
        intervalDays: 3,
      }),
    ).toEqual([]);
    expect(
      validateQueueCadence({
        type: "times_per_week",
        timeOfDay: "10:00",
        daysOfWeek: [1, 3, 5],
      }),
    ).toEqual([]);
  });

  it("rejects a bad time, a zero interval, and an empty weekday list", () => {
    expect(
      validateQueueCadence({ type: "daily", timeOfDay: "9:00" }),
    ).toHaveLength(1);
    expect(
      validateQueueCadence({
        type: "every_n_days",
        timeOfDay: "09:00",
        intervalDays: 0,
      }),
    ).toHaveLength(1);
    expect(
      validateQueueCadence({
        type: "times_per_week",
        timeOfDay: "09:00",
        daysOfWeek: [],
      }),
    ).toHaveLength(1);
    expect(
      validateQueueCadence({
        type: "times_per_week",
        timeOfDay: "09:00",
        daysOfWeek: [1, 1],
      }),
    ).toHaveLength(1);
    expect(
      validateQueueCadence({
        type: "times_per_week",
        timeOfDay: "09:00",
        daysOfWeek: [7],
      }),
    ).toHaveLength(1);
  });
});

describe("computeNextRun", () => {
  it("daily: later today when the time has not passed yet", () => {
    const from = new Date("2026-12-03T03:00:00Z"); // 09:00 Dhaka
    const next = computeNextRun(
      { type: "daily", timeOfDay: "10:00" },
      from,
      "2026-12-01",
      TZ,
    );
    expect(next?.toISOString()).toBe("2026-12-03T04:00:00.000Z");
  });

  it("daily: tomorrow when today's slot already passed", () => {
    const from = new Date("2026-12-03T05:00:00Z"); // 11:00 Dhaka
    const next = computeNextRun(
      { type: "daily", timeOfDay: "10:00" },
      from,
      "2026-12-01",
      TZ,
    );
    expect(next?.toISOString()).toBe("2026-12-04T04:00:00.000Z");
  });

  it("daily: a run exactly at `from` is not returned (strictly after)", () => {
    const from = new Date("2026-12-03T04:00:00Z"); // exactly 10:00 Dhaka
    const next = computeNextRun(
      { type: "daily", timeOfDay: "10:00" },
      from,
      "2026-12-01",
      TZ,
    );
    expect(next?.toISOString()).toBe("2026-12-04T04:00:00.000Z");
  });

  it("every_n_days: fires only on anchor + N*k days", () => {
    const cadence: QueueCadence = {
      type: "every_n_days",
      timeOfDay: "09:00",
      intervalDays: 3,
    };
    // Anchor 2026-12-01 (Tue). From 2026-12-03 09:00 Dhaka the next
    // matching day is 2026-12-04 (anchor + 3).
    const from = new Date("2026-12-03T03:00:00Z");
    const next = computeNextRun(cadence, from, "2026-12-01", TZ);
    expect(next?.toISOString()).toBe("2026-12-04T03:00:00.000Z");
  });

  it("times_per_week: next matching weekday only", () => {
    const cadence: QueueCadence = {
      type: "times_per_week",
      timeOfDay: "18:00",
      daysOfWeek: [5], // Fridays
    };
    // 2026-12-03 is a Thursday; next Friday is 2026-12-04.
    const from = new Date("2026-12-03T03:00:00Z");
    const next = computeNextRun(cadence, from, "2026-12-01", TZ);
    expect(next?.toISOString()).toBe("2026-12-04T12:00:00.000Z");
  });

  it("times_per_week: same-day slot still ahead counts", () => {
    const cadence: QueueCadence = {
      type: "times_per_week",
      timeOfDay: "18:00",
      daysOfWeek: [4], // Thursdays; 2026-12-03 is a Thursday
    };
    const from = new Date("2026-12-03T03:00:00Z"); // 09:00 Dhaka
    const next = computeNextRun(cadence, from, "2026-12-01", TZ);
    expect(next?.toISOString()).toBe("2026-12-03T12:00:00.000Z");
  });

  it("returns null for an invalid cadence or timezone", () => {
    expect(
      computeNextRun(
        { type: "daily", timeOfDay: "25:00" },
        new Date(),
        "2026-12-01",
        TZ,
      ),
    ).toBeNull();
    expect(
      computeNextRun(
        { type: "daily", timeOfDay: "09:00" },
        new Date(),
        "2026-12-01",
        "Not/AZone",
      ),
    ).toBeNull();
  });

  it("respects DST: the wall time stays 09:00 in the queue timezone", () => {
    // America/New_York is EST (-05:00) in Jan, EDT (-04:00) in Jul.
    const winter = computeNextRun(
      { type: "daily", timeOfDay: "09:00" },
      new Date("2026-01-10T00:00:00Z"),
      "2026-01-01",
      "America/New_York",
    );
    expect(winter?.toISOString()).toBe("2026-01-10T14:00:00.000Z");
    const summer = computeNextRun(
      { type: "daily", timeOfDay: "09:00" },
      new Date("2026-07-10T00:00:00Z"),
      "2026-01-01",
      "America/New_York",
    );
    expect(summer?.toISOString()).toBe("2026-07-10T13:00:00.000Z");
  });
});
