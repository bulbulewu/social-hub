// Scheduled reports — web storage (Phase 11).
//
// Schedules live in the `report_schedules` table (migration 0013)
// when Supabase is configured; otherwise they live in localStorage
// per workspace and are clearly labelled demo in the UI. The stored
// shape is the same `@social-hub/core` ReportSchedule shape in both
// modes, so the list can move to Supabase without changing the UI.
//
// Archives are READ-ONLY from the browser: the metrics Worker writes
// `report_archives` rows (service role) and the files to the
// `report-archives` Storage bucket. In demo mode the browser keeps
// its own archive list in localStorage (CSV text inline, demo only)
// so the download button still works without a Worker.
import {
  buildReportSchedule,
  computeReportNextRun,
  validateReportSchedule,
  type ReportArchive,
  type ReportSchedule,
  type ReportScheduleInput,
} from "@social-hub/core";
import { newId } from "./demo";
import { supabase } from "./supabase";
import { browserStorage, type StorageLike } from "./competitors";

export type { ReportArchive, ReportSchedule, ReportScheduleInput };

/** A demo-mode archive also carries its file contents, so it can be downloaded offline. */
export interface DemoArchive extends ReportArchive {
  /** Demo only: the CSV text. Live archives are downloaded from Storage instead. */
  content?: string;
}

const SCHEDULES_KEY = "sh_report_schedules_v1";
const ARCHIVES_KEY = "sh_report_archives_v1";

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

interface ArchiveRow {
  id: string;
  schedule_id: string;
  workspace_id: string;
  filename: string;
  format: string;
  storage_path: string;
  period_label: string;
  delivered_via: string;
  status: string;
  generated_at: string;
}

