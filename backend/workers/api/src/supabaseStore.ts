// Supabase store for the REST API Worker (Phase 11).
//
// Talks to Supabase over its REST API with the SERVICE ROLE key,
// which comes ONLY from Worker secrets. The service role bypasses
// RLS on purpose: the Worker authenticates the caller itself (the
// API key in `api_keys`, migration 0018) and then scopes every query
// to that key's workspace_id, so a key can never see another
// workspace's rows.
//
// Tables used (migrations 0001 + 0005): posts, post_targets,
// social_accounts, metrics. Drafts are plain posts with status
// 'draft'; scheduling flips them to 'scheduled' with scheduled_at;
// publish_now marks a post due immediately (scheduled_at = now) and
// hands it to the scheduler Worker — exactly like the MCP server's
// publish_now, this Worker never posts to a platform directly.
export interface ApiAccount {
  id: string;
  provider: string;
  display_name: string | null;
  status: string;
}

export interface ApiPost {
  id: string;
  body: string;
  platforms: string[];
  status: "draft" | "scheduled" | "published" | "failed" | "pending_approval";
  scheduled_at: string | null;
  created_at: string;
}

export interface ApiMetricRow {
  post_id: string;
  provider: string;
  reach: number;
  impressions: number;
  likes: number;
  comments: number;
  shares: number;
  fetched_at: string;
}

export interface ApiStore {
  listAccounts(workspaceId: string): Promise<ApiAccount[]>;
  createDraft(workspaceId: string, body: string, platforms: string[]): Promise<ApiPost>;
  getPost(workspaceId: string, postId: string): Promise<ApiPost | null>;
  schedulePost(workspaceId: string, postId: string, scheduledAt: string): Promise<ApiPost>;
  listScheduled(workspaceId: string): Promise<ApiPost[]>;
  listMetrics(workspaceId: string, postId?: string): Promise<ApiMetricRow[]>;
  publishNow(workspaceId: string, postId: string, nowIso: string): Promise<ApiPost>;
}

interface PostRow {
  id: string;
  body: string;
  status: string;
  scheduled_at: string | null;
  created_at: string;
}

interface TargetRow {
  id: string;
  post_id: string;
  social_account_id: string;
}

interface AccountRow {
  id: string;
  provider: string;
  display_name: string | null;
  status: string;
}

interface MetricRow {
  post_id: string;
  provider: string;
  reach: number;
  impressions: number;
  likes: number;
  comments: number;
  shares: number;
  fetched_at: string;
}

function postPlatforms(targets: TargetRow[], accounts: Map<string, string>): string[] {
  const platforms = new Set<string>();
  for (const t of targets) {
    const provider = accounts.get(t.social_account_id);
    if (provider) platforms.add(provider);
  }
  return [...platforms].sort();
}

