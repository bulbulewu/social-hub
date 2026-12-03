// Report Schedules section — Analytics page (Phase 11).
//
// Create/edit/delete scheduled reports, see last-run status + next
// run, and download archived reports. Delivery honesty is shown in
// the UI itself: the archive is always available (default), email
// only goes out when the Worker has a Resend key (otherwise the run
// is recorded as "email not configured" and the report stays in the
// archive), and Drive is a manual download-and-upload — there is no
// Drive automation in the app.
import { useEffect, useState } from "react";
import {
  computeReportNextRun,
  type ReportSchedule,
  type ReportScheduleInput,
} from "@social-hub/core";
import { useSettings } from "../lib/settings";
import {
  addDemoArchive,
  deleteSchedule,
  downloadArchive,
  loadArchives,
  loadSchedules,
  saveSchedule,
  type DemoArchive,
} from "../lib/reportSchedules";
import { appMode } from "../lib/supabase";

const inputCls =
  "rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";
const btnCls =
  "rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50";
const ghostBtnCls =
  "rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800";

function statusLabel(
  status: ReportSchedule["lastRunStatus"],
  t: { statusOk: string; statusFailed: string; statusEmailNotConfigured: string; statusNoData: string },
  never: string,
): string {
  if (status === null) return never;
  if (status === "ok") return t.statusOk;
  if (status === "failed") return t.statusFailed;
  if (status === "email_not_configured") return t.statusEmailNotConfigured;
  return t.statusNoData;
}

