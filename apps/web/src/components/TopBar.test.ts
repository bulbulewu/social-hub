// TopBar mobile layout (v0.2.5) — at 360–390px the header language toggle
// was squeezed to ~2px wide (invisible, buttons spilling past the viewport
// edge) and the brand collapsed to 0px, while the workspace switcher could
// not shrink below its longest word — on a narrower phone viewport the
// header forced the whole document sideways and every card was clipped on
// the left. These tests render the header to static HTML (no DOM/layout
// engine in vitest's node environment) and pin the classes that keep it
// inside the viewport; the real layout proof is the headless-Chrome
// measurement at 360px/390px recorded in docs/PROGRESS.md.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/auth", () => ({
  useAuth: () =>
    ({
      user: { displayName: "ডেমো ব্যবহারকারী", email: "demo@socialhub.app" },
      workspaces: [{ id: "ws1", name: "Test Workspace", role: "owner" }],
      currentWorkspace: { id: "ws1", name: "Test Workspace", role: "owner" },
      switchWorkspace: vi.fn(),
      createWorkspace: vi.fn(),
      renameWorkspace: vi.fn(),
      deleteWorkspace: vi.fn(),
      signOut: vi.fn(),
      mode: "live",
    }) as never,
}));
vi.mock("../lib/settings", async () => {
  const { bn } = await import("../i18n/bn");
  return {
    useSettings: () =>
      ({
        strings: bn,
        lang: "bn",
        setLang: vi.fn(),
        theme: "light",
        toggleTheme: vi.fn(),
      }) as never,
  };
});
vi.mock("../lib/branding", () => ({
  useBranding: () =>
    ({
      effective: { appName: "Social Hub", logoDataUrl: null, isCustom: false },
    }) as never,
}));
vi.mock("../lib/updates", () => ({
  useUpdates: () => ({ result: null }) as never,
}));

import { TopBar } from "./TopBar";

function renderHeader(): string {
  return renderToStaticMarkup(
    createElement(TopBar, { onMenu: () => {}, onCreateWorkspace: () => {} }),
  );
}

function classOf(html: string, pattern: RegExp): string {
  const m = html.match(pattern);
  expect(m, `expected an element matching ${pattern}`).not.toBeNull();
  return m?.[1] ?? "";
}

describe("TopBar mobile layout (v0.2.5)", () => {
  it("hides the header language toggle on phones (Settings carries the same control)", () => {
    const html = renderHeader();
    const cls = classOf(html, /class="([^"]*)" role="group"/);
    expect(cls.split(" ")).toContain("hidden");
    expect(cls.split(" ")).toContain("sm:flex");
    expect(cls.split(" ")).toContain("shrink-0");
    expect(cls.split(" ")[0]).not.toBe("flex");
  });

  it("lets the workspace switcher shrink with an ellipsis instead of forcing the header wider", () => {
    const html = renderHeader();
    const buttonCls = classOf(html, /aria-haspopup="listbox"[^>]*class="([^"]*)"/);
    expect(buttonCls.split(" ")).toContain("min-w-0");
    const nameCls = classOf(html, /<span class="([^"]*)">Test Workspace<\/span>/);
    expect(nameCls.split(" ")).toContain("min-w-0");
    expect(nameCls.split(" ")).toContain("max-w-40");
    expect(nameCls.split(" ")).toContain("truncate");
  });

  it("keeps the brand text truncatable (it collapsed to 0px before)", () => {
    const html = renderHeader();
    const brandCls = classOf(html, /<span class="([^"]*)">Social Hub<\/span>/);
    expect(brandCls.split(" ")).toContain("truncate");
  });

  it("constrains both header dropdowns to the viewport width", () => {
    // The dropdowns only render when open, so their classes are pinned
    // from the component source instead of the default render.
    const src = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf-8");
    const hits = src.match(/w-72 max-w-\[calc\(100vw-2rem\)\]/g) ?? [];
    expect(hits.length).toBe(2);
  });
});

