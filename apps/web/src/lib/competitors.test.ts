// Competitor storage — web tests (in-memory StorageLike; the web
// vitest environment is node, so there is no localStorage here).
import { describe, expect, it } from "vitest";
import {
  createCompetitorToStore,
  demoYouTubeChannelResponse,
  loadCompetitors,
  saveCompetitors,
  type StorageLike,
} from "./competitors";
import { parseYouTubeChannelListResponse } from "@social-hub/core";

function memoryStorage(): StorageLike & { dump: () => Record<string, string> } {
  const mem = new Map<string, string>();
  return {
    getItem: (key) => mem.get(key) ?? null,
    setItem: (key, value) => {
      mem.set(key, value);
    },
    dump: () => Object.fromEntries(mem),
  };
}

describe("competitor storage", () => {
  it("seeds one demo YouTube competitor for a fresh workspace", () => {
    const store = memoryStorage();
    const list = loadCompetitors(store, "ws_1");
    expect(list).toHaveLength(1);
    expect(list[0]?.platform).toBe("youtube");
    expect(list[0]?.statsSource).toBe("demo");
    expect(list[0]?.stats?.followers).toBeGreaterThan(0);
  });

  it("round-trips add + save + load, scoped per workspace", () => {
    const store = memoryStorage();
    const mine = loadCompetitors(store, "ws_1");
    const added = createCompetitorToStore(
      { name: "Rival Page", platform: "facebook", handle: "rivalpage", manualFollowers: 8000 },
      "ws_1",
    );
    expect(added.statsSource).toBe("manual");
    expect(added.stats).toEqual({ followers: 8000, posts: null, views: null });
    saveCompetitors(store, "ws_1", [...mine, added]);
    const reloaded = loadCompetitors(store, "ws_1");
    expect(reloaded).toHaveLength(2);
    expect(reloaded.map((c) => c.name)).toContain("Rival Page");
    // Another workspace does not see ws_1's competitors (it gets its own seed).
    const other = loadCompetitors(store, "ws_2");
    expect(other).toHaveLength(1);
    expect(other[0]?.workspaceId).toBe("ws_2");
  });

  it("a YouTube competitor gets demo stats from the mocked channels.list shape", () => {
    const c = createCompetitorToStore(
      { name: "Rival", platform: "youtube", handle: "UCrival999" },
      "ws_1",
    );
    expect(c.statsSource).toBe("demo");
    expect(c.stats?.followers).toBeGreaterThan(0);
    expect(c.stats?.posts).toBeGreaterThan(0);
    // Same handle → same demo numbers (deterministic).
    const again = createCompetitorToStore(
      { name: "Rival", platform: "youtube", handle: "UCrival999" },
      "ws_1",
    );
    expect(again.stats).toEqual(c.stats);
  });

  it("the mocked response parses through the real channels.list parser", () => {
    const res = parseYouTubeChannelListResponse(demoYouTubeChannelResponse("UCabc"));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.channel.channelId).toBe("UCabc");
      expect(res.channel.stats.followers).toBeGreaterThan(0);
    }
  });

  it("a competitor with no counts has statsSource 'none'", () => {
    const c = createCompetitorToStore(
      { name: "Rival", platform: "instagram", handle: "@rival" },
      "ws_1",
    );
    expect(c.statsSource).toBe("none");
    expect(c.stats).toBeUndefined();
  });
});
