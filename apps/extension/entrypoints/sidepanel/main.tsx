// Side panel — calendar + inbox summary + update status + settings
// (Phase 4, Prompt 4.4). Calendar/inbox read the extension's local
// drafts (demo data until the web app syncs); the update card shows the
// last version.json check from the background worker.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { browser } from "wxt/browser";
import {
  loadDrafts,
  loadSettings,
  saveSettings,
  type SharedDraft,
} from "../../src/lib/drafts";
import { checkForUpdates, DEFAULT_UPDATE_URL } from "../../src/lib/update-check";
import type { CheckedUpdate } from "@social-hub/update-client";
import "../../src/styles.css";

const APP_VERSION = "0.2.2";

interface LastCheck extends CheckedUpdate {
  url: string;
  at: string;
}

function SidePanel() {
  const [drafts, setDrafts] = useState<SharedDraft[]>([]);
  const [lastCheck, setLastCheck] = useState<LastCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [webAppUrl, setWebAppUrl] = useState("");
  const [updateUrl, setUpdateUrl] = useState("");
  const [settingsSaved, setSettingsSaved] = useState(false);

  const refresh = async () => {
    setDrafts(await loadDrafts());
    const data = await browser.storage.local.get("sh_last_update_check_v1");
    const saved = data["sh_last_update_check_v1"] as LastCheck | undefined;
    if (saved) setLastCheck(saved);
    const settings = await loadSettings();
    setWebAppUrl(settings.webAppUrl);
    setUpdateUrl(settings.updateUrl);
  };
  useEffect(() => {
    void refresh();
  }, []);

  const checkNow = async () => {
    setChecking(true);
    try {
      await checkForUpdates(APP_VERSION);
      await refresh();
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    await saveSettings({ webAppUrl: webAppUrl.trim(), updateUrl: updateUrl.trim() });
    setSettingsSaved(true);
    window.setTimeout(() => setSettingsSaved(false), 2500);
  };

  const today = new Date().toDateString();
  const todaysDrafts = drafts.filter((d) => new Date(d.createdAt).toDateString() === today);

  return (
    <div className="wrap wide">
      <h1>Social Hub</h1>
      <p className="sub">Calendar + inbox summary · version {APP_VERSION}</p>

      <h2 style={{ fontSize: 13 }}>Calendar — today</h2>
      <p className="note" style={{ marginTop: 4 }}>
        {todaysDrafts.length === 0
          ? "No drafts today."
          : `${todaysDrafts.length} draft(s) today:`}
      </p>
      {todaysDrafts.map((d) => (
        <div className="draft" key={d.id}>
          <p>{d.text}</p>
          <small>{d.platforms.join(", ") || "no platform"}</small>
        </div>
      ))}

      <h2 style={{ fontSize: 13, marginTop: 16 }}>Inbox summary</h2>
      <p className="note" style={{ marginTop: 4 }}>
        Inbox is empty — no comments or messages have arrived. (Live inbox
        needs the web app + connected accounts; the extension shows the
        summary only.)
      </p>

      <h2 style={{ fontSize: 13, marginTop: 16 }}>Updates</h2>
      {lastCheck ? (
        <p className="note" style={{ marginTop: 4 }}>
          {lastCheck.updateAvailable
            ? `${lastCheck.releases.length} new update(s) — latest ${lastCheck.latest ?? ""}.`
            : "Up to date."}{" "}
          Last checked {new Date(lastCheck.at).toLocaleString()} ({lastCheck.status}
          {lastCheck.fromCache ? ", cached" : ""}).
        </p>
      ) : (
        <p className="note" style={{ marginTop: 4 }}>
          No update check yet. Default source: <code>{DEFAULT_UPDATE_URL}</code> —{" "}
          <span className="badge">not live yet (no GitHub repo)</span>
        </p>
      )}
      <button type="button" className="btn ghost" disabled={checking} onClick={() => void checkNow()}>
        {checking ? "Checking…" : "Check for updates now"}
      </button>

      <h2 style={{ fontSize: 13, marginTop: 16 }}>Settings</h2>
      <label htmlFor="web-url">Web app URL</label>
      <input
        id="web-url"
        type="url"
        value={webAppUrl}
        onChange={(e) => setWebAppUrl(e.target.value)}
        placeholder="https://your-social-hub.app"
      />
      <label htmlFor="update-url">Update feed URL (optional override)</label>
      <input
        id="update-url"
        type="url"
        value={updateUrl}
        onChange={(e) => setUpdateUrl(e.target.value)}
        placeholder={DEFAULT_UPDATE_URL}
      />
      <button type="button" className="btn" style={{ marginTop: 10 }} onClick={() => void save()}>
        Save settings
      </button>
      {settingsSaved && <p className="ok">Settings saved ✓</p>}
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<SidePanel />);