describe("TopBar workspace switcher count + limit (Phase A Workstream 2)", () => {
  it('shows the workspace count in the switcher button ("1 / 101" with one workspace)', () => {
    const html = renderHeader();
    expect(html).toContain("1 / 101");
  });

  it("imports MAX_WORKSPACES instead of hardcoding 101 in the UI", () => {
    const src = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf-8");
    expect(src).toContain("MAX_WORKSPACES");
    expect(src).not.toMatch(/workspaces\.length\} \/ \{101/);
    expect(src).toContain("atLimit = workspaces.length >= MAX_WORKSPACES");
  });

  it('disables "+ New workspace" at the limit and shows the limit text', () => {
    // The dropdown only renders when open, so the limit wiring is
    // pinned from source (same pattern as the viewport-width test).
    const src = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf-8");
    expect(src).toContain("disabled={atLimit}");
    expect(src).toContain("strings.workspace.limitReached");
    expect(src).toContain('role="status"');
  });

  it("offers rename + delete actions per workspace (owner only)", () => {
    const src = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf-8");
    expect(src).toContain('w.role === "owner"');
    expect(src).toContain("setManage({ kind: \"rename\"");
    expect(src).toContain("setManage({ kind: \"delete\"");
    expect(src).toContain("RenameWorkspaceModal");
    expect(src).toContain("DeleteWorkspaceModal");
  });

  it("create modal validates the name and maps duplicate/limit errors", () => {
    const src = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf-8");
    expect(src).toContain("validateWorkspaceName(name)");
    expect(src).toContain("strings.workspace.duplicateName");
    expect(src).toContain("strings.workspace.errorEmpty");
    expect(src).toContain("strings.workspace.errorTooLong");
    // Description is wired through to createWorkspace (awaited in a
    // try/finally since the 2026-12-05 hang fix — see the pin below).
    expect(src).toContain("await createWorkspace(");
    expect(src).toContain("description.trim() || undefined");
  });

  it("delete modal requires the exact typed name before confirming", () => {
    const src = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf-8");
    expect(src).toContain("typedConfirmMatches(typed, name)");
    expect(src).toContain("disabled={busy || !confirmed}");
    expect(src).toContain("strings.workspace.deleteTypeLabel");
  });
});

describe("workspace i18n (Phase A Workstream 2)", () => {
  it("bn and en both carry every new workspace + dashboard string", async () => {
    const { bn } = await import("../i18n/bn");
    const { en } = await import("../i18n/en");
    const workspaceKeys = [
      "countLabel",
      "limitReached",
      "description",
      "descriptionPlaceholder",
      "errorEmpty",
      "errorTooLong",
      "duplicateName",
      "renameTitle",
      "rename",
      "renamed",
      "renameFailed",
      "deleteTitle",
      "deleteWarning",
      "deleteTypeLabel",
      "deleteTypePlaceholder",
      "deleteConfirm",
      "deleteFailed",
      "lastWorkspace",
      "deleted",
      "manageDelete",
    ] as const;
    for (const k of workspaceKeys) {
      expect(typeof bn.workspace[k], `bn.workspace.${k}`).toBe("string");
      expect(typeof en.workspace[k], `en.workspace.${k}`).toBe("string");
    }
    expect(typeof bn.dashboard.noAccountsTitle).toBe("string");
    expect(typeof en.dashboard.noAccountsTitle).toBe("string");
    expect(typeof bn.dashboard.noAccountsBody).toBe("string");
    expect(typeof en.dashboard.noAccountsBody).toBe("string");
    // Count/limit templates carry both placeholders.
    expect(bn.workspace.countLabel).toContain("{count}");
    expect(bn.workspace.countLabel).toContain("{max}");
    expect(en.workspace.limitReached).toContain("{max}");
  });
});

describe("workspace modals never hang on a rejected call (live bug 2026-12-05)", () => {
  it("create/rename/delete submit handlers clear `busy` in a finally, never a bare `.then()`", () => {
    // Pinned from source: the v0.2.8 live hang was a rejected rename/
    // delete promise whose bare `.then((err) => ...)` never ran
    // setBusy(false), leaving the dialog open with the button disabled
    // forever. All three modals must reset busy in a finally so even
    // an unexpected rejection re-enables the button and shows an error.
    const src = readFileSync(new URL("./TopBar.tsx", import.meta.url), "utf-8");
    const finallyResets = (src.match(/\} finally \{\s*setBusy\(false\);/g) ?? []).length;
    expect(finallyResets).toBe(3);
    // No modal submit may use the old bare-`.then((err) => ...)` shape.
    expect(src).not.toContain(".then((err) => {");
  });
});
