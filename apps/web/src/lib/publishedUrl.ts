// Live URL for a published target, built from the scheduler-stored
// external_id (post_targets.external_id, migration 0002) — or, for
// Instagram, from the scheduler-stored external_url
// (post_targets.external_url, migration 0022).
//
// Only platforms whose external_id is a stable public id with a known
// URL shape are linked. TikTok's external_id is a publish_id
// (v_inbox_file~v2.…), not a video id, so it has no URL yet; other
// platforms without a generic URL shape return null and the UI shows
// the status text only.
//
// Instagram has no permalink derivable from the media id, so it links
// ONLY when the scheduler stored a real external_url — a permalink is
// never fabricated.
export function publishedUrlForTarget(
  platform: string,
  externalId: string | null | undefined,
  externalUrl?: string | null,
): string | null {
  if (platform === "instagram") {
    return externalUrl ?? null;
  }
  if (!externalId) return null;
  switch (platform) {
    case "youtube":
      return `https://www.youtube.com/watch?v=${encodeURIComponent(externalId)}`;
    case "x":
      return `https://x.com/i/web/status/${encodeURIComponent(externalId)}`;
    case "facebook":
      return `https://www.facebook.com/${encodeURIComponent(externalId)}`;
    default:
      return null;
  }
}