export function ReportSchedulesSection({
  workspaceId,
  demoCsvText,
  demoCsvFilename,
}: {
  workspaceId: string;
  /** CSV of the current Analytics rows (demo "save a copy" button). */
  demoCsvText: string;
  demoCsvFilename: string;
}) {
  const { strings } = useSettings();
  const t = strings.reportScheduling;
  const dayNames = strings.analytics.dayNames;
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [archives, setArchives] = useState<DemoArchive[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  // Form state.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [frequency, setFrequency] = useState<"daily" | "weekly" | "monthly">("weekly");
  const [dayOfWeek, setDayOfWeek] = useState(1);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [hourUtc, setHourUtc] = useState(2);
  const [formats, setFormats] = useState<"pdf" | "csv" | "pdf_csv">("pdf");
  const [destination, setDestination] = useState<"archive" | "email">("archive");
  const [email, setEmail] = useState("");
  const [enabled, setEnabled] = useState(true);

  const refresh = async () => {
    try {
      setSchedules(await loadSchedules(workspaceId));
      setArchives(await loadArchives(workspaceId));
    } catch {
      // Storage failures leave the last good list in place.
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setFrequency("weekly");
    setDayOfWeek(1);
    setDayOfMonth(1);
    setHourUtc(2);
    setFormats("pdf");
    setDestination("archive");
    setEmail("");
    setEnabled(true);
  };

  const startEdit = (s: ReportSchedule) => {
    setEditingId(s.id);
    setName(s.name);
    setFrequency(s.frequency);
    setDayOfWeek(s.dayOfWeek ?? 1);
    setDayOfMonth(s.dayOfMonth ?? 1);
    setHourUtc(s.hourUtc);
    setFormats(s.formats);
    setDestination(s.destination.kind);
    setEmail(s.destination.kind === "email" ? s.destination.email : "");
    setEnabled(s.enabled);
    setError("");
    setNote("");
  };

  const submit = async () => {
    const input: ReportScheduleInput = {
      name,
      formats,
      frequency,
      dayOfWeek: frequency === "weekly" ? dayOfWeek : undefined,
      dayOfMonth: frequency === "monthly" ? dayOfMonth : undefined,
      hourUtc,
      destination: destination === "email" ? { kind: "email", email } : { kind: "archive" },
      enabled,
    };
    setBusy(true);
    setError("");
    setNote("");
    try {
      await saveSchedule(workspaceId, input, editingId ?? undefined);
      setNote(editingId ? t.updated : t.saved);
      resetForm();
      await refresh();
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setError(
        code === "name_required"
          ? t.nameRequired
          : code === "email_required"
            ? t.emailRequired
            : code === "email_invalid"
              ? t.emailInvalid
              : code === "day_of_month_invalid"
                ? t.dayOfMonthInvalid
                : code === "day_of_week_invalid"
                  ? t.dayOfWeekInvalid
                  : String(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm(t.deleteConfirm)) return;
    setBusy(true);
    try {
      await deleteSchedule(workspaceId, id);
      setNote(t.deleted);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveCopyNow = () => {
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const archive: DemoArchive = {
      id: `demo-${Date.now().toString(36)}`,
      scheduleId: "manual",
      workspaceId,
      filename: demoCsvFilename.replace(/\.csv$/, `-${stamp}.csv`),
      format: "csv",
      storagePath: "",
      periodLabel: "",
      deliveredVia: "archive",
      status: "ok",
      generatedAt: new Date().toISOString(),
      content: demoCsvText,
    };
    addDemoArchive(archive);
    setNote(t.copySaved);
    void refresh();
  };

  const download = async (a: DemoArchive) => {
    const ok = await downloadArchive(a);
    if (!ok) setError(t.noArchives);
  };

  const formatLabel = (f: ReportSchedule["formats"]) =>
    f === "pdf" ? t.pdf : f === "csv" ? t.csv : t.pdfAndCsv;
  const frequencyLabel = (f: ReportSchedule["frequency"]) =>
    f === "daily" ? t.daily : f === "weekly" ? t.weekly : t.monthly;
  const fmtDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString() : t.never;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">{t.subtitle}</p>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{t.archiveNote}</p>
      <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">{t.emailNote}</p>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{t.driveNote}</p>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-sm text-slate-600 dark:text-slate-300">
        <li>{t.driveStep1}</li>
        <li>{t.driveStep2}</li>
        <li>{t.driveStep3}</li>
      </ol>

      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
          {t.name}
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t.namePlaceholder}
            aria-label={t.name}
            className={inputCls}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
          {t.frequency}
          <select
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as "daily" | "weekly" | "monthly")}
            aria-label={t.frequency}
            className={inputCls}
          >
            <option value="daily">{t.daily}</option>
            <option value="weekly">{t.weekly}</option>
            <option value="monthly">{t.monthly}</option>
          </select>
        </label>
        {frequency === "weekly" && (
          <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
            {t.dayOfWeek}
            <select
              value={dayOfWeek}
              onChange={(e) => setDayOfWeek(Number(e.target.value))}
              aria-label={t.dayOfWeek}
              className={inputCls}
            >
              {dayNames.map((d, i) => (
                <option key={i} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        )}
        {frequency === "monthly" && (
          <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
            {t.dayOfMonth}
            <input
              type="number"
              min={1}
              max={28}
              value={dayOfMonth}
              onChange={(e) => setDayOfMonth(Number(e.target.value))}
              aria-label={t.dayOfMonth}
              className={inputCls}
            />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
          {t.hourUtc}
          <input
            type="number"
            min={0}
            max={23}
            value={hourUtc}
            onChange={(e) => setHourUtc(Number(e.target.value))}
            aria-label={t.hourUtc}
            className={inputCls}
          />
          <span className="text-xs text-slate-500 dark:text-slate-400">{t.hourHint}</span>
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
          {t.formats}
          <select
            value={formats}
            onChange={(e) => setFormats(e.target.value as "pdf" | "csv" | "pdf_csv")}
            aria-label={t.formats}
            className={inputCls}
          >
            <option value="pdf">{t.pdf}</option>
            <option value="csv">{t.csv}</option>
            <option value="pdf_csv">{t.pdfAndCsv}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
          {t.destination}
          <select
            value={destination}
            onChange={(e) => setDestination(e.target.value as "archive" | "email")}
            aria-label={t.destination}
            className={inputCls}
          >
            <option value="archive">{t.archiveOnly}</option>
            <option value="email">{t.email}</option>
          </select>
        </label>
        {destination === "email" && (
          <label className="flex flex-col gap-1 text-sm text-slate-600 dark:text-slate-300">
            {t.email}
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t.emailPlaceholder}
              aria-label={t.email}
              className={inputCls}
            />
          </label>
        )}
        <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          {t.enabled}
        </label>
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        {t.nextRun}:{" "}
        {fmtDate(
          computeReportNextRun(
            { frequency, dayOfWeek, dayOfMonth, hourUtc },
            new Date(),
          ).toISOString(),
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void submit()} disabled={busy} className={btnCls}>
          {editingId ? t.saveChanges : t.create}
        </button>
        {editingId && (
          <button type="button" onClick={resetForm} className={ghostBtnCls}>
            {t.cancel}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {note && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{note}</p>}

      {schedules.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">{t.noSchedules}</p>
      ) : (
        <ul className="mt-4 space-y-2 text-sm">
          {schedules.map((s) => (
            <li
              key={s.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
            >
              <span className="text-slate-800 dark:text-slate-100">
                <strong>{s.name}</strong> · {frequencyLabel(s.frequency)} · {formatLabel(s.formats)} ·{" "}
                {s.destination.kind === "email" ? `${t.email}: ${s.destination.email}` : t.archiveOnly}
                {!s.enabled && " · —"}
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                {t.lastRun}: {fmtDate(s.lastRunAt)} ({statusLabel(s.lastRunStatus, t, t.never)}) · {t.nextRun}:{" "}
                {fmtDate(s.nextRunAt)}
                {s.lastRunError && ` · ${s.lastRunError}`}
              </span>
              <span className="flex gap-2">
                <button type="button" onClick={() => startEdit(s)} className={ghostBtnCls}>
                  {t.edit}
                </button>
                <button type="button" onClick={() => void remove(s.id)} className={ghostBtnCls}>
                  {t.delete}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <h3 className="mt-6 text-base font-semibold text-slate-900 dark:text-slate-100">{t.archives}</h3>
      {appMode === "demo" && (
        <button type="button" onClick={saveCopyNow} className={`${ghostBtnCls} mt-2`}>
          {t.saveCopyNow}
        </button>
      )}
      {archives.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t.noArchives}</p>
      ) : (
        <ul className="mt-2 space-y-2 text-sm">
          {archives.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
            >
              <span className="text-slate-800 dark:text-slate-100">
                {a.filename}
                {a.periodLabel && ` · ${a.periodLabel}`} ·{" "}
                {a.deliveredVia === "archive+email" ? t.email : t.archiveOnly} ·{" "}
                {statusLabel(a.status, t, t.never)}
              </span>
              <span className="text-slate-500 dark:text-slate-400">{fmtDate(a.generatedAt)}</span>
              <button type="button" onClick={() => void download(a)} className={ghostBtnCls}>
                {t.download}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
