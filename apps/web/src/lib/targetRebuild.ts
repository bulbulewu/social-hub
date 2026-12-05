// Target rebuild plan for editing a post (live mode).
//
// Root cause of the "published video shows Pending" bug (2026-12-05):
// updatePost used to DELETE every post_targets row for the post and
// re-insert them all as "pending" whenever the platform set was edited.
// That wiped the scheduler's evidence of a successful publish — the
// target's published status, published_at and external_id (e.g. the
// YouTube video id) — so the UI showed "Pending" for a video that was
// already live on YouTube. The local/demo branch of updatePost already
// kept existing targets; the live branch now does the same via this
// pure, testable plan:
//
// - KEEP a target row when its platform is still selected AND its
//   social account is still the workspace's active account for that
//   platform (published evidence survives the edit untouched).
// - DELETE only rows for removed platforms, or rows whose account
//   changed (reconnect created a new social_accounts row — the old
//   row's evidence belongs to the old account).
// - INSERT a fresh "pending" row only for newly added platforms that
//   have a connected account.
import type { DemoPlatform } from "./demo";

export interface ExistingTargetRow {
  id: string;
  social_account_id: string;
  provider: string | null;
}

export interface AccountRow {
  id: string;
  provider: string;
}

export interface TargetRebuildPlan {
  /** Ids of post_targets rows to delete. */
  deleteIds: string[];
  /** Fresh "pending" rows to insert (newly added platforms only). */
  insertRows: { post_id: string; social_account_id: string; status: "pending" }[];
}

export function planTargetRebuild(
  postId: string,
  existing: ExistingTargetRow[],
  accounts: AccountRow[],
  platforms: DemoPlatform[],
): TargetRebuildPlan {
  const accountByProvider = new Map<string, string>();
  for (const a of accounts) {
    if (!accountByProvider.has(a.provider)) accountByProvider.set(a.provider, a.id);
  }
  const selected = new Set(platforms);
  const deleteIds: string[] = [];
  // Providers with a kept row — no fresh row needed for them.
  const keptProviders = new Set<string>();
  for (const row of existing) {
    const provider = row.provider;
    const kept =
      provider !== null &&
      selected.has(provider as DemoPlatform) &&
      accountByProvider.get(provider) === row.social_account_id;
    if (kept) {
      keptProviders.add(provider);
    } else if (provider === null) {
      // Provider unknown (join failed) — keep the row rather than
      // destroying publish evidence we cannot identify.
    } else {
      deleteIds.push(row.id);
    }
  }
  const insertRows: TargetRebuildPlan["insertRows"] = [];
  for (const platform of platforms) {
    if (keptProviders.has(platform)) continue;
    const accountId = accountByProvider.get(platform);
    if (!accountId) continue; // No connected account — no row (see createPost).
    insertRows.push({ post_id: postId, social_account_id: accountId, status: "pending" });
  }
  return { deleteIds, insertRows };
}
