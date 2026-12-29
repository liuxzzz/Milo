import { z } from "zod";
import { csvMaxBytes, LedgerCsvError, parseCsvRows } from "./ledger-csv.js";

export const tradePriceHeader = [
  "成交日",
  "市场",
  "代码",
  "币种",
  "前二交易日",
  "前二收盘价",
  "前一交易日",
  "前一收盘价",
  "复权口径",
  "来源",
] as const;
const absent = /^(?:UNKNOWN|NULL|NA|N\/A|未知|无|未提供)$/iu;
const identity = z
  .string()
  .regex(/^[A-Z0-9\p{Script=Han}][A-Z0-9\p{Script=Han}._-]{0,30}$/u)
  .refine((s) => !absent.test(s));
const date = z.iso.date().refine((s) => {
  const weekday = new Date(s).getUTCDay();
  return weekday > 0 && weekday < 6;
});
const price = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,16})?$/u)
  .regex(/[1-9]/u);
const source = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._()（）/·-]{0,63}$/u)
  .refine((s) => !absent.test(s));
export const tradePriceKeySchema = z.strictObject({
  date,
  market: identity,
  symbol: identity,
});
export type TradePriceKey = z.infer<typeof tradePriceKeySchema>;
export function tradePriceKey(row: TradePriceKey) {
  return [row.date, row.market, row.symbol].join("/");
}
export const tradePriceSchema = tradePriceKeySchema
  .extend({
    currency: z.enum(["CNY", "HKD", "USD"]),
    baseDate: date,
    baseClose: price,
    priorDate: date,
    priorClose: price,
    adjustment: z.enum(["前复权", "后复权", "无除权除息"]),
    source,
  })
  .refine((r) => r.baseDate < r.priorDate && r.priorDate < r.date);
export type TradePrice = z.infer<typeof tradePriceSchema>;

// The same security cannot have two currencies, or two different closes
// for one day and adjustment basis. Decimal spelling does not affect equality.
const trailingZeros = /\.?0+$/u;
function validator() {
  const keys = new Set<string>();
  const units = new Map<string, string>();
  const closes = new Map<string, string>();
  return (row: TradePrice): string | undefined => {
    const key = tradePriceKey(row);
    if (keys.has(key)) {
      return "成交日、市场和代码重复。";
    }
    keys.add(key);
    const id = [row.market, row.symbol].join("/");
    if (units.has(id) && units.get(id) !== row.currency) {
      return "同一市场和代码的币种不一致。";
    }
    units.set(id, row.currency);
    for (const [day, value] of [
      [row.baseDate, row.baseClose],
      [row.priorDate, row.priorClose],
    ] as const) {
      const priceKey = [id, day, row.adjustment].join("/");
      const close = value.includes(".")
        ? value.replace(trailingZeros, "")
        : value;
      if (closes.has(priceKey) && closes.get(priceKey) !== close) {
        return "同一复权口径下的收盘价不一致。";
      }
      closes.set(priceKey, close);
    }
  };
}
// A known close or trade in another row may disprove adjacency even though
// the CSV alone cannot establish a full exchange calendar.
function adjacent(rows: TradePrice[]) {
  const dates = new Map<string, Set<string>>();
  for (const r of rows) {
    const id = `${r.market}/${r.symbol}`;
    const days = dates.get(id) ?? new Set<string>();
    dates.set(id, days.add(r.date).add(r.priorDate).add(r.baseDate));
  }
  const previous = new Map<string, string>();
  for (const [id, days] of dates) {
    let last: string | undefined;
    for (const day of [...days].sort()) {
      if (last) {
        previous.set(`${id}/${day}`, last);
      }
      last = day;
    }
  }
  return rows.every((r) => {
    const id = `${r.market}/${r.symbol}`;
    return (
      previous.get(`${id}/${r.date}`) === r.priorDate &&
      previous.get(`${id}/${r.priorDate}`) === r.baseDate
    );
  });
}
export const tradePricesSchema = z
  .array(tradePriceSchema)
  .max(2000)
  .refine((rows) => !rows.some(validator()) && adjacent(rows));
export const tradePriceBookSchema = z
  .strictObject({
    revision: z.uuid().nullable(),
    importedAt: z.iso.datetime().nullable(),
    rows: tradePricesSchema,
  })
  .refine(
    (b) =>
      (b.revision !== null) === (b.importedAt !== null) &&
      (!b.rows.length || b.revision !== null)
  );
export type TradePriceBook = z.infer<typeof tradePriceBookSchema>;
export const priceTemplateSchema = z.strictObject({
  keys: z.array(tradePriceKeySchema).max(2000),
  skipped: z.int().nonnegative(),
});
export const saveTradePricesSchema = z.strictObject({
  expectedRevision: z.uuid().nullable(),
  confirm: z.literal(true),
  csv: z.string().min(1).max(csvMaxBytes).nullable(),
});
export function parseTradePrices(csv: string, today?: string) {
  const validate = validator();
  const entries = parseCsvRows(csv, tradePriceHeader).map(
    ({ fields, line }) => {
      const [
        day,
        market,
        symbol,
        currency,
        baseDate,
        baseClose,
        priorDate,
        priorClose,
        adjustment,
        origin,
      ] = fields;
      const result = tradePriceSchema.safeParse({
        date: day,
        market,
        symbol,
        currency,
        baseDate,
        baseClose,
        priorDate,
        priorClose,
        adjustment,
        source: origin,
      });
      if (!result.success) {
        throw new LedgerCsvError(
          `第 ${line} 行无效。请检查交易日顺序、代码、市场、币种、正收盘价、复权口径和来源。`
        );
      }
      if (today && result.data.date > today) {
        throw new LedgerCsvError(`第 ${line} 行的成交日不能晚于今天。`);
      }
      const problem = validate(result.data);
      if (problem) {
        throw new LedgerCsvError(`第 ${line} 行的${problem}`);
      }
      return result.data;
    }
  );
  if (!adjacent(entries)) {
    throw new LedgerCsvError(
      "同一市场和代码的日期相互矛盾，请核对相邻交易日。"
    );
  }
  return entries;
}

// Only validated identifiers and short source labels can be exported.
// Plain CSV kept as text preserves leading zeros in the actual file.
export function tradePriceCsv(entries: (TradePrice | TradePriceKey)[]) {
  const lines = entries.map((input) => {
    if (!("priorClose" in input)) {
      const row = tradePriceKeySchema.parse(input);
      return [
        row.date,
        row.market,
        row.symbol,
        ...new Array<string>(7).fill(""),
      ].join(",");
    }
    const row = tradePriceSchema.parse(input);
    return [
      row.date,
      row.market,
      row.symbol,
      row.currency,
      row.baseDate,
      row.baseClose,
      row.priorDate,
      row.priorClose,
      row.adjustment,
      row.source,
    ].join(",");
  });
  return `${[tradePriceHeader.join(","), ...lines].join("\r\n")}\r\n`;
}
