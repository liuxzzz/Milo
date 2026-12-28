import {
  type LedgerAccount,
  type LedgerHolding,
  ledgerAccountSchema,
  parseLedgerTime,
} from "@milo/contracts";
import {
  type Account,
  accountCurrency,
  amount,
  directory,
  groupParameters,
  invalid,
  type LedgerSource,
  ledgerSource,
  optionalText,
  zeroAmount,
} from "./ledger-source.js";

export type LedgerReadTool =
  | "promptAccountSelection"
  | "queryStockPosition"
  | "queryFundAccount";

type CallLedger = (
  name: LedgerReadTool,
  args: Record<string, string>
) => Promise<unknown>;

function fundRows(raw: unknown, source: LedgerSource): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  const table = source.row(raw);
  const { columns, rows } = table;
  if (!(Array.isArray(columns) && Array.isArray(rows))) {
    return invalid();
  }
  // 同花顺 omits even the fund code column for an empty account.
  if (columns.length === 0 && rows.length === 0) {
    return [];
  }
  if (
    columns.some(
      (key) => typeof key !== "string" || !key || key.trim() !== key
    ) ||
    new Set(columns).size !== columns.length ||
    !(columns.includes("fundcode") || columns.includes("fundCode"))
  ) {
    return invalid();
  }
  return rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== columns.length) {
      return invalid();
    }
    return Object.fromEntries(columns.map((key, index) => [key, row[index]]));
  });
}

// An omitted row in a complete snapshot is later used as evidence of zero
// inventory. Check every reported alias before discarding that evidence.
function checkZeroBalance(quantities: (string | null)[], ...values: unknown[]) {
  if (!quantities.some((value) => value !== null && zeroAmount.test(value))) {
    return;
  }
  for (const value of [...quantities, ...values]) {
    const text = amount(value);
    if (text !== null && !zeroAmount.test(text)) {
      return invalid("position_mismatch");
    }
  }
}

function stockHolding(row: Record<string, unknown>): LedgerHolding {
  const quantity = amount(row.holdQuantity);
  const costPrice = amount(row.costPrice);
  checkZeroBalance(
    [quantity],
    row.marketValue,
    row.stockMarketValue,
    costPrice
  );
  return {
    ...(costPrice === null ? {} : { costPrice }),
    symbol: optionalText(row.stockCode) ?? invalid(),
    name: optionalText(row.stockName),
    quantity,
    marketValue: amount(row.marketValue ?? row.stockMarketValue),
    currency: accountCurrency(row),
  };
}

function fundHolding(row: Record<string, unknown>): LedgerHolding {
  const count = amount(row.fundcount);
  const held = amount(row.holdQuantity);
  checkZeroBalance([count, held], row.fundvalue, row.marketValue);
  const quantity =
    row.fundcount === null || row.fundcount === undefined ? held : count;
  return {
    symbol: optionalText(row.fundcode ?? row.fundCode) ?? invalid(),
    name: optionalText(row.fundname ?? row.fundName),
    quantity,
    marketValue: amount(row.fundvalue ?? row.marketValue),
    currency: accountCurrency(row),
  };
}

function stockAsOf(
  directoryTime: string | null,
  info: Record<string, unknown>
) {
  if (!directoryTime) {
    return optionalText(info.lastSyncTime ?? info.transDate);
  }
  const positionTime = optionalText(info.lastSyncTime);
  if (!positionTime) {
    return directoryTime;
  }
  const book = parseLedgerTime(directoryTime);
  const position = parseLedgerTime(positionTime);
  if (!(book && position)) {
    // Neither side can vouch for an unreadable timestamp on the other.
    return null;
  }
  if (book.day !== position.day) {
    return invalid("period_mismatch");
  }
  if (book.dateOnly || position.dateOnly) {
    return position.dateOnly ? directoryTime : positionTime;
  }
  const bookClosed = book.time >= book.close;
  const positionClosed = position.time >= position.close;
  if (bookClosed !== positionClosed) {
    return invalid("period_mismatch");
  }
  // Both timestamps must precede the import for a verified closing balance.
  return book.time >= position.time ? directoryTime : positionTime;
}

async function readAccount(book: Account, call: CallLedger) {
  const { group, id, externalId, name } = book;
  const source = ledgerSource(book);
  let holdings: LedgerHolding[];
  let info: Record<string, unknown>;
  let sourceAsOf: string | null;
  let totalAsset: string | null = null;
  if (group === "fund_id" || group === "cust_id") {
    const data = source.row(
      await call("queryFundAccount", {
        fundId: "",
        custId: "",
        [groupParameters[group]]: id,
      })
    );
    holdings = fundRows(data.funds, source).map((raw) =>
      fundHolding(source.holding(raw))
    );
    info = source.row(data.account ?? {});
    sourceAsOf =
      book.sourceAsOf ?? optionalText(info.lastSyncTime ?? info.transDate);
  } else {
    info = source.row(
      await call("queryStockPosition", {
        fundKey: "",
        rzrqFundKey: "",
        manualId: "",
        [groupParameters[group]]: id,
      })
    );
    if (!Array.isArray(info.holdings)) {
      return invalid();
    }
    sourceAsOf = stockAsOf(book.sourceAsOf, info);
    totalAsset = amount(info.totalAsset);
    if (
      totalAsset !== null &&
      !ledgerAccountSchema.shape.totalAsset.safeParse(totalAsset).success
    ) {
      return invalid();
    }
    holdings = info.holdings.map((raw) => stockHolding(source.holding(raw)));
  }
  // The fund tool also returns zero-share rows. Keep open positions, including
  // shorts and source rows whose quantity is explicitly unavailable.
  return {
    externalId,
    name,
    ...(totalAsset === null ? {} : { totalAsset }),
    holdings: holdings.filter(
      (holding) =>
        holding.quantity === null || !zeroAmount.test(holding.quantity)
    ),
    currency: accountCurrency(info, book.currency),
    sourceAsOf,
  };
}

export async function readLedgerSnapshot(call: CallLedger) {
  const accounts = directory(
    await call("promptAccountSelection", { scope: "all" })
  );
  const imported: Omit<LedgerAccount, "holdingsImported">[] = [];
  for (const account of accounts) {
    // biome-ignore lint/performance/noAwaitInLoops: each read uses the same rate-limited account session.
    imported.push(await readAccount(account, call));
  }
  return imported;
}
