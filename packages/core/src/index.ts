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
  MAX_BULK_SCHEDULE_ROWS,
  bulkRowBody,
  bulkScheduleCsvTemplate,
  effectivePlatforms,
  extractLinks,
  findBulkDuplicates,
  isValidBulkDate,
  isValidBulkLink,
  isValidBulkTime,
  parseBulkCsv,
  parseBulkPaste,
  planBulkSchedule,
  validateBulkRows,
} from "./bulkSchedule";
export type {
  BulkDuplicateWarning,
  BulkParseResult,
  BulkRowError,
  BulkRowErrorCode,
  BulkSchedulePlan,
  BulkScheduleRow,
  DuplicateMode,
  ExistingPostLike,
  PlannedBulkPost,
} from "./bulkSchedule";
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
  defaultAutoReplySettings,
  effectiveAutoReplyMode,
  isOptOutText,
  matchRule,
  renderDmText,
  evaluateComment,
  evaluateAutoReply,
  applyDecision,
  applyAutoReplyDecision,
  buildRunRecord,
  buildAutoReplyLog,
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
  AutoReplyMode,
  AutoReplySettings,
  AutoReplyOutcome,
  AutoReplyReason,
  AutoReplyDecision,
  AutoReplyLogEntry,
} from "./inbox";
export {
  buildKpiGoal,
  currentValueForGoal,
  goalProgress,
  goalsProgress,
  isKpiMetric,
  KPI_METRICS,
  removeKpiGoal,
  validateKpiGoalInput,
} from "./kpiGoals";
export type {
  KpiCurrentStats,
  KpiGoal,
  KpiGoalInput,
  KpiGoalProgress,
  KpiGoalStatus,
  KpiGoalValidation,
  KpiGoalValidationError,
  KpiMetric,
} from "./kpiGoals";
export {
  MAX_USAGE_ENTRIES,
  USAGE_RETENTION_DAYS,
  recordUsage,
  summarizeUsage,
} from "./usage";
export type { UsageEntry, UsageFeature, UsagePeriodSummary, UsageProvider, UsageSummary } from "./usage";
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
  buildReportSchedule,
  computeReportNextRun,
  formatsFor,
  isReportDue,
  planDelivery,
  reportArchiveFilename,
  reportPeriodFor,
  reportStoragePath,
  validateReportSchedule,
} from "./reportSchedules";
export type {
  ReportArchive,
  ReportDestination,
  ReportFormat,
  ReportFrequency,
  ReportRunStatus,
  ReportSchedule,
  ReportScheduleInput,
  ReportScheduleValidationError,
  DeliveryPlan,
} from "./reportSchedules";
export {
  LISTENING_LIVE_PLATFORMS,
  isListeningAvailable,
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
export {
  buildSentimentPrompt,
  classifySentiment,
  classifySentimentKeyword,
  parseGeminiSentiment,
  summarizeSentiment,
  SENTIMENT_LABELS,
} from "./sentiment";
export type {
  SentimentLabel,
  SentimentSource,
  SentimentResult,
  SentimentSummary,
} from "./sentiment";
export {
  computeNextRun,
  daysBetween,
  isValidTimeOfDay,
  validateQueueCadence,
  weekdayOf,
  zonedDateKey,
} from "./queues";
export type {
  QueueCadence,
  QueueCadenceType,
  QueueItemStatus,
  QueueStatus,
} from "./queues";
export {
  WEBHOOK_EVENTS,
  WEBHOOK_TEST_EVENT,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  WEBHOOK_SIGNATURE_TOLERANCE_SEC,
  generateWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature,
  buildWebhookBody,
  deliverWebhook,
  dispatchWebhooks,
  createWebhookNotifier,
  isWebhookEvent,
} from "./webhooks";
export type {
  WebhookEvent,
  WebhookDispatchEvent,
  WebhookSubscription,
  WebhookDelivery,
  WebhookDeliveryInput,
  WebhookDeliveryResult,
  WebhookDispatchSummary,
  WebhookStore,
  WebhookNotifier,
  WebhookBody,
} from "./webhooks";

export {
  META_TOKEN_KEY_VERSION,
  parseEncryptionKey,
  encryptMetaToken,
  decryptMetaToken,
} from "./metaCrypto";
export type { EncryptedToken, TokenBinding } from "./metaCrypto";

export {
  DUPLICATE_WINDOW_MS,
  RATE_LIMIT_PER_DAY,
  AUDIT_ACTIONS,
  duplicateFingerprint,
  findBatchIdenticalDuplicates,
  findIdenticalDuplicates,
  localDayKey,
  normalizeDuplicateLink,
  normalizePostText,
  rateLimitWarnings,
  sanitizeAuditMetadata,
  sanitizeAuditText,
  schedulerMayPublish,
  statusForSchedule,
} from "./safety";
export type {
  ApprovalPostStatus,
  AuditAction,
  DuplicateCandidate,
  DuplicateHit,
  RateCandidate,
  RateWarning,
  SafetyPostLike,
} from "./safety";
export {
  analyticsUnavailableReason,
  classifyAnalyticsError,
  normalizeProviderMetrics,
  summarizeAnalyticsWindow,
} from "./postAnalytics";
export type {
  AnalyticsErrorCategory,
  AnalyticsWindowSummary,
  ClassifiedAnalyticsError,
  MetricField,
  NormalizedPostMetrics,
  PlatformAnalyticsSummary,
  StoredPostMetric,
} from "./postAnalytics";
// Phase C (v0.5.0): UTM link builder + campaign tags.
export { buildUtmUrl, campaignTags, slugifyUtmValue } from "./utm";
export type { UtmParams } from "./utm";
// Phase C (v0.5.0): Bangla platform-error explanations.
export { classifyPlatformError, explainPlatformError } from "./errorMessages";
export type { ExplainedError, PlatformErrorCategory } from "./errorMessages";
