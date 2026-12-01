// Regression tests for the YouTube connect error surfacing (2026-12-01):
// the Worker returns a stable `code` with the error (e.g.
// "no_youtube_channel" when the Google account has no YouTube
// channel), and the callback page maps that code to a clear Bengali
// message instead of the generic failure text. exchangeYouTubeCode
// must pass the code through untouched.
import { describe, expect, it, vi, afterEach } from "vitest";
import { exchangeYouTubeCode } from "./youtubeConnect";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe("exchangeYouTubeCode", () => {
  it("passes the Worker's error code through for the no-channel case", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(400, {
          error: "This Google account has no YouTube channel.",
          code: "no_youtube_channel",
        }),
    );
    const res = await exchangeYouTubeCode({
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("no_youtube_channel");
    expect(res.error).toContain("no YouTube channel");
  });

  it("passes the channel-verify code through for other failures", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(502, {
          error: "could not verify the YouTube channel (YouTube API returned 403: quotaExceeded)",
          code: "channel_verify_failed",
        }),
    );
    const res = await exchangeYouTubeCode({
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("channel_verify_failed");
    expect(res.error).toContain("403");
  });

  it("passes the insufficient-scope code through (v0.2.0 reconnect case)", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(400, {
          error:
            "Google did not allow reading the channel — the permission granted earlier covers uploads only. Connect YouTube again and accept both permissions on the consent screen (read channel + upload videos).",
          code: "insufficient_youtube_scope",
        }),
    );
    const res = await exchangeYouTubeCode({
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("insufficient_youtube_scope");
    expect(res.error).toContain("Connect YouTube again");
  });

  it("returns network when the fetch itself fails", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("boom");
    });
    const res = await exchangeYouTubeCode({
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res).toEqual({ ok: false, error: "network" });
  });

  it("returns the channel title on success", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(200, { ok: true, channelTitle: "My Channel", accountId: "acc_1" }),
    );
    const res = await exchangeYouTubeCode({
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res).toEqual({ ok: true, channelTitle: "My Channel" });
  });
});
