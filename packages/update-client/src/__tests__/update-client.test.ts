// Update client tests — Phase 4, Prompt 4.1 DONE WHEN:
// semver edge cases + offline behaviour.
import { describe, expect, it, vi } from "vitest";
import realVersionJson from "../../../../release/version.json";
import {
  compareSemver,
  evaluateUpdates,
  githubVersionUrl,
  isNewerVersion,
  parseSemver,
  requiredReleasesFor,
  sourceUrl,
  UpdateClient,
  type FetchFn,
  type VersionFile,
} from "../index";

const payload: VersionFile = {
  latest: "0.2.0",
  minSupported: "0.1.0",
  releases: [
    {
      version: "0.2.0",
      date: "2026-12-10",
      type: "app",
      severity: "optional",
      title_bn: "নতুন সংস্করণ",
      title_en: "New version",
      what_changed_bn: "কিছু বদলেছে",
      what_to_do_bn: ["আপডেট করুন"],
      affects: [],
    },
    {
      version: "0.1.1",
      date: "2026-12-01",
      type: "platform-change",
      severity: "required",
      platform: "youtube",
      title_bn: "YouTube পরিবর্তন",
      title_en: "YouTube change",
      what_changed_bn: "কোটা বদলেছে",
      what_to_do_bn: ["পুনরায় লগইন করুন"],
      affects: ["youtube"],
    },
  ],
};

