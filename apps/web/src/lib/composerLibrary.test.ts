// Composer library pure helpers (Phase C).
import { describe, expect, it } from "vitest";
import { appendToBody, normalizeHashtags } from "./composerLibrary";

describe("normalizeHashtags", () => {
  it("adds missing # and collapses separators", () => {
    expect(normalizeHashtags("islamic, #bangla  dua")).toBe("#islamic #bangla #dua");
  });
  it("keeps Bangla tags intact", () => {
    expect(normalizeHashtags("ইসলামিক #বাংলা")).toBe("#ইসলামিক #বাংলা");
  });
  it("empty stays empty", () => {
    expect(normalizeHashtags("  , ")).toBe("");
  });
});

describe("appendToBody", () => {
  it("appends with a blank line", () => {
    expect(appendToBody("Post text", "#a #b")).toBe("Post text\n\n#a #b");
  });
  it("empty body becomes the block", () => {
    expect(appendToBody("", "signature")).toBe("signature");
  });
  it("never duplicates an identical trailing block", () => {
    expect(appendToBody("Post\n\n#a", "#a")).toBe("Post\n\n#a");
  });
  it("empty block is a no-op", () => {
    expect(appendToBody("Post", "  ")).toBe("Post");
  });
});
