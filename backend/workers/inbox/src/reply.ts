// Manual inbox replies — Phase 9 follow-up to Phase 8.
//
// Phase 8 recorded a manual reply in the thread and marked it
// replied, but the reply never reached the platform: delivering it
// needs this Worker route. `handleReply` is the env-agnostic core
// (the Worker entry wires the real store + Meta senders; tests use
// the in-memory store + a recording sender):
//
//   1. Validate: provider must be facebook|instagram, text non-empty
//      (max 2000 chars — the Messenger limit for a single text
//      message), recipient + account ids present.
//   2. Find the DM sender for the provider. None registered (no
//      per-workspace connection) → `no_sender`, nothing sent.
//   3. Send via the provider adapter (idempotency key
//      `reply_<messageId>` when the UI passes one, else a fresh id —
//      a retry of the same message id never sends twice).
//   4. Only on success, mark the inbox message `replied` in the
//      store. A failed send leaves the thread `new`, so the user can
//      retry from the UI.
//
// This is a MANUAL reply: a human wrote it in the Inbox and pressed
// send. It is not automation, not bulk messaging, and it still goes
// through the platform's own messaging rules (the provider returns
// the platform's error when the 24-hour window has closed).
import type { InboxProvider } from "@social-hub/core";
import type { DmSenderLookup, InboxStore } from "./inboxWorker";

export interface ReplyInput {
  workspaceId: string;
  provider: InboxProvider;
  accountId: string;
  recipientId: string;
  text: string;
  /** inbox_messages row id (optional — when given, it is marked replied). */
  messageId?: string;
}

export interface ReplyResult {
  ok: boolean;
  externalId?: string;
  sentAt?: string;
  error?: string;
}

export const MAX_REPLY_CHARS = 2000;

export function validateReply(input: ReplyInput): string | null {
  if (input.provider !== "facebook" && input.provider !== "instagram")
    return "provider must be facebook or instagram";
  if (!input.workspaceId) return "workspaceId is required";
  if (!input.accountId) return "accountId is required";
  if (!input.recipientId) return "recipientId is required";
  if (!input.text.trim()) return "text is required";
  if (input.text.length > MAX_REPLY_CHARS)
    return `text is too long (max ${MAX_REPLY_CHARS} characters)`;
  return null;
}

export async function handleReply(
  store: InboxStore,
  senders: DmSenderLookup,
  input: ReplyInput,
  now: Date = new Date(),
): Promise<ReplyResult> {
  const problem = validateReply(input);
  if (problem) return { ok: false, error: problem };
  const sender = await senders.get(input.provider, {
    workspaceId: input.workspaceId,
    accountId: input.accountId,
  });
  if (!sender) return { ok: false, error: "no_sender: no verified connection for this workspace" };
  const idempotencyKey = input.messageId
    ? `reply_${input.messageId}`
    : `reply_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const sent = await sender.sendDm({
    id: idempotencyKey,
    accountId: input.accountId,
    recipientId: input.recipientId,
    text: input.text,
  });
  if (!sent.ok) {
    return { ok: false, error: sent.error?.message ?? "send failed" };
  }
  if (input.messageId) await store.markReplied(input.messageId);
  return { ok: true, externalId: sent.externalId, sentAt: sent.sentAt ?? now.toISOString() };
}