function mockFetch(body: unknown, status = 200, etag: string | null = null): FetchFn {
  return vi.fn(async () => ({
    status,
    headers: { get: (name: string) => (name.toLowerCase() === "etag" ? etag : null) },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  }));
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe("parseSemver", () => {
  it("parses full, short and v-prefixed versions", () => {
    expect(parseSemver("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parseSemver("v1.2")).toEqual({ major: 1, minor: 2, patch: 0, prerelease: [] });
    expect(parseSemver("1")).toEqual({ major: 1, minor: 0, patch: 0, prerelease: [] });
    expect(parseSemver("1.2.3-alpha.1+build.5")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ["alpha", 1],
    });
  });
  it("rejects garbage without throwing", () => {
    expect(parseSemver("")).toBeNull();
    expect(parseSemver("abc")).toBeNull();
    expect(parseSemver("1.2.3.4")).toBeNull();
    expect(parseSemver("1.x.3")).toBeNull();
    expect(parseSemver("1.2.3-01")).toBeNull(); // leading zero in numeric prerelease
    expect(parseSemver(null)).toBeNull();
    expect(parseSemver(undefined)).toBeNull();
  });
  it("ignores build metadata", () => {
    expect(compareSemver("1.0.0+build1", "1.0.0+build2")).toBe(0);
  });
});

describe("compareSemver", () => {
  it("orders major/minor/patch numerically, not lexicographically", () => {
    expect(compareSemver("0.10.0", "0.9.0")).toBe(1);
    expect(compareSemver("2.0.0", "10.0.0")).toBe(-1);
    expect(compareSemver("1.2", "1.2.0")).toBe(0);
    expect(compareSemver("v1.2.3", "1.2.3")).toBe(0);
  });
  it("prerelease < release, and prerelease ordering follows semver", () => {
    expect(compareSemver("1.0.0-alpha", "1.0.0")).toBe(-1);
    expect(compareSemver("1.0.0-alpha.1", "1.0.0-alpha.beta")).toBe(-1);
    expect(compareSemver("1.0.0-alpha.beta", "1.0.0-beta")).toBe(-1);
    expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.11")).toBe(-1);
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBe(-1);
  });
  it("unparseable versions never claim to be newer", () => {
    expect(isNewerVersion("banana", "0.1.0")).toBe(false);
    expect(isNewerVersion("0.2.0", "banana")).toBe(false);
  });
});

describe("evaluateUpdates", () => {
  it("returns releases since current, newest first, with highest severity", () => {
    const r = evaluateUpdates("0.1.0", payload);
    expect(r.updateAvailable).toBe(true);
    expect(r.severity).toBe("required");
    expect(r.releases.map((x) => x.version)).toEqual(["0.2.0", "0.1.1"]);
    expect(r.allReleases.map((x) => x.version)).toEqual(["0.2.0", "0.1.1"]);
    expect(r.blocked).toBe(false);
    expect(r.latest).toBe("0.2.0");
  });
  it("is up to date on the latest version", () => {
    const r = evaluateUpdates("0.2.0", payload);
    expect(r.updateAvailable).toBe(false);
    expect(r.severity).toBeNull();
    expect(r.releases).toEqual([]);
  });
  it("allReleases lists every valid release, newest first, even when up to date", () => {
    const r = evaluateUpdates("0.2.0", payload);
    // releases stays newer-only (empty here — the bell/badge depends on it),
    // but allReleases still carries the installed + older releases so the
    // Updates page can always show the latest release's download buttons.
    expect(r.releases).toEqual([]);
    expect(r.allReleases.map((x) => x.version)).toEqual(["0.2.0", "0.1.1"]);
    const older = evaluateUpdates("0.1.1", payload);
    expect(older.releases.map((x) => x.version)).toEqual(["0.2.0"]);
    expect(older.allReleases.map((x) => x.version)).toEqual(["0.2.0", "0.1.1"]);
  });
  it("allReleases sorts newest first even when the payload is unordered and drops invalid entries", () => {
    const r = evaluateUpdates("0.1.0", {
      latest: "0.2.0",
      minSupported: "0.1.0",
      releases: [
        { version: "0.1.1" },
        { version: "0.2.0" },
        { notAVersion: true },
        null,
        { version: "0.1.5" },
      ],
    });
    expect(r.allReleases.map((x) => x.version)).toEqual(["0.2.0", "0.1.5", "0.1.1"]);
    expect(r.releases.map((x) => x.version)).toEqual(["0.2.0", "0.1.5", "0.1.1"]);
  });
  it("allReleases is empty for an invalid payload", () => {
    expect(evaluateUpdates("0.1.0", null).allReleases).toEqual([]);
    expect(evaluateUpdates("0.1.0", {}).allReleases).toEqual([]);
  });
  it("real release/version.json: latest release carries its download map when up to date", () => {
    const r = evaluateUpdates("0.5.1", realVersionJson);
    expect(r.updateAvailable).toBe(false);
    expect(r.releases).toEqual([]);
    expect(r.allReleases.map((x) => x.version)).toEqual(["0.5.1", "0.5.0", "0.4.0", "0.3.0", "0.2.9", "0.2.8", "0.2.7", "0.2.6", "0.2.5", "0.2.4", "0.2.3", "0.2.2", "0.2.1", "0.2.0"]);
    expect(r.allReleases[0]?.download?.windows).toContain("v0.5.1");
    expect(r.allReleases[0]?.download?.android).toBe(
      "https://shop.bulbulhub.com/download/social-hub.apk",
    );
  });
  it("blocks below minSupported", () => {
    const r = evaluateUpdates("0.0.5", { ...payload, minSupported: "0.1.0" });
    expect(r.blocked).toBe(true);
    expect(r.updateAvailable).toBe(true);
  });
  it("does not block at exactly minSupported", () => {
    expect(evaluateUpdates("0.1.0", payload).blocked).toBe(false);
  });
  it("ignores releases that are not newer (incl. prereleases of current)", () => {
    const r = evaluateUpdates("0.2.0", {
      ...payload,
      releases: [...(payload.releases ?? []), { version: "0.2.0-beta.1", severity: "required" as const }],
    });
    expect(r.releases.map((x) => x.version)).toEqual([]);
  });
  it("marks garbage payloads invalid instead of throwing", () => {
    expect(evaluateUpdates("0.1.0", null).invalidPayload).toBe(true);
    expect(evaluateUpdates("0.1.0", "nope").invalidPayload).toBe(true);
    expect(evaluateUpdates("0.1.0", {}).invalidPayload).toBe(true);
  });
});

describe("requiredReleasesFor", () => {
  it("shows a required banner only for connected/affected platforms", () => {
    const r = evaluateUpdates("0.1.0", payload);
    expect(requiredReleasesFor(r, ["youtube"]).map((x) => x.version)).toEqual(["0.1.1"]);
    expect(requiredReleasesFor(r, ["facebook"])).toEqual([]);
    expect(requiredReleasesFor(r, [])).toEqual([]);
  });
  it("a release with no affects list applies to every platform", () => {
    const r = evaluateUpdates("0.1.0", {
      latest: "0.2.0",
      minSupported: "0.1.0",
      releases: [{ version: "0.2.0", severity: "required" as const }],
    });
    expect(requiredReleasesFor(r, ["facebook"]).length).toBe(1);
  });
});

describe("source URLs", () => {
  it("builds the real future GitHub raw URL pattern", () => {
    expect(githubVersionUrl("owner/social-hub")).toBe(
      "https://raw.githubusercontent.com/owner/social-hub/main/release/version.json",
    );
    expect(sourceUrl({ kind: "local" })).toBe("/release/version.json");
  });
});

describe("UpdateClient", () => {
  it("checks the local source and reports an update", async () => {
    const fetchImpl = mockFetch(payload);
    const client = new UpdateClient({ currentVersion: "0.1.0", fetchImpl, store: memoryStorage() });
    const r = await client.check();
    expect(r.status).toBe("ok");
    expect(r.updateAvailable).toBe(true);
    expect(r.source).toBe("local-dev");
    expect(fetchImpl).toHaveBeenCalledWith("/release/version.json", {});
  });
  it("sends If-None-Match on the second check and reuses the cache on 304", async () => {
    const storage = memoryStorage();
    const fetchImpl = mockFetch(payload, 200, '"abc123"');
    const client = new UpdateClient({ currentVersion: "0.1.0", fetchImpl, store: storage });
    await client.check();
    const fetch304: FetchFn = vi.fn(async () => ({
      status: 304,
      headers: { get: () => null },
      text: async () => "",
    }));
    const client2 = new UpdateClient({ currentVersion: "0.1.0", fetchImpl: fetch304, store: storage });
    const r = await client2.check();
    expect(r.status).toBe("not-modified");
    expect(r.fromCache).toBe(true);
    expect(r.updateAvailable).toBe(true);
    expect(fetch304).toHaveBeenCalledWith("/release/version.json", {
      headers: { "If-None-Match": '"abc123"' },
    });
  });
  it("offline: fetch throwing falls back to the cached payload", async () => {
    const storage = memoryStorage();
    const client = new UpdateClient({ currentVersion: "0.1.0", fetchImpl: mockFetch(payload), store: storage });
    await client.check();
    const failing: FetchFn = vi.fn(async () => {
      throw new Error("NetworkError");
    });
    const client2 = new UpdateClient({ currentVersion: "0.1.0", fetchImpl: failing, store: storage });
    const r = await client2.check();
    expect(r.status).toBe("offline");
    expect(r.fromCache).toBe(true);
    expect(r.updateAvailable).toBe(true);
    expect(r.error).toContain("NetworkError");
  });
  it("offline with no cache reports offline and no update (never throws)", async () => {
    const failing: FetchFn = vi.fn(async () => {
      throw new Error("NetworkError");
    });
    const client = new UpdateClient({ currentVersion: "0.1.0", fetchImpl: failing, store: memoryStorage() });
    const r = await client.check();
    expect(r.status).toBe("offline");
    expect(r.fromCache).toBe(false);
    expect(r.updateAvailable).toBe(false);
  });
  it("HTTP error and bad JSON fall back gracefully", async () => {
    const client500 = new UpdateClient({
      currentVersion: "0.1.0",
      fetchImpl: mockFetch("oops", 500),
      store: memoryStorage(),
    });
    const r500 = await client500.check();
    expect(r500.status).toBe("error");
    expect(r500.error).toContain("HTTP 500");

    const clientBad = new UpdateClient({
      currentVersion: "0.1.0",
      fetchImpl: mockFetch("{not json", 200),
      store: memoryStorage(),
    });
    const rBad = await clientBad.check();
    expect(rBad.status).toBe("error");
    expect(rBad.error).toContain("not valid JSON");
  });
  it("start() checks immediately and polls; stop() cancels the timer", async () => {
    const fetchImpl = mockFetch(payload);
    const client = new UpdateClient({
      currentVersion: "0.1.0",
      fetchImpl,
      store: memoryStorage(),
      pollIntervalMs: 50,
    });
    const stop = client.start();
    await new Promise((resolve) => setTimeout(resolve, 130));
    stop();
    const calls = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(2);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
  });
});
