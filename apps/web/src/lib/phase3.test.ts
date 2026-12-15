// v0.4.0 Phase 3 web libs — audit sanitization/isolation,
// analytics row mapping (unavailable ≠ zero), refresh partial
// failures, YouTube duplicate handling. All mocked.
import { describe, expect, it, vi } from "vitest";
import { buildAuditRow } from "./audit";
import {
  demoPostAnalyticsRows,
  mapMetricRow,
  refreshPostAnalytics,
} from "./postAnalytics";
import {
  addTrackedChannel,
  findDuplicateChannel,
  type TrackedChannel,
  type YouTubeGrowthDb,
} from "./youtubeGrowth";
import type { Post } from "./demo";

describe("audit row building", () => {
  it("sanitizes metadata and never stores tokens", () => {
    const row = buildAuditRow({
      workspaceId: "ws1",
      actorUserId: "user-1",
      actorDisplay: "Bulbul",
      action: "post.scheduled",
      entityType: "post",
      entityId: "p1",
      platform: "facebook",
      metadata: {
        preview: "শীতের গল্প",
        access_token: "EAA12345678901234567890",
        note: "Bearer abcdefghijklmnop",
      },
    });
    expect(row.workspace_id).toBe("ws1");
    expect(JSON.stringify(row)).not.toContain("EAA1234");
    expect(JSON.stringify(row)).not.toContain("abcdefghijklmnop");
    expect(JSON.stringify(row)).toContain("শীতের গল্প");
  });
});

describe("analytics row mapping", () => {
  it("pre-0024 legacy zeros for unavailable fields become null", () => {
    const mapped = mapMetricRow("facebook", {
      post_target_id: "t1",
      reach: 0,
      impressions: 17,
      likes: 10,
      comments: 5,
      shares: 2,
      fetched_at: "2026-12-15T10:00:00.000Z",
    });
    expect(mapped).toMatchObject({ reach: null, views: null, likes: 10 });
  });

  it("real zero stays zero; YouTube views map from impressions slot", () => {
    const mapped = mapMetricRow("youtube", {
      post_target_id: "t2",
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      fetched_at: "2026-12-15T10:00:00.000Z",
    });
    expect(mapped.views).toBe(0);
    expect(mapped.likes).toBe(0);
    expect(mapped.shares).toBeNull();
  });

  it("demo rows carry no metrics and are labelled demo", () => {
    const post = {
      id: "p1",
      workspaceId: "ws1",
      body: "ডেমো পোস্ট",
      status: "published",
      targets: [
        {
          id: "t1",
          postId: "p1",
          platform: "facebook",
          status: "published",
          publishedAt: "2026-12-14T10:00:00.000Z",
          externalId: "123",
        },
      ],
    } as unknown as Post;
    const rows = demoPostAnalyticsRows([post], "ws1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ demo: true, likes: null, fetchedAt: null });
    expect(demoPostAnalyticsRows([post], "ws2")).toEqual([]);
  });

  it("refresh reports partial failures per target", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        refreshed: 1,
        failed: 1,
        unavailable: 1,
        results: [
          { targetId: "t1", platform: "facebook", outcome: "ok" },
          {
            targetId: "t2",
            platform: "youtube",
            outcome: "failed",
            errorCategory: "permission",
            error: "permission denied",
          },
          {
            targetId: "t3",
            platform: "telegram",
            outcome: "unavailable",
            errorCategory: "unavailable",
            error: "no endpoint",
          },
        ],
      }),
    })) as unknown as typeof fetch;
    const outcome = await refreshPostAnalytics("ws1", {
      fetchFn,
      getAccessToken: async () => "jwt",
    });
    expect(outcome).toMatchObject({ ok: true, refreshed: 1, failed: 1, unavailable: 1 });
    expect(outcome.failures).toHaveLength(2);
    expect(outcome.failures[0].category).toBe("permission");
  });
});

describe("youtube growth duplicates", () => {
  const channels: TrackedChannel[] = [
    {
      id: "c1",
      workspaceId: "ws1",
      channelId: "UC1234567890123456789012",
      handle: "@VoiceofDeenDastaan",
      title: "Voice of Deen Dastaan",
      thumbnailUrl: null,
      ownerAccountEmail: null,
      socialAccountId: null,
      source: "tracked",
    },
  ];

  it("matches by channel id and by normalized handle", () => {
    expect(
      findDuplicateChannel(channels, { channelId: "UC1234567890123456789012" }),
    )?.toBe(channels[0]);
    expect(
      findDuplicateChannel(channels, { handle: "voiceofdeendastaan" }),
    )?.toBe(channels[0]);
    expect(findDuplicateChannel(channels, { handle: "@other" })).toBeNull();
  });

  it("unique violation maps to duplicate result", async () => {
    const db = {
      from: () => ({
        insert: async () => ({
          data: null,
          error: { message: "duplicate key value violates unique constraint", code: "23505" },
        }),
      }),
    } as unknown as YouTubeGrowthDb;
    const result = await addTrackedChannel(db, "ws1", {
      channelId: "UC1234567890123456789012",
      handle: null,
    });
    expect(result).toMatchObject({ ok: false, duplicate: true });
  });
});
