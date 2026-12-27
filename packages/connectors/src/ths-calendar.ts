import {
  type ThsHistoryAccount,
  thsAttributionItemsSchema,
} from "@milo/contracts";
import { z } from "zod";
import {
  type Account,
  amount,
  complete,
  groupParameters,
  invalid,
  optionalText,
} from "./ledger-data.js";
import { checkSource } from "./ths-transactions.js";

const packed = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$/u;
const day = z.iso.date();
export function parseDay(value: unknown) {
  const date = optionalText(value)?.replace(packed, "$1-$2-$3");
  return day.safeParse(date).success && date ? date : invalid();
}

interface Scope {
  account: Account;
  date?: string;
}

const dates = ["date", "tradeDate", "trade_date", "startDate", "endDate"];
const echoes = [...Object.values(groupParameters), ...dates];

function checkEcho(data: Record<string, unknown>, { account, date }: Scope) {
  checkSource(data, account);
  if (
    date &&
    dates.some(
      (key) => Object.hasOwn(data, key) && parseDay(data[key]) !== date
    )
  ) {
    return invalid();
  }
}

// Calendar and daily tools have no page parameter. A paginated result
// cannot be treated as the complete account's profit breakdown.
function whole(value: unknown, scope: Scope) {
  const data = complete(value);
  checkEcho(data, scope);
  if (
    [
      "page",
      "maxPage",
      "pageSize",
      "nextPage",
      "next_page",
      "totalPages",
      "pagination",
    ].some((key) => Object.hasOwn(data, key)) ||
    ["hasMore", "has_more", "truncated"].some(
      (key) => Object.hasOwn(data, key) && data[key] !== false
    )
  ) {
    return invalid();
  }
  return data;
}

function table(
  raw: unknown,
  keys: readonly string[],
  limit: number,
  scope: Scope
): Record<string, unknown>[] {
  // Inactive funds can return bare [] instead of a columnar table.
  if (Array.isArray(raw) && raw.length === 0) {
    return [];
  }
  const { columns, rows } = whole(raw, scope);
  if (!(Array.isArray(columns) && Array.isArray(rows)) || rows.length > limit) {
    return invalid();
  }
  if (!(columns.length || rows.length)) {
    return [];
  }
  if (
    columns.some(
      (key) => typeof key !== "string" || !key || key.trim() !== key
    ) ||
    new Set(columns).size !== columns.length ||
    keys.some((key) => !columns.includes(key))
  ) {
    return invalid();
  }
  const entries = columns.flatMap((key: string, index: number) =>
    keys.includes(key) || echoes.includes(key) ? [{ key, index }] : []
  );
  return rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== columns.length) {
      return invalid();
    }
    const fields = Object.fromEntries(
      entries.map(({ key, index }) => [key, row[index]])
    );
    checkEcho(fields, scope);
    return fields;
  });
}

function instruments(raw: unknown, scope: Scope) {
  const rows = table(
    raw,
    ["code", "market", "type", "name", "profitloss"],
    10_000,
    scope
  );
  return rows.map((row) => ({
    symbol: optionalText(row.code) ?? invalid(),
    name: optionalText(row.name),
    market: optionalText(row.market) ?? invalid(),
    type: optionalText(row.type) ?? invalid(),
    profit: amount(row.profitloss),
  }));
}

export function parseDayItems(raw: unknown, account: Account, date: string) {
  const scope = { account, date };
  const data = whole(raw, scope);
  const parsed = thsAttributionItemsSchema.safeParse(
    instruments(data.profitlossCode, scope)
  );
  return parsed.success ? parsed.data : invalid();
}

export function parseAttribution(
  raw: unknown,
  account: Account
): NonNullable<ThsHistoryAccount["attribution"]> {
  const scope = { account };
  const data = whole(raw, scope);
  const summary = whole(data.profit_map, scope);
  if (!Object.hasOwn(summary, "profit_loss")) {
    return invalid();
  }
  const days = table(data.profit_loss_list, ["date", "profit_loss"], 31, scope);
  return {
    total: amount(summary.profit_loss),
    days: days.map((row) => ({
      date: parseDay(row.date),
      profit: amount(row.profit_loss),
    })),
    items: instruments(data.profit_loss_code, scope),
  };
}
