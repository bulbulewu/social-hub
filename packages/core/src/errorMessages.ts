// Bangla platform-error explanations (Phase C, v0.5.0).
//
// Scheduler target errors are stored as "kind: message" (provider
// error kind + the platform's own words). This maps the common
// failures to a plain Bangla (and English) explanation + what to do
// next, so a buyer never has to decode "auth: (#190) ..." alone.
// The original error text is always kept alongside — the explanation
// never replaces the evidence.

export type PlatformErrorCategory =
  | "auth_expired"
  | "permission"
  | "rate_limited"
  | "quota"
  | "validation"
  | "duplicate"
  | "media"
  | "network"
  | "not_supported"
  | "unknown";

export interface ExplainedError {
  category: PlatformErrorCategory;
  /** Plain explanation in the requested language. */
  message: string;
  /** What the user should do next, same language. */
  action: string;
  /** True when pressing Retry later can plausibly succeed. */
  retryable: boolean;
}

const TEXT: Record<
  PlatformErrorCategory,
  { bn: [string, string]; en: [string, string]; retryable: boolean }
> = {
  auth_expired: {
    bn: [
      "অ্যাকাউন্টের টোকেনের মেয়াদ শেষ বা বাতিল হয়ে গেছে, তাই প্ল্যাটফর্ম পোস্টটি নেয়নি।",
      "Settings → কানেকশন হেলথ সেন্টারে দেখে ওই অ্যাকাউন্টটি আবার কানেক্ট করুন, তারপর Retry চাপুন।",
    ],
    en: [
      "The account token expired or was revoked, so the platform refused the post.",
      "Reconnect that account (see Settings → Connection health center), then press Retry.",
    ],
    retryable: true,
  },
  permission: {
    bn: [
      "টোকেনে এই কাজের অনুমতি (permission/scope) নেই।",
      "প্ল্যাটফর্মের developer app-এ প্রয়োজনীয় অনুমতি যোগ করে আবার কানেক্ট করুন, তারপর Retry চাপুন।",
    ],
    en: [
      "The token does not carry the permission/scope this action needs.",
      "Add the required permission in the platform developer app, reconnect, then press Retry.",
    ],
    retryable: true,
  },
  rate_limited: {
    bn: [
      "প্ল্যাটফর্ম সাময়িকভাবে বেশি অনুরোধের কারণে থামিয়ে দিয়েছে (rate limit)।",
      "কিছুক্ষণ (সাধারণত ১ ঘণ্টা) অপেক্ষা করে Retry চাপুন। বারবার চাপবেন না।",
    ],
    en: [
      "The platform temporarily stopped requests (rate limit).",
      "Wait a while (usually an hour) and press Retry. Do not keep pressing.",
    ],
    retryable: true,
  },
  quota: {
    bn: [
      "আজকের ফ্রি কোটা শেষ হয়ে গেছে (যেমন YouTube-এর দৈনিক সীমা)।",
      "কোটা রিসেট হওয়ার পর (সাধারণত পরের দিন) Retry চাপুন।",
    ],
    en: [
      "Today's free quota is used up (e.g. the YouTube daily limit).",
      "Press Retry after the quota resets (usually the next day).",
    ],
    retryable: true,
  },
  validation: {
    bn: [
      "পোস্টের লেখা/সেটিং প্ল্যাটফর্মের নিয়মে আটকেছে (যেমন লেখা বেশি লম্বা)।",
      "পোস্টটি সম্পাদনা করে ঠিক করুন, তারপর আবার শিডিউল করুন।",
    ],
    en: [
      "The post text/settings broke a platform rule (e.g. text too long).",
      "Edit the post to fix it, then schedule again.",
    ],
    retryable: false,
  },
  duplicate: {
    bn: [
      "একই লেখার পোস্ট সম্প্রতি গেছে বলে ডুপ্লিকেট সুরক্ষা আটকেছে।",
      "লেখা একটু বদলে আবার শিডিউল করুন, অথবা শিডিউলের সময় override-এ টিক দিন।",
    ],
    en: [
      "The duplicate guard stopped this because an identical post went out recently.",
      "Change the text a little and schedule again, or tick the override when scheduling.",
    ],
    retryable: false,
  },
  media: {
    bn: [
      "ছবি/ভিডিও ফাইলটি প্ল্যাটফর্ম নিতে পারেনি (ফরম্যাট, সাইজ বা লিংক সমস্যা)।",
      "মিডিয়া বদলে/আবার আপলোড করে পোস্টটি সম্পাদনা করুন, তারপর আবার শিডিউল করুন।",
    ],
    en: [
      "The platform could not accept the image/video (format, size or link problem).",
      "Replace/re-upload the media, edit the post, then schedule again.",
    ],
    retryable: false,
  },
  network: {
    bn: [
      "নেটওয়ার্ক/সার্ভার সমস্যায় অনুরোধটি পৌঁছায়নি।",
      "কিছুক্ষণ পরে Retry চাপুন — সাধারণত নিজে থেকেই ঠিক হয়ে যায়।",
    ],
    en: [
      "A network/server problem stopped the request from arriving.",
      "Press Retry after a short wait — this usually fixes itself.",
    ],
    retryable: true,
  },
  not_supported: {
    bn: [
      "এই প্ল্যাটফর্মের অফিসিয়াল API দিয়ে এই কাজটি করা যায় না।",
      "ওই প্ল্যাটফর্মে হাতে করে কাজটি করুন; বাকি প্ল্যাটফর্মে পোস্ট ঠিকমতো গেছে কিনা দেখুন।",
    ],
    en: [
      "This platform's official API does not allow this action.",
      "Do it manually on that platform; check the other platforms published fine.",
    ],
    retryable: false,
  },
  unknown: {
    bn: [
      "পোস্টটি ব্যর্থ হয়েছে — সঠিক কারণ নিচের আসল error লেখায় আছে।",
      "আসল error পড়ুন; বুঝতে না পারলে কিছুক্ষণ পরে একবার Retry চাপুন, বারবার ব্যর্থ হলে অ্যাকাউন্ট আবার কানেক্ট করুন।",
    ],
    en: [
      "The post failed — the exact reason is in the original error text below.",
      "Read the original error; if unclear, Retry once after a wait, and reconnect the account if it keeps failing.",
    ],
    retryable: true,
  },
};

