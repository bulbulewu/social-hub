// Supabase ReportStore — production store for the reports job
// (Phase 11). REST over the service role key from Worker secrets
// only, same pattern as SupabaseMetricsStore. Snapshots come from
// the `metrics` table (migration 0005): one row per (target, day),
// so the job reads the period's rows and keeps the latest fetch per
// post (see latestSnapshots in reports.ts). Files go to the private
// Storage bucket `report-archives` — create it in the Supabase
// dashboard before the first run, or uploads fail and the schedule
// is marked failed.
import type { MetricSnapshot, ReportArchive, ReportSchedule } from "@social-hub/core";
import type { ReportStore } from "./reports";

interface ScheduleRow {
  id: string;
  workspace_id: string;
  name: string;
  formats: string;
  frequency: string;
  day_of_week: number | null;
  day_of_month: number | null;
  hour_utc: number;
  destination_kind: string;
  destination_email: string | null;
  enabled: boolean;
  last_run_at: string | null;
  last_run_status: string | null;
  last_run_error: string | null;
  next_run_at: string;
  created_at: string;
  updated_at: string;
}

interface MetricRow {
  post_id: string;
  external_id: string;
  provider: string;
  reach: number;
  impressions: number;
  likes: number;
  comments: number;
  shares: number;
  fetched_at: string;
}

export class SupabaseReportStore implements ReportStore {
  private readonly url: string;
  private readonly serviceKey: string;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.url = supabaseUrl.replace(/\/+$/, "");
    this.serviceKey = serviceRoleKey;
  }

  private async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: this.serviceKey,
        Authorization: `Bearer ${this.serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) throw new Error(`Supabase REST ${res.status} on ${path}`);
    return (await res.json()) as T;
  }

  async listSchedules(): Promise<ReportSchedule[]> {
    const rows = await this.rest<ScheduleRow[]>(
      `report_schedules?select=*&enabled=eq.true&order=next_run_at.asc`,
    );
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      name: r.name,
      formats: r.formats as ReportSchedule["formats"],
      frequency: r.frequency as ReportSchedule["frequency"],
      dayOfWeek: r.day_of_week,
      dayOfMonth: r.day_of_month,
      hourUtc: r.hour_utc,
      destination:
        r.destination_kind === "email"
          ? { kind: "email" as const, email: r.destination_email ?? "" }
          : { kind: "archive" as const },
      enabled: r.enabled,
      lastRunAt: r.last_run_at,
      lastRunStatus: (r.last_run_status ?? null) as ReportSchedule["lastRunStatus"],
      lastRunError: r.last_run_error,
      nextRunAt: r.next_run_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async listSnapshots(
    workspaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<MetricSnapshot[]> {
    // fetched_at is the snapshot time; the post's own date is not in
    // this table, so the period is the fetch window. Rows are ordered
    // newest first; latestSnapshots keeps one row per post.
    const rows = await this.rest<MetricRow[]>(
      `metrics?select=post_id,external_id,provider,reach,impressions,likes,comments,shares,fetched_at` +
        `&workspace_id=eq.${workspaceId}` +
        `&fetched_at=gte.${startDate}T00:00:00Z&fetched_at=lte.${endDate}T23:59:59Z` +
        `&order=fetched_at.desc`,
    );
    return rows.map((r) => {
      const d = new Date(r.fetched_at);
      return {
        postId: r.post_id,
        externalId: r.external_id,
        platform: r.provider as MetricSnapshot["platform"],
        date: r.fetched_at.slice(0, 10),
        hour: d.getUTCHours(),
        reach: r.reach,
        impressions: r.impressions,
        likes: r.likes,
        comments: r.comments,
        shares: r.shares,
        fetchedAt: r.fetched_at,
      };
    });
  }

  async workspaceName(workspaceId: string): Promise<string> {
    const rows = await this.rest<{ name: string }[]>(
      `workspaces?select=name&id=eq.${workspaceId}`,
    );
    return rows[0]?.name ?? workspaceId;
  }

  async uploadArchive(storagePath: string, bytes: Uint8Array, mime: string): Promise<void> {
    const res = await fetch(
      `${this.url}/storage/v1/object/report-archives/${storagePath}`,
      {
        method: "PUT",
        headers: {
          apikey: this.serviceKey,
          Authorization: `Bearer ${this.serviceKey}`,
          "Content-Type": mime,
          "x-upsert": "true",
        },
        // BodyInit accepts Uint8Array in Workers / undici.
        body: bytes as unknown as BodyInit,
      },
    );
    if (!res.ok) {
      throw new Error(`Supabase Storage upload ${res.status} for ${storagePath}`);
    }
  }

  async insertArchive(archive: Omit<ReportArchive, "id">): Promise<void> {
    await this.rest("report_archives", {
      method: "POST",
      body: JSON.stringify({
        schedule_id: archive.scheduleId,
        workspace_id: archive.workspaceId,
        filename: archive.filename,
        format: archive.format,
        storage_path: archive.storagePath,
        period_label: archive.periodLabel,
        delivered_via: archive.deliveredVia,
        status: archive.status,
        generated_at: archive.generatedAt,
      }),
    });
  }

  async markScheduleRun(
    scheduleId: string,
    patch: {
      lastRunAt: string;
      lastRunStatus: string;
      lastRunError: string | null;
      nextRunAt: string;
    },
  ): Promise<void> {
    await this.rest(`report_schedules?id=eq.${scheduleId}`, {
      method: "PATCH",
      body: JSON.stringify({
        last_run_at: patch.lastRunAt,
        last_run_status: patch.lastRunStatus,
        last_run_error: patch.lastRunError,
        next_run_at: patch.nextRunAt,
      }),
    });
  }
}
