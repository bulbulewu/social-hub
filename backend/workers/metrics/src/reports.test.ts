// Scheduled report delivery — Worker job tests (Phase 11).
// Mocked end to end: in-memory store + fake email sender. NO real
// email is ever sent here, and no Supabase/Resend account is needed.
import { describe, expect, it } from "vitest";
import type {
  MetricSnapshot,
  ReportArchive,
  ReportRunStatus,
  ReportSchedule,
} from "@social-hub/core";
import {
  createResendEmailSender,
  latestSnapshots,
  runReportsJob,
  type EmailSender,
  type ReportStore,
} from "./reports";

const NOW = new Date("2026-12-07T02:00:00Z"); // a Monday

function snap(overrides: Partial<MetricSnapshot> = {}): MetricSnapshot {
  return {
    postId: "p1",
    externalId: "fb_post_1",
    platform: "facebook",
    date: "2026-12-06",
    hour: 20,
    reach: 1000,
    impressions: 1200,
    likes: 40,
    comments: 5,
    shares: 5,
    fetchedAt: "2026-12-06T10:00:00Z",
    ...overrides,
  };
}

function sched(overrides: Partial<ReportSchedule> = {}): ReportSchedule {
  return {
    id: "sched-1",
    workspaceId: "ws1",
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

class MemoryReportStore implements ReportStore {
  schedules: ReportSchedule[];
  snapshots: MetricSnapshot[];
  uploads: { path: string; bytes: Uint8Array; mime: string }[] = [];
  archives: Omit<ReportArchive, "id">[] = [];
  runs: { scheduleId: string; patch: { lastRunStatus: ReportRunStatus; nextRunAt: string } }[] = [];

  constructor(schedules: ReportSchedule[], snapshots: MetricSnapshot[]) {
    this.schedules = schedules;
    this.snapshots = snapshots;
  }

  async listSchedules(): Promise<ReportSchedule[]> {
    return this.schedules.filter((s) => s.enabled);
  }
  async listSnapshots(workspaceId: string, startDate: string, endDate: string): Promise<MetricSnapshot[]> {
    return this.snapshots.filter(
      (s) => s.date >= startDate && s.date <= endDate && workspaceId === "ws1",
    );
  }
  async workspaceName(): Promise<string> {
    return "Test Workspace";
  }
  async uploadArchive(storagePath: string, bytes: Uint8Array, mime: string): Promise<void> {
    this.uploads.push({ path: storagePath, bytes, mime });
  }
  async insertArchive(archive: Omit<ReportArchive, "id">): Promise<void> {
    this.archives.push(archive);
  }
  async markScheduleRun(
    scheduleId: string,
    patch: { lastRunAt: string; lastRunStatus: ReportRunStatus; lastRunError: string | null; nextRunAt: string },
  ): Promise<void> {
    this.runs.push({ scheduleId, patch });
    const s = this.schedules.find((x) => x.id === scheduleId);
    if (s) {
      s.lastRunAt = patch.lastRunAt;
      s.lastRunStatus = patch.lastRunStatus;
      s.lastRunError = patch.lastRunError;
      s.nextRunAt = patch.nextRunAt;
    }
  }
}

class FakeSender implements EmailSender {
  sent: { to: string; subject: string; attachments: { filename: string }[] }[] = [];
  failNext = false;
  async send(input: {
    to: string;
    subject: string;
    text: string;
    attachments: { filename: string; contentBase64: string; mime: string }[];
  }): Promise<void> {
    if (this.failNext) throw new Error("SMTP relay down (fake)");
    this.sent.push({ to: input.to, subject: input.subject, attachments: input.attachments });
  }
}

describe("latestSnapshots", () => {
  it("keeps only the newest fetch per post", () => {
    const rows = [
      snap({ fetchedAt: "2026-12-01T10:00:00Z", reach: 100 }),
      snap({ fetchedAt: "2026-12-06T10:00:00Z", reach: 1000 }),
      snap({ postId: "p2", externalId: "x2", fetchedAt: "2026-12-05T10:00:00Z", reach: 50 }),
    ];
    const latest = latestSnapshots(rows);
    expect(latest).toHaveLength(2);
    expect(latest.find((r) => r.postId === "p1")?.reach).toBe(1000);
  });
});

describe("runReportsJob", () => {
  it("runs a due archive schedule: PDF + CSV archived, next run advanced", async () => {
    const store = new MemoryReportStore([sched()], [snap()]);
    const report = await runReportsJob(store, { now: () => NOW });
    expect(report.due).toBe(1);
    expect(report.ran).toBe(1);
    expect(report.failed).toBe(0);
    expect(report.archived).toBe(2);
    expect(report.emailed).toBe(0);
    expect(store.uploads).toHaveLength(2);
    expect(store.uploads.map((u) => u.mime).sort()).toEqual(["application/pdf", "text/csv"]);
    // The PDF upload is a real PDF, not a placeholder.
    const pdf = store.uploads.find((u) => u.mime === "application/pdf");
    expect(new TextDecoder().decode(pdf?.bytes.slice(0, 9))).toBe("%PDF-1.4\n");
    expect(store.archives).toHaveLength(2);
    expect(store.archives.every((a) => a.deliveredVia === "archive" && a.status === "ok")).toBe(true);
    expect(store.archives[0]?.storagePath.startsWith("ws1/sched-1/")).toBe(true);
    // Next run is next Monday, not the same slot again.
    expect(store.runs[0]?.patch.nextRunAt).toBe("2026-12-14T02:00:00.000Z");
    expect(store.runs[0]?.patch.lastRunStatus).toBe("ok");
  });

  it("emails when a destination and a sender are configured", async () => {
    const store = new MemoryReportStore(
      [sched({ destination: { kind: "email", email: "owner@example.com" } })],
      [snap()],
    );
    const sender = new FakeSender();
    const report = await runReportsJob(store, { now: () => NOW, emailSender: sender });
    expect(report.emailed).toBe(1);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.to).toBe("owner@example.com");
    expect(sender.sent[0]?.attachments).toHaveLength(2);
    expect(store.archives.every((a) => a.deliveredVia === "archive+email")).toBe(true);
  });

  it("archives only — never sends — when no email sender is configured", async () => {
    const store = new MemoryReportStore(
      [sched({ destination: { kind: "email", email: "owner@example.com" } })],
      [snap()],
    );
    const report = await runReportsJob(store, { now: () => NOW });
    expect(report.emailed).toBe(0);
    expect(report.archived).toBe(2);
    expect(report.details[0]?.outcome).toBe("email_not_configured");
    expect(store.runs[0]?.patch.lastRunStatus).toBe("email_not_configured");
  });

  it("a failed email still archives the report and marks the run failed", async () => {
    const store = new MemoryReportStore(
      [sched({ destination: { kind: "email", email: "owner@example.com" } })],
      [snap()],
    );
    const sender = new FakeSender();
    sender.failNext = true;
    const report = await runReportsJob(store, { now: () => NOW, emailSender: sender });
    expect(report.failed).toBe(1);
    expect(report.archived).toBe(2);
    expect(store.archives.every((a) => a.status === "failed")).toBe(true);
  });

  it("skips schedules that are not due and records no data as no_data", async () => {
    const store = new MemoryReportStore(
      [
        sched({ id: "sched-later", nextRunAt: "2026-12-14T02:00:00Z" }),
        sched({ id: "sched-empty", formats: "csv", nextRunAt: "2026-12-07T02:00:00Z" }),
      ],
      [],
    );
    const report = await runReportsJob(store, { now: () => NOW });
    expect(report.due).toBe(1);
    expect(report.details[0]?.outcome).toBe("no_data");
    expect(store.uploads).toHaveLength(0);
  });

  it("dry-run sends nothing, uploads nothing and records nothing", async () => {
    const store = new MemoryReportStore(
      [sched({ destination: { kind: "email", email: "owner@example.com" } })],
      [snap()],
    );
    const sender = new FakeSender();
    const report = await runReportsJob(store, { dryRun: true, now: () => NOW, emailSender: sender });
    expect(report.dryRun).toBe(true);
    expect(sender.sent).toHaveLength(0);
    expect(store.uploads).toHaveLength(0);
    expect(store.archives).toHaveLength(0);
    expect(store.runs).toHaveLength(0);
    expect(report.details[0]?.outcome).toBe("dry-run");
  });
});

describe("createResendEmailSender", () => {
  it("POSTs to Resend with the key and base64 attachments", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200 } as Response;
    }) as unknown as typeof fetch;
    const sender = createResendEmailSender("re_test_key", "reports@example.com", fakeFetch);
    await sender.send({
      to: "owner@example.com",
      subject: "Report",
      text: "Attached.",
      attachments: [{ filename: "r.pdf", contentBase64: "aGVsbG8=", mime: "application/pdf" }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.resend.com/emails");
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(String(calls[0]?.init.body)) as {
      from: string;
      to: string[];
      attachments: { filename: string; content: string }[];
    };
    expect(body.from).toBe("reports@example.com");
    expect(body.to).toEqual(["owner@example.com"]);
    expect(body.attachments[0]).toEqual({
      filename: "r.pdf",
      content: "aGVsbG8=",
      content_type: "application/pdf",
    });
  });

  it("throws on a non-2xx Resend response", async () => {
    const fakeFetch = (async () => ({ ok: false, status: 401 }) as Response) as unknown as typeof fetch;
    const sender = createResendEmailSender("bad", "reports@example.com", fakeFetch);
    await expect(
      sender.send({ to: "a@b.com", subject: "s", text: "t", attachments: [] }),
    ).rejects.toThrow("HTTP 401");
  });
});
