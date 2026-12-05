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
