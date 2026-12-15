// Disconnect a connected platform account from ONE workspace
// (v0.4.0 Phase 1, spec item 3).
//
// POST /accounts/disconnect {workspaceId, provider} + Supabase JWT.
// Removes that workspace's stored token rows (platform_oauth_tokens
// / youtube_oauth_tokens) and marks its social_accounts row
// revoked, so the account stops counting as connected and can
// never publish again. Post history (post_targets) is kept —
// deleting the account row would cascade-delete it. Other
// workspaces' rows for the same provider are never touched: every
// query is scoped by workspace_id first, and token deletion is by
// the exact social_account ids found in this workspace.
//
// Facebook/Instagram go through handleMetaDisconnect instead (it
// also deletes the encrypted per-workspace Meta row); this handler
// covers every other platform so Settings can offer Disconnect on
// every connected card.
import { PLATFORM_IDS, type PlatformId } from "@social-hub/providers";

type FetchFn = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

const defaultFetch: FetchFn = (input, init) => fetch(input, init);

export interface DisconnectEnv {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

class DisconnectError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function sbRest<T>(
  supabaseUrl: string,
  serviceKey: string,
  fetchImpl: FetchFn,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetchImpl(`${supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new DisconnectError(500, `Supabase REST ${res.status} on ${path.split("?")[0]}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : []) as T;
}

export async function handleAccountDisconnect(
  env: DisconnectEnv,
  input: {
    workspaceId: string;
    provider: string;
    authHeader: string | null;
  },
  fetchImpl: FetchFn = defaultFetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    if (!(PLATFORM_IDS as readonly string[]).includes(input.provider)) {
      throw new DisconnectError(400, `unknown platform: ${input.provider}`, "unknown_platform");
    }
    const provider = input.provider as PlatformId;
    const supabaseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) {
      throw new DisconnectError(500, "Server is not configured (missing Worker secrets)");
    }
    if (!input.authHeader?.startsWith("Bearer ") || input.authHeader.length < 10) {
      throw new DisconnectError(401, "invalid session — sign in again");
    }
    const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: serviceKey, Authorization: input.authHeader },
    });
    if (!userRes.ok) {
      throw new DisconnectError(401, "invalid session — sign in again");
    }
    const user = (await userRes.json()) as { id?: string };
    if (!user.id) {
      throw new DisconnectError(401, "invalid session — sign in again");
    }
    const members = await sbRest<{ user_id: string }[]>(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      `workspace_members?select=user_id&workspace_id=eq.${encodeURIComponent(input.workspaceId)}&user_id=eq.${encodeURIComponent(user.id)}`,
    );
    if (members.length === 0) {
      throw new DisconnectError(403, "not a member of this workspace");
    }

    // This workspace's account rows for the provider — the ONLY
    // rows this call may touch.
    const accounts = await sbRest<{ id: string }[]>(
      supabaseUrl,
      serviceKey,
      fetchImpl,
      `social_accounts?select=id&workspace_id=eq.${encodeURIComponent(input.workspaceId)}&provider=eq.${provider}`,
    );
    if (accounts.length > 0) {
      const ids = accounts.map((a) => a.id).join(",");
      // Stored credentials first, then revoke the display rows.
      await sbRest(
        supabaseUrl,
        serviceKey,
        fetchImpl,
        `platform_oauth_tokens?social_account_id=in.(${ids})&provider=eq.${provider}`,
        { method: "DELETE" },
      );
      if (provider === "youtube") {
        await sbRest(
          supabaseUrl,
          serviceKey,
          fetchImpl,
          `youtube_oauth_tokens?social_account_id=in.(${ids})`,
          { method: "DELETE" },
        );
      }
      await sbRest(
        supabaseUrl,
        serviceKey,
        fetchImpl,
        `social_accounts?workspace_id=eq.${encodeURIComponent(input.workspaceId)}&provider=eq.${provider}`,
        { method: "PATCH", body: JSON.stringify({ status: "revoked" }) },
      );
    }
    return { status: 200, body: { ok: true, provider } };
  } catch (err) {
    if (err instanceof DisconnectError) {
      return {
        status: err.status,
        body: err.code
          ? { ok: false, error: err.message, code: err.code }
          : { ok: false, error: err.message },
      };
    }
    console.error(
      "account disconnect failed:",
      err instanceof Error ? err.message : err,
    );
    return { status: 500, body: { ok: false, error: "Disconnect failed — try again" } };
  }
}
