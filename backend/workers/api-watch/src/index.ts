// @social-hub/api-watch — platform changelog watcher (Phase 9, Prompt 9.4).
// The daily job runs in GitHub Actions (see .github/workflows/api-watch.yml),
// not in a Worker: it fetches official changelog pages with Node fetch.
export {
  sha256Hex,
  extractMainText,
  detectChanges,
  draftChangelogEntry,
  issueBodyFor,
  buildPlatformStatus,
} from "./apiWatch";
export type {
  WatchSource,
  WatchState,
  WatchStateEntry,
  PageChange,
  ChangelogDraft,
  CanaryResult,
  ProviderStatus,
  PlatformStatusFile,
} from "./apiWatch";
