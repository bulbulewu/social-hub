// UTM builder (Phase C, v0.5.0) — pure link tagging for the
// Composer. Builds utm_source/medium/campaign (+ optional term/
// content) onto a link so the user can see in their own analytics
// which post brought a visit/sale. No shortener, no tracking of our
// own: the parameters are the standard ones every analytics tool
// reads.

export interface UtmParams {
  source?: string;
  medium?: string;
  campaign?: string;
  term?: string;
  content?: string;
}

/** Slugify one UTM value: trim, lowercase, spaces/underscores to
 *  hyphens, drop characters that break URLs. Bangla letters are
 *  kept (URL-encoded by URLSearchParams). */
export function slugifyUtmValue(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{M}\p{N}-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Append UTM parameters to a URL. Existing utm_* parameters are
 * replaced (never duplicated); other query parameters and the hash
 * are preserved. Empty values are skipped. Returns null when the
 * input is not a valid http(s) URL — the UI then shows an honest
 * "valid link needed" message instead of inserting a broken link.
 */
export function buildUtmUrl(rawUrl: string, params: UtmParams): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const entries: [string, string | undefined][] = [
    ["utm_source", params.source],
    ["utm_medium", params.medium],
    ["utm_campaign", params.campaign],
    ["utm_term", params.term],
    ["utm_content", params.content],
  ];
  for (const [key, value] of entries) {
    const slug = value ? slugifyUtmValue(value) : "";
    if (slug) url.searchParams.set(key, slug);
    else if (value !== undefined) url.searchParams.delete(key);
  }
  return url.toString();
}

/** Distinct campaign tags from a post list, sorted — for the
 *  Composer campaign filter. Pure. */
export function campaignTags(
  posts: readonly { campaign?: string | null }[],
): string[] {
  return [
    ...new Set(
      posts
        .map((p) => p.campaign?.trim())
        .filter((c): c is string => Boolean(c)),
    ),
  ].sort((a, b) => a.localeCompare(b));
}