function rowToSchedule(r: ScheduleRow): ReportSchedule {
  return {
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
        ? { kind: "email", email: r.destination_email ?? "" }
        : { kind: "archive" },
    enabled: r.enabled,
    lastRunAt: r.last_run_at,
    lastRunStatus: (r.last_run_status ?? null) as ReportSchedule["lastRunStatus"],
    lastRunError: r.last_run_error,
    nextRunAt: r.next_run_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToArchive(r: ArchiveRow): ReportArchive {
  return {
    id: r.id,
    scheduleId: r.schedule_id,
    workspaceId: r.workspace_id,
    filename: r.filename,
    format: r.format as ReportArchive["format"],
    storagePath: r.storage_path,
    periodLabel: r.period_label,
    deliveredVia: r.delivered_via as ReportArchive["deliveredVia"],
    status: r.status as ReportArchive["status"],
    generatedAt: r.generated_at,
  };
}

function readLocal<T>(storage: StorageLike, key: string): T[] {
  try {
    const parsed = JSON.parse(storage.getItem(key) ?? "[]") as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocal<T>(storage: StorageLike, key: string, list: T[]): void {
  try {
    storage.setItem(key, JSON.stringify(list));
  } catch {
    // Ignore storage failures.
  }
}

/** Load the workspace's schedules, newest first. */
export async function loadSchedules(
  workspaceId: string,
  storage: StorageLike = browserStorage(),
): Promise<ReportSchedule[]> {
  if (supabase) {
    const { data, error } = await supabase
      .from("report_schedules")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("next_run_at", { ascending: true });
    if (error) throw new Error(error.message);
    return ((data ?? []) as ScheduleRow[]).map(rowToSchedule);
  }
  return readLocal<ReportSchedule>(storage, SCHEDULES_KEY)
    .filter((s) => s.workspaceId === workspaceId)
    .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt));
}

/**
 * Create a schedule (or update it when `existingId` is given).
 * Validation errors are thrown as the core error code
 * ("name_required", "email_invalid", …) so the UI can map them to
 * i18n strings.
 */
export async function saveSchedule(
  workspaceId: string,
  input: ReportScheduleInput,
  existingId?: string,
  storage: StorageLike = browserStorage(),
): Promise<ReportSchedule> {
  const check = validateReportSchedule(input);
  if (!check.ok) throw new Error(check.error);
  const now = new Date();
  if (supabase) {
    const row = {
      workspace_id: workspaceId,
      name: input.name.trim(),
      formats: input.formats,
      frequency: input.frequency,
      day_of_week: input.frequency === "weekly" ? (input.dayOfWeek ?? 1) : null,
      day_of_month: input.frequency === "monthly" ? (input.dayOfMonth ?? 1) : null,
      hour_utc: input.hourUtc ?? 2,
      destination_kind: input.destination.kind,
      destination_email: input.destination.kind === "email" ? input.destination.email.trim() : null,
      enabled: input.enabled ?? true,
      next_run_at: computeReportNextRun(input, now).toISOString(),
    };
    if (existingId) {
      const { data, error } = await supabase
        .from("report_schedules")
        .update(row)
        .eq("id", existingId)
        .select("*")
        .single();
      if (error) throw new Error(error.message);
      return rowToSchedule(data as ScheduleRow);
    }
    const { data, error } = await supabase
      .from("report_schedules")
      .insert(row)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return rowToSchedule(data as ScheduleRow);
  }
  const all = readLocal<ReportSchedule>(storage, SCHEDULES_KEY);
  if (existingId) {
    // Match id AND workspace: updating by id alone would let a
    // schedule from another workspace be overwritten (and moved)
    // into this one.
    const prev = all.find((s) => s.id === existingId && s.workspaceId === workspaceId);
    if (!prev) throw new Error("not_found");
    const updated: ReportSchedule = {
      ...(prev ?? buildReportSchedule(input, workspaceId, existingId, now)),
      ...buildReportSchedule(input, workspaceId, existingId, now),
      id: existingId,
      workspaceId,
      createdAt: prev?.createdAt ?? now.toISOString(),
      lastRunAt: prev?.lastRunAt ?? null,
      lastRunStatus: prev?.lastRunStatus ?? null,
      lastRunError: prev?.lastRunError ?? null,
      updatedAt: now.toISOString(),
    };
    writeLocal(storage, SCHEDULES_KEY, [
      ...all.filter((s) => s.id !== existingId),
      updated,
    ]);
    return updated;
  }
  const created = buildReportSchedule(input, workspaceId, newId("sched"), now);
  writeLocal(storage, SCHEDULES_KEY, [...all, created]);
  return created;
}

/** Delete a schedule (its archive rows stay — they are history). */
export async function deleteSchedule(
  workspaceId: string,
  scheduleId: string,
  storage: StorageLike = browserStorage(),
): Promise<void> {
  if (supabase) {
    const { error } = await supabase.from("report_schedules").delete().eq("id", scheduleId);
    if (error) throw new Error(error.message);
    return;
  }
  writeLocal(
    storage,
    SCHEDULES_KEY,
    readLocal<ReportSchedule>(storage, SCHEDULES_KEY).filter(
      (s) => !(s.id === scheduleId && s.workspaceId === workspaceId),
    ),
  );
}

/** Load the workspace's archived reports, newest first. */
export async function loadArchives(
  workspaceId: string,
  storage: StorageLike = browserStorage(),
): Promise<DemoArchive[]> {
  if (supabase) {
    const { data, error } = await supabase
      .from("report_archives")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("generated_at", { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return ((data ?? []) as ArchiveRow[]).map(rowToArchive);
  }
  return readLocal<DemoArchive>(storage, ARCHIVES_KEY)
    .filter((a) => a.workspaceId === workspaceId)
    .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
}

/** Demo only: record a locally generated copy in the archive list. */
export function addDemoArchive(
  archive: DemoArchive,
  storage: StorageLike = browserStorage(),
): void {
  const all = readLocal<DemoArchive>(storage, ARCHIVES_KEY);
  writeLocal(storage, ARCHIVES_KEY, [archive, ...all].slice(0, 50));
}

/**
 * Download one archived report. Live archives come from the private
 * `report-archives` bucket via a 1-hour signed URL; demo archives
 * download their stored contents. Returns false when there is
 * nothing downloadable (e.g. a live archive whose bucket is missing).
 */
export async function downloadArchive(archive: DemoArchive): Promise<boolean> {
  if (archive.content !== undefined) {
    const blob = new Blob([archive.content], {
      type: archive.format === "csv" ? "text/csv" : "application/pdf",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = archive.filename;
    a.click();
    URL.revokeObjectURL(url);
    return true;
  }
  if (!supabase) return false;
  const { data, error } = await supabase.storage
    .from("report-archives")
    .createSignedUrl(archive.storagePath, 3600);
  if (error || !data?.signedUrl) return false;
  window.open(data.signedUrl, "_blank", "noopener");
  return true;
}
