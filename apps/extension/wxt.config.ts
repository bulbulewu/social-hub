import { defineConfig } from "wxt";

// WXT (Manifest V3) config — Phase 4, Prompt 4.4.
// Chrome + Edge + Firefox from one codebase.
//
// Permissions are minimal on purpose: storage (drafts + settings),
// activeTab (read the current page for Share), contextMenus (Share
// menu), alarms (poll version.json), notifications (new version /
// platform-change alerts). No host access to social feeds, no remote
// code, no scraping — the content script only reads the page the user
// is on when they press Share.
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  // Auto-imports off: every import in this project is explicit. Leaving
  // them on made WXT inject `storage` (wxt/utils/storage) into the
  // bundled @social-hub/update-client, which Rolldown cannot resolve.
  imports: false,
  manifest: {
    name: "Social Hub — Share & Schedule",
    description:
      "Quick composer for Social Hub: share any page, schedule posts, and get notified about app updates and platform API changes.",
    version: "0.2.7",
    default_locale: "en",
    permissions: ["storage", "activeTab", "contextMenus", "alarms", "notifications"],
    host_permissions: ["https://raw.githubusercontent.com/*"],
    icons: { "16": "icon-16.png", "48": "icon-48.png", "128": "icon-128.png" },
    action: {
      default_title: "Social Hub",
      default_popup: "popup.html",
    },
    side_panel: {
      default_path: "sidepanel.html",
    },
    browser_specific_settings: {
      // Firefox add-on id. The .example domain is a placeholder until
      // the project owns a real domain — replace before store submission.
      gecko: { id: "social-hub@socialhub.example" },
    },
  },
});
