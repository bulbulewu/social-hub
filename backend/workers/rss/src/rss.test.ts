// RSS Worker tests (Phase 3, Prompt 3.4).
// In-memory store + fake fetcher: two runs over the same feed create
// NO duplicates, and a failing feed does not stop the other feeds.
import { describe, expect, it } from "vitest";
import { runRssWorker, type RssStore } from "./rssWorker";
import type { RssDraft, RssFeedConfig } from "@social-hub/core";

const FEED_XML = `<?xml version="1.0"?><rss><channel>
<item><title>First</title><link>https://example.com/1</link><guid>g1</guid><description>One</description></item>
<item><title>Second</title><link>https://example.com/2</link><guid>g2</guid><description>Two</description></item>
</channel></rss>`;

class MemoryStore implements RssStore {
  feeds: RssFeedConfig[] = [
    {
      id: "feed_1",
      url: "https://example.com/feed.xml",
      template: "{title} {link}",
      frequency: "daily",
      platforms: ["facebook"],
      mode: "draft",
    },
    {
      id: "feed_bad",
      url: "https://example.com/broken.xml",
      template: "{title}",
      frequency: "daily",
      platforms: ["facebook"],
      mode: "draft",
    },
  ];
  seen = new Map<string, Set<string>>();
  posts: { draft: RssDraft; feedId: string }[] = [];
  errors = new Map<string, string | null>();

  async listFeeds(): Promise<RssFeedConfig[]> {
    return this.feeds;
  }
  async listSeenGuids(feedId: string): Promise<Set<string>> {
    return new Set(this.seen.get(feedId) ?? []);
  }
  async markSeen(feedId: string, guids: string[]): Promise<void> {
    const set = this.seen.get(feedId) ?? new Set<string>();
    for (const g of guids) set.add(g);
    this.seen.set(feedId, set);
  }
  async createPost(draft: RssDraft, feed: RssFeedConfig): Promise<string> {
    this.posts.push({ draft, feedId: feed.id });
    return `post_${this.posts.length}`;
  }
  async markFeedError(feedId: string, error: string | null): Promise<void> {
    this.errors.set(feedId, error);
  }
}

const fetcher = async (url: string): Promise<string> => {
  if (url.includes("broken")) throw new Error("fetch failed (HTTP 404)");
  return FEED_XML;
};

describe("runRssWorker", () => {
  it("creates no duplicates on two runs over the same feed", async () => {
    const store = new MemoryStore();
    const first = await runRssWorker(store, { fetchFeed: fetcher, now: () => new Date("2027-01-08T00:00:00Z") });
    expect(first.created).toBe(2);
    expect(first.failed).toBe(1); // the broken feed
    expect(store.posts.length).toBe(2);
    const second = await runRssWorker(store, { fetchFeed: fetcher, now: () => new Date("2027-01-08T01:00:00Z") });
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(2);
    expect(store.posts.length).toBe(2);
  });

  it("applies the template and records the feed error without stopping other feeds", async () => {
    const store = new MemoryStore();
    const report = await runRssWorker(store, { fetchFeed: fetcher });
    expect(store.posts[0]?.draft.body).toBe("First https://example.com/1");
    expect(report.feeds.find((f) => f.feedId === "feed_bad")?.outcome).toBe("failed");
    expect(store.errors.get("feed_bad")).toContain("404");
    expect(store.errors.get("feed_1")).toBeNull();
  });
});
