// v0.4.0 Phase 3 — approval / duplicate / rate / audit rules.
import { describe, expect, it } from "vitest";
import {
  findBatchIdenticalDuplicates,
  findIdenticalDuplicates,
  localDayKey,
  normalizePostText,
  rateLimitWarnings,
  sanitizeAuditMetadata,
  sanitizeAuditText,
  schedulerMayPublish,
  statusForSchedule,
  type SafetyPostLike,
} from "../safety";

const WS = "ws-1";
const OTHER_WS = "ws-2";

function post(over: Partial<SafetyPostLike> = {}): SafetyPostLike {
  return {
    id: "post-1",
    workspaceId: WS,
    body: "শীতের সকালে লেপ ছাড়তে কার কার কষ্ট হয়? https://example.com/a",
    status: "scheduled",
    scheduledAt: "2026-12-16T04:00:00.000Z",
    targets: [{ platform: "facebook", socialAccountId: "acc-1", status: "pending" }],
    ...over,
  };
}

describe("approval transitions", () => {
  it("approval on + editor -> pending_approval; approver -> scheduled", () => {
    expect(
      statusForSchedule({ approvalRequired: true, canApprove: false, scheduledAt: "2026-12-16T04:00:00Z" }),
    ).toBe("pending_approval");
    expect(
      statusForSchedule({ approvalRequired: true, canApprove: true, scheduledAt: "2026-12-16T04:00:00Z" }),
    ).toBe("scheduled");
  });

  it("approval off preserves the old behaviour; no time is a draft", () => {
    expect(
      statusForSchedule({ approvalRequired: false, canApprove: false, scheduledAt: "2026-12-16T04:00:00Z" }),
    ).toBe("scheduled");
    expect(
      statusForSchedule({ approvalRequired: true, canApprove: false, scheduledAt: null }),
    ).toBe("draft");
  });

  it("scheduler fails closed for pending and unapproved posts", () => {
    expect(
      schedulerMayPublish({ postStatus: "pending_approval", approvalRequired: true, approvedAt: null }),
    ).toEqual({ ok: false, reason: "not_scheduled" });
    expect(
      schedulerMayPublish({ postStatus: "scheduled", approvalRequired: true, approvedAt: null }),
    ).toEqual({ ok: false, reason: "unapproved" });
    expect(
      schedulerMayPublish({
        postStatus: "scheduled",
        approvalRequired: true,
        approvedAt: "2026-12-15T00:00:00Z",
      }),
    ).toEqual({ ok: true });
    // Approval off: a scheduled post publishes without a stamp.
    expect(
      schedulerMayPublish({ postStatus: "scheduled", approvalRequired: false, approvedAt: null }),
    ).toEqual({ ok: true });
    // Pre-migration unknown: legacy status-only rule.
    expect(
      schedulerMayPublish({ postStatus: "scheduled", approvalRequired: null, approvedAt: null }),
    ).toEqual({ ok: true });
  });
});

describe("duplicate identical posts (24h)", () => {
  const candidate = {
    body: "শীতের সকালে লেপ ছাড়তে কার কার কষ্ট হয়? https://example.com/a",
    platform: "facebook",
    accountId: "acc-1",
    at: "2026-12-16T10:00:00.000Z",
  };

  it("blocks the identical text+link+account within 24h", () => {
    const hits = findIdenticalDuplicates(candidate, [post()], WS);
    expect(hits).toHaveLength(1);
    expect(hits[0].existingPostId).toBe("post-1");
    expect(hits[0].existingStatus).toBe("scheduled");
  });

  it("normalizes whitespace and case, preserves Bangla", () => {
    expect(normalizePostText("  শীতের   সকালে\nলেপ ")).toBe("শীতের সকালে লেপ");
    const hits = findIdenticalDuplicates(
      { ...candidate, body: "শীতের সকালে   লেপ ছাড়তে কার কার কষ্ট হয়? https://EXAMPLE.com/a/" },
      [post()],
      WS,
    );
    expect(hits).toHaveLength(1);
  });

  it("allows the same text after 24h, on another account, or another workspace", () => {
    expect(
      findIdenticalDuplicates({ ...candidate, at: "2026-12-17T05:00:00.000Z" }, [post()], WS),
    ).toHaveLength(0);
    expect(
      findIdenticalDuplicates({ ...candidate, accountId: "acc-2" }, [post()], WS),
    ).toHaveLength(0);
    expect(
      findIdenticalDuplicates(candidate, [post({ workspaceId: OTHER_WS })], WS),
    ).toHaveLength(0);
    expect(
      findIdenticalDuplicates({ ...candidate, platform: "instagram" }, [post()], WS),
    ).toHaveLength(0);
  });

  it("checks published and pending-approval posts, ignores drafts, excludes itself", () => {
    const published = post({
      status: "published",
      targets: [
        {
          platform: "facebook",
          socialAccountId: "acc-1",
          status: "published",
          publishedAt: "2026-12-16T03:00:00.000Z",
        },
      ],
    });
    expect(findIdenticalDuplicates(candidate, [published], WS)).toHaveLength(1);
    expect(
      findIdenticalDuplicates(candidate, [post({ status: "pending_approval" })], WS),
    ).toHaveLength(1);
    expect(findIdenticalDuplicates(candidate, [post({ status: "draft" })], WS)).toHaveLength(0);
    expect(
      findIdenticalDuplicates({ ...candidate, excludePostId: "post-1" }, [post()], WS),
    ).toHaveLength(0);
  });

  it("batch: later identical rows collide with earlier rows", () => {
    const hits = findBatchIdenticalDuplicates(
      [candidate, { ...candidate, at: "2026-12-16T12:00:00.000Z" }],
      [],
      WS,
    );
    expect(hits.get(0)).toBeUndefined();
    expect(hits.get(1)).toHaveLength(1);
  });
});

