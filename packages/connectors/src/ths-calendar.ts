import {
  type ThsHistoryAccount,
  thsAttributionItemsSchema,
} from "@milo/contracts";
import {
  amount,
  checkRange,
  invalid,
  type LedgerSource,
  optionalText,
  parseDay,
} from "./ledger-source.js";

type Scope = { source: LedgerSource } & (
  | { date: string }
  | { range: { startDate: string; endDate: string } }
);
const dates = ["date", "tradeDate", "trade_date", "startDate", "endDate"];

function whole(value: unknown, scope: Scope) {
  const data = scope.source.row(value);
  if ("date" in scope) {
    if (
      dates.some(
        (key) => Object.hasOwn(data, key) && parseDay(data[key]) !== scope.date
      )
    ) {
      return invalid("period_mismatch");
    }
  } else {
    checkRange(data, scope.range);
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
  return rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== columns.length) {
      return invalid();
    }
    const fields = Object.fromEntries(
      columns.map((key, index) => [key, row[index]])
    );
    return whole(fields, scope);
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

export function parseDayItems(
  raw: unknown,
  source: LedgerSource,
  date: string
) {
  const scope = { source, date };
  const data = whole(raw, scope);
  const parsed = thsAttributionItemsSchema.safeParse(
    instruments(data.profitlossCode, scope)
  );
  return parsed.success ? parsed.data : invalid();
}

export function parseAttribution(
  raw: unknown,
  source: LedgerSource,
  range: { startDate: string; endDate: string }
): NonNullable<ThsHistoryAccount["attribution"]> {
  const scope = { source, range };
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
