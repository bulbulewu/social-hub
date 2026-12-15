// Bulk schedule import (v0.4.0 Phase 2) — paste or CSV, preview-first.
//
// Nothing is saved until the user reviews every row (editable /
// removable), picks this workspace's accounts, chooses what to do
// with duplicates, and clicks Confirm. Cancel saves nothing.
// Results are reported per row — partial failures are shown, never
// hidden behind a fake "imported" count.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_BULK_SCHEDULE_ROWS,
  bulkScheduleCsvTemplate,
  parseBulkCsv,
  parseBulkPaste,
  planBulkSchedule,
  validateBulkRows,
  findBatchIdenticalDuplicates,
  findBulkDuplicates,
  rateLimitWarnings,
  type BulkRowErrorCode,
  type BulkScheduleRow,
  type DuplicateMode,
} from "@social-hub/core";
import {
  DEMO_PLATFORMS,
  DEMO_PLATFORM_LABELS,
  newId,
  type DemoPlatform,
  type PostMediaItem,
} from "../lib/demo";
import { useAuth } from "../lib/auth";
import { usePosts } from "../lib/posts";
import { useSettings } from "../lib/settings";
import {
  loadConnectedAccountList,
  type ConnectedAccountDetail,
  type ConnectedAccountsDb,
} from "../lib/connectedAccounts";
import { metaEffectiveLive, useMetaStatus } from "../lib/metaStatus";
import { appMode, supabase } from "../lib/supabase";
import { Card } from "./ui";

interface AccountChoice {
  key: string;
  platform: DemoPlatform;
  accountId: string;
  label: string;
  selectable: boolean;
}

interface RowResult {
  rowId: string;
  line: number;
  kind: "scheduled" | "pending" | "skipped_duplicate" | "invalid" | "failed";
  detail: string;
}

const inputCls =
  "w-full rounded-lg border border-slate-300 px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";

