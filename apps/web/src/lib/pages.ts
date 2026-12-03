export type PageId =
  | "dashboard"
  | "composer"
  | "calendar"
  | "inbox"
  | "media"
  | "video"
  | "bio"
  | "analytics"
  | "automations"
  | "queues"
  | "settings"
  | "updates";

export const PAGE_IDS: PageId[] = [
  "dashboard",
  "composer",
  "calendar",
  "inbox",
  "media",
  "video",
  "bio",
  "analytics",
  "automations",
  "queues",
  "settings",
  "updates",
];

export const PAGE_ICONS: Record<PageId, string> = {
  dashboard: "🏠",
  composer: "✍️",
  calendar: "📅",
  inbox: "📥",
  media: "🖼️",
  video: "🎬",
  bio: "🔗",
  analytics: "📊",
  automations: "⚙️",
  queues: "🔁",
  settings: "🔧",
  updates: "🔔",
};

// Type guard for page ids read back from history.state (popstate).
// Anything else in state (null, {}, a stale value) is not a page.
export function isPageId(value: unknown): value is PageId {
  return typeof value === "string" && (PAGE_IDS as string[]).includes(value);
}
