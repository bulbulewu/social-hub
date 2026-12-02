// Minimal HTTP layer for the real providers (Phase 3).
//
// Real adapters never call the platform directly from the browser: in
// production they run in the Cloudflare Worker and the token lives
// server-side (Supabase encrypted / Worker secret). This layer is just a
// fetch-shaped client so tests can inject a recording/fixture transport
// and assert the exact URL, method, headers and body each adapter sends.
// No credentials are ever hardcoded here.

export interface HttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

export interface HttpRequestInit {
  method?: string;
  headers?: Record<string, string>;
  /** JSON string body, or raw bytes for resumable uploads. */
  body?: string | Uint8Array;
}

export type HttpClient = (
  url: string,
  init?: HttpRequestInit,
) => Promise<HttpResponse>;

function headersFrom(headers: Headers): { get(name: string): string | null } {
  return { get: (name: string) => headers.get(name) };
}

/** The production transport: the global fetch (Node 18+ / Workers). */
export const fetchHttpClient: HttpClient = async (url, init) => {
  const res = await fetch(url, {
    method: init?.method ?? "GET",
    headers: init?.headers,
    body: init?.body as BodyInit | undefined,
  });
  return {
    ok: res.ok,
    status: res.status,
    headers: headersFrom(res.headers),
    json: () => res.json() as Promise<unknown>,
    text: () => res.text(),
    arrayBuffer: () => res.arrayBuffer(),
  };
};

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
}

/** Build a canned HttpResponse for fixtures/tests. */
export function cannedResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpResponse {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => lower[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
    arrayBuffer: async () =>
      new TextEncoder().encode(text).buffer as ArrayBuffer,
  };
}

export interface RecordingClient {
  client: HttpClient;
  requests: RecordedRequest[];
}

/**
 * A test transport: records every request and answers with `handler`.
 * The handler sees the parsed JSON body (when present) as `jsonBody`.
 */
export function createRecordingClient(
  handler: (
    req: RecordedRequest & { jsonBody: unknown },
  ) => HttpResponse | Promise<HttpResponse>,
): RecordingClient {
  const requests: RecordedRequest[] = [];
  const client: HttpClient = async (url, init) => {
    const recorded: RecordedRequest = {
      url,
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
      body: init?.body,
    };
    requests.push(recorded);
    let jsonBody: unknown = undefined;
    if (typeof recorded.body === "string" && recorded.body) {
      try {
        jsonBody = JSON.parse(recorded.body) as unknown;
      } catch {
        jsonBody = recorded.body;
      }
    }
    return handler({ ...recorded, jsonBody });
  };
  return { client, requests };
}

/** Parse a platform error body into a human message. */
export function errorMessageFromBody(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null) {
    const b = body as Record<string, unknown>;
    const err = b.error as Record<string, unknown> | string | undefined;
    if (typeof err === "string") return err;
    if (err && typeof err === "object") {
      if (typeof err.message === "string") return err.message;
      if (typeof err.error_description === "string")
        return err.error_description as string;
      // VK's error shape: {error: {error_code, error_msg}}.
      if (typeof err.error_msg === "string") return err.error_msg as string;
    }
    if (typeof b.error_description === "string") return b.error_description;
    if (typeof b.message === "string") return b.message;
    // Tumblr's error shape: {errors: [{title, code}]}.
    const errors = b.errors;
    if (Array.isArray(errors) && errors.length > 0) {
      const first = errors[0] as Record<string, unknown> | undefined;
      if (first && typeof first.title === "string") return first.title;
    }
  }
  return fallback;
}
