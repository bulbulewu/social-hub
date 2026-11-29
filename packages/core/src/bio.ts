// Bio Pages (link-in-bio) — Phase 9, Prompt 9.2.
//
// A bio page is a small ordered list of links with a theme. The app
// lets the user drag-and-drop to reorder (moveLink is the pure
// operation the UI calls); publishing produces a STATIC HTML file the
// user can deploy to Cloudflare Pages under their own subdomain —
// there is no hosted Social Hub bio service, so no account or
// subdomain is invented here. Click counters are LOCAL in demo mode
// (recordClick updates the in-app counter); the static file itself
// cannot count clicks without a server, and it does not phone home.
// The HTML is fully escaped — a link label/URL can never inject markup.

export interface BioLink {
  id: string;
  label: string;
  url: string;
  enabled: boolean;
}

export interface BioTheme {
  background: string;
  text: string;
  accent: string;
}

export interface BioPage {
  id: string;
  workspaceId: string;
  title: string;
  bio: string;
  avatarUrl?: string;
  theme: BioTheme;
  links: BioLink[];
  /** Local click counts (demo mode: in-app only, see header). */
  clicks: Record<string, number>;
  updatedAt: string;
}

export const DEFAULT_BIO_THEME: BioTheme = {
  background: "#0f172a",
  text: "#f8fafc",
  accent: "#2563eb",
};

export function createBioPage(workspaceId: string, title: string): BioPage {
  return {
    id: `bio_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    workspaceId,
    title: title.trim() || "My links",
    bio: "",
    theme: { ...DEFAULT_BIO_THEME },
    links: [],
    clicks: {},
    updatedAt: new Date().toISOString(),
  };
}

export function validateBioLink(label: string, url: string): string | null {
  if (!label.trim()) return "label is required";
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return "url must be a valid http(s) URL";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    return "url must be a valid http(s) URL";
  return null;
}

export function addBioLink(
  page: BioPage,
  label: string,
  url: string,
): { page: BioPage } | { error: string } {
  const problem = validateBioLink(label, url);
  if (problem) return { error: problem };
  const link: BioLink = {
    id: `link_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    label: label.trim(),
    url: url.trim(),
    enabled: true,
  };
  return {
    page: { ...page, links: [...page.links, link], updatedAt: new Date().toISOString() },
  };
}

/** Drag-and-drop reorder: move the link at `from` to index `to` (clamped). */
export function moveBioLink(page: BioPage, from: number, to: number): BioPage {
  if (from < 0 || from >= page.links.length) return page;
  const clampedTo = Math.max(0, Math.min(to, page.links.length - 1));
  if (from === clampedTo) return page;
  const links = [...page.links];
  const [moved] = links.splice(from, 1);
  if (!moved) return page;
  links.splice(clampedTo, 0, moved);
  return { ...page, links, updatedAt: new Date().toISOString() };
}

export function toggleBioLink(page: BioPage, linkId: string): BioPage {
  return {
    ...page,
    links: page.links.map((l) => (l.id === linkId ? { ...l, enabled: !l.enabled } : l)),
    updatedAt: new Date().toISOString(),
  };
}

export function removeBioLink(page: BioPage, linkId: string): BioPage {
  const clicks = { ...page.clicks };
  delete clicks[linkId];
  return {
    ...page,
    links: page.links.filter((l) => l.id !== linkId),
    clicks,
    updatedAt: new Date().toISOString(),
  };
}

/** Local click counter (demo mode). Returns a new page; never negative. */
export function recordBioClick(page: BioPage, linkId: string): BioPage {
  if (!page.links.some((l) => l.id === linkId)) return page;
  return {
    ...page,
    clicks: { ...page.clicks, [linkId]: (page.clicks[linkId] ?? 0) + 1 },
  };
}

export function totalBioClicks(page: BioPage): number {
  return Object.values(page.clicks).reduce((s, n) => s + n, 0);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/`/g, "&#96;");
}

/**
 * Render the bio page as a standalone static HTML file. Only enabled
 * links are included. The file has no scripts and no tracking — it is
 * safe to host on Cloudflare Pages, GitHub Pages or any static host.
 */
export function renderBioHtml(page: BioPage): string {
  const links = page.links
    .filter((l) => l.enabled)
    .map(
      (l) =>
        `    <a class="link" href="${escapeAttr(l.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label)}</a>`,
    )
    .join("\n");
  const avatar = page.avatarUrl
    ? `    <img class="avatar" src="${escapeAttr(page.avatarUrl)}" alt="" />\n`
    : "";
  const bio = page.bio.trim()
    ? `    <p class="bio">${escapeHtml(page.bio.trim())}</p>\n`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(page.title)}</title>
<style>
body { margin: 0; font-family: system-ui, sans-serif; background: ${escapeAttr(page.theme.background)}; color: ${escapeAttr(page.theme.text)}; }
main { max-width: 480px; margin: 0 auto; padding: 48px 20px; text-align: center; }
.avatar { width: 96px; height: 96px; border-radius: 50%; object-fit: cover; }
h1 { font-size: 24px; margin: 16px 0 8px; }
.bio { opacity: 0.85; margin: 0 0 24px; }
.link { display: block; margin: 12px 0; padding: 14px; border-radius: 12px; background: ${escapeAttr(page.theme.accent)}; color: #fff; text-decoration: none; font-weight: 600; }
footer { margin-top: 32px; font-size: 12px; opacity: 0.6; }
</style>
</head>
<body>
<main>
${avatar}    <h1>${escapeHtml(page.title)}</h1>
${bio}${links}
    <footer>Made with Social Hub (link-in-bio)</footer>
</main>
</body>
</html>
`;
}
