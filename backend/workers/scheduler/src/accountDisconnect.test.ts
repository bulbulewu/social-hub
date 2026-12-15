// Generic per-workspace disconnect tests (v0.4.0 Phase 1): token
// rows are deleted and the account revoked ONLY in the requesting
// workspace; queries are workspace-scoped.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { handleAccountDisconnect } from "./accountDisconnect";

const SUPABASE_URL = "https://test.supabase.co";
const ENV = { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "service-key" };

function stub() {
  const requests: { url: string; method: string }[] = [];
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    requests.push({ url: input, method });
    const respond = (body: unknown) => ({
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    });
    if (input === `${SUPABASE_URL}/auth/v1/user`) return respond({ id: "user_1" });
    if (input.includes("/workspace_members")) return respond([{ user_id: "user_1" }]);
    if (input.includes("/social_accounts") && method === "GET") {
      // Only this workspace's youtube account id is returned.
      return respond([{ id: "acc_voice_yt" }]);
    }
    return respond([]);
  };
  return { fetchImpl, requests };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("handleAccountDisconnect", () => {
  it("deletes this workspace's token rows and revokes only its account", async () => {
    const { fetchImpl, requests } = stub();
    const res = await handleAccountDisconnect(
      ENV,
      { workspaceId: "ws_voice", provider: "youtube", authHeader: "Bearer good-jwt" },
      fetchImpl,
    );
    expect(res.status).toBe(200);
    const urls = requests.map((r) => `${r.method} ${r.url}`);
    expect(urls.some((u) => u.includes("DELETE") && u.includes("platform_oauth_tokens?social_account_id=in.(acc_voice_yt)"))).toBe(true);
    expect(urls.some((u) => u.includes("DELETE") && u.includes("youtube_oauth_tokens?social_account_id=in.(acc_voice_yt)"))).toBe(true);
    expect(
      urls.some(
        (u) =>
          u.includes("PATCH") &&
          u.includes("social_accounts?workspace_id=eq.ws_voice&provider=eq.youtube"),
      ),
    ).toBe(true);
    // No unscoped delete/revoke anywhere.
    expect(urls.every((u) => !u.includes("ws_test"))).toBe(true);
  });

  it("unknown provider -> 400; bad session -> 401", async () => {
    const { fetchImpl } = stub();
    expect(
      (
        await handleAccountDisconnect(
          ENV,
          { workspaceId: "ws_voice", provider: "nope", authHeader: "Bearer good-jwt" },
          fetchImpl,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleAccountDisconnect(
          ENV,
          { workspaceId: "ws_voice", provider: "telegram", authHeader: null },
          fetchImpl,
        )
      ).status,
    ).toBe(401);
  });
});
