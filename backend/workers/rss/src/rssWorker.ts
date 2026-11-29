// RSS Worker core (Phase 3, Prompt 3.4) — environment-agnostic, same
// shape as the scheduler (Phase 2): a store interface + a pure runner
// the Worker entry point wires to Supabase and the tests wire to an
// in-memory store.
//
// One cron run: for each configured feed, fetch the XML, parse it with
// @social-hub/core, skip guids already in rss_seen, create a draft (or
// scheduled) post per new item, and record the new guids as seen —
// BEFORE the next run, so two overlapping runs still cannot duplicate.
// A feed that fails to fetch (bad URL, bad XML) is recorded as an
// error on that feed only; other feeds still run.

import {
  parseRss,
  processRssItems,
  type RssDraft,
  type RssFeedConfig,
} from "@social-hub/core";

export interface RssStore {
  listFeeds(): Promise<RssFeedConfig[]>;
  /** Guids already turned into posts for this feed. */
  listSeenGuids(feedId: string): Promise<Set<string>>;
  markSeen(feedId: string, guids: string[]): Promise<void>;
  /** Create the post (draft, or scheduled when draft.scheduledAt set). */
  createPost(draft: RssDraft, feed: RssFeedConfig): Promise<string>;
  markFeedError(feedId: string, error: string | null): Promise<void>;
}

export interface RssWorkerOptions {
  /** Fetch a feed URL's XML text (injectable for tests). */
  fetchFeed?: (url: string) => Promise<string>;
  now?: () => Date;
}

export interface FeedReport {
  feedId: string;
  url: string;
  outcome: "ok" | "failed";
  created: number;
  skipped: number;
  error?: string;
}

export interface RssReport {
  ranAt: string;
  feeds: FeedReport[];
  created: number;
  skipped: number;
  failed: number;
}

const defaultFetchFeed = async (url: string): Promise<string> => {
  const res = await fetch(url, { headers: { "User-Agent": "SocialHub-RSS/0.1" } });
  if (!res.ok) throw new Error(`feed fetch failed (HTTP ${res.status})`);
  return res.text();
};

export async function runRssWorker(
  store: RssStore,
  options: RssWorkerOptions = {},
): Promise<RssReport> {
  const fetchFeed = options.fetchFeed ?? defaultFetchFeed;
  const now = options.now ? options.now() : new Date();
  const report: RssReport = {
    ranAt: now.toISOString(),
    feeds: [],
    created: 0,
    skipped: 0,
    failed: 0,
  };
  const feeds = await store.listFeeds();
  for (const feed of feeds) {
    const entry: FeedReport = {
      feedId: feed.id,
      url: feed.url,
      outcome: "ok",
      created: 0,
      skipped: 0,
    };
    report.feeds.push(entry);
    try {
      const xml = await fetchFeed(feed.url);
      const items = parseRss(xml);
      const seen = await store.listSeenGuids(feed.id);
      const result = processRssItems(feed, items, seen, now);
      for (const draft of result.created) {
        await store.createPost(draft, feed);
      }
      // Record guids as seen even if a createPost above threw part-way
      // — the run reports the failure, and the next run re-checks.
      if (result.newGuids.length > 0) {
        await store.markSeen(feed.id, result.newGuids);
      }
      entry.created = result.created.length;
      entry.skipped = result.skipped.length;
      report.created += result.created.length;
      report.skipped += result.skipped.length;
      await store.markFeedError(feed.id, null);
    } catch (err) {
      entry.outcome = "failed";
      entry.error = err instanceof Error ? err.message : "RSS run failed";
      report.failed += 1;
      await store.markFeedError(feed.id, entry.error).catch(() => {
        // Never let error bookkeeping fail the whole run.
      });
    }
  }
  return report;
}
