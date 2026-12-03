// Custom-domain help card tests (Phase 11): the card renders the
// configured URL and the default URL, links the docs guide, and the
// docs file itself exists with the promised content. Rendered with
// renderToStaticMarkup (node env — no DOM needed).
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CustomDomainCard } from "./CustomDomainCard";
import { bn, en } from "../i18n";
import { CUSTOM_DOMAIN_DOCS_URL, DEFAULT_APP_URL } from "../lib/appUrl";

const DOCS_PATH = new URL("../../../../docs/CUSTOM_DOMAIN.md", import.meta.url);

function renderCard(strings: typeof bn.customDomain, appUrl: string): string {
  return renderToStaticMarkup(
    createElement(CustomDomainCard, { strings, appUrl }),
  );
}

describe("CustomDomainCard", () => {
  it("renders with the configured URL (Bangla strings)", () => {
    const html = renderCard(bn.customDomain, "https://app.example.com");
    expect(html).toContain("https://app.example.com");
    expect(html).toContain("কাস্টম ডোমেইন");
    expect(html).not.toContain(DEFAULT_APP_URL);
  });

  it("renders with the default production URL (English strings)", () => {
    const html = renderCard(en.customDomain, DEFAULT_APP_URL);
    expect(html).toContain(DEFAULT_APP_URL);
    expect(html).toContain("Custom domain");
  });

  it("links the docs guide and states what the app does not do", () => {
    const html = renderCard(en.customDomain, DEFAULT_APP_URL);
    expect(html).toContain(CUSTOM_DOMAIN_DOCS_URL);
    expect(html).toContain("docs/CUSTOM_DOMAIN.md");
    expect(html).toContain("What the app does NOT do");
    expect(html).toContain("No DNS automation");
  });
});

describe("docs/CUSTOM_DOMAIN.md", () => {
  it("exists and covers the Vercel + DNS steps in Bangla and English", () => {
    const docs = readFileSync(DOCS_PATH, "utf-8");
    expect(docs).toContain("Vercel");
    expect(docs).toContain("Settings → Domains");
    expect(docs).toContain("CNAME");
    expect(docs).toContain("DNS");
    expect(docs).toContain("HTTPS");
    expect(docs).toContain("ডোমেইন");
    expect(docs).toContain("English summary");
    expect(docs).toContain("no DNS automation");
  });
});
