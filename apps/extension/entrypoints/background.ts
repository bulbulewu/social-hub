// Background service worker — Phase 4, Prompt 4.4.
//
//  - chrome.alarms polls version.json every 6 hours; a new version or
//    platform-change sets the action badge + a notification.
//  - Context menu "Share to Social Hub" (page / selection / image / link)
//    saves a draft from the current page.
//  - Receives share payloads from the content script and saves them as
//    drafts the popup / side panel can open.
import { defineBackground } from "wxt/utils/define-background";
import { browser } from "wxt/browser";
import { saveDraft } from "../src/lib/drafts";
import {
  announceUpdate,
  checkForUpdates,
  UPDATE_CHECK_ALARM,
  UPDATE_POLL_MINUTES,
} from "../src/lib/update-check";

const APP_VERSION = "0.2.8";
const MENU_ID = "social-hub-share";

interface SharePayload {
  type: "share-page";
  title?: string;
  url?: string;
  selectedText?: string;
  imageUrl?: string;
}

async function shareCurrentTab(info?: {
  selectionText?: string;
  srcUrl?: string;
  linkUrl?: string;
  pageUrl?: string;
}): Promise<void> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const url = info?.linkUrl ?? info?.pageUrl ?? tab?.url ?? "";
  const title = tab?.title ?? url;
  const text = info?.selectionText ?? "";
  await saveDraft({
    text: text ? `${text}\n${url}` : `${title}\n${url}`,
    title,
    url,
    imageUrl: info?.srcUrl,
    platforms: [],
    source: "context-menu",
  });
  await browser.notifications.create("social-hub-shared", {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icon-128.png"),
    title: "Saved to Social Hub",
    message: "The page was saved as a draft. Open the popup to schedule it.",
  });
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    void browser.contextMenus.create({
      id: MENU_ID,
      title: "Share to Social Hub",
      contexts: ["page", "selection", "image", "link"],
    });
    void browser.alarms.create(UPDATE_CHECK_ALARM, {
      periodInMinutes: UPDATE_POLL_MINUTES,
    });
    void checkForUpdates(APP_VERSION).then(announceUpdate).catch(() => undefined);
  });

  browser.contextMenus.onClicked.addListener((info) => {
    if (info.menuItemId !== MENU_ID) return;
    void shareCurrentTab(info).catch(() => undefined);
  });

  browser.runtime.onMessage.addListener((message) => {
    const msg = message as SharePayload | undefined;
    if (msg?.type !== "share-page") return;
    void saveDraft({
      text: msg.selectedText ? `${msg.selectedText}\n${msg.url ?? ""}` : `${msg.title ?? ""}\n${msg.url ?? ""}`,
      title: msg.title,
      url: msg.url,
      imageUrl: msg.imageUrl,
      platforms: [],
      source: "content-script",
    }).then(async () => {
      await browser.notifications.create("social-hub-shared", {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icon-128.png"),
        title: "Saved to Social Hub",
        message: "The page was saved as a draft. Open the popup to schedule it.",
      });
    });
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== UPDATE_CHECK_ALARM) return;
    void checkForUpdates(APP_VERSION).then(announceUpdate).catch(() => undefined);
  });

  browser.notifications.onClicked.addListener((id) => {
    if (id === "social-hub-update") {
      void browser.sidePanel.open({ windowId: browser.windows.WINDOW_ID_CURRENT }).catch(() => undefined);
    }
  });
});
