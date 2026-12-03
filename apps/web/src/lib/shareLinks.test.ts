// Client dashboard share links — mocked tests. No network, no
// real Supabase, no real localStorage: the database is a fake
// implementing ShareDb and storage is an in-memory stand-in.
import { describe, expect, it } from "vitest";
import {
  buildShareUrl,
  createShareLink,
  findShareLinkByHash,
  generateShareToken,
  hashShareToken,
  isShareLinkUsable,
  isShareTokenFormat,
  listShareLinks,
  parseSharePath,
  resolveShareToken,
  revokeShareLink,
  shapePublicDashboard,
  type PublicDashboard,
  type ShareDb,
  type ShareLink,
  type ShareLinkRow,
} from "./shareLinks";
import type { StorageLike } from "./competitors";

function memoryStorage(): StorageLike {
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
  };
}

function link(overrides: Partial<ShareLink> = {}): ShareLink {
  return {
    id: "link_1",
    workspaceId: "ws_1",
    name: "Monthly report",
    tokenHash: "a".repeat(64),
    enabled: true,
    revokedAt: null,
    createdAt: "2026-12-03T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * Fake ShareDb. Its resolveShare simulates the server function
 * get_shared_dashboard(): it looks the link up by hash, refuses
 * disabled / revoked links, and returns a payload that deliberately
 * carries EXTRA keys (token hash, creator id, member emails, media
 * URLs) — the client must strip all of them via
 * shapePublicDashboard.
 */
class FakeDb implements ShareDb {
  readonly rows: ShareLinkRow[] = [];
  failInsert = false;
  failRevoke = false;

  async insertShareLink(row: ShareLinkRow & { created_by: string }) {
    if (this.failInsert) return { error: { message: "insert denied" } };
    const { created_by: _createdBy, ...stored } = row;
    this.rows.push(stored);
    return { error: null };
  }

  async listShareLinks(workspaceId: string) {
    return {
      data: this.rows.filter((r) => r.workspace_id === workspaceId),
      error: null,
    };
  }

  async revokeShareLink(id: string, revokedAt: string) {
    if (this.failRevoke) return { error: { message: "update denied" } };
    const row = this.rows.find((r) => r.id === id);
    if (!row) return { error: { message: "not found" } };
    row.revoked_at = revokedAt;
    return { error: null };
  }

  async resolveShare(tokenHash: string) {
    const row = this.rows.find((r) => r.token_hash === tokenHash);
    if (!row || !row.enabled || row.revoked_at !== null) {
      return { data: null, error: null };
    }
    return {
      data: {
        workspaceName: "Acme Studio",
        linkName: row.name,
        summary: {
          publishedPosts: 12,
          reach: 5000,
          engagement: 250,
          avgEngagementRate: 0.05,
          perPlatform: [{ platform: "youtube", posts: 12, reach: 5000, engagement: 250 }],
        },
        scheduledPosts: [
          { id: "p1", body: "Hello world", scheduledAt: "2026-12-04T10:00:00.000Z", platforms: ["youtube"] },
        ],
        // Junk the server must never leak — the client strips these.
        tokenHash: row.token_hash,
        createdBy: "user_secret",
        memberEmails: ["owner@example.com"],
        mediaUrls: ["https://example.com/private.mp4"],
      },
      error: null,
    };
  }
}

const WS = { workspaceId: "ws_1", workspaceName: "Acme Studio", userId: "user_1" };

describe("token generation and hashing", () => {
  it("generates unique URL-safe tokens with the sh_share_ prefix", () => {
    const a = generateShareToken();
    const b = generateShareToken();
    expect(a).toMatch(/^sh_share_[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(isShareTokenFormat(a)).toBe(true);
    expect(isShareTokenFormat("not-a-token")).toBe(false);
    expect(isShareTokenFormat("sh_share_short")).toBe(false);
  });

  it("hashes deterministically to 64 hex chars; different tokens differ", async () => {
    const h1 = await hashShareToken("sh_share_abc");
    const h2 = await hashShareToken("sh_share_abc");
    const h3 = await hashShareToken("sh_share_abd");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).not.toBe(h3);
  });
});

describe("parseSharePath and buildShareUrl", () => {
  it("extracts the token from /share/<token> and nothing else", () => {
    expect(parseSharePath("/share/sh_share_abc123")).toBe("sh_share_abc123");
    expect(parseSharePath("/share/")).toBe("");
    expect(parseSharePath("/dashboard")).toBe(null);
    expect(parseSharePath("/share")).toBe(null);
  });

  it("builds an absolute share URL from the origin", () => {
    expect(buildShareUrl("https://social-hub.example", "sh_share_abc")).toBe(
      "https://social-hub.example/share/sh_share_abc",
    );
    expect(buildShareUrl("https://social-hub.example/", "sh_share_abc")).toBe(
      "https://social-hub.example/share/sh_share_abc",
    );
  });
});

describe("isShareLinkUsable and findShareLinkByHash", () => {
  it("accepts an enabled, never-revoked link", () => {
    expect(isShareLinkUsable(link())).toBe(true);
    expect(findShareLinkByHash([link()], "a".repeat(64))).toEqual(link());
  });

  it("refuses revoked, disabled and unknown hashes — all the same", () => {
    expect(isShareLinkUsable(link({ revokedAt: "2026-12-03T01:00:00.000Z" }))).toBe(false);
    expect(isShareLinkUsable(link({ enabled: false }))).toBe(false);
    const links = [
      link({ revokedAt: "2026-12-03T01:00:00.000Z" }),
      link({ id: "link_2", tokenHash: "b".repeat(64), enabled: false }),
    ];
    expect(findShareLinkByHash(links, "a".repeat(64))).toBe(null);
    expect(findShareLinkByHash(links, "b".repeat(64))).toBe(null);
    expect(findShareLinkByHash(links, "c".repeat(64))).toBe(null);
    expect(findShareLinkByHash([], "a".repeat(64))).toBe(null);
  });
});

describe("shapePublicDashboard", () => {
  it("keeps only analytics + scheduled posts; strips everything else", () => {
    const raw = {
      workspaceName: "Acme Studio",
      linkName: "Monthly report",
      summary: {
        publishedPosts: 3,
        reach: 100,
        engagement: 10,
        avgEngagementRate: 0.1,
        perPlatform: [{ platform: "youtube", posts: 3, reach: 100, engagement: 10 }],
      },
      scheduledPosts: [{ id: "p1", body: "Hi", scheduledAt: null, platforms: ["youtube"] }],
      tokenHash: "secret",
      createdBy: "user_1",
      memberEmails: ["a@example.com"],
      drafts: [{ id: "d1", body: "secret draft" }],
      inbox: [{ id: "m1", text: "private message" }],
    };
    const shaped = shapePublicDashboard(raw);
    expect(shaped).toEqual({
      workspaceName: "Acme Studio",
      linkName: "Monthly report",
      summary: {
        publishedPosts: 3,
        reach: 100,
        engagement: 10,
        avgEngagementRate: 0.1,
        perPlatform: [{ platform: "youtube", posts: 3, reach: 100, engagement: 10 }],
      },
      scheduledPosts: [{ id: "p1", body: "Hi", scheduledAt: null, platforms: ["youtube"] }],
    } satisfies PublicDashboard);
    expect(JSON.stringify(shaped)).not.toContain("secret");
    expect(JSON.stringify(shaped)).not.toContain("example.com");
    expect(JSON.stringify(shaped)).not.toContain("draft");
    expect(JSON.stringify(shaped)).not.toContain("inbox");
  });

  it("returns null for non-dashboard payloads and coerces bad numbers", () => {
    expect(shapePublicDashboard(null)).toBe(null);
    expect(shapePublicDashboard("nope")).toBe(null);
    expect(shapePublicDashboard({ workspaceName: "x" })).toBe(null);
    const shaped = shapePublicDashboard({
      workspaceName: "W",
      linkName: "L",
      summary: { reach: "lots", engagement: NaN },
      scheduledPosts: "not-an-array",
    });
    expect(shaped?.summary.reach).toBe(0);
    expect(shaped?.summary.engagement).toBe(0);
    expect(shaped?.summary.perPlatform).toEqual([]);
    expect(shaped?.scheduledPosts).toEqual([]);
  });
});

describe("live-mode create / list / revoke / resolve (fake ShareDb)", () => {
  it("creates a link storing only the hash — never the token", async () => {
    const db = new FakeDb();
    const storage = memoryStorage();
    const res = await createShareLink(db, storage, { ...WS, name: "Monthly report" });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.token).toMatch(/^sh_share_/);
    expect(db.rows).toHaveLength(1);
    const stored = db.rows[0];
    expect(stored).toBeDefined();
    expect(stored?.token_hash).toBe(await hashShareToken(res.token));
    expect(JSON.stringify(stored)).not.toContain(res.token);
    expect(stored?.name).toBe("Monthly report");
    expect(stored?.enabled).toBe(true);
    expect(stored?.revoked_at).toBe(null);
  });

  it("rejects a blank name and a failed insert", async () => {
    const db = new FakeDb();
    const storage = memoryStorage();
    expect(await createShareLink(db, storage, { ...WS, name: "   " })).toEqual({
      ok: false,
      error: "name_required",
    });
    expect(db.rows).toHaveLength(0);
    db.failInsert = true;
    expect(await createShareLink(db, storage, { ...WS, name: "x" })).toEqual({
      ok: false,
      error: "insert_failed",
    });
  });

  it("lists links for the workspace, newest first", async () => {
    const db = new FakeDb();
    const storage = memoryStorage();
    // Seed rows directly with distinct timestamps so the order is
    // deterministic (two creates in the same millisecond would tie).
    db.rows.push(
      {
        id: "old",
        workspace_id: "ws_1",
        token_hash: "a".repeat(64),
        name: "First",
        enabled: true,
        revoked_at: null,
        created_at: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "new",
        workspace_id: "ws_1",
        token_hash: "b".repeat(64),
        name: "Second",
        enabled: true,
        revoked_at: null,
        created_at: "2026-12-03T00:00:00.000Z",
      },
      {
        id: "other",
        workspace_id: "ws_other",
        token_hash: "c".repeat(64),
        name: "Elsewhere",
        enabled: true,
        revoked_at: null,
        created_at: "2026-12-03T00:00:00.000Z",
      },
    );
    const listed = await listShareLinks(db, storage, "ws_1");
    expect(listed.map((l) => l.name)).toEqual(["Second", "First"]);
    expect((await listShareLinks(db, storage, "ws_other")).map((l) => l.name)).toEqual([
      "Elsewhere",
    ]);
  });

  it("resolves a valid token to the whitelisted dashboard only", async () => {
    const db = new FakeDb();
    const storage = memoryStorage();
    const created = await createShareLink(db, storage, { ...WS, name: "Monthly report" });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("unreachable");
    const res = await resolveShareToken(db, storage, created.token);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.demo).toBe(false);
    expect(res.dashboard.workspaceName).toBe("Acme Studio");
    expect(res.dashboard.summary.reach).toBe(5000);
    expect(res.dashboard.scheduledPosts).toHaveLength(1);
    expect(JSON.stringify(res.dashboard)).not.toContain("secret");
    expect(JSON.stringify(res.dashboard)).not.toContain("example.com");
  });

  it("refuses invalid, revoked and disabled tokens", async () => {
    const db = new FakeDb();
    const storage = memoryStorage();
    const created = await createShareLink(db, storage, { ...WS, name: "Monthly report" });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("unreachable");

    expect(await resolveShareToken(db, storage, "sh_share_" + "x".repeat(43))).toEqual({
      ok: false,
      error: "unavailable",
    });
    expect(await resolveShareToken(db, storage, "garbage")).toEqual({
      ok: false,
      error: "unavailable",
    });

    // Revocation takes effect immediately: the very next resolve fails.
    expect(await revokeShareLink(db, storage, created.link.id)).toBe(true);
    expect(await resolveShareToken(db, storage, created.token)).toEqual({
      ok: false,
      error: "unavailable",
    });

    // A disabled link is refused the same way.
    const second = await createShareLink(db, storage, { ...WS, name: "Second" });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("unreachable");
    const row = db.rows.find((r) => r.id === second.link.id);
    expect(row).toBeDefined();
    if (row) row.enabled = false;
    expect(await resolveShareToken(db, storage, second.token)).toEqual({
      ok: false,
      error: "unavailable",
    });
  });

  it("revoke returns false when the database refuses", async () => {
    const db = new FakeDb();
    const storage = memoryStorage();
    const created = await createShareLink(db, storage, { ...WS, name: "x" });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("unreachable");
    db.failRevoke = true;
    expect(await revokeShareLink(db, storage, created.link.id)).toBe(false);
    // Not revoked: the token still resolves.
    expect((await resolveShareToken(db, storage, created.token)).ok).toBe(true);
  });
});

describe("demo-mode create / revoke / resolve (memory storage)", () => {
  it("creates, resolves and immediately revokes a demo link", async () => {
    const storage = memoryStorage();
    const created = await createShareLink(null, storage, { ...WS, name: "Demo report" });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error("unreachable");
    const res = await resolveShareToken(null, storage, created.token);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.demo).toBe(true);
    expect(res.dashboard.workspaceName).toBe("Acme Studio");
    expect(res.dashboard.linkName).toBe("Demo report");

    expect(await revokeShareLink(null, storage, created.link.id)).toBe(true);
    expect(await resolveShareToken(null, storage, created.token)).toEqual({
      ok: false,
      error: "unavailable",
    });
    // Revoking an unknown id fails.
    expect(await revokeShareLink(null, storage, "nope")).toBe(false);
  });

  it("lists only the current workspace's demo links", async () => {
    const storage = memoryStorage();
    await createShareLink(null, storage, { ...WS, name: "Mine" });
    await createShareLink(null, storage, {
      workspaceId: "ws_2",
      workspaceName: "Other",
      userId: "user_1",
      name: "Theirs",
    });
    expect((await listShareLinks(null, storage, "ws_1")).map((l) => l.name)).toEqual(["Mine"]);
  });
});
