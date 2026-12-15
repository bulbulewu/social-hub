// Scheduled report delivery — Worker job (Phase 11).
//
// Runs inside the metrics Worker (nightly 02:00 UTC cron, plus a
// manual POST /run-reports): for every enabled schedule whose next
// run has arrived, build the analytics report for the schedule's
// period from the `metrics` table, save each file to the Supabase
// Storage bucket `report-archives`, record it in `report_archives`,
// and — only when the schedule has an email destination AND a Resend
// sender is configured — email the file via Resend.
//
// Delivery honesty (see also packages/core/src/reportSchedules.ts):
//   * Archive ALWAYS happens. Email NEVER happens without both a
//     destination and a configured sender; in that case the run is
//     recorded as "email_not_configured" and the report sits in the
//     archive — nothing is silently dropped.
//   * NO real email is ever sent in tests: the sender is injected,
//     and the Resend sender is only constructed when RESEND_API_KEY
//     is set as a Worker secret.
//   * NO Drive upload: the app has no Drive OAuth. The UI tells the
//     user to download the archived report and save it to Drive
//     manually. NO SMTP: Workers have no SMTP client; Resend only.
import {
  aggregateMetrics,
  buildPdfReportData,
  computeReportNextRun,
  formatsFor,
  isReportDue,
  metricsToCsv,
  planDelivery,
  reportArchiveFilename,
  reportPeriodFor,
  reportStoragePath,
  type MetricSnapshot,
  type ReportArchive,
  type ReportRunStatus,
  type ReportSchedule,
} from "@social-hub/core";
import { renderReportPdf } from "./reportPdf";

export interface ReportStore {
  /** Enabled schedules (the job filters by due time itself). */
  listSchedules(): Promise<ReportSchedule[]>;
  /** Metric snapshots for a workspace whose fetched date is in [startDate, endDate]. */
  listSnapshots(workspaceId: string, startDate: string, endDate: string): Promise<MetricSnapshot[]>;
  workspaceName(workspaceId: string): Promise<string>;
  /** Save one file to the `report-archives` bucket. */
  uploadArchive(storagePath: string, bytes: Uint8Array, mime: string): Promise<void>;
  insertArchive(archive: Omit<ReportArchive, "id">): Promise<void>;
  markScheduleRun(
    scheduleId: string,
    patch: {
      lastRunAt: string;
      lastRunStatus: ReportRunStatus;
      lastRunError: string | null;
      nextRunAt: string;
    },
  ): Promise<void>;
}

export interface ReportAttachment {
  filename: string;
  contentBase64: string;
  mime: string;
}

export interface EmailSender {
  send(input: {
    to: string;
    subject: string;
    text: string;
    attachments: ReportAttachment[];
  }): Promise<void>;
}

export interface ReportsJobOptions {
  dryRun?: boolean;
  now?: () => Date;
  /** Injected email sender; without one, email is never attempted. */
  emailSender?: EmailSender;
  /** "From" shown on report emails; only used when a sender exists. */
  emailFrom?: string;
}

export interface ScheduleRunDetail {
  scheduleId: string;
  workspaceId: string;
  outcome: "ok" | "failed" | "dry-run" | "email_not_configured" | "no_data";
  files: number;
  emailed: boolean;
  error?: string;
}

export interface ReportsReport {
  ranAt: string;
  dryRun: boolean;
  schedules: number;
  due: number;
  ran: number;
  emailed: number;
  archived: number;
  failed: number;
  details: ScheduleRunDetail[];
}

/**
 * Latest snapshot per post in the period. The `metrics` table holds
 * one snapshot per (target, day), so a 7-day report would otherwise
 * count the same post seven times; the newest fetch per post is the
 * post's current numbers.
 */
