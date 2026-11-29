// MockProvider unit tests (Phase 2, Prompt 2.1 — AGENTS.md rule 7:
// every platform adapter has its own test with mocked API calls).
// Nothing here touches a real platform API.
import { describe, expect, it } from "vitest";
import { MockProvider, validateForProvider } from "../mock";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello", ...overrides };
}

describe("MockProvider", () => {
  it("publishes successfully after connect()", async () => {
    const p = new MockProvider("facebook", { latencyMs: 0 });
    await p.connect();
    const res = await p.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("mock_facebook_t1");
    expect(p.publishedCount).toBe(1);
  });

  it("refuses to publish before connect() (auth error, permanent)", async () => {
    const p = new MockProvider("facebook", { latencyMs: 0 });
    const res = await p.publish(postInput("t1"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
    expect(res.error?.permanent).toBe(true);
    expect(p.publishedCount).toBe(0);
  });

  it("is idempotent: publishing the same id twice creates one post", async () => {
    const p = new MockProvider("facebook", { latencyMs: 0 });
    await p.connect();
    const first = await p.publish(postInput("t1"));
    const second = await p.publish(postInput("t1"));
    expect(second.ok).toBe(true);
    expect(second.externalId).toBe(first.externalId);
    expect(p.publishedCount).toBe(1);
    expect(p.totalPublishCalls).toBe(2);
    expect(p.log[1]?.duplicate).toBe(true);
  });

  it("simulates a flaky provider: fails N times, then succeeds", async () => {
    const p = new MockProvider("x", {
      latencyMs: 0,
      behavior: { mode: "flaky", failTimes: 2, kind: "transient" },
    });
    await p.connect();
    const r1 = await p.publish(postInput("t1"));
    const r2 = await p.publish(postInput("t1"));
    const r3 = await p.publish(postInput("t1"));
    expect(r1.ok).toBe(false);
    expect(r1.error?.kind).toBe("transient");
    expect(r2.ok).toBe(false);
    expect(r3.ok).toBe(true);
    expect(p.attemptsFor("t1")).toBe(3);
    expect(p.publishedCount).toBe(1);
  });

  it("simulates a rate limit with retryAfterMs, then succeeds", async () => {
    const p = new MockProvider("instagram", {
      latencyMs: 0,
      behavior: { mode: "rate-limited", failTimes: 1, retryAfterMs: 250 },
    });
    await p.connect();
    const r1 = await p.publish(postInput("t1"));
    expect(r1.ok).toBe(false);
    expect(r1.error?.kind).toBe("rate_limited");
    expect(r1.error?.retryAfterMs).toBe(250);
    const r2 = await p.publish(postInput("t1"));
    expect(r2.ok).toBe(true);
  });

  it("simulates a permanent validation failure that never succeeds", async () => {
    const p = new MockProvider("youtube", {
      latencyMs: 0,
      behavior: { mode: "fail", kind: "validation", message: "Title is required" },
    });
    await p.connect();
    const r1 = await p.publish(postInput("t1"));
    const r2 = await p.publish(postInput("t1"));
    expect(r1.ok).toBe(false);
    expect(r1.error?.kind).toBe("validation");
    expect(r1.error?.permanent).toBe(true);
    expect(r2.ok).toBe(false);
    expect(p.publishedCount).toBe(0);
  });

  it("connect() fails in auth-failure mode; refreshToken() needs a connection", async () => {
    const p = new MockProvider("linkedin", {
      latencyMs: 0,
      behavior: { mode: "fail", kind: "auth" },
    });
    const c = await p.connect();
    expect(c.ok).toBe(false);
    const r = await p.refreshToken();
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe("auth");
  });

  it("refreshToken() succeeds after connect() and returns an expiry", async () => {
    const p = new MockProvider("facebook", { latencyMs: 0 });
    await p.connect();
    const r = await p.refreshToken();
    expect(r.ok).toBe(true);
    expect(r.expiresAt).toBeTruthy();
  });

  it("getMetrics() is deterministic for the same external id", async () => {
    const p = new MockProvider("facebook", { latencyMs: 0 });
    const a = await p.getMetrics("mock_facebook_t1");
    const b = await p.getMetrics("mock_facebook_t1");
    // fetchedAt is the wall-clock time of each call, so it may differ
    // by a millisecond under parallel load — compare everything else.
    // (Phase 9: this test flaked once in a full parallel run.)
    const { fetchedAt: _a, ...restA } = a;
    const { fetchedAt: _b, ...restB } = b;
    expect(restA).toEqual(restB);
    expect(a.reach).toBeGreaterThan(0);
  });

  it("validateForProvider rejects text-only posts on media-only platforms", () => {
    const yt = new MockProvider("youtube", { latencyMs: 0 });
    expect(validateForProvider(yt, postInput("t1")).ok).toBe(false);
    const withVideo = postInput("t1", {
      media: [{ url: "https://example.invalid/v.mp4", kind: "video" }],
    });
    expect(validateForProvider(yt, withVideo).ok).toBe(true);
  });

  it("validateForProvider rejects carousels where unsupported", () => {
    const x = new MockProvider("x", { latencyMs: 0 });
    const carousel = postInput("t1", {
      media: [
        { url: "https://example.invalid/a.jpg", kind: "image" },
        { url: "https://example.invalid/b.jpg", kind: "image" },
      ],
    });
    expect(validateForProvider(x, carousel).ok).toBe(false);
    const fb = new MockProvider("facebook", { latencyMs: 0 });
    expect(validateForProvider(fb, carousel).ok).toBe(true);
  });
});
