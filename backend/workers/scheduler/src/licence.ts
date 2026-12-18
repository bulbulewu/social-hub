// Licence proxy (v0.5.1) — trial / activation gate.
//
// The licence server (bvs-license Worker, shared with the other
// Munajat apps) sends no CORS headers, so the web/Android app cannot
// call it directly from the browser. This endpoint proxies exactly
// two actions — start_trial and validate_key — with app_id forced to
// "social-hub" server-side, so this route can never be used to probe
// or activate another app's licences. Everything else in the request
// body is whitelisted field-by-field; the upstream JSON answer is
// passed through unchanged ({ok, active, trial, expires_utc,
// message, reason, plan}).
//
// Trial rules (3 days, once per device + once per mobile/email) and
// lifetime keys are enforced by the licence server, not here.

export const LICENCE_API_URL =
  "https://bvs-license.bulbulewu.workers.dev/api.php";
export const LICENCE_APP_ID = "social-hub";

export interface LicenceProxyResult {
  status: number;
  body: Record<string, unknown>;
}

type FetchFn = typeof fetch;

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Handle POST /licence. `body` is the already-parsed JSON.
 * Returns {status, body} for the caller to serialise with CORS.
 */
export async function handleLicence(
  body: unknown,
  fetchFn: FetchFn = fetch,
): Promise<LicenceProxyResult> {
  const input = (body ?? {}) as Record<string, unknown>;
  const action = str(input["action"]);
  if (action !== "start_trial" && action !== "validate_key") {
    return {
      status: 400,
      body: { ok: false, active: false, reason: "BAD_ACTION" },
    };
  }
  const username = str(input["username"]);
  const deviceId = str(input["device_id"]);
  if (!username || !deviceId) {
    return {
      status: 400,
      body: { ok: false, active: false, reason: "MISSING_FIELDS" },
    };
  }
  const payload: Record<string, string> = {
    action,
    app_id: LICENCE_APP_ID,
    username,
    device_id: deviceId,
  };
  if (action === "start_trial") {
    const name = str(input["name"]);
    if (!name) {
      return {
        status: 400,
        body: { ok: false, active: false, reason: "MISSING_FIELDS" },
      };
    }
    payload["name"] = name;
  } else {
    const licenceKey = str(input["licence_key"]);
    if (!licenceKey) {
      return {
        status: 400,
        body: { ok: false, active: false, reason: "MISSING_FIELDS" },
      };
    }
    payload["licence_key"] = licenceKey;
  }

  let upstream: Response;
  try {
    upstream = await fetchFn(LICENCE_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return {
      status: 502,
      body: { ok: false, active: false, reason: "LICENCE_UNREACHABLE" },
    };
  }
  let data: unknown;
  try {
    data = await upstream.json();
  } catch {
    return {
      status: 502,
      body: { ok: false, active: false, reason: "LICENCE_UNREACHABLE" },
    };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return {
      status: 502,
      body: { ok: false, active: false, reason: "LICENCE_UNREACHABLE" },
    };
  }
  // Pass the licence server's verdict through (200 even for an invalid
  // key — the body carries ok/active/reason for the UI).
  return { status: 200, body: data as Record<string, unknown> };
}
