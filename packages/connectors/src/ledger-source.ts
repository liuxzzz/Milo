import { z } from "zod";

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

export type LedgerSourceReason =
  | "account_mismatch"
  | "position_mismatch"
  | "period_mismatch"
  | "currency_mismatch"
  | "incomplete"
  | "pagination"
  | "invalid_data";

export class LedgerSourceError extends Error {
  readonly reason: LedgerSourceReason;

  constructor(reason: LedgerSourceReason) {
    // Upstream fields may contain private account identifiers. Never print a row.
    super("投资账本返回了不完整或不受支持的数据，未保存此次导入");
    this.reason = reason;
  }
}

export function invalid(reason: LedgerSourceReason = "invalid_data"): never {
  throw new LedgerSourceError(reason);
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || !value || Array.isArray(value)) {
    return invalid();
  }
  return value as Record<string, unknown>;
}

// Only queryMoneyHistory accepts page/count/maxPage. A cursor or any
// other pagination protocol would leave an unknown part of the book unread.
const unsupportedPaging = [
  "pageSize",
  "nextPage",
  "next_page",
  "totalPages",
  "pagination",
];
const completenessFlags = Object.entries({
  complete: true,
  success: true,
  hasMore: false,
  has_more: false,
  truncated: false,
  isError: false,
});
function complete(value: unknown, stockPage = false) {
  const result = object(value);
  for (const [key, expected] of completenessFlags) {
    if (Object.hasOwn(result, key) && result[key] !== expected) {
      return invalid(
        typeof result[key] === "boolean" ? "incomplete" : "invalid_data"
      );
    }
  }
  if (
    result.nextCursor ||
    result.next_cursor ||
    unsupportedPaging.some((key) => Object.hasOwn(result, key)) ||
    (!stockPage &&
      (Object.hasOwn(result, "page") || Object.hasOwn(result, "maxPage")))
  ) {
    return invalid("pagination");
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
      return invalid("currency_mismatch");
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
      const row = complete(rawRow);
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

// Reuse one reader per directory entry for the whole import. Echoes may
// disprove a currency even when the directory cannot establish one.
export function ledgerSource(account: Account) {
  const accepted = new Map([[groupParameters[account.group], account.id]]);
  if (account.group === "cust_id" && account.fundIdAlias === account.id) {
    accepted.set("fundId", account.id);
  }
  let previous = account.currency;
  function owned(raw: unknown, paged = false) {
    const data = complete(raw, paged);
    for (const parameter of Object.values(groupParameters)) {
      const id = optionalText(data[parameter]);
      if (id && id !== accepted.get(parameter)) {
        return invalid("account_mismatch");
      }
    }
    return data;
  }
  function read(raw: unknown, paged: boolean) {
    const data = owned(raw, paged);
    previous = accountCurrency(data, previous);
    return data;
  }
  // A holding may be denominated in a different currency from its account.
  return {
    account,
    get statementCurrency() {
      return account.currency ? undefined : previous?.toUpperCase();
    },
    row: (raw: unknown) => read(raw, false),
    stockPage: (raw: unknown) => read(raw, true),
    holding: (raw: unknown) => owned(raw),
  };
}
export type LedgerSource = ReturnType<typeof ledgerSource>;

const packed = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$/u;
const day = z.iso.date();
export function parseDay(value: unknown) {
  const date = optionalText(value)?.replace(packed, "$1-$2-$3");
  return day.safeParse(date).success && date ? date : invalid();
}

export function checkRange(
  data: Record<string, unknown>,
  range: { startDate: string; endDate: string }
) {
  for (const key of ["startDate", "endDate"] as const) {
    const value = optionalText(data[key]);
    if (value && parseDay(value) !== range[key]) {
      return invalid("period_mismatch");
    }
  }
}
