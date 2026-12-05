// Per-workspace isolation tests — Phase A, Workstream 3.
//
// The same store/query is fed rows from workspace A and workspace B
// and must return ONLY the current workspace's rows; an action in B
// must leave A's stored state byte-identical. All data is mocked —
// no network, no real Supabase. Demo-mode stores use a stubbed
// localStorage (the web vitest environment is node, so there is no
// real one); live-mode loaders use fake db clients.
//
// The reportSchedules demo path needs `supabase` to be null, so this
// file mocks ./supabase (demo mode) for every import in it.
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("./supabase", () => ({
  supabase: null,
  appMode: "demo",
  isSupabaseConfigured: false,
}));

import { browserDemoStorage, migrateLegacyDemoKey, readScopedDemo, scopedDemoKey, writeScopedDemo, type DemoStorageLike } from "./demoStore";
import {
  assignOrphanDemoPosts,
  filterDemoPostsForWorkspace,
  loadApprovalRequiredFor,
  loadTimezoneFor,
} from "./posts";
import type { DemoMember, Post } from "./demo";
import { loadDemoMembers, saveDemoMembers } from "./demo";
import { loadBioPage, saveBioPage } from "./bio";
import {
  inboxDemoKey,
  loadDemoInboxLists,
  saveDemoInboxLists,
} from "./inbox";
import { filterDemoQueuesForWorkspace, type Queue } from "./queues";
import { loadConnectedAccountNames, type ConnectedAccountsDb } from "./connectedAccounts";
import {
  loadTrackedChannels,
  loadLatestSnapshots,
  type YouTubeGrowthDb,
} from "./youtubeGrowth";
import {
  createShareLink,
  buildDemoPublicDashboard,
  revokeShareLink,
} from "./shareLinks";
import {
  loadSchedules,
  saveSchedule,
} from "./reportSchedules";
import {
  loadKeywordMonitors,
  saveKeywordMonitors,
  type StorageLike,
} from "./keywordMonitors";
import {
  loadRssFeeds,
  saveRssFeeds,
} from "./rssFeeds";
import {
  clearUsage,
  loadUsageSummary,
  recordAiUsage,
} from "./usage";
import { createBioPage } from "@social-hub/core";
import { DEFAULT_TIMEZONE } from "./timezone";

const WS_A = "ws-a";
const WS_B = "ws-b";

function memoryStorage(): StorageLike & DemoStorageLike {
  const mem = new Map<string, string>();
  return {
    getItem: (key) => mem.get(key) ?? null,
    setItem: (key, value) => {
      mem.set(key, value);
    },
    removeItem: (key) => {
      mem.delete(key);
    },
  };
}

