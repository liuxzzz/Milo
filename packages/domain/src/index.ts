import { z } from "zod";

export { Decimal } from "decimal.js";

export const healthResponseSchema = z.object({
  service: z.string().min(1),
  status: z.enum(["ok", "unavailable"]),
  timestamp: z.iso.datetime(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
export { buildAllocation } from "./allocation.js";
export { isAllocationScenarioRequest } from "./allocation-intent.js";
export { findAllocationHolding } from "./allocation-selection.js";
export { accountConcentration } from "./concentration.js";
export {
  type ComparisonBasis,
  readComparisonBasis,
} from "./disclosure-comparison.js";
export {
  type FollowUpGrounding,
  type FollowUpMetricCandidate,
  filingMetricLabel,
  groundFilingFollowUp,
  resolveFollowUpMetric,
} from "./filing-follow-up.js";
export {
  filingSelectionText,
  matchSecMetrics,
  matchSmicMetrics,
  secMetricSchema,
  smicMetricSchema,
} from "./filing-interests.js";
export * from "./history-sync.js";
export {
  type HoldingIssuerMatch,
  type HoldingIssuerReport,
  type HoldingIssuerSelection,
  holdingIssuers,
} from "./holding-issuers.js";
export { checkHoldingChanges } from "./holding-watch.js";
export { isInvestigationRequest } from "./investigation-intent.js";
export {
  issuerName,
  matchHoldingIssuer,
  matchQuestionIssuer,
  namedIssuer,
  type SupportedIssuer,
  supportedIssuers,
} from "./issuers.js";
export {
  isPersonalMemoryRequest,
  isTradeHabitRequest,
  isTradeStyleRequest,
} from "./memory-intent.js";
export {
  checkHoldingLimit,
  type HoldingLimitCheck,
  holdingLimitPercent,
} from "./memory-limits.js";
export {
  isHoldingWatchRequest,
  isPeriodicRequest,
  latestReviewDue,
  reviewWindow,
} from "./periodic-calendar.js";
export { buildPeriodicDigest } from "./periodic-digest.js";
export {
  analyzePortfolio,
  type PortfolioReport,
  type PortfolioScenario,
  type PortfolioTarget,
  simulatePortfolio,
} from "./portfolio.js";
export {
  formatPortfolioHolding,
  formatPortfolioReport,
  formatPortfolioScenario,
  type PortfolioView,
} from "./portfolio-text.js";
export { compareReviews, declineOutcome, pendingReviews } from "./review.js";
export {
  requestedSmicCashMetrics,
  type SmicCashMetric,
  unsupportedSmicMetrics,
} from "./smic-cash-profit.js";
export {
  attributeThsAccount,
  type ContributionLine,
  contributionRanking,
} from "./ths-attribution.js";
export { buildThsCalendar } from "./ths-calendar.js";
export { analyzeThsCash } from "./ths-cash.js";
export { compareThsClosures } from "./ths-closure-stats.js";
export { compareThsPeriods } from "./ths-comparison.js";
export { thsReportCurrencyIssue } from "./ths-currency.js";
export { accountDrawdownLimit, buildThsCurve } from "./ths-curve.js";
export {
  replayThsCycle,
  thsCurrencyCode,
  thsTradeSide,
  traceThsQuantity,
} from "./ths-cycle.js";
export { buildThsDrawdownDays } from "./ths-drawdown-days.js";
export {
  analyzeThsHabits,
  type HabitAnalysis,
  type HabitGroup,
  type HabitTrade,
  habitRule,
} from "./ths-habits.js";
export {
  checkHoldSale,
  holdCurrencyConflict,
  isHoldScenarioRequest,
  simulateThsHold,
} from "./ths-hold.js";
export { attributeThsPeriod } from "./ths-period.js";
export { analyzeThsPosition, readThsPosition } from "./ths-position.js";
export {
  analyzeThsRedemption,
  thsRedemptionCurrencyIssue,
  thsRedemptionInstrumentIssue,
} from "./ths-redemption.js";
export {
  analyzeTradeTiming,
  priceTemplate,
  type TimingGroup,
} from "./ths-trade-timing.js";
export { describeTradingStyle } from "./ths-trading-style.js";
export { compareThsTrend } from "./ths-trend.js";
export { isTradeTimingRequest } from "./timing-intent.js";
export {
  formatSingleTrade,
  formatTradeReport,
  type TradeView,
} from "./trade-text.js";
export * from "./trades.js";
