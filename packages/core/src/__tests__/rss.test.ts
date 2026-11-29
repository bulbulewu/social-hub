// RSS auto-post tests (Phase 3, Prompt 3.4 — DONE WHEN).
// Two runs over the same feed create NO duplicates: the second run
// creates zero new drafts and reports every item as skipped.
import { describe, expect, it } from "vitest";
import { applyRssTemplate, parseRss, processRssItems, type RssFeedConfig } from "../rss";

const FEED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Demo Blog</title>
<item><title>First post</title><link>https://example.com/1</link><guid>guid-1</guid><description><![CDATA[<p>Summary one.</p>]]></description><pubDate>Mon, 05 Jan 2027 10:00:00 GMT</pubDate></item>
<item><title>Second post</title><link>https://example.com/2</link><guid>guid-2</guid><description>Summary two.</description><pubDate>Tue, 06 Jan 2027 10:00:00 GMT</pubDate></item>
<item><title>Third post</title><link>https://example.com/3</link><guid>guid-3</guid><description>Summary three.</description><pubDate>Wed, 07 Jan 2027 10:00:00 GMT</pubDate></item>
</channel></rss>`;

const FEED: RssFeedConfig = {
  id: "feed_1",
  url: "https://example.com/feed.xml",
  template: "{title}\n{summary}\n{link}",
  frequency: "daily",
  platforms: ["facebook", "x"],
  mode: "draft",
};

describe("RSS auto-post", () => {
  it("parses items, strips HTML/CDATA from summaries", () => {
    const items = parseRss(FEED_XML);
    expect(items.length).toBe(3);
    expect(items[0]?.title).toBe("First post");
    expect(items[0]?.guid).toBe("guid-1");
    expect(items[0]?.summary).toBe("Summary one.");
    expect(items[1]?.link).toBe("https://example.com/2");
  });

  it("creates no duplicates on two runs over the same feed", () => {
    const items = parseRss(FEED_XML);
    const seen = new Set<string>();
    const first = processRssItems(FEED, items, seen, new Date("2027-01-08T00:00:00Z"));
    expect(first.created.length).toBe(3);
    expect(first.skipped.length).toBe(0);
    expect(first.newGuids).toEqual(["guid-1", "guid-2", "guid-3"]);
    const second = processRssItems(FEED, items, seen, new Date("2027-01-08T01:00:00Z"));
    expect(second.created.length).toBe(0);
    expect(second.skipped).toEqual(["guid-1", "guid-2", "guid-3"]);
    expect(second.newGuids).toEqual([]);
  });

  it("creates only the NEW item when a feed gains one entry", () => {
    const items = parseRss(FEED_XML);
    const seen = new Set<string>();
    processRssItems(FEED, items, seen);
    const extended = parseRss(
      FEED_XML.replace(
        "</channel>",
        `<item><title>Fourth post</title><link>https://example.com/4</link><guid>guid-4</guid><description>Summary four.</description></item></channel>`,
      ),
    );
    const run = processRssItems(FEED, extended, seen);
    expect(run.created.length).toBe(1);
    expect(run.created[0]?.guid).toBe("guid-4");
    expect(run.skipped.length).toBe(3);
  });

  it("applies the {title} {link} {summary} template", () => {
    const items = parseRss(FEED_XML);
    const body = applyRssTemplate(FEED.template, items[0]!);
    expect(body).toBe("First post\nSummary one.\nhttps://example.com/1");
  });

  it("scheduled mode sets scheduledAt from the delay", () => {
    const items = parseRss(FEED_XML);
    const seen = new Set<string>();
    const feed = { ...FEED, mode: "scheduled" as const, scheduleDelayMinutes: 120 };
    const run = processRssItems(feed, items, seen, new Date("2027-01-08T00:00:00Z"));
    expect(run.created[0]?.scheduledAt).toBe("2027-01-08T02:00:00.000Z");
  });

  it("falls back to the link when an item has no guid", () => {
    const xml = `<rss><channel><item><title>No guid</title><link>https://example.com/noguid</link><description>x</description></item></channel></rss>`;
    const items = parseRss(xml);
    expect(items[0]?.guid).toBe("https://example.com/noguid");
  });

  it("throws on a document that is not a feed", () => {
    expect(() => parseRss("<html><body>not a feed</body></html>")).toThrow();
  });
});