/** Classify a stored target error ("kind: message" or raw text). */
export function classifyPlatformError(
  error: string | null | undefined,
): PlatformErrorCategory {
  const text = (error ?? "").toLowerCase();
  if (!text.trim()) return "unknown";
  if (
    text.includes("duplicate_blocked") ||
    text.includes("identical") && text.includes("24h")
  ) {
    return "duplicate";
  }
  if (
    text.includes("rate_limited") ||
    text.includes("rate limit") ||
    text.includes("too many requests") ||
    text.includes("(#4)") ||
    text.includes("(#17)") ||
    text.includes("(#32)") ||
    text.includes("http 429")
  ) {
    return "rate_limited";
  }
  if (
    text.includes("quota") ||
    text.includes("quotaexceeded") ||
    text.includes("daily limit")
  ) {
    return "quota";
  }
  if (
    text.includes("permission") ||
    text.includes("insufficient") && text.includes("scope") ||
    text.includes("(#200)") ||
    text.includes("not authorized") ||
    text.includes("forbidden") ||
    text.includes("http 403")
  ) {
    return "permission";
  }
  if (
    text.startsWith("auth:") ||
    text.includes("token expired") ||
    text.includes("expired") && text.includes("token") ||
    text.includes("(#190)") ||
    text.includes("invalid_grant") ||
    text.includes("reconnect needed") ||
    text.includes("not connected") ||
    text.includes("http 401") ||
    text.includes("unauthorized")
  ) {
    return "auth_expired";
  }
  if (
    text.includes("not_supported") ||
    text.includes("not supported") ||
    text.includes("does not support")
  ) {
    return "not_supported";
  }
  if (
    text.includes("media") ||
    text.includes("video") && (text.includes("fetch") || text.includes("upload")) ||
    text.includes("image") && text.includes("fetch") ||
    text.includes("file_url") ||
    text.includes("needs an image") ||
    text.includes("needs a video")
  ) {
    return "media";
  }
  if (
    text.startsWith("validation:") ||
    text.includes("too long") ||
    text.includes("character") && text.includes("limit") ||
    text.includes("invalid") && text.includes("parameter")
  ) {
    return "validation";
  }
  if (
    text.startsWith("transient:") ||
    text.includes("network") ||
    text.includes("fetch failed") ||
    text.includes("timed out") ||
    text.includes("timeout") ||
    text.includes("http 500") ||
    text.includes("http 502") ||
    text.includes("http 503")
  ) {
    return "network";
  }
  return "unknown";
}

/** Explain a stored error in Bangla or English. */
export function explainPlatformError(
  error: string | null | undefined,
  lang: "bn" | "en",
): ExplainedError {
  const category = classifyPlatformError(error);
  const entry = TEXT[category];
  const [message, action] = lang === "bn" ? entry.bn : entry.en;
  return { category, message, action, retryable: entry.retryable };
}
