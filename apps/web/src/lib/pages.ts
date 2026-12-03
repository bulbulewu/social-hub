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
