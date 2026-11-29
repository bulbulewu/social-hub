// Meta webhook signature verification (Phase 8).
//
// Meta signs every webhook POST with X-Hub-Signature-256:
//   sha256=<hex HMAC-SHA256 of the raw request body, keyed by the
//   Meta app secret>  (docs: developers.facebook.com/docs/graph-api/webhooks/getting-started)
// The app secret comes from the Worker secret META_APP_SECRET — never
// from code. Verification uses WebCrypto (available in Workers and in
// Node 18+), with a constant-time comparison so a wrong signature
// takes the same time as a right one.
//
// Also parses the webhook payload into IncomingComment rows:
//   - feed changes (field "feed", item "comment"): Page comments.
//   - comments changes (field "comments"): Instagram comments.
//   - messaging entries: direct messages (both platforms).
// Unknown shapes are skipped, never crash the handler.
import type { IncomingComment, InboxProvider } from "@social-hub/core";

const SHA_PREFIX = "sha256=";

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Verify Meta's X-Hub-Signature-256 header against the raw body. */
export async function verifyMetaSignature(
  rawBody: string | Uint8Array,
  signatureHeader: string | null,
  appSecret: string,
): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith(SHA_PREFIX)) return false;
  if (!appSecret) return false;
  const expected = signatureHeader.slice(SHA_PREFIX.length);
  const bodyBytes =
    typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, bodyBytes as BufferSource);
  return timingSafeEqual(toHex(new Uint8Array(sig)), expected.toLowerCase());
}

/** Test helper: sign a body the way Meta does (tests only). */
export async function signMetaBody(
  rawBody: string,
  appSecret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(rawBody) as BufferSource,
  );
  return `${SHA_PREFIX}${toHex(new Uint8Array(sig))}`;
}

interface MetaChangeValue {
  item?: string;
  comment_id?: string;
  sender_id?: string;
  sender_name?: string;
  message?: string;
  post_id?: string;
  id?: string;
  text?: string;
  from?: { id?: string; username?: string };
  parent_id?: string;
}

interface MetaEntry {
  id?: string;
  time?: number;
  changes?: { field?: string; value?: MetaChangeValue }[];
  messaging?: {
    sender?: { id?: string };
    recipient?: { id?: string };
    timestamp?: number;
    message?: { mid?: string; text?: string };
  }[];
}

/**
 * Parse a Meta webhook payload into inbox comments/messages.
 * `workspaceId` is resolved by the caller (the Worker looks the Page /
 * IG account id up in social_accounts.external_account_id); the parser
 * only extracts the platform rows. Rows with no usable id/text are
 * skipped.
 */
export function parseMetaWebhook(payload: unknown, workspaceId: string): IncomingComment[] {
  const out: IncomingComment[] = [];
  if (!payload || typeof payload !== "object") return out;
  const entries = (payload as { entry?: MetaEntry[] }).entry;
  if (!Array.isArray(entries)) return out;

  for (const entry of entries) {
    const accountId = entry.id ?? "";
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      const field = change.field ?? "";
      if (field === "feed" && v.item === "comment" && v.comment_id && v.message !== undefined) {
        out.push({
          id: v.comment_id,
          workspaceId,
          provider: "facebook",
          accountId,
          senderId: v.sender_id ?? "unknown",
          senderName: v.sender_name ?? "",
          body: v.message,
          channel: "comment",
          postExternalId: v.post_id,
          receivedAt: new Date((entry.time ?? Date.now() / 1000) * 1000).toISOString(),
        });
      } else if (field === "comments" && v.id && v.text !== undefined) {
        out.push({
          id: v.id,
          workspaceId,
          provider: "instagram",
          accountId,
          senderId: v.from?.id ?? "unknown",
          senderName: v.from?.username ?? "",
          body: v.text,
          channel: "comment",
          postExternalId: v.parent_id,
          receivedAt: new Date((entry.time ?? Date.now() / 1000) * 1000).toISOString(),
        });
      }
    }
    for (const m of entry.messaging ?? []) {
      const text = m.message?.text;
      const mid = m.message?.mid;
      const senderId = m.sender?.id;
      if (!mid || !senderId || text === undefined) continue;
      // The recipient is the Page/IG account; the provider is Facebook
      // for Page messaging (IG messaging arrives on the same shape
      // with the IG user id as recipient — resolved by the caller).
      const provider: InboxProvider = "facebook";
      out.push({
        id: mid,
        workspaceId,
        provider,
        accountId: m.recipient?.id ?? accountId,
        senderId,
        senderName: "",
        body: text,
        channel: "message",
        receivedAt: new Date((m.timestamp ?? Date.now()) * 1).toISOString(),
        lastInboundAt: new Date((m.timestamp ?? Date.now()) * 1).toISOString(),
      });
    }
  }
  return out;
}
