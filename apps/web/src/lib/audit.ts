// Audit log (v0.4.0 Phase 3, spec item 9) — who connected /
// disconnected / scheduled / approved / published what, and when,
// per workspace.
//
// Live mode: rows in `audit_log` (migration 0024, append-only RLS:
// members read their workspace, insert only as themselves; the
// scheduler Worker writes system rows with the service role).
// Before 0024 is applied, writes fail soft and reads report
// setupPending so the UI can say so honestly.
// Demo mode: a per-workspace localStorage list, labelled demo.
//
// Metadata is sanitized with the shared core rules before it is
// stored — tokens/secrets/full post bodies never reach the log.
import {
  sanitizeAuditMetadata,
  sanitizeAuditText,
  type AuditAction,
} from "@social-hub/core";
import { appMode, supabase } from "./supabase";

export type { AuditAction };

export interface AuditEntry {
  id: string;
  workspaceId: string;
  actorUserId: string | null;
  actorDisplay: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  platform: string | null;
  accountName: string | null;
  accountId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AuditWriteInput {
  workspaceId: string;
  actorUserId: string;
  actorDisplay?: string | null;
  action: AuditAction;
  entityType?: string | null;
  entityId?: string | null;
  platform?: string | null;
  accountName?: string | null;
  accountId?: string | null;
  metadata?: Record<string, unknown>;
}

const DEMO_AUDIT_KEY = "sh_audit_log_v1";
const DEMO_AUDIT_CAP = 200;

function loadDemoAudit(): AuditEntry[] {
  try {
    const raw = localStorage.getItem(DEMO_AUDIT_KEY);
    const parsed = raw ? (JSON.parse(raw) as AuditEntry[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveDemoAudit(entries: AuditEntry[]): void {
  try {
    localStorage.setItem(DEMO_AUDIT_KEY, JSON.stringify(entries.slice(0, DEMO_AUDIT_CAP)));
  } catch {
    // Ignore — audit must never break the action it records.
  }
}

/** Build the stored row (pure — unit-testable sanitization). */
export function buildAuditRow(input: AuditWriteInput): Record<string, unknown> {
  return {
    workspace_id: input.workspaceId,
    actor_user_id: input.actorUserId,
    actor_display: input.actorDisplay
      ? sanitizeAuditText(input.actorDisplay, 120)
      : null,
    action: input.action,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    platform: input.platform ?? null,
    account_name: input.accountName
      ? sanitizeAuditText(input.accountName, 160)
      : null,
    account_id: input.accountId ?? null,
    metadata: sanitizeAuditMetadata(input.metadata),
  };
}

/** Append one audit entry. Never throws. */
export async function writeAuditLog(input: AuditWriteInput): Promise<void> {
  try {
    if (appMode === "live" && supabase) {
      await supabase.from("audit_log").insert(buildAuditRow(input));
      return;
    }
    const entry: AuditEntry = {
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      actorDisplay: input.actorDisplay ?? null,
      action: input.action,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      platform: input.platform ?? null,
      accountName: input.accountName ?? null,
      accountId: input.accountId ?? null,
      metadata: sanitizeAuditMetadata(input.metadata),
      createdAt: new Date().toISOString(),
    };
    saveDemoAudit([entry, ...loadDemoAudit()]);
  } catch {
    // Fail soft (pre-migration 0024, offline, …).
  }
}

export type AuditLoadResult =
  | { setupPending: true; entries: [] }
  | { setupPending: false; entries: AuditEntry[] };

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === "PGRST205" || error.code === "42P01") return true;
  return /could not find the table|does not exist/i.test(error.message ?? "");
}

/** Recent audit entries for ONE workspace, newest first, with an
 *  optional action filter. Other workspaces' rows never appear. */
export async function loadAuditLog(
  workspaceId: string,
  opts: { action?: string; limit?: number } = {},
): Promise<AuditLoadResult> {
  const limit = opts.limit ?? 50;
  if (appMode !== "live" || !supabase) {
    const entries = loadDemoAudit()
      .filter((e) => e.workspaceId === workspaceId)
      .filter((e) => !opts.action || e.action === opts.action)
      .slice(0, limit);
    return { setupPending: false, entries };
  }
  let query = supabase
    .from("audit_log")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (opts.action) query = query.eq("action", opts.action);
  const { data, error } = await query;
  if (error) {
    if (isMissingTable(error)) return { setupPending: true, entries: [] };
    return { setupPending: false, entries: [] };
  }
  const entries = ((data ?? []) as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    actorUserId: (row.actor_user_id as string | null) ?? null,
    actorDisplay: (row.actor_display as string | null) ?? null,
    action: String(row.action),
    entityType: (row.entity_type as string | null) ?? null,
    entityId: (row.entity_id as string | null) ?? null,
    platform: (row.platform as string | null) ?? null,
    accountName: (row.account_name as string | null) ?? null,
    accountId: (row.account_id as string | null) ?? null,
    metadata:
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : {},
    createdAt: String(row.created_at),
  }));
  // Defence in depth: never surface another workspace's row even
  // if a query bug let one through.
  return {
    setupPending: false,
    entries: entries.filter((e) => e.workspaceId === workspaceId),
  };
}
