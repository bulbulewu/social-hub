// Desktop shell — Phase 4, Prompt 4.2 (Tauri 2).
//
// The real shell is Rust in src-tauri/ (main.rs + tauri.conf.json): it
// loads apps/web, adds a system tray, native notifications, a
// single-instance lock, an auto-start option, the socialhub:// deep link
// for OAuth callbacks, and the Tauri updater pointed at GitHub Releases.
//
// HONESTY: no GitHub repo exists yet and no updater signing key has been
// generated. The updater endpoint below uses the placeholder OWNER and
// the pubkey in tauri.conf.json is REPLACE_WITH_TAURI_UPDATER_PUBLIC_KEY
// — both must be replaced on the PC that creates the repo + key (see
// docs/PROGRESS.md Phase 4 for the exact steps). Nothing here claims an
// update channel is live.

export const PACKAGE_NAME = "@social-hub/desktop";

/** Deep-link scheme for OAuth callbacks, e.g. socialhub://auth?code=… */
export const DEEP_LINK_SCHEME = "socialhub";
export const OAUTH_CALLBACK_URL = "socialhub://auth";

/** Updater endpoint pattern (Tauri plugin-updater, latest.json).
 *  OWNER is a placeholder until the GitHub repo exists. */
export const UPDATER_ENDPOINT_TEMPLATE =
  "https://github.com/OWNER/social-hub/releases/latest/download/latest.json";

export const DESKTOP_CONFIG = {
  productName: "Social Hub",
  identifier: "com.socialhub.app",
  version: "0.2.9",
  frontendDist: "../../apps/web/dist",
  deepLinkScheme: DEEP_LINK_SCHEME,
  oauthCallbackUrl: OAUTH_CALLBACK_URL,
  singleInstance: true,
  autoStart: false, // user opt-in from the tray menu
  systemTray: true,
  nativeNotifications: true,
  updaterEndpointTemplate: UPDATER_ENDPOINT_TEMPLATE,
  updaterPubkeyConfigured: false, // set to true once a real key is generated
} as const;

export default PACKAGE_NAME;
