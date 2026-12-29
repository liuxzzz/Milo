import type {
  ChatFiling,
  ConversationTurn,
  FilingDecision,
  FilingSource,
  HistoryFailure,
  HistoryJob,
  HistoryPlan,
  HoldingWatchResult,
  InvestmentPreferences,
  LedgerAccount,
  LedgerHolding,
  Mandate,
  PeriodicBody,
  PeriodicCadence,
  PeriodicPlan,
  StoredFilingEvidence,
  ThsMonth,
  TradePrice,
  WatchCheck,
  WatchMetric,
} from "@milo/contracts";
import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/** Milo owns business records. Mastra owns a separate runtime schema. */
export const miloSchema = pgSchema("milo");

export const ledgerImports = miloSchema.table("ledger_account_imports", {
  ownerId: text("owner_id").primaryKey(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull(),
  source: text("source").$type<"csv" | "ths">().notNull().default("ths"),
});

export const ledgerHistory = miloSchema.table(
  "ledger_history",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => ledgerImports.ownerId, { onDelete: "cascade" }),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull(),
    source: text("source").$type<"csv" | "ths">().notNull(),
    accounts: jsonb("accounts").$type<LedgerAccount[]>().notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.ownerId, row.importedAt] }),
    check(
      "ledger_history_accounts_array",
      sql`jsonb_typeof(${row.accounts}) = 'array'`
    ),
  ]
);

export const tradeJournals = miloSchema.table("trade_journals", {
  ownerId: text("owner_id").primaryKey(),
  revision: uuid("revision").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull(),
  entries: jsonb("entries").$type<unknown>().notNull(),
});

// Each month is a complete read of a bounded period. Neither the user's
// uploaded journal nor the replaceable current holdings own these records.
function thsMonthColumns() {
  return {
    ownerId: text("owner_id").notNull(),
    month: text("month").notNull(),
    through: date("through").notNull(),
    revision: uuid("revision").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull(),
    accounts: jsonb("accounts").$type<ThsMonth["accounts"]>().notNull(),
  };
}

export const thsMonths = miloSchema.table(
  "ths_months",
  {
    ...thsMonthColumns(),
    // Listing the available periods should not require reading private rows.
    accountCount: integer("account_count").notNull(),
    transactionCount: integer("transaction_count").notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.ownerId, row.month] }),
    check(
      "ths_months_period",
      sql`${row.month} = to_char(${row.through}, 'YYYY-MM')`
    ),
    check(
      "ths_months_counts",
      sql`${row.accountCount} = jsonb_array_length(${row.accounts}) and ${row.transactionCount} >= 0`
    ),
  ]
);

export const thsMonthHistory = miloSchema.table(
  "ths_month_history",
  thsMonthColumns(),
  (row) => [
    primaryKey({ columns: [row.ownerId, row.month, row.revision] }),
    foreignKey({
      columns: [row.ownerId, row.month],
      foreignColumns: [thsMonths.ownerId, thsMonths.month],
    }).onDelete("cascade"),
  ]
);

export const periodicPlans = miloSchema.table(
  "periodic_plans",
  {
    ownerId: text("owner_id").notNull(),
    cadence: text("cadence").$type<PeriodicCadence>().notNull(),
    enabled: boolean("enabled").notNull(),
    revision: uuid("revision").notNull(),
    nextDueAt: timestamp("next_due_at", { withTimezone: true, precision: 3 }),
    alertMode: text("alert_mode").$type<PeriodicPlan["alertMode"]>().notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.ownerId, row.cadence] }),
    check(
      "periodic_cadence",
      sql`${row.cadence} in ('daily', 'weekly', 'monthly')`
    ),
    check("periodic_due", sql`${row.enabled} = (${row.nextDueAt} is not null)`),
    check(
      "periodic_alert_mode",
      sql`${row.alertMode} in ('all', 'deviations')`
    ),
  ]
);

