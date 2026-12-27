import {
  type LedgerAccount,
  type LedgerHolding,
  ledgerAccountSchema,
} from "@milo/contracts";

export type LedgerReadTool =
  | "promptAccountSelection"
  | "queryStockPosition"
  | "queryFundAccount";

type CallLedger = (
  name: LedgerReadTool,
  args: Record<string, string>
) => Promise<unknown>;

export const groupParameters = {
  fund_key: "fundKey",
  rzrq_fund_key: "rzrqFundKey",
  manual_id: "manualId",
  fund_id: "fundId",
  cust_id: "custId",
} as const;
type Group = keyof typeof groupParameters;
export interface Account {
  currency: string | null;
  externalId: string;
  fundIdAlias?: string;
  group: Group;
  id: string;
  name: string;
  sourceAsOf: string | null;
}

const decimal =
  /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
export const zeroAmount = /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?$/iu;

export function invalid(): never {
  // Upstream fields may contain private account identifiers. Never print a row.
  throw new Error("投资账本返回了不完整或不受支持的数据，未保存此次导入");
}

export function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || !value || Array.isArray(value)) {
    return invalid();
  }
  return value as Record<string, unknown>;
}

export function complete(value: unknown) {
  const result = object(value);
  if (
    result.isError === true ||
    result.success === false ||
    result.complete === false ||
    result.hasMore === true ||
    result.has_more === true ||
    result.truncated === true ||
    result.nextCursor ||
    result.next_cursor
  ) {
    return invalid();
  }
  return result;
}

export function optionalText(value: unknown): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  return typeof value === "string" ? value.trim() || null : invalid();
}

function identifier(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  return optionalText(value) ?? invalid();
}

export function amount(value: unknown) {
  if (typeof value === "number") {
    return Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
      ? String(value)
      : invalid();
  }
  const text = optionalText(value);
  if (text === null || text === "--" || text === "-") {
    return null;
  }
  return decimal.test(text) ? text.replaceAll(",", "") : invalid();
}

// Compare only explicit claims about the same account. A second directory
// alias may omit the currency or spell the same code in a different case.
export function accountCurrency(
  row: Record<string, unknown>,
  prior: string | null = null
) {
  const code = optionalText(row.currencyCode);
  const currency = optionalText(row.currency) ?? code ?? prior;
  for (const value of [code, prior]) {
    if (value && value.toUpperCase() !== currency?.toUpperCase()) {
      return invalid();
    }
  }
  return currency;
}

export function directory(raw: unknown): Account[] {
  const data = complete(raw);
  const groups = (Object.keys(groupParameters) as Group[]).filter((group) =>
    Object.hasOwn(data, group)
  );
  if (groups.length === 0) {
    return invalid();
  }
  const accounts = new Map<string, Account>();
  for (const group of groups) {
    const rows = data[group];
    if (!Array.isArray(rows)) {
      return invalid();
    }
    const isFund = group === "cust_id" || group === "fund_id";
    for (const rawRow of rows) {
      const row = object(rawRow);
      const id = identifier(row.id);
      const externalId = `${isFund ? "fund" : group}:${id}`;
      const prior = accounts.get(externalId);
      if (prior && !(prior.group === "fund_id" && group === "cust_id")) {
        return invalid();
      }
      // The same fund account can also appear under its cust_id. Keep its
      // stable identity but prefer the more specific custId query.
      accounts.set(externalId, {
        group,
        id,
        externalId,
        ...(prior && { fundIdAlias: prior.id }),
        name: optionalText(row.name) ?? prior?.name ?? invalid(),
        currency: accountCurrency(row, prior?.currency),
        sourceAsOf: optionalText(row.lastSyncTime) ?? prior?.sourceAsOf ?? null,
      });
    }
  }
  return [...accounts.values()];
}

function fundRows(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.map(object);
  }
  const table = complete(raw);
  const { columns, rows } = table;
  if (!(Array.isArray(columns) && Array.isArray(rows))) {
    return invalid();
  }
  // 同花顺 omits even the fund code column for an empty account.
  if (columns.length === 0 && rows.length === 0) {
    return [];
  }
  if (
    columns.some((key) => typeof key !== "string" || !key) ||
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

function stockHolding(raw: unknown): LedgerHolding {
  const row = object(raw);
  const costPrice = amount(row.costPrice);
  return {
    ...(costPrice === null ? {} : { costPrice }),
    symbol: optionalText(row.stockCode) ?? invalid(),
    name: optionalText(row.stockName),
    quantity: amount(row.holdQuantity),
    marketValue: amount(row.marketValue ?? row.stockMarketValue),
    currency: optionalText(row.currency ?? row.currencyCode),
  };
}

function fundHolding(row: Record<string, unknown>): LedgerHolding {
  return {
    symbol: optionalText(row.fundcode ?? row.fundCode) ?? invalid(),
    name: optionalText(row.fundname ?? row.fundName),
    quantity: amount(row.fundcount ?? row.holdQuantity),
    marketValue: amount(row.fundvalue ?? row.marketValue),
    currency: optionalText(row.currency ?? row.currencyCode),
  };
}

async function readAccount(book: Account, call: CallLedger) {
  const { group, id, externalId, name } = book;
  let holdings: LedgerHolding[];
  let info: Record<string, unknown>;
  let totalAsset: string | null = null;
  if (group === "fund_id" || group === "cust_id") {
    const data = complete(
      await call("queryFundAccount", {
        fundId: "",
        custId: "",
        [groupParameters[group]]: id,
      })
    );
    holdings = fundRows(data.funds).map(fundHolding);
    info = object(data.account ?? {});
  } else {
    info = complete(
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
    totalAsset = amount(info.totalAsset);
    if (
      totalAsset !== null &&
      !ledgerAccountSchema.shape.totalAsset.safeParse(totalAsset).success
    ) {
      return invalid();
    }
    holdings = info.holdings.map(stockHolding);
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
    currency: optionalText(info.currency ?? info.currencyCode) ?? book.currency,
    sourceAsOf:
      book.sourceAsOf ?? optionalText(info.lastSyncTime ?? info.transDate),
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
