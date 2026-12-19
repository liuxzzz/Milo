import { z } from "zod";
import { csvMaxBytes, LedgerCsvError, parseCsvRows } from "./ledger-csv.js";

export const tradeCsvHeader = [
  "流水号",
  "日期",
  "账户",
  "代码",
  "名称",
  "币种",
  "类型",
  "数量",
  "单价",
  "费用",
  "备注",
] as const;

const amount = z.string().regex(/^\d{1,16}(?:\.\d{1,10})?$/u);
const positive = amount.refine((x) => Number(x) > 0);
const code = z.string().regex(/^[A-Z0-9][A-Z0-9.:/_-]{0,31}$/u);
export const tradeEntrySchema = z
  .strictObject({
    id: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/u),
    date: z.iso.date(),
    account: z.string().min(1).max(80),
    symbol: code.or(z.literal("")),
    name: z.string().max(120),
    currency: z.string().regex(/^[A-Z]{3}$/u),
    side: z.enum(["买入", "卖出", "分红", "转入", "转出", "估值"]),
    quantity: positive.or(z.literal("")),
    price: amount,
    fee: amount,
    note: z.string().max(240),
  })
  .superRefine((row, ctx) => {
    const transfer = row.side === "转入" || row.side === "转出";
    const trade = row.side === "买入" || row.side === "卖出";
    const disallowedFee =
      (transfer || row.side === "估值") && Number(row.fee) !== 0;
    if (
      transfer === Boolean(row.symbol) ||
      trade !== Boolean(row.quantity) ||
      (row.side !== "估值" && Number(row.price) === 0) ||
      disallowedFee
    ) {
      ctx.addIssue({
        code: "custom",
        message: "请检查代码、数量、单价及费用。",
      });
    }
  });
export type TradeEntry = z.infer<typeof tradeEntrySchema>;

export const tradeJournalSchema = z.object({
  revision: z.uuid().nullable(),
  importedAt: z.iso.datetime().nullable(),
  entries: z.array(tradeEntrySchema).max(2000),
});
export type TradeJournal = z.infer<typeof tradeJournalSchema>;
export const replaceTradesSchema = z.strictObject({
  csv: z.string().min(1).max(csvMaxBytes),
  expectedRevision: z.uuid().nullable(),
  confirm: z.boolean(),
});
export const clearTradesSchema = z.strictObject({
  expectedRevision: z.uuid(),
  confirm: z.literal(true),
});

const columns = [
  "id",
  "date",
  "account",
  "symbol",
  "name",
  "currency",
  "side",
  "quantity",
  "price",
  "fee",
  "note",
];
export function parseTradeCsv(csv: string): TradeEntry[] {
  const seen = new Set<string>();
  let previous = "";
  return parseCsvRows(csv, tradeCsvHeader).map(({ fields, line }) => {
    const [
      id,
      date,
      account,
      symbol,
      name,
      currency,
      side,
      quantity,
      price,
      fee,
      note,
    ] = fields;
    const result = tradeEntrySchema.safeParse({
      id,
      date,
      account,
      symbol: symbol?.toUpperCase(),
      name,
      currency: currency?.toUpperCase(),
      side,
      quantity,
      price,
      fee: fee || "0",
      note,
    });
    if (!result.success) {
      const field = columns.indexOf(String(result.error.issues[0]?.path[0]));
      const label = tradeCsvHeader[field] ?? "代码、数量、单价或费用";
      throw new LedgerCsvError(`第 ${line} 行的${label}不符合模板要求。`);
    }
    const row = result.data;
    if (seen.has(row.id)) {
      throw new LedgerCsvError(
        `第 ${line} 行流水号重复，请使用文件内唯一的流水号。`
      );
    }
    if (row.date < previous) {
      throw new LedgerCsvError(
        `第 ${line} 行日期早于上一笔，请按日期和成交顺序排列。`
      );
    }
    seen.add(row.id);
    previous = row.date;
    return row;
  });
}

// This context is stored on the local turn. Re-read the source at every step.
export const reviewScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("journal"),
    revision: z.uuid(),
    start: z.iso.date(),
    end: z.iso.date(),
    account: z.string().min(1).max(80).optional(),
    symbol: code.optional(),
    tradeId: tradeEntrySchema.shape.id.optional(),
    view: z.enum(["summary", "trades", "calendar", "behavior"]),
  }),
  z.strictObject({
    kind: z.literal("portfolio"),
    account: z.string().min(1).max(160).optional(),
    importedAt: z.iso.datetime(),
    instrument: z.string().max(160).optional(),
  }),
]);
export type ReviewScope = z.infer<typeof reviewScopeSchema>;

// Stored with the answer so a historical chart never re-reads a new ledger.
export const reviewChartsSchema = z
  .array(
    z.strictObject({
      title: z.enum(["持仓占比", "期间盈亏贡献", "已实现与净分红", "持仓浮盈"]),
      currency: z.string().min(1).max(32),
      count: z.int().positive(),
      items: z
        .array(
          z.object({
            label: z.string().min(1).max(240),
            amount: z
              .string()
              .max(120)
              .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu),
          })
        )
        .min(1)
        .max(6),
    })
  )
  .max(4);
export type ReviewCharts = z.infer<typeof reviewChartsSchema>;