export const periodicEditions = miloSchema.table(
  "periodic_editions",
  {
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    cadence: text("cadence").$type<PeriodicCadence>().notNull(),
    revision: uuid("revision").notNull(),
    start: date("start_date").notNull(),
    end: date("end_date").notNull(),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true, precision: 3 }),
    alert: boolean("alert").notNull(),
    body: jsonb("body").$type<PeriodicBody>().notNull(),
  },
  (row) => [
    foreignKey({
      name: "periodic_edition_plan",
      columns: [row.ownerId, row.cadence],
      foreignColumns: [periodicPlans.ownerId, periodicPlans.cadence],
    }),
    unique("periodic_edition_period").on(row.ownerId, row.cadence, row.start),
    check("periodic_range", sql`${row.start} <= ${row.end}`),
    check(
      "periodic_body",
      sql`coalesce(${row.body}->>'kind' = 'ready' or (${row.body}->>'kind' = 'missing' and ${row.alert}), false)`
    ),
    index("periodic_inbox").on(
      row.ownerId,
      row.createdAt.desc(),
      row.id.desc()
    ),
    index("periodic_missing")
      .on(row.ownerId, row.cadence, row.start)
      .where(sql`${row.body}->>'kind' = 'missing'`),
  ]
);

export const ledgerAccounts = miloSchema.table(
  "ledger_accounts",
  {
    ownerId: text("owner_id")
      .notNull()
      .references(() => ledgerImports.ownerId, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    currency: text("currency"),
    totalAsset: text("total_asset"),
    sourceAsOf: text("source_as_of"),
    holdings: jsonb("holdings").$type<LedgerHolding[]>(),
  },
  (account) => [
    primaryKey({ columns: [account.ownerId, account.externalId] }),
    check(
      "ledger_holdings_array",
      sql`jsonb_typeof(${account.holdings}) = 'array'`
    ),
  ]
);

export const mandates = miloSchema.table(
  "investment_mandates",
  {
    id: uuid("id").primaryKey(),
    issuerId: text("issuer_id").notNull(),
    source: text("source").$type<FilingSource>().notNull().default("sec"),
    question: text("question").notNull(),
    watchMetric: text("watch_metric").$type<WatchMetric>(),
    questionRevision: integer("question_revision").notNull().default(1),
    cadence: text("cadence").$type<Mandate["cadence"]>().notNull(),
    status: text("status")
      .$type<Mandate["status"]>()
      .default("active")
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    nextCheckAt: timestamp("next_check_at", {
      withTimezone: true,
    }).defaultNow(),
    lastCheckFailed: boolean("last_check_failed").default(false).notNull(),
    lastCheckNewCount: integer("last_check_new_count"),
    latestAccession: text("latest_accession"),
    lease: uuid("lease"),
    leasedDecisionId: uuid("leased_decision_id"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  },
  (row) => [
    check(
      "mandate_watch_metric",
      sql`${row.watchMetric} in ('revenue', 'grossMargin', 'operatingCashFlow')`
    ),
    index("mandate_due").on(row.status, row.nextCheckAt),
    check(
      "mandate_issuer",
      sql`(${row.source} = 'sec' and ${row.issuerId} ~ '^[0-9]{10}$') or (${row.source} = 'smic' and ${row.issuerId} = '688981')`
    ),
    check(
      "mandate_status",
      sql`${row.status} in ('active', 'paused', 'stopped')`
    ),
    check("mandate_cadence", sql`${row.cadence} in ('daily', 'weekly')`),
  ]
);

export const mandateQuestionRevisions = miloSchema.table(
  "mandate_question_revisions",
  {
    requestId: uuid("request_id").unique(),
    mandateId: uuid("mandate_id")
      .notNull()
      .references(() => mandates.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    question: text("question").notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.mandateId, row.revision] }),
    check("mandate_question_positive_revision", sql`${row.revision} > 0`),
  ]
);

