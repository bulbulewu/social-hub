// Android shell — Phase 4, Prompt 4.3 (Capacitor 8).
//
// Wraps apps/web. Plugins wired here:
//  - push notifications (FCM) — needs google-services.json from the
//    user's own Firebase project in android/app/ (none exists yet, so
//    push is wired but NOT live; registerPush() reports that clearly).
//  - local notifications — works offline, no keys needed.
//  - share-target — MainActivity forwards ACTION_SEND as a
//    'socialhub:shared-content' window event into the Composer.
//  - camera/gallery picker — Capacitor Camera plugin.
//  - App Links / deep link — MainActivity forwards VIEW intents as
//    'socialhub:deep-link', and Capacitor App fires 'appUrlOpen'.
//
// In-app update: if installed from the Play Store the store handles
// updates (Play In-App Updates API — no official Capacitor plugin
// exists, so the native Play Core wiring is a documented PC step, see
// docs/PROGRESS.md); otherwise the GitHub APK link from version.json
// is shown (via @social-hub/update-client).
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Camera, CameraResultType, CameraSource, type Photo } from "@capacitor/camera";
import {
  LocalNotifications,
  type LocalNotificationSchema,
} from "@capacitor/local-notifications";
import { PushNotifications } from "@capacitor/push-notifications";
import { UpdateClient, type UpdateSource } from "@social-hub/update-client";

export const PACKAGE_NAME = "@social-hub/android";
export const ANDROID_APP_ID = "com.socialhub.app";
export const DEEP_LINK_SCHEME = "socialhub";

export interface SharedContent {
  text?: string;
  imageUris?: string[];
}

export type SharedContentHandler = (content: SharedContent) => void;
export type DeepLinkHandler = (url: string) => void;

export function isAndroidNative(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

/** FCM push registration. Returns the device token, or null with a
 *  reason when push cannot work (no google-services.json yet, denied
 *  permission, or not running natively). Never throws. */
export async function registerPush(): Promise<{ token: string | null; reason: string | null }> {
  if (!isAndroidNative()) return { token: null, reason: "not-native" };
  try {
    const perm = await PushNotifications.requestPermissions();
    if (perm.receive !== "granted") return { token: null, reason: "permission-denied" };
    await PushNotifications.register();
    return await new Promise((resolve) => {
      const timeout = setTimeout(() => resolve({ token: null, reason: "no-fcm-config" }), 10_000);
      PushNotifications.addListener("registration", ({ value }) => {
        clearTimeout(timeout);
        resolve({ token: value, reason: null });
      });
      PushNotifications.addListener("registrationError", () => {
        clearTimeout(timeout);
        resolve({ token: null, reason: "registration-error" });
      });
    });
  } catch {
    // No google-services.json (no Firebase project yet) surfaces here.
    return { token: null, reason: "no-fcm-config" };
  }
}

export async function scheduleLocalNotification(
  notification: LocalNotificationSchema,
): Promise<boolean> {
  if (!isAndroidNative()) return false;
  try {
    const perm = await LocalNotifications.requestPermissions();
    if (perm.display !== "granted") return false;
    await LocalNotifications.schedule({ notifications: [notification] });
    return true;
  } catch {
    return false;
  }
}

/** Camera / gallery picker (photo for the Composer). */
export async function pickPhoto(): Promise<Photo | null> {
  try {
    return await Camera.getPhoto({
      quality: 90,
      allowEditing: false,
      resultType: CameraResultType.Uri,
      source: CameraSource.Prompt,
    });
  } catch {
    return null; // user cancelled or no camera — never throws
  }
}

/**
 * In-app update check. Play Store installs: the store owns updates
 * (see docs/PROGRESS.md — Play Core wiring is a PC step, no official
 * Capacitor plugin exists). Any other install: the GitHub APK link
 * from version.json is returned. Until a GitHub repo exists the local
 * (bundled) version.json is used, so apkUrl is undefined and the UI
 * must say the download is not published yet — never invent a link.
 */
export async function checkAndroidUpdate(
  currentVersion: string,
  opts: { installedFromPlayStore?: boolean; githubRepo?: string } = {},
): Promise<{
  updateAvailable: boolean;
  latest: string | null;
  apkUrl: string | undefined;
  viaPlayStore: boolean;
  source: string;
}> {
  const source: UpdateSource = opts.githubRepo
    ? { kind: "github", repo: opts.githubRepo }
    : { kind: "local" };
  const client = new UpdateClient({ currentVersion, source });
  const result = await client.check();
  const latest = result.releases[0];
  return {
    updateAvailable: result.updateAvailable,
    latest: result.latest,
    apkUrl: latest?.download?.android,
    viaPlayStore: opts.installedFromPlayStore ?? false,
    source: source.kind === "github" ? `github:${opts.githubRepo}` : "local-dev",
  };
}

export interface AndroidListeners {
  /** Stop all listeners registered by initAndroid(). */
  cleanup: () => void;
}

/**
 * Wire share-target, deep-link and push-received listeners. Returns a
 * cleanup function. Safe to call on the web too (no-ops there).
 */
export function initAndroid(handlers: {
  onSharedContent?: SharedContentHandler;
  onDeepLink?: DeepLinkHandler;
  onPushReceived?: (title: string, body: string) => void;
} = {}): AndroidListeners {
  const cleanups: Array<() => void> = [];

  if (typeof window !== "undefined") {
    const onShared = (e: Event) => {
      const detail = (e as CustomEvent<SharedContent>).detail;
      if (detail) handlers.onSharedContent?.(detail);
    };
    const onDeepLink = (e: Event) => {
      const detail = (e as CustomEvent<{ url: string }>).detail;
      if (detail?.url) handlers.onDeepLink?.(detail.url);
    };
    window.addEventListener("socialhub:shared-content", onShared);
    window.addEventListener("socialhub:deep-link", onDeepLink);
    cleanups.push(() => {
      window.removeEventListener("socialhub:shared-content", onShared);
      window.removeEventListener("socialhub:deep-link", onDeepLink);
    });
  }

  if (isAndroidNative()) {
    void App.addListener("appUrlOpen", (data) => {
      if (data.url) handlers.onDeepLink?.(data.url);
    }).then((handle) => cleanups.push(() => void handle.remove()));
    void PushNotifications.addListener("pushNotificationReceived", (n) => {
      handlers.onPushReceived?.(n.title ?? "", n.body ?? "");
    }).then((handle) => cleanups.push(() => void handle.remove()));
  }

  return { cleanup: () => cleanups.forEach((fn) => fn()) };
}

export default PACKAGE_NAME;
