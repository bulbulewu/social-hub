// Clipboard helper for the Creative Studio "Copy prompt" action
// (used by the Google Flow shortcut: the user copies their prompt
// and pastes it into Flow in a new tab).
// Tries the async Clipboard API first, falls back to a hidden
// textarea + document.execCommand("copy") for older browsers.
// Returns true when the text was copied, false otherwise — the
// caller shows a "copy it manually" hint on false. Pure logic
// with globals read at call time, so it is unit-testable with
// stubbed navigator/document.
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  try {
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the execCommand fallback below.
  }
  try {
    const doc = (globalThis as { document?: Document }).document;
    if (!doc) return false;
    const textarea = doc.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    doc.body.appendChild(textarea);
    textarea.select();
    const ok = doc.execCommand("copy");
    doc.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