// This journal belongs to the single local owner, independently of any mandate or holding.
export const issuerThesisRevisions = miloSchema.table(
  "issuer_thesis_revisions",
  {
    id: uuid("id").primaryKey(),
    source: text("source").$type<FilingSource>().notNull(),
    issuerId: text("issuer_id").notNull(),
    revision: integer("revision").notNull(),
    rationale: text("rationale").notNull(),
    reviewQuestion: text("review_question").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (row) => [
    unique("issuer_thesis_version").on(row.source, row.issuerId, row.revision),
    check(
      "issuer_thesis_key",
      sql`(${row.source} = 'sec' and ${row.issuerId} ~ '^[0-9]{10}$' and ${row.issuerId} <> '0000000000') or (${row.source} = 'smic' and ${row.issuerId} = '688981')`
    ),
    check("issuer_thesis_positive_revision", sql`${row.revision} > 0`),
    check(
      "issuer_thesis_rationale_length",
      sql`char_length(${row.rationale}) between 1 and 2000`
    ),
    check(
      "issuer_thesis_question_length",
      sql`char_length(${row.reviewQuestion}) <= 1000`
    ),
  ]
);

export const mandateFindings = miloSchema.table(
  "mandate_findings",
  {
    mandateId: uuid("mandate_id")
      .notNull()
      .references(() => mandates.id, { onDelete: "cascade" }),
    accession: text("accession").notNull(),
    filedOn: text("filed_on").notNull(),
    collectedAt: timestamp("collected_at", {
      withTimezone: true,
      precision: 3,
    }).defaultNow(),
    isRead: boolean("is_read").default(false),
    announcedInChat: boolean("announced_in_chat").notNull().default(false),
    questionAtReview: text("question_at_review").notNull(),
    priorDecisionId: uuid("prior_decision_id").references(
      (): AnyPgColumn => filingDecisions.id
    ),
    followUpSummary: text("follow_up_summary"),
    thesisRevisionId: uuid("thesis_revision_id").references(
      () => issuerThesisRevisions.id
    ),
    evidence: jsonb("evidence").$type<StoredFilingEvidence>().notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.mandateId, row.accession] }),
    index("mandate_recent_findings").on(
      row.mandateId,
      row.filedOn,
      row.accession
    ),
    index("filing_inbox_order").on(
      row.collectedAt.desc().nullsLast(),
      row.filedOn.desc(),
      row.mandateId.desc(),
      row.accession.desc()
    ),
    index("filing_inbox_unread")
      .on(
        row.collectedAt.desc().nullsLast(),
        row.filedOn.desc(),
        row.mandateId.desc(),
        row.accession.desc()
      )
      .where(sql`${row.isRead} = false`),
  ]
);

