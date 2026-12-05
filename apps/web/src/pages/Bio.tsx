// Bio Pages + blog publishing (Phase 9, Prompt 9.2).
//
// Bio page: drag-and-drop link builder (HTML5 DnD), live preview,
// static HTML download (deploy to Cloudflare Pages under the user's
// own subdomain — no hosted Social Hub bio service exists), local
// click counters (demo: this browser only), QR code (PNG/SVG) for
// the page URL.
//
// Blog: the latest Composer draft can be posted as an article —
// WordPress (REST + application password), Blogger (own OAuth
// token), Medium (Markdown export only — no live Medium publish is
// faked). Without a site/key every provider returns a labelled demo
// result; nothing is really published.
import { useEffect, useMemo, useState } from "react";
import { BloggerProvider, MediumExport, WordPressProvider } from "@social-hub/providers";
import { qrPngDataUrl, qrSvg, totalBioClicks } from "@social-hub/core";
import { useSettings } from "../lib/settings";
import { useAuth } from "../lib/auth";
import { usePosts } from "../lib/posts";
import {
  addBioLink,
  downloadTextFile,
  loadBioPage,
  moveBioLink,
  recordBioClick,
  removeBioLink,
  renderBioHtml,
  saveBioPage,
  toggleBioLink,
} from "../lib/bio";

type BlogProviderId = "wordpress" | "blogger" | "medium";

