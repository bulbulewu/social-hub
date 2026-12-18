// Popup — quick composer (Phase 4, Prompt 4.4).
// Write a post, pick platforms, save as a draft (stored locally in the
// extension). Auth reuses the web Supabase session when keys exist;
// without keys the extension is in demo mode (local drafts only).
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { browser } from "wxt/browser";
import { deleteDraft, loadDrafts, loadSettings, saveDraft, type SharedDraft } from "../../src/lib/drafts";
import { appMode } from "../../src/lib/auth";
import "../../src/styles.css";

// All 18 platforms (Blogger added in the 2026-12-18 audit — it was
// missing, so popup drafts could never target a connected blog). The original 6 keep their exact
// behaviour (toggle into the draft's platform list). Reddit is shown
// but DISABLED — Reddit closed new public Data API requests on
// 2026-10-31, so the Reddit adapter stays demo-only and a popup
// draft must never target it. (The extension has no i18n bundle —
// like the rest of this popup, the note below stays in English;
// the web app's Bangla/English strings live in apps/web/src/i18n.)
const PLATFORMS = [
  "facebook",
  "instagram",
  "youtube",
  "tiktok",
  "x",
  "linkedin",
  "pinterest",
  "threads",
  "bluesky",
  "google_business",
  "telegram",
  "tumblr",
  "vk",
  "mastodon",
  "vimeo",
  "woocommerce",
  "blogger",
] as const;

/** Shown, but never selectable. */
const UNAVAILABLE_PLATFORMS = ["reddit"] as const;

function Popup() {
  const [text, setText] = useState("");
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<SharedDraft[]>([]);
  const [saved, setSaved] = useState(false);
  const [webAppUrl, setWebAppUrl] = useState("");

  const refresh = async () => setDrafts(await loadDrafts());
  useEffect(() => {
    void refresh();
    void loadSettings().then((s) => setWebAppUrl(s.webAppUrl));
  }, []);

  const toggle = (p: string) =>
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  const save = async () => {
    if (!text.trim()) return;
    await saveDraft({ text: text.trim(), platforms, source: "popup" });
    setText("");
    setPlatforms([]);
    setSaved(true);
    await refresh();
    window.setTimeout(() => setSaved(false), 2500);
  };

  return (
    <div className="wrap">
      <h1>Social Hub — Quick composer</h1>
      <p className="sub">
        {appMode === "demo"
          ? "Demo mode — drafts stay in this browser until Supabase keys are added."
          : "Signed in — drafts sync with the web app."}
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Write your post…"
        aria-label="Post text"
      />
      <div className="chips" role="group" aria-label="Platforms">
        {PLATFORMS.map((p) => (
          <button
            key={p}
            type="button"
            className="chip"
            aria-pressed={platforms.includes(p)}
            onClick={() => toggle(p)}
          >
            {p}
          </button>
        ))}
        {UNAVAILABLE_PLATFORMS.map((p) => (
          <button
            key={p}
            type="button"
            className="chip"
            disabled
            aria-disabled="true"
            title="Reddit is not available — its Data API closed to new requests, so this app never posts there."
          >
            {p} (unavailable)
          </button>
        ))}
      </div>
      <p className="note">Reddit is unavailable — its Data API closed to new requests (Oct 31, 2026).</p>
      <button type="button" className="btn" disabled={!text.trim()} onClick={() => void save()}>
        Save draft
      </button>
      {saved && <p className="ok">Draft saved ✓</p>}
      {webAppUrl ? (
        <button
          type="button"
          className="btn ghost"
          style={{ marginTop: 8 }}
          onClick={() => void browser.tabs.create({ url: webAppUrl })}
        >
          Open Social Hub web app ↗
        </button>
      ) : (
        <p className="note">
          No web app URL set yet — set it in the side panel once the web app is hosted.
        </p>
      )}
      <h2 style={{ fontSize: 13, margin: "14px 0 0" }}>Recent drafts ({drafts.length})</h2>
      {drafts.slice(0, 5).map((d) => (
        <div className="draft" key={d.id}>
          <p>{d.text}</p>
          <small>
            {d.platforms.join(", ") || "no platform"} · {new Date(d.createdAt).toLocaleString()} · {d.source}
          </small>
          <div>
            <button type="button" className="chip" onClick={() => void deleteDraft(d.id).then(refresh)}>
              Delete
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Popup />);