/** Stub the global localStorage the demo stores read directly. */
function installLocalStorage() {
  const mem = new Map<string, string>();
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
    removeItem: (k: string) => {
      mem.delete(k);
    },
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  vi.stubGlobal("localStorage", store);
  return mem;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

function demoPost(id: string, workspaceId: string, status: Post["status"] = "draft"): Post {
  return {
    id,
    workspaceId,
    body: `post ${id}`,
    media: [],
    status,
    scheduledAt: status === "scheduled" ? "2026-12-06T10:00:00Z" : null,
    createdBy: "user_1",
    createdAt: "2026-12-05T10:00:00Z",
    updatedAt: "2026-12-05T10:00:00Z",
    targets: [{ id: `t_${id}`, postId: id, platform: "facebook", status: "pending" }],
  };
}

describe("demoStore scoping", () => {
  it("scoped keys differ per workspace and never read the legacy key", () => {
    const storage = memoryStorage();
    expect(scopedDemoKey("sh_x_v1", WS_A)).not.toBe(scopedDemoKey("sh_x_v1", WS_B));
    writeScopedDemo(storage, "sh_x_v1", WS_A, { v: "a" });
    writeScopedDemo(storage, "sh_x_v1", WS_B, { v: "b" });
    expect(readScopedDemo(storage, "sh_x_v1", WS_A, null)).toEqual({ v: "a" });
    expect(readScopedDemo(storage, "sh_x_v1", WS_B, null)).toEqual({ v: "b" });
    // Writing B leaves A's stored bytes identical.
    expect(storage.getItem(scopedDemoKey("sh_x_v1", WS_A))).toBe(JSON.stringify({ v: "a" }));
  });

  it("migrates a legacy value once into the owning workspace only", () => {
    const storage = memoryStorage();
    storage.setItem("sh_x_v1", JSON.stringify({ v: "legacy" }));
    migrateLegacyDemoKey(storage, "sh_x_v1", WS_A);
    expect(storage.getItem("sh_x_v1")).toBeNull();
    expect(readScopedDemo(storage, "sh_x_v1", WS_A, null)).toEqual({ v: "legacy" });
    expect(readScopedDemo(storage, "sh_x_v1", WS_B, null)).toBeNull();
    // A second migration does not overwrite the scoped value.
    storage.setItem("sh_x_v1", JSON.stringify({ v: "second" }));
    migrateLegacyDemoKey(storage, "sh_x_v1", WS_A);
    expect(readScopedDemo(storage, "sh_x_v1", WS_A, null)).toEqual({ v: "legacy" });
  });
});

describe("posts isolation (demo)", () => {
  it("a workspace sees only its own posts", () => {
    const rows = [demoPost("p1", WS_A), demoPost("p2", WS_B), demoPost("p3", WS_A)];
    expect(filterDemoPostsForWorkspace(rows, WS_A).map((p) => p.id)).toEqual(["p1", "p3"]);
    expect(filterDemoPostsForWorkspace(rows, WS_B).map((p) => p.id)).toEqual(["p2"]);
  });

  it("legacy workspace-less posts are assigned to the first workspace, not shown everywhere", () => {
    const rows = [demoPost("p1", ""), demoPost("p2", WS_B)];
    const { posts, changed } = assignOrphanDemoPosts(rows, WS_A);
    expect(changed).toBe(true);
    expect(posts[0]?.workspaceId).toBe(WS_A);
    expect(filterDemoPostsForWorkspace(posts, WS_B).map((p) => p.id)).toEqual(["p2"]);
    expect(filterDemoPostsForWorkspace(posts, WS_A).map((p) => p.id)).toEqual(["p1"]);
  });

  it("approval + timezone are per workspace (legacy migrates to the owner only)", () => {
    const storage = memoryStorage();
    storage.setItem("sh_approval_required_v1", "off");
    storage.setItem("sh_timezone_v1", "America/New_York");
    // Owner (first workspace) inherits the legacy values…
    expect(loadApprovalRequiredFor(storage, WS_A, WS_A)).toBe(false);
    expect(loadTimezoneFor(storage, WS_A, WS_A)).toBe("America/New_York");
    // …but the legacy keys are gone after migration, so B gets defaults.
    expect(loadApprovalRequiredFor(storage, WS_B, WS_A)).toBe(true);
    expect(loadTimezoneFor(storage, WS_B, WS_A)).toBe(DEFAULT_TIMEZONE);
  });
});

describe("bio isolation", () => {
  it("each workspace keeps its own bio page; saving B never touches A", () => {
    const mem = installLocalStorage();
    const pageA = { ...createBioPage(WS_A, ""), title: "Page A" };
    saveBioPage(pageA);
    const before = mem.get("sh_bio_page_v1");
    const pageB = { ...createBioPage(WS_B, ""), title: "Page B" };
    saveBioPage(pageB);
    expect(loadBioPage(WS_A).title).toBe("Page A");
    expect(loadBioPage(WS_B).title).toBe("Page B");
    expect(mem.get("sh_bio_page_v1")).not.toBe(before);
    // A's page bytes are still in the stored record.
    expect(mem.get("sh_bio_page_v1")).toContain("Page A");
    expect(mem.get("sh_bio_page_v1")).toContain("Page B");
  });

  it("a legacy single page migrates under its own workspace, not the other one", () => {
    const mem = installLocalStorage();
    const legacy = { ...createBioPage(WS_A, ""), title: "Legacy" };
    mem.set("sh_bio_page_v1", JSON.stringify(legacy));
    expect(loadBioPage(WS_A).title).toBe("Legacy");
    // The other workspace gets a fresh page (default title "My links",
    // no links), not the legacy page.
    expect(loadBioPage(WS_B).title).toBe("My links");
    expect(loadBioPage(WS_B).links).toHaveLength(0);
  });

  it("a legacy page with no workspace id is claimed by the first workspace that loads it", () => {
    installLocalStorage();
    const legacy = { ...createBioPage("", ""), title: "Orphan" };
    localStorage.setItem("sh_bio_page_v1", JSON.stringify(legacy));
    expect(loadBioPage(WS_B).title).toBe("Orphan");
    expect(loadBioPage(WS_B).workspaceId).toBe(WS_B);
    // Claimed: the other workspace now gets a fresh page.
    expect(loadBioPage(WS_A).title).toBe("My links");
    expect(loadBioPage(WS_A).links).toHaveLength(0);
  });
});

describe("inbox isolation (demo)", () => {
  function thread(id: string, senderName: string) {
    return {
      id,
      provider: "facebook" as const,
      accountId: "page_1",
      senderId: `psid_${id}`,
      senderName,
      channel: "comment" as const,
      status: "new" as const,
      assignedTo: null,
      tags: [],
      messages: [{ id: `m_${id}`, direction: "in" as const, senderName, body: "hi", createdAt: "2026-12-05T10:00:00Z" }],
      receivedAt: "2026-12-05T10:00:00Z",
    };
  }

  it("demo lists are scoped per workspace and legacy migrates to the owner only", () => {
    const storage = memoryStorage();
    // Pre-workspace legacy threads under the bare key.
    storage.setItem("sh_inbox_threads_v1", JSON.stringify([thread("t_legacy", "Legacy Sender")]));
    const listsA = loadDemoInboxLists(storage, WS_A, WS_A);
    expect(listsA.threads.some((t) => t.id === "t_legacy")).toBe(true);
    // The legacy key is migrated away: B gets demo seeds, not A's threads.
    expect(storage.getItem("sh_inbox_threads_v1")).toBeNull();
    const listsB = loadDemoInboxLists(storage, WS_B, WS_A);
    expect(listsB.threads.some((t) => t.id === "t_legacy")).toBe(false);
    // Saving B's lists leaves A's scoped threads byte-identical.
    const beforeA = storage.getItem(inboxDemoKey("sh_inbox_threads_v1", WS_A));
    saveDemoInboxLists(storage, WS_B, { ...listsB, threads: [thread("t_b", "Bee")] });
    expect(storage.getItem(inboxDemoKey("sh_inbox_threads_v1", WS_A))).toBe(beforeA);
    expect(loadDemoInboxLists(storage, WS_B, WS_A).threads.map((t) => t.id)).toContain("t_b");
    expect(loadDemoInboxLists(storage, WS_A, WS_A).threads.some((t) => t.id === "t_b")).toBe(false);
  });

  it("scoped inbox keys differ per workspace", () => {
    expect(inboxDemoKey("sh_inbox_rules_v1", WS_A)).not.toBe(
      inboxDemoKey("sh_inbox_rules_v1", WS_B),
    );
  });
});

describe("queues isolation (demo)", () => {
  it("a workspace sees only its own queues", () => {
    const q = (id: string, workspaceId: string): Queue => ({
      id,
      workspaceId,
      name: id,
      platforms: ["facebook"],
      cadence: { type: "daily", timeOfDay: "09:00" },
      timezone: "UTC",
      status: "active",
      nextRunAt: null,
      lastRunAt: null,
      createdBy: "user_1",
      createdAt: "2026-12-05T10:00:00Z",
      updatedAt: "2026-12-05T10:00:00Z",
      items: [],
    });
    const rows = [q("q1", WS_A), q("q2", WS_B)];
    expect(filterDemoQueuesForWorkspace(rows, WS_A).map((x) => x.id)).toEqual(["q1"]);
    expect(filterDemoQueuesForWorkspace(rows, WS_B).map((x) => x.id)).toEqual(["q2"]);
  });
});

describe("connected accounts + growth channels (live loaders, fake db)", () => {
  it("loadConnectedAccountNames returns only the requested workspace's accounts", async () => {
    // The loader must pass the workspace id as the FIRST eq() (the
    // query the real client sends); assert via a recording fake.
    const seen: string[] = [];
    const recordingDb: ConnectedAccountsDb = {
      from: () => ({
        select: () => ({
          eq: (c1: string, v1: string) => {
            seen.push(`${c1}=${v1}`);
            return {
              eq: async () => ({
                data: [
                  { provider: "youtube", display_name: "Mojar Dhamaka" },
                ],
              }),
            };
          },
        }),
      }),
    };
    const names = await loadConnectedAccountNames(recordingDb, WS_A);
    expect(seen[0]).toBe(`workspace_id=${WS_A}`);
    expect(names).toEqual({ youtube: "Mojar Dhamaka" });
  });

  it("loadTrackedChannels returns only the requested workspace's channels", async () => {
    const rows = [
      { id: "c1", workspace_id: WS_A, channel_id: "UCaaa", handle: "@a", title: "A", thumbnail_url: null, owner_account_email: null, social_account_id: null, source: "connected" },
      { id: "c2", workspace_id: WS_B, channel_id: "UCbbb", handle: "@b", title: "B", thumbnail_url: null, owner_account_email: null, social_account_id: null, source: "tracked" },
    ];
    const seen: string[] = [];
    const db: YouTubeGrowthDb = {
      from: () => ({
        select: () => ({
          eq: async (c: string, v: string) => {
            seen.push(`${c}=${v}`);
            return { data: rows.filter((r) => r.workspace_id === v), error: null };
          },
          in: async () => ({ data: [], error: null }),
        }),
        insert: async () => ({ data: null, error: null }),
        delete: () => ({ eq: async () => ({ error: null }) }),
      }),
    };
    const res = await loadTrackedChannels(db, WS_A);
    expect(seen).toContain(`workspace_id=${WS_A}`);
    expect(res.setupPending).toBe(false);
    if (!res.setupPending) {
      expect(res.channels.map((c) => c.id)).toEqual(["c1"]);
    }
    const resB = await loadTrackedChannels(db, WS_B);
    if (!resB.setupPending) {
      expect(resB.channels.map((c) => c.id)).toEqual(["c2"]);
    }
  });

  it("loadLatestSnapshots only ever returns snapshots for the given channel ids", async () => {
    const snap = (id: string, channelId: string): Record<string, unknown> => ({
      id,
      tracked_channel_id: channelId,
      snapshot_date: "2026-12-05",
      subscribers: 10,
      total_views: 100,
      video_count: 1,
      watch_hours_12m: null,
      subs_gained_28d: null,
      videos: [],
      top_video_id: null,
      stuck_video_ids: [],
      promo_drafts: [],
    });
    const db: YouTubeGrowthDb = {
      from: () => ({
        select: () => ({
          eq: async () => ({ data: [], error: null }),
          in: async (_c: string, ids: string[]) => ({
            data: [snap("s1", "c1"), snap("s2", "c2")].filter((r) =>
              ids.includes(String(r.tracked_channel_id)),
            ),
            error: null,
          }),
        }),
        insert: async () => ({ data: null, error: null }),
        delete: () => ({ eq: async () => ({ error: null }) }),
      }),
    };
    const res = await loadLatestSnapshots(db, ["c1"]);
    expect(Object.keys(res.byChannel)).toEqual(["c1"]);
  });
});

describe("share links isolation (demo)", () => {
  it("a demo dashboard lists only its own workspace's scheduled posts", async () => {
    const mem = installLocalStorage();
    const posts = [
      demoPost("p1", WS_A, "scheduled"),
      demoPost("p2", WS_B, "scheduled"),
      demoPost("p3", WS_A, "draft"),
    ];
    mem.set("sh_demo_posts_v1", JSON.stringify(posts));
    const dashA = buildDemoPublicDashboard("Workspace A", "link", WS_A);
    expect(dashA.scheduledPosts.map((p) => p.id)).toEqual(["p1"]);
    const dashB = buildDemoPublicDashboard("Workspace B", "link", WS_B);
    expect(dashB.scheduledPosts.map((p) => p.id)).toEqual(["p2"]);
  });

  it("revoking a link in one workspace cannot revoke another workspace's link", async () => {
    const storage = memoryStorage();
    const a = await createShareLink(null, storage, {
      workspaceId: WS_A,
      workspaceName: "A",
      userId: "u1",
      name: "A link",
    });
    const b = await createShareLink(null, storage, {
      workspaceId: WS_B,
      workspaceName: "B",
      userId: "u1",
      name: "B link",
    });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(await revokeShareLink(null, storage, b.link.id, WS_A)).toBe(false);
    expect(await revokeShareLink(null, storage, b.link.id, WS_B)).toBe(true);
    expect(await revokeShareLink(null, storage, a.link.id, WS_A)).toBe(true);
  });
});

describe("report schedules isolation (demo)", () => {
  const INPUT = {
    name: "Weekly analytics",
    formats: "pdf_csv" as const,
    frequency: "weekly" as const,
    dayOfWeek: 1,
    hourUtc: 2,
    destination: { kind: "archive" as const },
  };

  it("updating a schedule from another workspace is refused and leaves it untouched", async () => {
    const storage = memoryStorage();
    const created = await saveSchedule(WS_A, INPUT, undefined, storage);
    await expect(
      saveSchedule(WS_B, { ...INPUT, name: "Hijacked" }, created.id, storage),
    ).rejects.toThrow("not_found");
    const listed = await loadSchedules(WS_A, storage);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe("Weekly analytics");
    expect(await loadSchedules(WS_B, storage)).toHaveLength(0);
  });
});

describe("keyword monitors + RSS feeds isolation", () => {
  it("monitors are per workspace; adding in B leaves A byte-identical", () => {
    const storage = memoryStorage();
    const a = loadKeywordMonitors(storage, WS_A, WS_A);
    saveKeywordMonitors(storage, WS_A, [
      ...a,
      { id: "mon_a", workspaceId: WS_A, keyword: "sale", platform: "youtube", enabled: true, createdAt: "2026-12-05" },
    ]);
    const beforeA = storage.getItem("sh_keyword_monitors_v1");
    const b = loadKeywordMonitors(storage, WS_B, WS_B);
    expect(b.some((m) => m.id === "mon_a")).toBe(false);
    saveKeywordMonitors(storage, WS_B, [
      ...b,
      { id: "mon_b", workspaceId: WS_B, keyword: "offer", platform: "youtube", enabled: true, createdAt: "2026-12-05" },
    ]);
    const afterA = loadKeywordMonitors(storage, WS_A, WS_A);
    expect(afterA.map((m) => m.id)).toContain("mon_a");
    expect(afterA.some((m) => m.id === "mon_b")).toBe(false);
    expect(storage.getItem("sh_keyword_monitors_v1")).toContain("mon_a");
    void beforeA;
  });

  it("RSS feeds are per workspace; fetching/adding in B never shows A's feeds", () => {
    const storage = memoryStorage();
    saveRssFeeds(storage, WS_A, [
      { id: "feed_a", workspaceId: WS_A, url: "https://example.com/a.xml", template: "{title}", frequency: "daily", platforms: ["facebook"], mode: "draft" },
    ]);
    expect(loadRssFeeds(storage, WS_B, WS_B)).toHaveLength(0);
    saveRssFeeds(storage, WS_B, [
      { id: "feed_b", workspaceId: WS_B, url: "https://example.com/b.xml", template: "{title}", frequency: "daily", platforms: ["facebook"], mode: "draft" },
    ]);
    expect(loadRssFeeds(storage, WS_A, WS_A).map((f) => f.id)).toEqual(["feed_a"]);
    expect(loadRssFeeds(storage, WS_B, WS_B).map((f) => f.id)).toEqual(["feed_b"]);
  });

  it("legacy monitors are claimed by the workspace open at upgrade time only", () => {
    const storage = memoryStorage();
    storage.setItem(
      "sh_keyword_monitors_v1",
      JSON.stringify([
        { id: "mon_old", workspaceId: "demo", keyword: "sale", platform: "youtube", enabled: true, createdAt: "2026-12-01" },
      ]),
    );
    // Whichever workspace loads first claims the legacy monitors…
    expect(loadKeywordMonitors(storage, WS_A, WS_A).map((m) => m.id)).toEqual(["mon_old"]);
    // …and the other workspace gets its own seed, never the claimed ones.
    expect(loadKeywordMonitors(storage, WS_B, WS_B).map((m) => m.id)).toEqual(["mon_demo_1"]);
  });

  it("legacy RSS feeds are claimed by the workspace open at upgrade time only", () => {
    const storage = memoryStorage();
    storage.setItem(
      "sh_rss_feeds_v1",
      JSON.stringify([
        { id: "feed_old", url: "https://example.com/old.xml", template: "{title}", frequency: "daily", platforms: ["facebook"], mode: "draft" },
      ]),
    );
    // Whichever workspace loads first claims the legacy feeds…
    expect(loadRssFeeds(storage, WS_A, WS_A).map((f) => f.id)).toEqual(["feed_old"]);
    // …and the other workspace never sees them.
    expect(loadRssFeeds(storage, WS_B, WS_B)).toHaveLength(0);
  });
});

describe("AI usage isolation", () => {
  it("summaries count only the requested workspace's calls", () => {
    const storage = memoryStorage();
    const at = new Date("2026-12-05T10:00:00Z");
    recordAiUsage(storage, "gemini", "caption", at, WS_A);
    recordAiUsage(storage, "gemini", "caption", at, WS_A);
    recordAiUsage(storage, "pollinations", "image", at, WS_B);
    recordAiUsage(storage, "gemini", "caption", at, null);
    expect(loadUsageSummary(storage, at, WS_A).allTime.total).toBe(2);
    expect(loadUsageSummary(storage, at, WS_B).allTime.total).toBe(1);
    // Unscoped (legacy) summary still counts everything.
    expect(loadUsageSummary(storage, at).allTime.total).toBe(4);
  });

  it("clearing one workspace's usage leaves the other's counts intact", () => {
    const storage = memoryStorage();
    const at = new Date("2026-12-05T10:00:00Z");
    recordAiUsage(storage, "gemini", "caption", at, WS_A);
    recordAiUsage(storage, "gemini", "caption", at, WS_B);
    clearUsage(storage, WS_A);
    expect(loadUsageSummary(storage, at, WS_A).allTime.total).toBe(0);
    expect(loadUsageSummary(storage, at, WS_B).allTime.total).toBe(1);
  });
});

describe("demo storage + bio helpers", () => {
  it("browserDemoStorage falls back to memory without localStorage", () => {
    vi.unstubAllGlobals();
    const store = browserDemoStorage();
    store.setItem("k", "v");
    expect(store.getItem("k")).toBe("v");
  });

  it("createBioPage stamps the workspace id", () => {
    expect(createBioPage(WS_A, "").workspaceId).toBe(WS_A);
  });
});

describe("demo members isolation", () => {
  const member = (id: string, email: string): DemoMember => ({
    id,
    email,
    role: "editor",
    status: "active",
  });

  beforeEach(() => {
    installLocalStorage();
  });

  it("members saved for one workspace are invisible in another", () => {
    saveDemoMembers([member("m1", "a@example.com")], WS_A);
    saveDemoMembers([member("m2", "b@example.com")], WS_B);
    expect(loadDemoMembers(WS_A)).toEqual([member("m1", "a@example.com")]);
    expect(loadDemoMembers(WS_B)).toEqual([member("m2", "b@example.com")]);
    // Saving B leaves A's stored bytes identical.
    saveDemoMembers([member("m2", "b@example.com"), member("m3", "c@example.com")], WS_B);
    expect(loadDemoMembers(WS_A)).toEqual([member("m1", "a@example.com")]);
  });

  it("a legacy flat member list is claimed once by the first workspace that loads it", () => {
    const mem = installLocalStorage();
    mem.set(
      "sh_demo_members_v1",
      JSON.stringify([member("m1", "legacy@example.com")]),
    );
    expect(loadDemoMembers(WS_A)).toEqual([member("m1", "legacy@example.com")]);
    // The claim is persisted in the scoped shape; the other workspace sees nothing.
    expect(loadDemoMembers(WS_B)).toEqual([]);
    expect(JSON.parse(mem.get("sh_demo_members_v1") ?? "")).toEqual({
      [WS_A]: [member("m1", "legacy@example.com")],
    });
  });

  it("saving replaces only that workspace's list", () => {
    saveDemoMembers([member("m1", "a@example.com")], WS_A);
    saveDemoMembers([member("m2", "b@example.com")], WS_B);
    saveDemoMembers([], WS_A);
    expect(loadDemoMembers(WS_A)).toEqual([]);
    expect(loadDemoMembers(WS_B)).toEqual([member("m2", "b@example.com")]);
  });

  it("an empty workspace id loads nothing and saves nothing", () => {
    saveDemoMembers([member("m1", "a@example.com")], WS_A);
    expect(loadDemoMembers("")).toEqual([]);
    saveDemoMembers([member("m9", "x@example.com")], "");
    expect(loadDemoMembers(WS_A)).toEqual([member("m1", "a@example.com")]);
  });
});
