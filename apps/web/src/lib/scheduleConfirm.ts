// Schedule-confirm helpers (B5) — pure logic behind the Composer's final
// confirmation step. Kept free of React so it is unit-testable in the
// node-environment vitest harness (see scheduleConfirm.test.ts).
//
// Flow: clicking Schedule/Submit only OPENS the dialog. Confirm runs the
// existing save logic exactly once; Cancel runs nothing and leaves the
// form untouched. When editing an existing post, Confirm UPDATES that
// post — it never creates a duplicate.

/** How much of the post body the confirm dialog shows before truncating. */
export const CONFIRM_BODY_PREVIEW_LIMIT = 200;

/** The single action Confirm may take — or none, when the user cancels. */
export type ScheduleAction = "create" | "update" | "none";

/**
 * Decide what Confirm does. Cancel always resolves to "none" (creates
 * nothing, updates nothing). Confirm creates exactly one post, unless
 * an existing post is being edited — then it updates that post.
 */
export function resolveScheduleAction(
  editingPostId: string | null,
  confirmed: boolean,
): ScheduleAction {
  if (!confirmed) return "none";
  return editingPostId ? "update" : "create";
}

/** Shorten a long post body for the dialog; short bodies pass through whole. */
export function truncateConfirmBody(body: string): string {
  const trimmed = body.trim();
  if (trimmed.length <= CONFIRM_BODY_PREVIEW_LIMIT) return trimmed;
  return `${trimmed.slice(0, CONFIRM_BODY_PREVIEW_LIMIT).trimEnd()}…`;
}

export interface ScheduleConfirmSummaryInput {
  body: string;
  /** Display labels of the selected platforms, in selection order. */
  platformLabels: string[];
  /** Already-formatted date/time in the chosen timezone, or null. */
  scheduledText: string | null;
  /** Text shown when no date/time is set (saves as draft). */
  noScheduleText: string;
}

export interface ScheduleConfirmSummary {
  /** Post body, truncated to CONFIRM_BODY_PREVIEW_LIMIT chars if long. */
  bodyPreview: string;
  /** Platform labels joined for one line. */
  platformsText: string;
  /** Formatted schedule time, or the no-schedule (draft) text. */
  scheduleText: string;
  /** False when no date/time is set — the post saves as a draft. */
  hasSchedule: boolean;
}

/** Build the lines the confirm dialog shows for one schedule attempt. */
export function buildScheduleConfirmSummary(
  input: ScheduleConfirmSummaryInput,
): ScheduleConfirmSummary {
  return {
    bodyPreview: truncateConfirmBody(input.body),
    platformsText: input.platformLabels.join(", "),
    scheduleText: input.scheduledText ?? input.noScheduleText,
    hasSchedule: input.scheduledText !== null,
  };
}
