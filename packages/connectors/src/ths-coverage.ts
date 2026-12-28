import { isDeepStrictEqual } from "node:util";
import {
  matchesThsTradeOperation,
  thsTransactionsSchema,
} from "@milo/contracts";
import { directory, invalid, ledgerSource } from "./ledger-source.js";
import { type CallHistory, monthEnd } from "./ths-history.js";
import { readTransactions, stockPageSize } from "./ths-transactions.js";

export interface Coverage {
  fundAccounts: number;
  fundAccountsWithRecords: number;
  pageReplay: "off" | "no_sample" | "matched";
  redemptions: number;
  stockAccounts: number;
  stockMultiPageAccounts: number;
  subscriptions: number;
}
function includeFund(summary: Coverage, rows: { operation: string }[]) {
  summary.fundAccounts += 1;
  if (rows.length) {
    summary.fundAccountsWithRecords += 1;
  }
  for (const row of rows) {
    if (matchesThsTradeOperation(row.operation, "申购")) {
      summary.subscriptions += 1;
    }
    if (matchesThsTradeOperation(row.operation, "赎回")) {
      summary.redemptions += 1;
    }
  }
}

// This is a transaction-only diagnostic. Never return rows, directory
// entries, account identifiers, timestamps of trades or financial amounts.
export async function readTransactionCoverage(
  month: string,
  now: Date,
  call: CallHistory,
  replay: boolean
) {
  const through = monthEnd(month, now) ?? invalid();
  const accounts = directory(
    await call("promptAccountSelection", { scope: "all" })
  );
  if (!accounts.length) {
    return invalid();
  }
  const summary: Coverage = {
    stockAccounts: 0,
    stockMultiPageAccounts: 0,
    fundAccounts: 0,
    fundAccountsWithRecords: 0,
    subscriptions: 0,
    redemptions: 0,
    pageReplay: replay ? "no_sample" : "off",
  };
  for (const account of accounts) {
    const source = ledgerSource(account);
    // biome-ignore lint/performance/noAwaitInLoops: The MCP session is rate limited and stops at the first invalid account.
    const rows = await readTransactions(source, month, through, call);
    if (!thsTransactionsSchema.safeParse(rows).success) {
      return invalid();
    }
    if (account.group === "fund_id" || account.group === "cust_id") {
      includeFund(summary, rows);
      continue;
    }
    summary.stockAccounts += 1;
    if (rows.length > stockPageSize) {
      summary.stockMultiPageAccounts += 1;
    } else if (summary.pageReplay === "no_sample" && rows.length >= 2) {
      // A small replay verifies the provider's page boundaries separately
      // from evidence of a natural second page at the production page size.
      const split = await readTransactions(
        source,
        month,
        through,
        call,
        Math.ceil(rows.length / 2)
      );
      if (!isDeepStrictEqual(rows, split)) {
        return invalid("incomplete");
      }
      summary.pageReplay = "matched";
    }
  }
  return summary;
}
