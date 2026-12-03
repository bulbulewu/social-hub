// Auth helpers tests — Phase 11. No network, no Supabase.
import { describe, expect, it } from "vitest";
import {
  bearerToken,
  hashApiKey,
  hashesEqual,
  isApiKeyFormat,
  keyHasScope,
  type ApiKeyRow,
} from "./auth";

const KEY = "shub_" + "a".repeat(43);

function keyRow(overrides: Partial<ApiKeyRow> = {}): ApiKeyRow {
  return {
    id: "key-1",
    workspace_id: "ws-1",
    scopes: ["read:posts", "write:posts"],
    revoked_at: null,
    ...overrides,
  };
}

describe("hashApiKey", () => {
  it("is deterministic and hex SHA-256", async () => {
    const a = await hashApiKey(KEY);
    const b = await hashApiKey(KEY);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashApiKey(KEY + "x")).not.toBe(a);
  });
});

describe("hashesEqual", () => {
  it("compares equal and unequal hashes", () => {
    expect(hashesEqual("abc", "abc")).toBe(true);
    expect(hashesEqual("abc", "abd")).toBe(false);
    expect(hashesEqual("abc", "abcd")).toBe(false);
  });
});

describe("isApiKeyFormat", () => {
  it("accepts shub_ + 43 chars only", () => {
    expect(isApiKeyFormat(KEY)).toBe(true);
    expect(isApiKeyFormat("shub_short")).toBe(false);
    expect(isApiKeyFormat("other_" + "a".repeat(43))).toBe(false);
    expect(isApiKeyFormat("")).toBe(false);
  });
});

describe("bearerToken", () => {
  it("extracts the Bearer token", () => {
    const req = new Request("https://api.test/v1/accounts", {
      headers: { Authorization: `Bearer ${KEY}` },
    });
    expect(bearerToken(req)).toBe(KEY);
  });

  it("returns null without a Bearer header", () => {
    expect(bearerToken(new Request("https://api.test/v1/accounts"))).toBeNull();
    const basic = new Request("https://api.test/v1/accounts", {
      headers: { Authorization: "Basic abc" },
    });
    expect(bearerToken(basic)).toBeNull();
  });
});

describe("keyHasScope", () => {
  it("grants a listed scope", () => {
    expect(keyHasScope(keyRow(), "read:posts")).toBe(true);
    expect(keyHasScope(keyRow(), "publish")).toBe(false);
  });

  it("denies everything when revoked", () => {
    expect(keyHasScope(keyRow({ revoked_at: "2026-12-03T00:00:00.000Z" }), "read:posts")).toBe(false);
  });
});
