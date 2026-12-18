import { describe, expect, it, vi } from "vitest";
import { handleLicence, LICENCE_API_URL } from "./licence";

function mockFetch(body: unknown, status = 200) {
  return vi.fn(async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("handleLicence", () => {
  it("rejects unknown actions without calling upstream", async () => {
    const fetchFn = mockFetch({});
    const res = await handleLicence(
      { action: "create_key", username: "01700000000", device_id: "d1" },
      fetchFn,
    );
    expect(res.status).toBe(400);
    expect(res.body["reason"]).toBe("BAD_ACTION");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("requires username and device_id", async () => {
    const fetchFn = mockFetch({});
    const res = await handleLicence({ action: "start_trial", name: "x" }, fetchFn);
    expect(res.status).toBe(400);
    expect(res.body["reason"]).toBe("MISSING_FIELDS");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("start_trial forces app_id social-hub and whitelists fields", async () => {
    const fetchFn = mockFetch({
      ok: true,
      active: true,
      trial: true,
      expires_utc: 1893456000,
      plan: "TRIAL",
    });
    const res = await handleLicence(
      {
        action: "start_trial",
        app_id: "some-other-app",
        name: " Test User ",
        username: "01700000000",
        device_id: "dev-1",
        licence_key: "SHOULD-NOT-FORWARD",
        admin: true,
      },
      fetchFn,
    );
    expect(res.status).toBe(200);
    expect(res.body["active"]).toBe(true);
    const [url, init] = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe(LICENCE_API_URL);
    const sent = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(sent).toEqual({
      action: "start_trial",
      app_id: "social-hub",
      username: "01700000000",
      device_id: "dev-1",
      name: "Test User",
    });
  });

  it("validate_key forwards the key and passes INVALID_KEY through", async () => {
    const fetchFn = mockFetch({
      ok: false,
      active: false,
      reason: "INVALID_KEY",
      message: "bad key",
    });
    const res = await handleLicence(
      {
        action: "validate_key",
        username: "user@example.com",
        device_id: "dev-1",
        licence_key: "BOGUS",
      },
      fetchFn,
    );
    expect(res.status).toBe(200);
    expect(res.body["reason"]).toBe("INVALID_KEY");
    const sent = JSON.parse(
      ((fetchFn as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit])[1]
        .body as string,
    ) as Record<string, unknown>;
    expect(sent["licence_key"]).toBe("BOGUS");
    expect(sent["app_id"]).toBe("social-hub");
  });

  it("validate_key without a key is a 400", async () => {
    const fetchFn = mockFetch({});
    const res = await handleLicence(
      { action: "validate_key", username: "u", device_id: "d" },
      fetchFn,
    );
    expect(res.status).toBe(400);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("upstream network failure is a 502 LICENCE_UNREACHABLE", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const res = await handleLicence(
      { action: "start_trial", name: "x", username: "u", device_id: "d" },
      fetchFn,
    );
    expect(res.status).toBe(502);
    expect(res.body["reason"]).toBe("LICENCE_UNREACHABLE");
  });

  it("non-JSON upstream answer is a 502", async () => {
    const fetchFn = vi.fn(
      async () => new Response("<html>error</html>", { status: 500 }),
    ) as unknown as typeof fetch;
    const res = await handleLicence(
      { action: "start_trial", name: "x", username: "u", device_id: "d" },
      fetchFn,
    );
    expect(res.status).toBe(502);
  });
});