export class SupabaseApiStore implements ApiStore {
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
    if (!res.ok) {
      throw new Error(`Supabase REST ${res.status} on ${path}`);
    }
    return (await res.json()) as T;
  }

  /** Key lookup (auth): one row by hash, or null. Never logs the hash. */
  async lookupKeyByHash(
    keyHash: string,
  ): Promise<{ id: string; workspace_id: string; scopes: string[]; revoked_at: string | null } | null> {
    const rows = await this.rest<
      { id: string; workspace_id: string; scopes: string[]; revoked_at: string | null }[]
    >(
      `api_keys?select=id,workspace_id,scopes,revoked_at&key_hash=eq.${encodeURIComponent(keyHash)}`,
    );
    return rows[0] ?? null;
  }

  /** Best-effort: record when a key was last used. Never throws. */
  async touchKey(keyId: string): Promise<void> {
    try {
      await this.rest(`api_keys?id=eq.${keyId}`, {
        method: "PATCH",
        body: JSON.stringify({ last_used_at: new Date().toISOString() }),
      });
    } catch {
      // last_used_at is bookkeeping — a failure must not break the call.
    }
  }

  private async accountsById(workspaceId: string): Promise<Map<string, string>> {
    const rows = await this.rest<AccountRow[]>(
      `social_accounts?select=id,provider&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    );
    return new Map(rows.map((r) => [r.id, r.provider]));
  }

  private async targetsForPost(postId: string): Promise<TargetRow[]> {
    return this.rest<TargetRow[]>(
      `post_targets?select=id,post_id,social_account_id&post_id=eq.${encodeURIComponent(postId)}`,
    );
  }

  private async toApiPost(row: PostRow, workspaceId: string): Promise<ApiPost> {
    const [targets, accounts] = await Promise.all([
      this.targetsForPost(row.id),
      this.accountsById(workspaceId),
    ]);
    return {
      id: row.id,
      body: row.body,
      platforms: postPlatforms(targets, accounts),
      status: row.status as ApiPost["status"],
      scheduled_at: row.scheduled_at,
      created_at: row.created_at,
    };
  }

  async listAccounts(workspaceId: string): Promise<ApiAccount[]> {
    const rows = await this.rest<AccountRow[]>(
      `social_accounts?select=id,provider,display_name,status&workspace_id=eq.${encodeURIComponent(workspaceId)}&status=eq.active&order=provider.asc`,
    );
    return rows.map((r) => ({
      id: r.id,
      provider: r.provider,
      display_name: r.display_name,
      status: r.status,
    }));
  }

  async createDraft(workspaceId: string, body: string, platforms: string[]): Promise<ApiPost> {
    const rows = await this.rest<PostRow[]>("posts", {
      method: "POST",
      body: JSON.stringify({ workspace_id: workspaceId, body, status: "draft" }),
    });
    const row = rows[0];
    if (!row) throw new Error("Supabase REST: draft insert returned no row");
    if (platforms.length > 0) {
      const accounts = await this.rest<AccountRow[]>(
        `social_accounts?select=id,provider&workspace_id=eq.${encodeURIComponent(workspaceId)}` +
          `&provider=in.(${platforms.map((p) => encodeURIComponent(p)).join(",")})&status=eq.active`,
      );
      if (accounts.length > 0) {
        await this.rest("post_targets", {
          method: "POST",
          body: JSON.stringify(
            accounts.map((a) => ({ post_id: row.id, social_account_id: a.id })),
          ),
        });
      }
    }
    return this.toApiPost(row, workspaceId);
  }

  async getPost(workspaceId: string, postId: string): Promise<ApiPost | null> {
    const rows = await this.rest<PostRow[]>(
      `posts?select=id,body,status,scheduled_at,created_at&id=eq.${encodeURIComponent(postId)}` +
        `&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
    );
    const row = rows[0];
    if (!row) return null;
    return this.toApiPost(row, workspaceId);
  }

  async schedulePost(workspaceId: string, postId: string, scheduledAt: string): Promise<ApiPost> {
    const rows = await this.rest<PostRow[]>(
      `posts?id=eq.${encodeURIComponent(postId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "scheduled", scheduled_at: scheduledAt }),
      },
    );
    const row = rows[0];
    if (!row) throw new Error("Supabase REST: schedule update returned no row");
    return this.toApiPost(row, workspaceId);
  }

  async listScheduled(workspaceId: string): Promise<ApiPost[]> {
    const rows = await this.rest<PostRow[]>(
      `posts?select=id,body,status,scheduled_at,created_at&workspace_id=eq.${encodeURIComponent(workspaceId)}` +
        `&status=eq.scheduled&order=scheduled_at.asc`,
    );
    if (rows.length === 0) return [];
    const [allTargets, accounts] = await Promise.all([
      this.rest<TargetRow[]>(
        `post_targets?select=id,post_id,social_account_id&post_id=in.(${rows.map((r) => r.id).join(",")})`,
      ),
      this.accountsById(workspaceId),
    ]);
    const targetsByPost = new Map<string, TargetRow[]>();
    for (const t of allTargets) {
      const list = targetsByPost.get(t.post_id) ?? [];
      list.push(t);
      targetsByPost.set(t.post_id, list);
    }
    return rows.map((r) => ({
      id: r.id,
      body: r.body,
      platforms: postPlatforms(targetsByPost.get(r.id) ?? [], accounts),
      status: r.status as ApiPost["status"],
      scheduled_at: r.scheduled_at,
      created_at: r.created_at,
    }));
  }

  async listMetrics(workspaceId: string, postId?: string): Promise<ApiMetricRow[]> {
    let path =
      `metrics?select=post_id,provider,reach,impressions,likes,comments,shares,fetched_at` +
      `&workspace_id=eq.${encodeURIComponent(workspaceId)}&order=fetched_at.desc&limit=500`;
    if (postId) path += `&post_id=eq.${encodeURIComponent(postId)}`;
    const rows = await this.rest<MetricRow[]>(path);
    // Latest snapshot per (post, provider) — the nightly metrics job
    // writes one snapshot per day, so older rows are history.
    const latest = new Map<string, MetricRow>();
    for (const r of rows) {
      const key = `${r.post_id}:${r.provider}`;
      if (!latest.has(key)) latest.set(key, r);
    }
    return [...latest.values()].map((r) => ({
      post_id: r.post_id,
      provider: r.provider,
      reach: r.reach,
      impressions: r.impressions,
      likes: r.likes,
      comments: r.comments,
      shares: r.shares,
      fetched_at: r.fetched_at,
    }));
  }

  async publishNow(workspaceId: string, postId: string, nowIso: string): Promise<ApiPost> {
    const rows = await this.rest<PostRow[]>(
      `posts?id=eq.${encodeURIComponent(postId)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "scheduled", scheduled_at: nowIso }),
      },
    );
    const row = rows[0];
    if (!row) throw new Error("Supabase REST: publish-now update returned no row");
    return this.toApiPost(row, workspaceId);
  }
}
