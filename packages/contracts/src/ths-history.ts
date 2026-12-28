import { z } from "zod";

export const thsMonthKey = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u);
const number = z
  .string()
  .regex(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu)
  .max(80)
  .nullable();
const text = z.string().trim().min(1).max(256);
const security = { symbol: text.nullable(), name: text.nullable() };

export const thsTradeActions = [
  "买入",
  "卖出",
  "申购",
  "赎回",
  "转入",
  "转出",
  "分红",
] as const;
const fill =
  /^(?:证券|股票|普通|融资|融券|担保品|基金)?(?:买入|卖出|申购|赎回)(?:成交|确认)?$/u;

export function matchesThsTradeOperation(
  operation: string,
  filter: (typeof thsTradeActions)[number] | "成交" | undefined
) {
  if (!filter) {
    return true;
  }
  if (filter === "成交") {
    return fill.test(operation);
  }
  return (
    operation === filter || (fill.test(operation) && operation.includes(filter))
  );
}

// Keep the provider's labels and signs. A cash movement need not be a trade,
// and an entry cost need not be the cost basis of the remaining position.
const transaction = z.strictObject({
  ...security,
  date: z.iso.date(),
  operation: text,
  quantity: number,
  price: number,
  amount: number,
  fee: number,
  cost: number,
  note: z.string().max(4096).nullable(),
});
export const thsTransactionsSchema = z.array(transaction).max(10_000);
const cleared = z.strictObject({
  ...security,
  openDate: z.iso.date(),
  closeDate: z.iso.date(),
  profit: number,
  fee: number,
  buyPrice: number,
  sellPrice: number,
  // Grouped by symbol. Older imports do not establish how many cycles closed.
  cycleCount: z.int().positive().optional(),
  note: transaction.shape.note.optional(),
});
const daily = z.strictObject({
  date: z.iso.date(),
  profit: number,
  asset: number,
  netAsset: number,
  netValue: number,
});
export const thsAttributionItemsSchema = z
  .array(
    z.strictObject({
      symbol: text,
      name: text.nullable(),
      market: text,
      type: text,
      profit: number,
    })
  )
  .max(10_000)
  .refine(
    (items) =>
      new Set(
        items.map((row) => JSON.stringify([row.market, row.type, row.symbol]))
      ).size === items.length
  );
const attribution = z
  .strictObject({
    total: number,
    days: z
      .array(
        z.strictObject({
          date: z.iso.date(),
          profit: number,
          // Missing means an older import. [] means no instruments were returned.
          items: thsAttributionItemsSchema.optional(),
        })
      )
      .max(31),
    items: thsAttributionItemsSchema,
  })
  .refine(({ days }) => new Set(days.map((d) => d.date)).size === days.length);
const account = z.strictObject({
  // Existing monthly revisions did not fetch calendar evidence.
  attribution: attribution.optional(),
  externalId: text,
  name: text,
  sourceAsOf: text.nullable(),
  currency: text.nullable(),
  // A statement can contradict an assumption without establishing the
  // missing account directory currency. Legacy imports omitted this field.
  statementCurrency: text.optional(),
  kind: z.enum(["stock", "fund"]),
  transactions: thsTransactionsSchema,
  cleared: z.array(cleared).max(10_000).nullable(),
  profit: number,
  profitUnavailable: z.literal("outside-period").optional(),
  // The prior close can anchor a return without becoming a daily P&L row.
  openingNav: z
    .strictObject({ date: z.iso.date(), netValue: number.unwrap() })
    .optional(),
  daily: z.array(daily).max(32),
  cash: z
    .strictObject({
      startAsset: number,
      endAsset: number,
      moneyIn: number,
      moneyOut: number,
      bonus: number,
      profit: number,
    })
    .nullable(),
});
function excludedProfitIsEmpty(a: z.infer<typeof account>) {
  if (!a.profitUnavailable) {
    return true;
  }
  if (a.profit !== null || a.daily.length) {
    return false;
  }
  if (a.kind === "fund") {
    return true;
  }
  return (
    !(a.cash || a.transactions.length || a.cleared?.length) &&
    Boolean(
      a.attribution && !a.attribution.days.length && !a.attribution.items.length
    )
  );
}
export const thsMonthSchema = z
  .strictObject({
    month: thsMonthKey,
    through: z.iso.date(),
    accounts: z.array(account).min(1),
  })
  .refine(({ month, through, accounts }) => {
    const included = (date: string) =>
      date.startsWith(month) && date <= through;
    return (
      included(through) &&
      new Set(accounts.map((a) => a.externalId)).size === accounts.length &&
      accounts.every(
        (a) =>
          excludedProfitIsEmpty(a) &&
          (!a.openingNav ||
            (!a.profitUnavailable &&
              a.daily.length > 0 &&
              a.openingNav.date < `${month}-01`)) &&
          (!a.attribution ||
            a.attribution.days.every((d) => included(d.date))) &&
          a.transactions.every((t) => included(t.date)) &&
          a.daily.every((d) => included(d.date)) &&
          new Set(a.daily.map((d) => d.date)).size === a.daily.length &&
          (a.kind === "fund"
            ? a.cleared === null
            : a.cleared?.every(
                (c) => c.openDate <= c.closeDate && included(c.closeDate)
              ))
      )
    );
  });
const metadata = { revision: z.uuid(), importedAt: z.iso.datetime() };
export const thsMonthSummarySchema = z.strictObject({
  ...metadata,
  month: thsMonthKey,
  through: z.iso.date(),
  accountCount: z.int().nonnegative(),
  transactionCount: z.int().nonnegative(),
});
export const syncThsMonthSchema = z.strictObject({
  month: thsMonthKey,
  expectedRevision: z.uuid().nullable(),
});
export type ThsMonth = z.infer<typeof thsMonthSchema>;
export type ThsHistoryAccount = z.infer<typeof account>;
export type StoredThsMonth = ThsMonth & {
  revision: string;
  importedAt: string;
};
export type ThsMonthSummary = z.infer<typeof thsMonthSummarySchema>;

export const reviewPeriodSchema = z
  .strictObject({
    start: z.iso.date(),
    end: z.iso.date(),
    versions: z.array(z.uuid()).min(1).max(1200),
  })
  .refine(({ start, end, versions }) => {
    const serial = (date: string) =>
      Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
    return start <= end && serial(end) - serial(start) + 1 === versions.length;
  });
