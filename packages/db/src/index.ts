import { existsSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import * as schema from "./schema.js";

export {
  listFilingDecisions,
  recordFilingDecision,
} from "./filing-decisions.js";
export {
  acknowledgeFilingAnnouncement,
  listFilingInbox,
  readChatFiling,
  setFilingRead,
} from "./filing-inbox.js";
export {
  readInvestmentProfile,
  saveChatProfileField,
  saveInvestmentProfile,
} from "./investment-profile.js";
export {
  IssuerThesisConflictError,
  listIssuerThesisHistory,
  listThesisIssuers,
  readIssuerThesis,
  readIssuerThesisIdForPublication,
  saveIssuerThesis,
} from "./issuer-thesis.js";
export {
  createLedgerRepository,
  type ImportedLedgerAccount,
  LedgerSnapshotConflictError,
} from "./ledger-repository.js";
export {
  createMandateRepository,
  MandateConflictError,
} from "./mandate-repository.js";
export { periodicRepository } from "./periodic-reviews.js";
export { miloSchema } from "./schema.js";

export type DatabaseOptions = {
  maxConnections?: number;
  onPoolError?: (error: Error) => void;
} & (
  | { connectionString: string; fromPgEnvironment?: false }
  | { connectionString?: never; fromPgEnvironment: true }
);

export function assertLocalDatabaseTarget(connectionString?: string) {
  const connection = connectionString === undefined ? {} : { connectionString };
  // Resolve with the driver so a query-string or environment host override
  // cannot make the actual destination differ from the one we check.
  let host: string;
  try {
    ({ host } = new Client(connection));
  } catch {
    // biome-ignore lint/style/useErrorCause: driver errors can contain a connection URL.
    throw new Error("Invalid local PostgreSQL configuration.");
  }
  const localContainer =
    host === "postgres" &&
    process.env.PGHOST === "postgres" &&
    existsSync("/.dockerenv");
  if (
    !(
      ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host) ||
      host.startsWith("/") ||
      localContainer
    )
  ) {
    throw new Error("Milo requires a local PostgreSQL connection.");
  }
  return host;
}

/** Create one instance per service and close it during graceful shutdown. */
export function createDatabase(options: DatabaseOptions) {
  if (!(options.fromPgEnvironment || options.connectionString?.trim())) {
    throw new Error("A database connection string is required.");
  }

  const connection = options.fromPgEnvironment
    ? {}
    : { connectionString: options.connectionString };
  const host = assertLocalDatabaseTarget(connection.connectionString);
  const pool = new Pool({
    ...connection,
    host,
    max: options.maxConnections ?? 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
    query_timeout: 5000,
  });

  pool.on(
    "error",
    options.onPoolError ?? ((error) => process.emitWarning(error))
  );

  return {
    db: drizzle({ client: pool, schema }),
    pool,
    async checkConnection() {
      await pool.query("SELECT 1");
    },
    close: () => pool.end(),
  };
}
export { type ChatMandateTarget, changeChatMandate } from "./chat-mandate.js";

export {
  prepareResearchDraft,
  readResearchDraft,
  researchHistory,
  resolveResearchDraft,
} from "./chat-research.js";

export * from "./conversations.js";
export { historySyncRepository } from "./history-sync.js";
export { readHoldingFilings } from "./holding-filings.js";
export { holdingWatchRepository } from "./holding-watch.js";
export {
  createThsHistoryRepository,
  ThsHistoryConflict,
} from "./ths-history.js";
export { tradePriceRepository } from "./trade-prices.js";
export { TradeJournalConflict, tradeRepository } from "./trades.js";
