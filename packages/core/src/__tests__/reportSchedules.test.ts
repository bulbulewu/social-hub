// Scheduled report delivery — pure logic (Phase 11).
import { describe, expect, it } from "vitest";
import {
  buildReportSchedule,
  computeReportNextRun,
  formatsFor,
  isReportDue,
  planDelivery,
  reportArchiveFilename,
  reportPeriodFor,
  reportStoragePath,
  validateReportSchedule,
  type ReportSchedule,
} from "../reportSchedules";

function schedule(overrides: Partial<ReportSchedule> = {}): ReportSchedule {
  return {
    id: "sched-1",
    workspaceId: "ws-1",
    name: "Weekly analytics",
    formats: "pdf_csv",
    frequency: "weekly",
    dayOfWeek: 1,
    dayOfMonth: null,
    hourUtc: 2,
    destination: { kind: "archive" },
    enabled: true,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    nextRunAt: "2026-12-07T02:00:00Z",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("validateReportSchedule", () => {
  const base = {
    name: "Daily",
    formats: "pdf" as const,
    frequency: "daily" as const,
    destination: { kind: "archive" as const },
  };
  it("accepts a valid schedule", () => {
    expect(validateReportSchedule(base).ok).toBe(true);
  });
  it("rejects a blank name", () => {
    expect(validateReportSchedule({ ...base, name: "  " })).toEqual({
      ok: false,
      error: "name_required",
    });
  });
  it("rejects an invalid hour", () => {
    expect(validateReportSchedule({ ...base, hourUtc: 24 })).toEqual({
      ok: false,
      error: "hour_invalid",
    });
  });
  it("rejects a weekly schedule with a bad weekday", () => {
    expect(
      validateReportSchedule({ ...base, frequency: "weekly", dayOfWeek: 7 }),
    ).toEqual({ ok: false, error: "day_of_week_invalid" });
  });
  it("rejects a monthly schedule with day 29+", () => {
    expect(
      validateReportSchedule({ ...base, frequency: "monthly", dayOfMonth: 31 }),
    ).toEqual({ ok: false, error: "day_of_month_invalid" });
  });
  it("requires an email for the email destination", () => {
    expect(
      validateReportSchedule({ ...base, destination: { kind: "email", email: "" } }),
    ).toEqual({ ok: false, error: "email_required" });
    expect(
      validateReportSchedule({ ...base, destination: { kind: "email", email: "not-an-email" } }),
    ).toEqual({ ok: false, error: "email_invalid" });
    expect(
      validateReportSchedule({
        ...base,
        destination: { kind: "email", email: "owner@example.com" },
      }).ok,
    ).toBe(true);
  });
});

describe("computeReportNextRun", () => {
  it("daily: same hour today when not yet passed", () => {
    expect(
      computeReportNextRun({ frequency: "daily", hourUtc: 2 }, new Date("2026-12-03T01:00:00Z")),
    ).toEqual(new Date("2026-12-03T02:00:00Z"));
  });
  it("daily: tomorrow when today's slot passed", () => {
    expect(
      computeReportNextRun({ frequency: "daily", hourUtc: 2 }, new Date("2026-12-03T03:00:00Z")),
    ).toEqual(new Date("2026-12-04T02:00:00Z"));
  });
  it("weekly: next Monday from a Wednesday", () => {
    // 2026-12-03 is a Thursday; next Monday is 2026-12-07.
    expect(
      computeReportNextRun(
        { frequency: "weekly", dayOfWeek: 1, hourUtc: 2 },
        new Date("2026-12-03T10:00:00Z"),
      ),
    ).toEqual(new Date("2026-12-07T02:00:00Z"));
  });
  it("weekly: today when the weekday matches and the hour is ahead", () => {
    // 2026-12-07 is a Monday.
    expect(
      computeReportNextRun(
        { frequency: "weekly", dayOfWeek: 1, hourUtc: 2 },
        new Date("2026-12-07T01:00:00Z"),
      ),
    ).toEqual(new Date("2026-12-07T02:00:00Z"));
  });
  it("weekly: next week when today's slot already passed", () => {
    expect(
      computeReportNextRun(
        { frequency: "weekly", dayOfWeek: 1, hourUtc: 2 },
        new Date("2026-12-07T03:00:00Z"),
      ),
    ).toEqual(new Date("2026-12-14T02:00:00Z"));
  });
  it("monthly: the 1st of next month when this month's slot passed", () => {
    expect(
      computeReportNextRun(
        { frequency: "monthly", dayOfMonth: 1, hourUtc: 2 },
        new Date("2026-12-03T10:00:00Z"),
      ),
    ).toEqual(new Date("2027-01-01T02:00:00Z"));
  });
  it("monthly: this month when the day is still ahead", () => {
    expect(
      computeReportNextRun(
        { frequency: "monthly", dayOfMonth: 15, hourUtc: 2 },
        new Date("2026-12-03T10:00:00Z"),
      ),
    ).toEqual(new Date("2026-12-15T02:00:00Z"));
  });
});

describe("isReportDue", () => {
  it("is due when nextRunAt is reached", () => {
    expect(isReportDue(schedule(), new Date("2026-12-07T02:00:00Z"))).toBe(true);
    expect(isReportDue(schedule(), new Date("2026-12-06T02:00:00Z"))).toBe(false);
  });
  it("is never due when disabled", () => {
    expect(isReportDue(schedule({ enabled: false }), new Date("2026-12-08T02:00:00Z"))).toBe(false);
  });
});

describe("reportPeriodFor", () => {
  it("daily covers yesterday only", () => {
    expect(reportPeriodFor("daily", new Date("2026-12-03T02:00:00Z"))).toEqual({
      startDate: "2026-12-02",
      endDate: "2026-12-02",
      label: "2026-12-02",
    });
  });
  it("weekly covers the 7 days ending yesterday", () => {
    expect(reportPeriodFor("weekly", new Date("2026-12-07T02:00:00Z"))).toEqual({
      startDate: "2026-11-30",
      endDate: "2026-12-06",
      label: "2026-11-30 – 2026-12-06",
    });
  });
  it("monthly covers the whole previous calendar month", () => {
    expect(reportPeriodFor("monthly", new Date("2026-12-03T02:00:00Z"))).toEqual({
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      label: "2026-11-01 – 2026-11-30",
    });
  });
});

describe("planDelivery", () => {
  it("archive-only schedule never sends email", () => {
    expect(planDelivery(schedule(), true)).toEqual({
      archive: true,
      sendEmail: false,
      emailNotConfigured: false,
    });
  });
  it("email schedule sends when a sender is configured", () => {
    expect(
      planDelivery(schedule({ destination: { kind: "email", email: "a@b.com" } }), true),
    ).toEqual({ archive: true, sendEmail: true, emailNotConfigured: false });
  });
  it("email schedule archives only when no sender is configured", () => {
    expect(
      planDelivery(schedule({ destination: { kind: "email", email: "a@b.com" } }), false),
    ).toEqual({ archive: true, sendEmail: false, emailNotConfigured: true });
  });
});

describe("filenames and formats", () => {
  it("pdf_csv generates both formats", () => {
    expect(formatsFor("pdf_csv")).toEqual(["pdf", "csv"]);
    expect(formatsFor("pdf")).toEqual(["pdf"]);
  });
  it("pdf filename reuses the branded-report name", () => {
    expect(reportArchiveFilename("মজার ধামাকা", "pdf", new Date("2026-12-02T00:00:00Z"))).toBe(
      "social-hub-analytics-majar-dhamaka-20261202.pdf",
    );
  });
  it("csv filename is the same shape with .csv", () => {
    expect(reportArchiveFilename("Test Workspace", "csv", new Date("2026-12-02T00:00:00Z"))).toBe(
      "social-hub-analytics-test-workspace-20261202.csv",
    );
  });
  it("storage path nests under workspace/schedule", () => {
    expect(reportStoragePath("ws-1", "sched-1", "a.pdf")).toBe("ws-1/sched-1/a.pdf");
  });
});

describe("buildReportSchedule", () => {
  it("computes the first next run and defaults the hour to 2 UTC", () => {
    const s = buildReportSchedule(
      { name: "Daily", formats: "csv", frequency: "daily", destination: { kind: "archive" } },
      "ws-1",
      "id-1",
      new Date("2026-12-03T01:00:00Z"),
    );
    expect(s.hourUtc).toBe(2);
    expect(s.nextRunAt).toBe("2026-12-03T02:00:00.000Z");
    expect(s.lastRunAt).toBeNull();
    expect(s.enabled).toBe(true);
  });
});