describe("rate guard (>5/day/platform)", () => {
  // 2026-12-16 in Asia/Dhaka = 2026-12-15T18:00Z .. 2026-12-16T18:00Z.
  const existing = (n: number, platform = "facebook"): SafetyPostLike[] =>
    Array.from({ length: n }, (_, i) =>
      post({
        id: `p-${i}`,
        body: `post ${i}`,
        scheduledAt: `2026-12-16T0${i}:00:00.000Z`,
        targets: [{ platform, socialAccountId: "acc-1", status: "pending" }],
      }),
    );

  it("local day uses the workspace timezone (Dhaka)", () => {
    // 19:00 UTC on Dec 15 is 01:00 on Dec 16 in Dhaka.
    expect(localDayKey("2026-12-15T19:00:00.000Z", "Asia/Dhaka")).toBe("2026-12-16");
    expect(localDayKey("2026-12-15T19:00:00.000Z", "UTC")).toBe("2026-12-15");
  });

  it("warns at 6 total, naming platform/day/counts; silent at 5", () => {
    const candidate = [{ platform: "facebook", at: "2026-12-16T10:00:00.000Z" }];
    expect(rateLimitWarnings(candidate, existing(4), WS, "Asia/Dhaka")).toEqual([]);
    const warnings = rateLimitWarnings(candidate, existing(5), WS, "Asia/Dhaka");
    expect(warnings).toEqual([
      {
        platform: "facebook",
        day: "2026-12-16",
        timezone: "Asia/Dhaka",
        existingCount: 5,
        addedCount: 1,
        totalCount: 6,
        limit: 5,
      },
    ]);
  });

  it("counts a batch and ignores other platforms/workspaces/drafts", () => {
    const batch = Array.from({ length: 3 }, (_, i) => ({
      platform: "facebook",
      at: `2026-12-16T1${i}:00:00.000Z`,
    }));
    const others = [
      ...existing(3),
      ...existing(9, "instagram"),
      post({ id: "x", workspaceId: OTHER_WS }),
      post({ id: "d", status: "draft" }),
    ];
    const warnings = rateLimitWarnings(batch, others, WS, "Asia/Dhaka");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ existingCount: 3, addedCount: 3, totalCount: 6 });
  });
});

describe("audit sanitization", () => {
  it("drops secret-named keys and scrubs credential-looking values", () => {
    const clean = sanitizeAuditMetadata({
      platform: "facebook",
      access_token: "EAAsecretsecretsecretsecret",
      nested: { apiKey: "AIzaSyD1234567890123456789012345", note: "ok" },
      preview: "Bearer abcdefghijklmnop and ya29.xyz-123",
      count: 3,
    });
    expect(clean.access_token).toBeUndefined();
    expect(JSON.stringify(clean)).not.toContain("EAAsecret");
    expect(JSON.stringify(clean)).not.toContain("AIzaSyD");
    expect(JSON.stringify(clean)).not.toContain("ya29.");
    expect(clean.count).toBe(3);
    expect(sanitizeAuditText("token EAA12345678901234567890 end")).toContain("[redacted]");
  });

  it("caps long strings and arrays", () => {
    const clean = sanitizeAuditMetadata({
      preview: "ক".repeat(1000),
      items: Array.from({ length: 50 }, (_, i) => i),
    });
    expect(String(clean.preview).length).toBeLessThanOrEqual(300);
    expect((clean.items as unknown[]).length).toBe(12);
  });
});