export function BioPage() {
  const { strings } = useSettings();
  const { currentWorkspace } = useAuth();
  const { posts } = usePosts();
  const workspaceId = currentWorkspace?.id ?? "demo";
  const [page, setPage] = useState(() => loadBioPage(workspaceId));
  // Reload the bio page whenever the current workspace changes —
  // the initial state above only knows the workspace active at
  // mount; without this, edits after a switch would save into the
  // previous workspace's page.
  useEffect(() => {
    setPage(loadBioPage(workspaceId));
  }, [workspaceId]);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pageUrl, setPageUrl] = useState("");
  const [qrPng, setQrPng] = useState("");
  const [qrSvgText, setQrSvgText] = useState("");
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const update = (next: typeof page) => {
    setPage(next);
    saveBioPage(next);
  };

  const addLink = () => {
    const res = addBioLink(page, label, url);
    if ("error" in res) {
      setError(strings.bio.invalidLink);
      return;
    }
    update(res.page);
    setLabel("");
    setUrl("");
    setError("");
  };

  const downloadHtml = () => {
    downloadTextFile("bio-page.html", renderBioHtml(page), "text/html");
    setNotice(strings.bio.htmlDownloaded);
  };

  const makeQr = async () => {
    if (!pageUrl.trim()) {
      setError(strings.bio.qrNeedUrl);
      return;
    }
    setError("");
    setQrPng(await qrPngDataUrl(pageUrl.trim()));
    setQrSvgText(await qrSvg(pageUrl.trim()));
  };

  // -- Blog publishing -----------------------------------------------------
  const latestDraft = useMemo(
    () => posts.filter((p) => p.status === "draft").sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0],
    [posts],
  );
  const [blogProvider, setBlogProvider] = useState<BlogProviderId>("wordpress");
  const [siteUrl, setSiteUrl] = useState("");
  const [wpUser, setWpUser] = useState("");
  const [wpPass, setWpPass] = useState("");
  const [blogId, setBlogId] = useState("");
  const [blogToken, setBlogToken] = useState("");
  const [blogResult, setBlogResult] = useState("");
  const [blogBusy, setBlogBusy] = useState(false);
  const [mediumExport, setMediumExport] = useState("");

  const publishBlog = async () => {
    if (!latestDraft) {
      setBlogResult(strings.blog.needArticle);
      return;
    }
    setBlogBusy(true);
    setBlogResult("");
    setMediumExport("");
    try {
      const article = {
        title: latestDraft.body.split("\n")[0]?.slice(0, 120) || "Untitled",
        body: latestDraft.body,
        tags: ["social-hub"],
        status: "draft" as const,
      };
      if (blogProvider === "wordpress") {
        const wp = new WordPressProvider(siteUrl || "https://example.com", {
          username: wpUser || undefined,
          appPassword: wpPass || undefined,
        });
        const res = await wp.publish(article);
        setBlogResult(
          res.ok
            ? res.demo
              ? `${strings.blog.demoResult} (${res.url ?? ""})`
              : `${strings.blog.published} ${res.url ?? ""}`
            : (res.error ?? ""),
        );
      } else if (blogProvider === "blogger") {
        const blogger = new BloggerProvider(blogId || "demo", {
          accessToken: blogToken || undefined,
        });
        const res = await blogger.publish(article);
        setBlogResult(
          res.ok
            ? res.demo
              ? `${strings.blog.demoResult} (${res.url ?? ""})`
              : `${strings.blog.published} ${res.url ?? ""}`
            : (res.error ?? ""),
        );
      } else {
        const medium = new MediumExport();
        const res = await medium.publish(article);
        if (res.ok && res.exportText) {
          setMediumExport(res.exportText);
          setBlogResult(strings.blog.exportOnly);
        } else {
          setBlogResult(res.error ?? "");
        }
      }
    } finally {
      setBlogBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.bio.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.bio.subtitle}</p>
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{strings.bio.demoNote}</p>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.bio.preview}</h2>
        <div className="mx-auto mt-3 max-w-sm rounded-2xl p-5 text-center" style={{ background: page.theme.background, color: page.theme.text }}>
          <h3 className="text-xl font-bold">{page.title || "My links"}</h3>
          {page.bio && <p className="mt-1 text-sm opacity-85">{page.bio}</p>}
          <div className="mt-4 space-y-2">
            {page.links.filter((l) => l.enabled).map((l) => (
              <a
                key={l.id}
                href={l.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => update(recordBioClick(page, l.id))}
                className="block rounded-xl px-4 py-3 text-sm font-semibold text-white"
                style={{ background: page.theme.accent }}
              >
                {l.label} · {page.clicks[l.id] ?? 0} {strings.bio.clicks}
              </a>
            ))}
          </div>
          <p className="mt-4 text-xs opacity-60">
            {strings.bio.totalClicks}: {totalBioClicks(page)}
          </p>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.bio.links}</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">{strings.bio.dragHint}</p>
        <div className="mt-3 space-y-2">
          <input
            value={page.title}
            onChange={(e) => update({ ...page, title: e.target.value })}
            placeholder={strings.bio.pageTitle}
            aria-label={strings.bio.pageTitle}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <input
            value={page.bio}
            onChange={(e) => update({ ...page, bio: e.target.value })}
            placeholder={strings.bio.pageBio}
            aria-label={strings.bio.pageBio}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <div className="flex flex-wrap gap-2">
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={strings.bio.linkLabel}
              aria-label={strings.bio.linkLabel}
              className="min-w-40 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={strings.bio.linkUrl}
              aria-label={strings.bio.linkUrl}
              className="min-w-52 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={addLink}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              {strings.bio.addLink}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">{error}</p>
          )}
          <ul className="space-y-2">
            {page.links.map((l, i) => (
              <li
                key={l.id}
                draggable
                onDragStart={() => setDragIndex(i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIndex !== null) update(moveBioLink(page, dragIndex, i));
                  setDragIndex(null);
                }}
                className="flex cursor-grab flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
              >
                <span className="flex-1 text-slate-800 dark:text-slate-100">
                  {l.label} — <span className="text-slate-500 dark:text-slate-400">{l.url}</span>
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {page.clicks[l.id] ?? 0} {strings.bio.clicks}
                </span>
                <button type="button" onClick={() => update(toggleBioLink(page, l.id))} className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-600">
                  {l.enabled ? "✓" : "✕"}
                </button>
                <button type="button" onClick={() => update(removeBioLink(page, l.id))} className="rounded border border-slate-300 px-2 py-1 text-xs text-red-700 dark:border-slate-600 dark:text-red-300">
                  ✕
                </button>
              </li>
            ))}
          </ul>
          {page.links.length === 0 && <p className="text-sm text-slate-500 dark:text-slate-400">{strings.bio.noLinks}</p>}
          <button
            type="button"
            onClick={downloadHtml}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.bio.downloadHtml}
          </button>
          {notice && <p className="text-sm text-slate-600 dark:text-slate-300">{notice}</p>}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.bio.qrTitle}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.bio.qrNote}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            value={pageUrl}
            onChange={(e) => setPageUrl(e.target.value)}
            placeholder={strings.bio.pageUrlPlaceholder}
            aria-label={strings.bio.pageUrl}
            className="min-w-52 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <button
            type="button"
            onClick={() => void makeQr()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.bio.qrTitle}
          </button>
        </div>
        {qrPng && (
          <div className="mt-3 flex flex-wrap items-start gap-3">
            <img src={qrPng} alt="QR code" className="h-40 w-40 rounded-lg border border-slate-200 dark:border-slate-700" />
            <div className="flex flex-col gap-2">
              <a href={qrPng} download="bio-qr.png" className="rounded-lg bg-blue-600 px-4 py-2 text-center text-sm font-medium text-white hover:bg-blue-700">
                {strings.bio.downloadPng}
              </a>
              {qrSvgText && (
                <button
                  type="button"
                  onClick={() => downloadTextFile("bio-qr.svg", qrSvgText, "image/svg+xml")}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600"
                >
                  {strings.bio.downloadSvg}
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.blog.title}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.blog.subtitle}</p>
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{strings.blog.noKeyNote}</p>
        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
          {latestDraft ? `“${latestDraft.body.split("\n")[0]?.slice(0, 80)}…”` : strings.blog.needArticle}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {(["wordpress", "blogger", "medium"] as BlogProviderId[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setBlogProvider(p)}
              aria-pressed={blogProvider === p}
              className={`rounded-full border px-3 py-1.5 text-xs ${blogProvider === p ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 dark:border-slate-600"}`}
            >
              {strings.blog[p]}
            </button>
          ))}
        </div>
        <div className="mt-3 space-y-2">
          {blogProvider === "wordpress" && (
            <>
              <input value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} placeholder={strings.blog.siteUrl} aria-label={strings.blog.siteUrl} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
              <input value={wpUser} onChange={(e) => setWpUser(e.target.value)} placeholder={strings.blog.username} aria-label={strings.blog.username} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
              <input value={wpPass} onChange={(e) => setWpPass(e.target.value)} type="password" placeholder={strings.blog.appPassword} aria-label={strings.blog.appPassword} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
            </>
          )}
          {blogProvider === "blogger" && (
            <>
              <input value={blogId} onChange={(e) => setBlogId(e.target.value)} placeholder={strings.blog.blogId} aria-label={strings.blog.blogId} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
              <input value={blogToken} onChange={(e) => setBlogToken(e.target.value)} type="password" placeholder={strings.blog.accessToken} aria-label={strings.blog.accessToken} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
            </>
          )}
          <button
            type="button"
            disabled={blogBusy || !latestDraft}
            onClick={() => void publishBlog()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {blogBusy ? strings.common.loading : strings.blog.publishDraft}
          </button>
          {blogResult && <p className="text-sm text-slate-700 dark:text-slate-200">{blogResult}</p>}
          {mediumExport && (
            <button
              type="button"
              onClick={() => downloadTextFile("medium-export.md", mediumExport, "text/markdown")}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600"
            >
              {strings.blog.downloadMarkdown}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
