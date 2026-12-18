// Workspace backup + autosave (Phase C): no secrets ever, import
// validation, draft-only semantics at the data layer.
import { describe, expect, it } from "vitest";
import {
  buildBackup,
  findSecretKey,
  parseBackup,
} from "./workspaceBackup";
import { hasAutosaveContent } from "./composerAutosave";
import type { Post } from "./demo";

function post(over: Partial<Post> = {}): Post {
  return {
    id: "p1",
    workspaceId: "ws1",
    body: "Hello",
    media: [
      { id: "m1", name: "a.png", kind: "image", size: 10, dataUrl: "data:image/png;base64,xxx" },
      { id: "m2", name: "b.mp4", kind: "video", size: 20, url: "https://cdn.example.com/b.mp4" },
    ],
    status: "published",
    scheduledAt: null,
    firstComment: "#first",
    campaign: "eid",
    labels: ["Voice of Deen Dastaan"],
    createdBy: "u1",
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
    targets: [
      {
        id: "t1",
        postId: "p1",
        platform: "facebook",
        socialAccountId: "acc-secret-row",
        status: "published",
        externalId: "ext1",
      },
    ],
    ...over,
  };
}

describe("buildBackup", () => {
  it("whitelists fields: no account ids, no data URLs, media counted", () => {
    const backup = buildBackup({
      workspaceName: "WS",
      posts: [post()],
      groups: [{ id: "g1", name: "G", hashtags: "#a" }],
      captions: [{ id: "c1", name: "S", body: "sig", kind: "signature" }],
      timezone: "Asia/Dhaka",
      approvalRequired: true,
      language: "bn",
      exportedAt: "2026-12-18T00:00:00Z",
    });
    const text = JSON.stringify(backup);
    expect(text).not.toContain("acc-secret-row");
    expect(text).not.toContain("data:image");
    expect(text).not.toContain("ext1");
    expect(backup.mediaOmitted).toBe(1);
    expect(backup.posts[0].media).toEqual([
      { name: "b.mp4", kind: "video", size: 20, url: "https://cdn.example.com/b.mp4" },
    ]);
    expect(backup.posts[0].firstComment).toBe("#first");
    expect(findSecretKey(backup)).toBeNull();
  });

  it("round-trips through parseBackup", () => {
    const backup = buildBackup({
      workspaceName: "WS",
      posts: [post()],
      groups: [],
      captions: [],
      timezone: "Asia/Dhaka",
      approvalRequired: false,
      language: "en",
    });
    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.backup.posts).toHaveLength(1);
      expect(parsed.backup.settings.approvalRequired).toBe(false);
    }
  });
});

describe("parseBackup refusals", () => {
  it("rejects invalid JSON and foreign files", () => {
    expect(parseBackup("nope")).toEqual({ ok: false, error: "invalid_json" });
    expect(parseBackup(JSON.stringify({ app: "other", version: 1 }))).toEqual({
      ok: false,
      error: "not_a_backup",
    });
  });
  it("refuses files carrying secret-like keys anywhere", () => {
    const evil = {
      app: "social-hub",
      version: 1,
      settings: { timezone: "Asia/Dhaka" },
      posts: [{ body: "x", access_token: "abc" }],
      hashtagGroups: [],
      savedCaptions: [],
    };
    expect(parseBackup(JSON.stringify(evil))).toEqual({
      ok: false,
      error: "secret_keys",
    });
    expect(findSecretKey({ a: [{ gemini_api_key: "k" }] })).toContain("api_key");
  });
  it("rejects bad shapes", () => {
    const bad = { app: "social-hub", version: 1, settings: {}, posts: "x", hashtagGroups: [], savedCaptions: [] };
    expect(parseBackup(JSON.stringify(bad))).toEqual({ ok: false, error: "bad_shape" });
  });
});

describe("hasAutosaveContent", () => {
  it("only real text counts", () => {
    const base = {
      body: "",
      selected: ["facebook" as const],
      firstComment: "",
      campaign: "",
      date: "",
      time: "",
      savedAt: "",
    };
    expect(hasAutosaveContent(null)).toBe(false);
    expect(hasAutosaveContent(base)).toBe(false);
    expect(hasAutosaveContent({ ...base, body: "hi" })).toBe(true);
    expect(hasAutosaveContent({ ...base, firstComment: "#a" })).toBe(true);
  });
});