export function BulkScheduleImport() {
  const { strings } = useSettings();
  const { currentWorkspace } = useAuth();
  const workspaceId = currentWorkspace?.id ?? null;
  const {
    posts,
    timezone,
    approvalRequired,
    canApprove,
    canEdit,
    createPostWithResult,
    refresh,
  } = usePosts();
  const { status: metaStatus, loading: metaLoading } = useMetaStatus(workspaceId);
  const fileRef = useRef<HTMLInputElement>(null);

  const [pasteText, setPasteText] = useState("");
  const [rows, setRows] = useState<BulkScheduleRow[]>([]);
  const [headerErrors, setHeaderErrors] = useState<string[]>([]);
  const [duplicateMode, setDuplicateMode] = useState<DuplicateMode>("skip");
  const [rateConfirmed, setRateConfirmed] = useState(false);
  const [results, setResults] = useState<RowResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [accountList, setAccountList] = useState<ConnectedAccountDetail[]>([]);
  const selectionInitFor = useRef<string>("");

  // Workspace switch clears every piece of import state — a preview
  // built in workspace A must never schedule into workspace B.
  useEffect(() => {
    setPasteText("");
    setRows([]);
    setHeaderErrors([]);
    setResults([]);
    setDuplicateMode("skip");
    setRateConfirmed(false);
    setSelectedKeys([]);
    setAccountList([]);
    selectionInitFor.current = "";
    if (appMode === "live" && supabase && workspaceId) {
      let cancelled = false;
      void loadConnectedAccountList(
        supabase as unknown as ConnectedAccountsDb,
        workspaceId,
      )
        .then((list) => {
          if (!cancelled) setAccountList(list);
        })
        .catch(() => {
          if (!cancelled) setAccountList([]);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [workspaceId]);

  const accounts = useMemo<AccountChoice[]>(() => {
    if (appMode === "demo") {
      return DEMO_PLATFORMS.map((platform) => ({
        key: `demo:${platform}`,
        platform,
        accountId: `demo:${platform}`,
        label: DEMO_PLATFORM_LABELS[platform],
        selectable: true,
      }));
    }
    return accountList
      .filter((d) => (DEMO_PLATFORMS as readonly string[]).includes(d.provider))
      .map((d) => {
        const platform = d.provider as DemoPlatform;
        const isMeta = platform === "facebook" || platform === "instagram";
        const selectable =
          Boolean(d.accountId) &&
          (!isMeta || metaEffectiveLive(platform, metaStatus));
        return {
          key: d.accountId ?? `provider:${platform}`,
          platform,
          accountId: d.accountId ?? "",
          label: `${DEMO_PLATFORM_LABELS[platform]} — ${d.displayName}${
            d.externalAccountId ? ` (${d.externalAccountId})` : ""
          }`,
          selectable,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [accountList, metaStatus]);

  // Default: every selectable account in this workspace.
  useEffect(() => {
    const signature = `${workspaceId ?? ""}|${accounts
      .filter((a) => a.selectable)
      .map((a) => a.key)
      .join(",")}`;
    if (selectionInitFor.current === signature) return;
    if (appMode === "demo") {
      selectionInitFor.current = signature;
      setSelectedKeys(["demo:facebook"]);
      return;
    }
    if (accounts.length === 0 || metaLoading) return; // still loading
    selectionInitFor.current = signature;
    setSelectedKeys(accounts.filter((a) => a.selectable).map((a) => a.key));
  }, [accounts, workspaceId, metaLoading]);

  const selectedAccounts = useMemo(
    () => accounts.filter((a) => a.selectable && selectedKeys.includes(a.key)),
    [accounts, selectedKeys],
  );
  const selectedPlatforms = useMemo(
    () => [...new Set(selectedAccounts.map((a) => a.platform))],
    [selectedAccounts],
  );

  const errors = useMemo(
    () => validateBulkRows(rows, { timezone, selectedPlatforms }),
    [rows, timezone, selectedPlatforms],
  );
  const errorsByRow = useMemo(() => {
    const map = new Map<string, typeof errors>();
    for (const e of errors) {
      const list = map.get(e.rowId) ?? [];
      list.push(e);
      map.set(e.rowId, list);
    }
    return map;
  }, [errors]);
  const duplicates = useMemo(
    () =>
      workspaceId
        ? findBulkDuplicates(rows, posts, workspaceId, selectedPlatforms)
        : [],
    [rows, posts, workspaceId, selectedPlatforms],
  );
  const duplicatesByRow = useMemo(() => {
    const map = new Map<string, typeof duplicates>();
    for (const d of duplicates) {
      const list = map.get(d.rowId) ?? [];
      list.push(d);
      map.set(d.rowId, list);
    }
    return map;
  }, [duplicates]);

  // Phase 3 safety: identical-post (24h) duplicates + rate guard
  // over the planned rows. The Phase 2 link+platform warning
  // above stays; identical hits are stricter (same text+link).
  const planned = useMemo(
    () =>
      workspaceId
        ? planBulkSchedule(rows, {
            timezone,
            selectedPlatforms,
            workspaceId,
            existingPosts: posts,
            duplicateMode,
          })
        : null,
    [rows, timezone, selectedPlatforms, workspaceId, posts, duplicateMode],
  );
  const identicalByRow = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!workspaceId || !planned) return map;
    const candidates = planned.toSchedule.flatMap((item) =>
      selectedAccounts
        .filter((a) => item.platforms.includes(a.platform))
        .map((a) => ({
          rowId: item.row.id,
          body: item.body,
          platform: a.platform as string,
          accountId: appMode === "live" ? a.accountId : null,
          at: item.scheduledAt,
        })),
    );
    const hits = findBatchIdenticalDuplicates(candidates, posts, workspaceId);
    candidates.forEach((candidate, index) => {
      if (!hits.has(index)) return;
      const list = map.get(candidate.rowId) ?? [];
      if (!list.includes(candidate.platform)) list.push(candidate.platform);
      map.set(candidate.rowId, list);
    });
    return map;
  }, [planned, selectedAccounts, posts, workspaceId]);
  const identicalCount = [...identicalByRow.values()].reduce(
    (sum, list) => sum + list.length,
    0,
  );
  const bulkRateWarnings = useMemo(() => {
    if (!workspaceId || !planned) return [];
    return rateLimitWarnings(
      planned.toSchedule.flatMap((item) =>
        item.platforms.map((platform) => ({ platform, at: item.scheduledAt })),
      ),
      posts,
      workspaceId,
      timezone,
    );
  }, [planned, posts, workspaceId, timezone]);

  const overLimit = rows.length > MAX_BULK_SCHEDULE_ROWS;
  const validCount = rows.filter((r) => !(errorsByRow.get(r.id)?.length)).length;
  const needsApproval = approvalRequired && !canApprove;

  const errorLabel = (code: BulkRowErrorCode, detail: string): string => {
    const b = strings.bulk;
    const map: Record<BulkRowErrorCode, string> = {
      invalid_date: b.errInvalidDate,
      invalid_time: b.errInvalidTime,
      invalid_timezone: b.errInvalidTimezone,
      empty_text: b.errEmptyText,
      invalid_link: b.errInvalidLink,
      invalid_media_url: b.errInvalidMedia,
      past: b.errPast,
      text_too_long: b.errTextTooLong,
      unknown_platform: b.errUnknownPlatform,
      platform_not_selected: b.errPlatformNotSelected,
      no_platform_selected: b.errNoPlatform,
      unparsable_line: b.errUnparsable,
    };
    return detail ? `${map[code]}: ${detail}` : map[code];
  };

  const loadPaste = () => {
    const parsed = parseBulkPaste(pasteText);
    setRows(parsed.rows);
    setHeaderErrors([]);
    setResults([]);
  };

  const onCsvFile = async (file: File) => {
    const parsed = parseBulkCsv(await file.text());
    setRows(parsed.rows);
    setHeaderErrors(parsed.headerErrors);
    setResults([]);
  };

  const downloadTemplate = () => {
    const blob = new Blob([bulkScheduleCsvTemplate()], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "social-hub-bulk-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const updateRow = (id: string, patch: Partial<BulkScheduleRow>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const cancelImport = () => {
    setRows([]);
    setPasteText("");
    setHeaderErrors([]);
    setResults([]);
  };

  const confirmSchedule = async () => {
    if (!workspaceId || busy || overLimit) return;
    if (bulkRateWarnings.length > 0 && !rateConfirmed) return;
    const plan = planBulkSchedule(rows, {
      timezone,
      selectedPlatforms,
      workspaceId,
      existingPosts: posts,
      duplicateMode,
    });
    setBusy(true);
    const out: RowResult[] = [];
    const doneRowIds = new Set<string>();
    try {
      for (const item of plan.toSchedule) {
        // Identical-post guard: skip mode drops the identical
        // platforms (whole row when all are identical); override
        // mode schedules with the explicit override flag.
        const identicalPlatforms = identicalByRow.get(item.row.id) ?? [];
        const effectivePlatforms =
          duplicateMode === "skip"
            ? item.platforms.filter((p) => !identicalPlatforms.includes(p))
            : item.platforms;
        if (effectivePlatforms.length === 0) {
          out.push({
            rowId: item.row.id,
            line: item.row.line,
            kind: "skipped_duplicate",
            detail: identicalPlatforms
              .map((p) => DEMO_PLATFORM_LABELS[p as DemoPlatform] ?? p)
              .join(", "),
          });
          continue;
        }
        const media: PostMediaItem[] = item.media.map((m) => ({
          id: newId("media"),
          name: m.url.split("/").pop() ?? "media",
          kind: m.kind,
          size: 0,
          dataUrl: m.kind === "image" ? m.url : undefined,
          storagePath: m.kind === "video" ? m.url : undefined,
          url: m.url,
        }));
        const targetAccounts = selectedAccounts
          .filter((a) => effectivePlatforms.includes(a.platform))
          .map((a) => ({ accountId: a.accountId, platform: a.platform }));
        const res = await createPostWithResult(
          {
            body: item.body,
            platforms: effectivePlatforms,
            media,
            scheduledAt: item.scheduledAt,
            targetAccounts,
            duplicateOverride:
              duplicateMode === "override" && identicalPlatforms.length > 0,
            rateOverride: rateConfirmed && bulkRateWarnings.length > 0,
          },
          needsApproval,
          { requireTargets: true, skipRefresh: true },
        );
        if (!res.post) {
          out.push({
            rowId: item.row.id,
            line: item.row.line,
            kind: "failed",
            detail: res.error ?? "",
          });
        } else {
          doneRowIds.add(item.row.id);
          const partial = [
            ...res.missingPlatforms.map(
              (p) => DEMO_PLATFORM_LABELS[p] ?? p,
            ),
            ...item.skippedDuplicatePlatforms.map(
              (p) => `${DEMO_PLATFORM_LABELS[p as DemoPlatform] ?? p} (${strings.bulk.duplicateTitle})`,
            ),
            ...(duplicateMode === "skip"
              ? identicalPlatforms.map(
                  (p) =>
                    `${DEMO_PLATFORM_LABELS[p as DemoPlatform] ?? p} (${strings.phase3.safetyDuplicateTitle})`,
                )
              : []),
          ];
          out.push({
            rowId: item.row.id,
            line: item.row.line,
            kind: needsApproval ? "pending" : "scheduled",
            detail: partial.length
              ? `${strings.bulk.resultPartial} ${partial.join(", ")}`
              : effectivePlatforms
                  .map((p) => DEMO_PLATFORM_LABELS[p] ?? p)
                  .join(", "),
          });
        }
      }
      for (const skipped of plan.skippedDuplicates) {
        out.push({
          rowId: skipped.row.id,
          line: skipped.row.line,
          kind: "skipped_duplicate",
          detail: skipped.warnings
            .map((w) => DEMO_PLATFORM_LABELS[w.platform as DemoPlatform] ?? w.platform)
            .join(", "),
        });
      }
      for (const bad of plan.invalid) {
        out.push({
          rowId: bad.row.id,
          line: bad.row.line,
          kind: "invalid",
          detail: bad.errors.map((e) => errorLabel(e.code, e.detail)).join("; "),
        });
      }
    } finally {
      setBusy(false);
      await refresh();
    }
    out.sort((a, b) => a.line - b.line);
    setResults(out);
    // Scheduled rows leave the preview so Confirm can never create
    // them twice; failed/skipped/invalid rows stay editable.
    setRows((prev) => prev.filter((r) => !doneRowIds.has(r.id)));
  };

  const resultLabel = (r: RowResult): string => {
    const b = strings.bulk;
    switch (r.kind) {
      case "scheduled":
        return b.resultScheduled;
      case "pending":
        return b.resultPendingApproval;
      case "skipped_duplicate":
        return b.resultSkippedDuplicate;
      case "invalid":
        return b.resultInvalid;
      case "failed":
        return b.resultFailed;
    }
  };

  return (
    <Card title={strings.bulk.title} subtitle={strings.bulk.subtitle}>
      <div className="mt-3 space-y-4">
        <div>
          <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.bulk.pasteTitle}
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {strings.bulk.pasteHint} ({timezone})
          </p>
          <p className="mt-1 break-all font-mono text-xs text-slate-500 dark:text-slate-400">
            {strings.bulk.pasteExample}
          </p>
          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={strings.bulk.pastePlaceholder}
            aria-label={strings.bulk.pasteTitle}
            rows={5}
            className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <button
            type="button"
            onClick={loadPaste}
            disabled={!pasteText.trim() || !canEdit}
            className="mt-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {strings.bulk.previewButton}
          </button>
        </div>

        <div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {strings.bulk.csvColumnsNew} · {strings.bulk.columns}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              aria-label={strings.bulk.upload}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onCsvFile(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={!canEdit}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200 disabled:opacity-50"
            >
              {strings.bulk.upload}
            </button>
            <button
              type="button"
              onClick={downloadTemplate}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
            >
              {strings.bulk.downloadTemplate}
            </button>
          </div>
        </div>

        <fieldset>
          <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.bulk.selectAccounts}
            {currentWorkspace ? ` — ${currentWorkspace.name}` : ""}
          </legend>
          {appMode === "demo" && (
            <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
              {strings.bulk.demoAccountNote}
            </p>
          )}
          {accounts.length === 0 ? (
            <p role="alert" className="mt-1 text-sm text-amber-700 dark:text-amber-300">
              {strings.bulk.noAccounts}
            </p>
          ) : (
            <div className="mt-2 flex flex-wrap gap-3">
              {accounts.map((a) => (
                <label
                  key={a.key}
                  className={`flex items-center gap-1.5 text-sm ${
                    a.selectable
                      ? "text-slate-700 dark:text-slate-200"
                      : "text-slate-400 dark:text-slate-500"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selectedKeys.includes(a.key)}
                    disabled={!a.selectable || !canEdit}
                    onChange={() =>
                      setSelectedKeys((prev) =>
                        prev.includes(a.key)
                          ? prev.filter((k) => k !== a.key)
                          : [...prev, a.key],
                      )
                    }
                  />
                  {a.label}
                  {!a.selectable && (
                    <span className="text-xs">({strings.bulk.unverifiedAccount})</span>
                  )}
                </label>
              ))}
            </div>
          )}
          {needsApproval && (
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
              {strings.bulk.approvalNote}
            </p>
          )}
        </fieldset>

        {headerErrors.length > 0 && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {strings.bulk.headerError.replace("{columns}", headerErrors.join(", "))}
          </p>
        )}
        {overLimit && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {strings.bulk.overLimit.replace("{max}", String(MAX_BULK_SCHEDULE_ROWS))} (
            {rows.length})
          </p>
        )}

        {rows.length > 0 && (
          <div>
            <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.bulk.previewTitle}
            </h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {strings.bulk.validRows}: {validCount} / {rows.length} ·{" "}
              {strings.bulk.errorRows}: {rows.length - validCount}
            </p>
            {(duplicates.length > 0 || identicalCount > 0) && (
              <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
                <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
                  ⚠ {strings.bulk.duplicateTitle} ({duplicates.length + identicalCount})
                </p>
                <div className="mt-2 flex flex-wrap gap-4 text-sm text-amber-900 dark:text-amber-100">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="bulk-duplicate-mode"
                      checked={duplicateMode === "skip"}
                      onChange={() => setDuplicateMode("skip")}
                    />
                    {strings.bulk.duplicateSkip}
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="bulk-duplicate-mode"
                      checked={duplicateMode === "override"}
                      onChange={() => setDuplicateMode("override")}
                    />
                    {strings.bulk.duplicateOverride}
                  </label>
                </div>
              </div>
            )}
            {identicalCount > 0 && (
              <div className="mt-2 rounded-lg border border-red-300 bg-red-50 p-3 dark:border-red-800 dark:bg-red-950">
                <p className="text-sm font-medium text-red-900 dark:text-red-100">
                  ⚠ {strings.phase3.safetyDuplicateTitle} ({identicalCount})
                </p>
                <p className="mt-1 text-sm text-red-900 dark:text-red-100">
                  {duplicateMode === "skip"
                    ? strings.bulk.duplicateSkip
                    : strings.phase3.safetyDuplicateOverride}
                </p>
              </div>
            )}
            {bulkRateWarnings.length > 0 && (
              <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
                <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
                  {strings.phase3.safetyRateTitle}
                </p>
                {bulkRateWarnings.map((w) => (
                  <p key={`${w.platform}-${w.day}`} className="text-sm text-amber-900 dark:text-amber-100">
                    {strings.phase3.safetyRateBody
                      .replace("{platform}", DEMO_PLATFORM_LABELS[w.platform as DemoPlatform] ?? w.platform)
                      .replace("{total}", String(w.totalCount))
                      .replace("{day}", w.day)
                      .replace("{existing}", String(w.existingCount))
                      .replace("{added}", String(w.addedCount))
                      .replace("{limit}", String(w.limit))}
                  </p>
                ))}
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-amber-900 dark:text-amber-100">
                  <input
                    type="checkbox"
                    checked={rateConfirmed}
                    onChange={(e) => setRateConfirmed(e.target.checked)}
                  />
                  {strings.phase3.safetyRateConfirm}
                </label>
              </div>
            )}
            <div className="mt-2 max-h-[32rem] overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700">
                    <th className="px-2 py-1">{strings.bulk.row}</th>
                    <th className="px-2 py-1">date</th>
                    <th className="px-2 py-1">time</th>
                    <th className="px-2 py-1">text</th>
                    <th className="px-2 py-1">link</th>
                    <th className="px-2 py-1">{strings.bulk.errors}</th>
                    <th className="px-2 py-1" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const rowErrors = errorsByRow.get(row.id) ?? [];
                    const rowDups = duplicatesByRow.get(row.id) ?? [];
                    return (
                      <tr
                        key={row.id}
                        className="border-b border-slate-100 align-top dark:border-slate-800"
                      >
                        <td className="px-2 py-1">{row.line}</td>
                        <td className="px-2 py-1">
                          <input
                            type="date"
                            value={row.date}
                            onChange={(e) => updateRow(row.id, { date: e.target.value })}
                            aria-label={`date ${row.line}`}
                            className={inputCls}
                          />
                        </td>
                        <td className="px-2 py-1">
                          <input
                            type="time"
                            value={row.time}
                            onChange={(e) => updateRow(row.id, { time: e.target.value })}
                            aria-label={`time ${row.line}`}
                            className={inputCls}
                          />
                        </td>
                        <td className="min-w-48 px-2 py-1">
                          <textarea
                            value={row.text}
                            onChange={(e) => updateRow(row.id, { text: e.target.value })}
                            aria-label={`text ${row.line}`}
                            rows={2}
                            className={inputCls}
                          />
                          {(row.platforms.length > 0 || row.mediaUrl) && (
                            <span className="mt-0.5 block text-slate-500 dark:text-slate-400">
                              {row.platforms.join(", ")}
                              {row.mediaUrl ? ` · ${row.mediaUrl}` : ""}
                            </span>
                          )}
                        </td>
                        <td className="min-w-40 px-2 py-1">
                          <input
                            type="url"
                            value={row.link}
                            onChange={(e) => updateRow(row.id, { link: e.target.value })}
                            aria-label={`link ${row.line}`}
                            className={inputCls}
                          />
                        </td>
                        <td className="min-w-40 px-2 py-1">
                          {rowErrors.map((e, i) => (
                            <span key={i} className="block text-red-700 dark:text-red-300">
                              {errorLabel(e.code, e.detail)}
                            </span>
                          ))}
                          {(identicalByRow.get(row.id) ?? []).map((platform) => (
                            <span key={`identical-${platform}`} className="block text-red-700 dark:text-red-300">
                              ⚠ {strings.phase3.safetyDuplicateTitle} —{" "}
                              {DEMO_PLATFORM_LABELS[platform as DemoPlatform] ?? platform}
                            </span>
                          ))}
                          {rowDups.map((d, i) => (
                            <span key={`dup-${i}`} className="block text-amber-700 dark:text-amber-300">
                              ⚠{" "}
                              {d.source === "existing"
                                ? strings.bulk.duplicateExisting
                                : strings.bulk.duplicateBatch}{" "}
                              — {DEMO_PLATFORM_LABELS[d.platform as DemoPlatform] ?? d.platform}
                              {d.existingStatus ? ` (${d.existingStatus})` : ""}
                              {d.otherLine ? ` (${strings.bulk.row} ${d.otherLine})` : ""}
                            </span>
                          ))}
                        </td>
                        <td className="px-2 py-1">
                          <button
                            type="button"
                            onClick={() =>
                              setRows((prev) => prev.filter((r) => r.id !== row.id))
                            }
                            aria-label={`${strings.bulk.removeRow} ${row.line}`}
                            title={strings.bulk.removeRow}
                            className="rounded-lg border border-slate-300 px-2 py-1 text-red-700 dark:border-slate-600 dark:text-red-300"
                          >
                            ✕
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void confirmSchedule()}
                disabled={
                  busy ||
                  overLimit ||
                  validCount === 0 ||
                  !canEdit ||
                  (bulkRateWarnings.length > 0 && !rateConfirmed)
                }
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {busy ? strings.common.loading : `${strings.bulk.confirmSchedule} (${validCount})`}
              </button>
              <button
                type="button"
                onClick={cancelImport}
                disabled={busy}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 dark:text-slate-200 disabled:opacity-50"
              >
                {strings.bulk.cancelImport}
              </button>
            </div>
          </div>
        )}

        {rows.length === 0 && results.length === 0 && (
          <p className="text-sm text-slate-500 dark:text-slate-400">{strings.bulk.empty}</p>
        )}

        {results.length > 0 && (
          <ul className="space-y-1 text-sm" role="status">
            {results.map((r) => (
              <li
                key={r.rowId}
                className={
                  r.kind === "scheduled" || r.kind === "pending"
                    ? "text-green-700 dark:text-green-300"
                    : r.kind === "failed"
                      ? "text-red-700 dark:text-red-300"
                      : "text-amber-700 dark:text-amber-300"
                }
              >
                {strings.bulk.row} {r.line}: {resultLabel(r)}
                {r.detail ? ` — ${r.detail}` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
