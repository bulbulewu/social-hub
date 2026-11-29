// Content script — Phase 4, Prompt 4.4.
//
// Adds a small floating "Share to Social Hub" button on any page the user
// is reading. On click it grabs the page title, URL, selected text and
// the main image (og:image, else the largest image on the page) and sends
// them to the background worker, which saves a draft.
//
// This is a helper for the user, not scraping: it only reads the page
// the user is already looking at, only when they press Share, and it
// never reads social feeds or sends anything to a server.
import { defineContentScript } from "wxt/utils/define-content-script";
import { browser } from "wxt/browser";

function mainImage(): string | undefined {
  const og = document.querySelector<HTMLMetaElement>('meta[property="og:image"]');
  if (og?.content) return og.content;
  let best: HTMLImageElement | null = null;
  let bestArea = 0;
  for (const img of document.querySelectorAll("img")) {
    const area = (img.naturalWidth || 0) * (img.naturalHeight || 0);
    if (area > bestArea && img.src) {
      bestArea = area;
      best = img;
    }
  }
  return best?.src;
}

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_idle",
  main() {
    if (document.getElementById("social-hub-share-btn")) return;
    const btn = document.createElement("button");
    btn.id = "social-hub-share-btn";
    btn.type = "button";
    btn.textContent = "Share to Social Hub";
    btn.title = "Save this page as a Social Hub draft";
    btn.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:2147483647;" +
      "background:#2563eb;color:#fff;border:none;border-radius:9999px;" +
      "padding:10px 16px;font:600 13px system-ui,sans-serif;cursor:pointer;" +
      "box-shadow:0 4px 14px rgba(0,0,0,.25);";
    btn.addEventListener("click", () => {
      const selection = window.getSelection()?.toString().trim() ?? "";
      void browser.runtime.sendMessage({
        type: "share-page",
        title: document.title,
        url: location.href,
        selectedText: selection || undefined,
        imageUrl: mainImage(),
      });
      btn.textContent = "Saved ✓";
      window.setTimeout(() => {
        btn.textContent = "Share to Social Hub";
      }, 2000);
    });
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.setAttribute("aria-label", "Hide the Social Hub share button");
    close.style.cssText =
      "position:fixed;right:16px;bottom:64px;z-index:2147483647;" +
      "width:24px;height:24px;border-radius:9999px;border:1px solid #cbd5e1;" +
      "background:#fff;color:#475569;cursor:pointer;font-size:11px;line-height:1;";
    close.addEventListener("click", () => {
      btn.remove();
      close.remove();
    });
    document.body.append(btn, close);
  },
});
