// Copy-prompt helper tests for the Google Flow shortcut.
// The async Clipboard API path, the execCommand fallback, and
// the failure paths (false → the UI shows a "copy manually" hint).
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyTextToClipboard } from "./clipboard";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("copyTextToClipboard", () => {
  it("uses navigator.clipboard.writeText when available and returns true", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyTextToClipboard("A tea stall in Dhaka")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("A tea stall in Dhaka");
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it("falls back to a hidden textarea + execCommand when there is no Clipboard API", async () => {
    vi.stubGlobal("navigator", {});
    const textarea = {
      value: "",
      setAttribute: vi.fn(),
      select: vi.fn(),
      style: {} as Record<string, string>,
    };
    const doc = {
      createElement: vi.fn().mockReturnValue(textarea),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      execCommand: vi.fn().mockReturnValue(true),
    };
    vi.stubGlobal("document", doc);
    expect(await copyTextToClipboard("A rickshaw in the rain")).toBe(true);
    expect(doc.createElement).toHaveBeenCalledWith("textarea");
    expect(textarea.value).toBe("A rickshaw in the rain");
    expect(textarea.select).toHaveBeenCalledTimes(1);
    expect(doc.execCommand).toHaveBeenCalledWith("copy");
    expect(doc.body.removeChild).toHaveBeenCalledWith(textarea);
  });

  it("returns false when the Clipboard API rejects and the fallback fails", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.stubGlobal("document", {
      createElement: vi.fn().mockReturnValue({
        value: "",
        setAttribute: vi.fn(),
        select: vi.fn(),
        style: {},
      }),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      execCommand: vi.fn().mockReturnValue(false),
    });
    expect(await copyTextToClipboard("A cat reading a book")).toBe(false);
  });

  it("returns false when neither the Clipboard API nor a document exists", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("document", undefined);
    expect(await copyTextToClipboard("anything")).toBe(false);
  });
});