export function latestSnapshots(rows: MetricSnapshot[]): MetricSnapshot[] {
  const byPost = new Map<string, MetricSnapshot>();
  for (const row of rows) {
    const prev = byPost.get(row.postId);
    if (!prev || row.fetchedAt >= prev.fetchedAt) byPost.set(row.postId, row);
  }
  return [...byPost.values()];
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export async function runReportsJob(
  store: ReportStore,
  options: ReportsJobOptions = {},
): Promise<ReportsReport> {
  const dryRun = options.dryRun ?? false;
  const now = options.now ? options.now() : new Date();
  const ranAt = now.toISOString();
  const details: ScheduleRunDetail[] = [];
  let emailed = 0;
  let archived = 0;

  const schedules = await store.listSchedules();
  const due = schedules.filter((s) => isReportDue(s, now));

  for (const schedule of due) {
    const nextRunAt = computeReportNextRun(schedule, new Date(now.getTime() + 60_000)).toISOString();
    const period = reportPeriodFor(schedule.frequency, now);
    const finish = async (
      status: ReportRunStatus,
      error: string | null,
      outcome: ScheduleRunDetail["outcome"],
      files: number,
      wasEmailed: boolean,
    ) => {
      if (!dryRun) {
        await store.markScheduleRun(schedule.id, {
          lastRunAt: ranAt,
          lastRunStatus: status,
          lastRunError: error,
          nextRunAt,
        });
      }
      details.push({
        scheduleId: schedule.id,
        workspaceId: schedule.workspaceId,
        outcome,
        files,
        emailed: wasEmailed,
        ...(error ? { error } : {}),
      });
    };

    try {
      const rows = latestSnapshots(
        await store.listSnapshots(schedule.workspaceId, period.startDate, period.endDate),
      );
      if (rows.length === 0) {
        await finish("no_data", null, dryRun ? "dry-run" : "no_data", 0, false);
        continue;
      }
      const workspaceName = await store.workspaceName(schedule.workspaceId);
      const summary = aggregateMetrics(rows);
      const data = buildPdfReportData({
        summary,
        topPosts: summary.topPosts.map((t) => ({
          title: t.externalId,
          platform: t.platform,
          date: t.date,
          reach: t.reach ?? t.views ?? 0,
          engagement: (t.likes ?? 0) + (t.comments ?? 0) + (t.shares ?? 0),
        })),
        workspaceName,
        periodLabel: period.label,
        generatedAt: ranAt,
      });

      // Generate every requested format first, so a generation
      // failure fails the run before anything is uploaded or sent.
      const files: { filename: string; format: "pdf" | "csv"; bytes: Uint8Array; mime: string }[] = [];
      for (const format of formatsFor(schedule.formats)) {
        const filename = reportArchiveFilename(workspaceName, format, now);
        if (format === "pdf") {
          files.push({ filename, format, bytes: renderReportPdf(data), mime: "application/pdf" });
        } else {
          files.push({
            filename,
            format,
            bytes: new TextEncoder().encode(metricsToCsv(rows)),
            mime: "text/csv",
          });
        }
      }

      const plan = planDelivery(schedule, Boolean(options.emailSender));
      const attachments: ReportAttachment[] = files.map((f) => ({
        filename: f.filename,
        contentBase64: toBase64(f.bytes),
        mime: f.mime,
      }));

      let wasEmailed = false;
      let status: ReportRunStatus = "ok";
      let error: string | null = null;
      let outcome: ScheduleRunDetail["outcome"] = "ok";
      if (plan.sendEmail && options.emailSender && schedule.destination.kind === "email") {
        if (!dryRun) {
          try {
            await options.emailSender.send({
              to: schedule.destination.email,
              subject: `${workspaceName} — Analytics Report (${period.label})`,
              text:
                `Your scheduled ${schedule.frequency} analytics report for ${workspaceName} ` +
                `(${period.label}) is attached. It is also saved in the app's report archive.`,
              attachments,
            });
            wasEmailed = true;
          } catch (err) {
            // Email failed, but the archive below still happens: the
            // report is never lost because the email bounced.
            status = "failed";
            error = err instanceof Error ? err.message : "email send failed";
            outcome = "failed";
          }
        }
      } else if (plan.emailNotConfigured) {
        status = "email_not_configured";
        outcome = "email_not_configured";
      }

      if (!dryRun) {
        for (const f of files) {
          await store.uploadArchive(
            reportStoragePath(schedule.workspaceId, schedule.id, f.filename),
            f.bytes,
            f.mime,
          );
          await store.insertArchive({
            scheduleId: schedule.id,
            workspaceId: schedule.workspaceId,
            filename: f.filename,
            format: f.format,
            storagePath: reportStoragePath(schedule.workspaceId, schedule.id, f.filename),
            periodLabel: period.label,
            deliveredVia: wasEmailed ? "archive+email" : "archive",
            status,
            generatedAt: ranAt,
          });
        }
      }
      if (wasEmailed) emailed += 1;
      archived += files.length;
      await finish(status, error, dryRun ? "dry-run" : outcome, files.length, wasEmailed);
    } catch (err) {
      await finish(
        "failed",
        err instanceof Error ? err.message : "report run failed",
        "failed",
        0,
        false,
      );
    }
  }

  return {
    ranAt,
    dryRun,
    schedules: schedules.length,
    due: due.length,
    ran: details.length,
    emailed,
    archived,
    failed: details.filter((d) => d.outcome === "failed").length,
    details,
  };
}

/**
 * Resend email sender (live path only). Resend is an HTTP API, so it
 * works from a Worker; SMTP does not exist here. Only construct this
 * when RESEND_API_KEY is set as a Worker secret — without a key the
 * job has no sender and archives instead. `fetchFn` exists so tests
 * can inject a fake fetch; production passes the global fetch.
 */
export function createResendEmailSender(
  apiKey: string,
  from: string,
  fetchFn: typeof fetch = fetch,
): EmailSender {
  return {
    async send(input: {
      to: string;
      subject: string;
      text: string;
      attachments: ReportAttachment[];
    }): Promise<void> {
      const res = await fetchFn("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [input.to],
          subject: input.subject,
          text: input.text,
          attachments: input.attachments.map((a) => ({
            filename: a.filename,
            content: a.contentBase64,
            content_type: a.mime,
          })),
        }),
      });
      if (!res.ok) {
        throw new Error(`Resend send failed (HTTP ${res.status})`);
      }
    },
  };
}