export const filingDecisions = miloSchema.table(
  "filing_decisions",
  {
    id: uuid("id").primaryKey(),
    sequence: bigserial("sequence", { mode: "bigint" }).notNull(),
    mandateId: uuid("mandate_id").notNull(),
    accession: text("accession").notNull(),
    assessment: text("assessment")
      .$type<FilingDecision["assessment"]>()
      .notNull(),
    note: text("note").notNull(),
    followUpQuestion: text("follow_up_question").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (row) => [
    foreignKey({
      columns: [row.mandateId, row.accession],
      foreignColumns: [mandateFindings.mandateId, mandateFindings.accession],
    }).onDelete("cascade"),
    check(
      "filing_decision_assessment",
      sql`${row.assessment} in ('keep', 'revisit', 'insufficient')`
    ),
    index("decision_timeline").on(row.mandateId, row.sequence),
    index("filing_latest_decision").on(
      row.mandateId,
      row.accession,
      row.sequence
    ),
  ]
);

export const decisionRelations = relations(filingDecisions, ({ one }) => ({
  mandate: one(mandates, {
    fields: [filingDecisions.mandateId],
    references: [mandates.id],
  }),
  filing: one(mandateFindings, {
    relationName: "findingDecisions",
    fields: [filingDecisions.mandateId, filingDecisions.accession],
    references: [mandateFindings.mandateId, mandateFindings.accession],
  }),
}));

export const mandateRelations = relations(mandates, ({ many }) => ({
  findings: many(mandateFindings),
  decisions: many(filingDecisions),
}));
export const findingRelations = relations(mandateFindings, ({ one, many }) => ({
  decisions: many(filingDecisions, { relationName: "findingDecisions" }),
  thesisAtReview: one(issuerThesisRevisions, {
    relationName: "thesisAtReview",
    fields: [mandateFindings.thesisRevisionId],
    references: [issuerThesisRevisions.id],
  }),
  priorDecision: one(filingDecisions, {
    relationName: "previousDecision",
    fields: [mandateFindings.priorDecisionId],
    references: [filingDecisions.id],
  }),
  mandate: one(mandates, {
    fields: [mandateFindings.mandateId],
    references: [mandates.id],
  }),
}));

export const investmentProfiles = miloSchema.table("investment_profiles", {
  ownerId: text("owner_id").primaryKey(),
  revision: uuid("revision").notNull(),
  profile: jsonb("profile").$type<InvestmentPreferences>(),
});

export const chatMandateReceipts = miloSchema.table("chat_mandate_receipts", {
  requestId: uuid("request_id").primaryKey(),
  commandDigest: text("command_digest").notNull(),
  outcome: text("outcome")
    .$type<"changed" | "ambiguous" | "missing" | "stopped">()
    .notNull(),
  mandateId: uuid("mandate_id").references(() => mandates.id, {
    onDelete: "set null",
  }),
});

export const chatProfileReceipts = miloSchema.table("chat_profile_receipts", {
  requestId: uuid("request_id").primaryKey(),
  editDigest: text("edit_digest").notNull(),
});

export const chatResearchDrafts = miloSchema.table("chat_research_drafts", {
  id: uuid("id").primaryKey(),
  source: text("source").$type<FilingSource>().notNull(),
  issuerId: text("issuer_id").notNull(),
  rationale: text("rationale").notNull(),
  reviewQuestion: text("review_question").notNull(),
  expectedRevision: integer("expected_revision").notNull(),
  filing: jsonb("filing").$type<ChatFiling>(),
  assessment: text("assessment").$type<FilingDecision["assessment"]>(),
  priorDecisionId: uuid("prior_decision_id"),
  status: text("status")
    .$type<"pending" | "saved" | "cancelled">()
    .notNull()
    .default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const conversations = miloSchema.table("conversations", {
  id: uuid("id").primaryKey(),
  title: text("title").notNull().default("新对话"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  activeAttempt: uuid("active_attempt"),
  busyUntil: timestamp("busy_until", { withTimezone: true }),
});
export const conversationTurns = miloSchema.table(
  "conversation_turns",
  {
    id: uuid("id").primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    sequence: bigserial("sequence", { mode: "bigint" }).notNull(),
    turn: jsonb("turn").$type<ConversationTurn>().notNull(),
  },
  (row) => [
    index("conversation_turn_order").on(row.conversationId, row.sequence),
  ]
);

// Owner-provided closing observations never alter a provider report.
export const tradePriceBooks = miloSchema.table(
  "trade_price_books",
  {
    ownerId: text("owner_id").primaryKey(),
    revision: uuid("revision").notNull(),
    importedAt: timestamp("imported_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    rows: jsonb("rows").$type<TradePrice[]>().notNull(),
  },
  (t) => [
    check(
      "trade_price_rows",
      sql`jsonb_typeof(${t.rows}) = 'array' AND jsonb_array_length(${t.rows}) <= 2000`
    ),
  ]
);

// The cursor advances in the same transaction as any notification. The
// archived ledger is the queue, so no second copy of every portfolio is made.
export const holdingWatches = miloSchema.table(
  "holding_watches",
  {
    ownerId: text("owner_id").primaryKey(),
    revision: uuid("revision").notNull(),
    enabled: boolean("enabled").notNull(),
    through: timestamp("through", { withTimezone: true, precision: 3 }),
    last: jsonb("last").$type<WatchCheck>(),
  },
  (row) => [
    check(
      "holding_watch_cursor",
      sql`(${row.enabled} OR ${row.through} IS NULL) AND (${row.last} IS NULL OR ${row.through} IS NOT NULL)`
    ),
  ]
);
export const holdingAlerts = miloSchema.table(
  "holding_alerts",
  {
    id: uuid("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => holdingWatches.ownerId, { onDelete: "cascade" }),
    previous: timestamp("previous", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    current: timestamp("current", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    source: text("source").$type<"ths" | "csv">().notNull(),
    result: jsonb("result").$type<HoldingWatchResult>().notNull(),
    readAt: timestamp("read_at", { withTimezone: true, precision: 3 }),
  },
  (row) => [
    unique("holding_alert_snapshot").on(row.ownerId, row.current),
    check(
      "holding_alert_order",
      sql`${row.previous}<${row.current} AND ${row.source} IN ('ths','csv')`
    ),
    index("holding_alert_unread")
      .on(row.ownerId)
      .where(sql`${row.readAt} IS NULL`),
  ]
);

// Only one confirmed range can run for this owner. Imported months keep their
// own revision history when a later range replaces this progress record.
export const historySyncs = miloSchema.table(
  "history_syncs",
  {
    ownerId: text("owner_id").primaryKey(),
    id: uuid("id").notNull(),
    plan: jsonb("plan").$type<HistoryPlan>().notNull(),
    status: text("status").$type<HistoryJob["status"]>().notNull(),
    startedAt: timestamp("started_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    nextAt: timestamp("next_at", {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    completed: integer("completed").notNull(),
    failure: text("failure").$type<HistoryFailure>(),
    attempt: uuid("attempt"),
    tries: integer("tries").notNull(),
  },
  (r) => [
    check(
      "history_sync_state",
      sql`${r.status} IN ('waiting','running','stopped','failed','completed') AND (${r.status}='running')=(${r.attempt} IS NOT NULL) AND (${r.status}='failed')=(${r.failure} IS NOT NULL)`
    ),
    check(
      "history_sync_counts",
      sql`${r.completed} BETWEEN 0 AND 13 AND ${r.tries} BETWEEN 0 AND 2`
    ),
  ]
);
