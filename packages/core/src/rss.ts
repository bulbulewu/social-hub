// RSS auto-post — fetch feeds, dedupe by guid, create drafts or
// scheduled posts (Phase 3, Prompt 3.4).
//
// The user adds feed URLs, picks a template with {title} {link}
// {summary} placeholders, a frequency, and target accounts. The
// Worker cron (backend/workers/rss) fetches each feed, and this module
// does the pure work: parse the XML, apply the template, and skip
// anything whose guid was already seen. Dedupe is by guid (falling
// back to the link), stored in the rss_seen table — so a second run
// over the same feed creates ZERO new posts.
// No dependencies; the XML parsing is intentionally small (item/title/
// link/guid/description/pubDate) and tolerant of CDATA sections.

import type { PlatformId } from "@social-hub/providers";

export interface RssItem {
  guid: string;
  title: string;
  link: string;
  summary: string;
  pubDate: string | null;
}

export interface RssFeedConfig {
  id: string;
  url: string;
  template: string;
  /** How often the Worker checks this feed. */
  frequency: "hourly" | "daily" | "weekly";
  platforms: PlatformId[];
  /** "draft" = create drafts; "scheduled" = schedule for later. */
  mode: "draft" | "scheduled";
  /** Minutes after fetch when a "scheduled" post goes out. */
  scheduleDelayMinutes?: number;
}

export interface RssDraft {
  guid: string;
  title: string;
  body: string;
  link: string;
  platforms: PlatformId[];
  scheduledAt: string | null;
}

export const DEFAULT_RSS_TEMPLATE = "{title}\n{link}";

/** Strip CDATA wrappers and HTML tags, collapse whitespace. */
export function plainText(value: string): string {
  const noCdata = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return noCdata
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function field(itemXml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(itemXml);
  return m ? plainText(m[1] ?? "") : null;
}

/** Parse an RSS 2.0 document into items. Throws on unparseable XML. */
export function parseRss(xml: string): RssItem[] {
  if (!/<rss[\s>]|<feed[\s>]|<channel[\s>]/.test(xml)) {
    throw new Error("not an RSS/Atom feed (no <rss>, <feed> or <channel> found)");
  }
  const items: RssItem[] = [];
  const itemRe = /<item[\s>]([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    const body = m[1] ?? "";
    const link = field(body, "link") ?? "";
    const guid = field(body, "guid") ?? link;
    if (!guid) continue;
    const summary = (field(body, "description") ?? "").slice(0, 300);
    items.push({
      guid,
      title: field(body, "title") ?? "(no title)",
      link,
      summary,
      pubDate: field(body, "pubDate"),
    });
  }
  return items;
}

/** Fill a template: {title}, {link}, {summary}. Unknown keys stay as-is. */
export function applyRssTemplate(template: string, item: RssItem): string {
  return template
    .replaceAll("{title}", item.title)
    .replaceAll("{link}", item.link)
    .replaceAll("{summary}", item.summary);
}

export interface RssProcessResult {
  created: RssDraft[];
  /** Guids already seen (duplicates skipped). */
  skipped: string[];
  /** Guids created by this run (the caller stores them as seen). */
  newGuids: string[];
}

/**
 * Turn feed items into drafts, skipping anything already seen.
 * `seen` is mutated: new guids are added, so a second call with the
 * same set creates nothing. Pure — no network, no database.
 */
export function processRssItems(
  feed: RssFeedConfig,
  items: RssItem[],
  seen: Set<string>,
  now: Date = new Date(),
): RssProcessResult {
  const created: RssDraft[] = [];
  const skipped: string[] = [];
  const newGuids: string[] = [];
  for (const item of items) {
    if (seen.has(item.guid)) {
      skipped.push(item.guid);
      continue;
    }
    seen.add(item.guid);
    newGuids.push(item.guid);
    created.push({
      guid: item.guid,
      title: item.title,
      body: applyRssTemplate(feed.template, item),
      link: item.link,
      platforms: feed.platforms,
      scheduledAt:
        feed.mode === "scheduled"
          ? new Date(now.getTime() + (feed.scheduleDelayMinutes ?? 60) * 60_000).toISOString()
          : null,
    });
  }
  return { created, skipped, newGuids };
}
