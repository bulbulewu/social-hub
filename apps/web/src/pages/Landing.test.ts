// Regression tests for the two v0.2.4 mobile cosmetic fixes.
//
// Bug 1: Settings page in dark mode showed a white blank area below the
// last card — index.css set height:100% on html/body/#root but never a
// body background, while the dark background lived only on the inner
// App div. The body must carry the theme background itself.
// Bug 2: the landing-page language toggle clipped "English" to "Engl"
// at ~390px — the toggle buttons had no whitespace-nowrap, so the
// flex header squeezed them. The buttons must not wrap or shrink.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  fileURLToPath(new URL("../index.css", import.meta.url)),
  "utf8",
);
const landing = readFileSync(
  fileURLToPath(new URL("./Landing.tsx", import.meta.url)),
  "utf8",
);

describe("v0.2.4 mobile fixes", () => {
  it("body carries a light background and a dark background (Bug 1)", () => {
    // Light = slate-50, dark = slate-950 — same as the App div.
    expect(css).toMatch(/body\s*\{[^}]*background-color:\s*#f8fafc/);
    expect(css).toMatch(/\.dark body\s*\{[^}]*background-color:\s*#020617/);
  });

  it("landing language toggle buttons never wrap (Bug 2)", () => {
    const toggleButtons = landing.match(/whitespace-nowrap/g) ?? [];
    // Both toggle buttons (+ the sign-in link) carry whitespace-nowrap.
    expect(toggleButtons.length).toBeGreaterThanOrEqual(3);
    expect(landing).toContain("flex-wrap");
  });
});
