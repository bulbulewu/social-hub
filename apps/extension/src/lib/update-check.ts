// Update polling for the extension — Phase 4, Prompt 4.4.
//
// Uses @social-hub/update-client (same semver logic as the web app) and
// chrome.alarms (6-hour poll). The default URL is the GitHub raw URL
// pattern with the placeholder OWNER — there is NO GitHub repo yet, so
// until one exists the check fails gracefully (status "error", no badge,
// no notification) and the UI says the update channel is not live yet.
// A custom update URL can be set in the side panel settings.
import { browser } from "wxt/browser";
import {
  githubVersionUrl,
  UpdateClient,
  type CheckedUpdate,
} from "@social-hub/update-client";

/** Placeholder repo — replace OWNER once the GitHub repo exists. */
export const DEFAULT_UPDATE_URL = githubVersionUrl("OWNER/social-hub");

export const UPDATE_CHECK_ALARM = "social-hub-update-check";
export const UPDATE_POLL_MINUTES = 360; // 6 hours, same as the web app

export async function resolveUpdateUrl(): Promise<string> {
  try {
    const data = await browser.storage.local.get("sh_ext_settings_v1");
    const saved = data["sh_ext_settings_v1"] as { updateUrl?: string } | undefined;
    if (saved?.updateUrl?.trim()) return saved.updateUrl.trim();
  } catch {
    // fall through to the default
  }
  return DEFAULT_UPDATE_URL;
}

export async function checkForUpdates(
  currentVersion: string,
): Promise<CheckedUpdate & { url: string }> {
  const url = await resolveUpdateUrl();
  const client = new UpdateClient({ currentVersion, source: { kind: "url", url } });
  const result = await client.check();
  try {
    await browser.storage.local.set({ sh_last_update_check_v1: { ...result, url, at: new Date().toISOString() } });
  } catch {
    // Storage failure must not break the check.
  }
  return { ...result, url };
}

/** Badge + notification for a real new version / platform-change. */
export async function announceUpdate(result: CheckedUpdate): Promise<void> {
  if (!result.updateAvailable) {
    await browser.action.setBadgeText({ text: "" });
    return;
  }
  const count = String(result.releases.length);
  await browser.action.setBadgeText({ text: count });
  await browser.action.setBadgeBackgroundColor({ color: "#dc2626" });
  const platformChange = result.releases.find((r) => r.type === "platform-change");
  const first = platformChange ?? result.releases[0];
  if (!first) return;
  const title = platformChange
    ? `Platform change: ${first.version}`
    : `Social Hub ${first.version} is available`;
  await browser.notifications.create("social-hub-update", {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icon-128.png"),
    title,
    message:
      first.severity === "required"
        ? "Required update — posting on an affected platform may stop working. Open the Updates page."
        : "A new Social Hub version is available. Open the Updates page to see what changed.",
  });
}
