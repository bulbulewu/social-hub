// @social-hub/core — business logic (Phase 3: bulk CSV + RSS).
// Scheduler/queue/retry live in the Worker packages; the pure,
// testable transforms live here so the web UI and the Workers share
// exactly the same validation and dedupe rules.
export const PACKAGE_NAME = "@social-hub/core";
export default PACKAGE_NAME;

export {
  CSV_COLUMNS,
  csvTemplate,
  parseCsv,
  parseCsvRecords,
  rowsToScheduledPosts,
  zonedTimeToUtc,
  isValidTimezone,
} from "./bulk";
export type {
  CsvRow,
  CsvRowError,
  CsvParseResult,
  ScheduledPostDraft,
} from "./bulk";
export {
  BULK_UNDO_WINDOW_MS,
  PUBLISH_LOCK_STALE_MS,
  applyBulkDelete,
  applyBulkReschedule,
  isPublishingNow,
  isUndoExpired,
  planBulkDelete,
  planBulkReschedule,
  pruneExpiredOperations,
  snapshotPost,
  snapshotPosts,
  undoBulkOperation,
  undoRemainingMs,
} from "./bulkOps";
export type {
  BulkApplyResult,
  BulkOperation,
  BulkOperationKind,
  BulkPlan,
  BulkPostLike,
  BulkPostSnapshot,
  BulkRefusal,
  BulkRefusalReason,
  BulkTargetLike,
  BulkUndoResult,
} from "./bulkOps";

export {
  DEFAULT_RSS_TEMPLATE,
  parseRss,
  applyRssTemplate,
  processRssItems,
  plainText,
} from "./rss";
export type {
  RssItem,
  RssFeedConfig,
  RssDraft,
  RssProcessResult,
} from "./rss";
export {
  DEFAULT_DAILY_CAP,
  MESSAGING_WINDOW_MS,
  COMMENT_REPLY_WINDOW_MS,
  PER_USER_DM_WINDOW_MS,
  OPT_OUT_KEYWORDS,
  emptyRuleEngineState,
  isOptOutText,
  matchRule,
  renderDmText,
  evaluateComment,
  applyDecision,
  buildRunRecord,
} from "./inbox";
export type {
  InboxProvider,
  InboxChannel,
  IncomingComment,
  RuleTrigger,
  RuleAction,
  RuleConditions,
  AutomationRule,
  AutomationRun,
  SavedReply,
  RuleEngineState,
  DmReason,
  DmDecision,
} from "./inbox";
export {
  aggregateMetrics,
  buildHeatmap,
  engagementOfSnapshot,
  engagementRate,
  metricsToCsv,
} from "./metrics";
export type { MetricSnapshot, MetricPlatform, PlatformSummary, MetricsSummary, HeatmapCell } from "./metrics";
export {
  buildPdfReportData,
  latinSafe,
  pdfReportFilename,
  toPdfText,
  transliterateBengali,
} from "./pdfReport";
export type { PdfTopPost, PdfPlatformRow, PdfReportData, BuildPdfReportInput } from "./pdfReport";
export {
  listeningAvailability,
  matchMentions,
  validateMonitor,
} from "./listening";
export {
  COMPETITOR_PLATFORMS,
  buildComparisonRows,
  buildCompetitor,
  competitorStatsAvailability,
  effectiveStats,
  isCompetitorPlatform,
  parseYouTubeChannelListResponse,
  removeCompetitor,
  validateCompetitor,
} from "./competitors";
export type {
  ComparisonRow,
  Competitor,
  CompetitorInput,
  CompetitorPlatform,
  CompetitorStats,
  CompetitorStatsAvailability,
  CompetitorStatsSource,
  CompetitorValidationError,
  OwnStats,
  ParseYouTubeChannelError,
  YouTubeChannelStats,
} from "./competitors";
export type {
  ListeningPlatform,
  ListeningSource,
  ListeningAvailability,
  KeywordMonitor,
  Mention,
  KeywordAlert,
} from "./listening";
export {
  DEFAULT_BIO_THEME,
  createBioPage,
  validateBioLink,
  addBioLink,
  moveBioLink,
  toggleBioLink,
  removeBioLink,
  recordBioClick,
  totalBioClicks,
  renderBioHtml,
} from "./bio";
export type { BioLink, BioTheme, BioPage } from "./bio";
export { qrPngDataUrl, qrSvg } from "./qr";
