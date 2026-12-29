import { z } from "zod";
import { allocationScopeSchema } from "./allocation.js";
import { holdingFilingsScopeSchema } from "./holding-filings.js";
import { csvMaxBytes, LedgerCsvError, parseCsvRows } from "./ledger-csv.js";
import { calendarScopeSchema } from "./review-calendars.js";
import { closureScopeSchema } from "./review-closures.js";
import {
  drawdownPageSchema,
  validDrawdownScope,
} from "./review-drawdown-days.js";
import { habitScopeSchema } from "./review-habits.js";
import { investigationScopeSchema } from "./review-investigation.js";
import { positionPageSize } from "./review-position-chart.js";
import {
  reviewPeriodSchema,
  thsMonthKey,
  thsTradeActions,
} from "./ths-history.js";
import { holdScopeSchema } from "./ths-hold.js";
import { redemptionScopeSchema } from "./ths-redemption.js";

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

const curveScopeSchema = z
  .strictObject({
    start: z.iso.date(),
    end: z.iso.date(),
    versions: z.array(z.uuid()).min(1).max(1200),
    accounts: z
      .array(z.int().positive())
      .min(1)
      .max(2)
      .refine((a) => a.every((id, i) => id > (a[i - 1] ?? 0))),
  })
  .refine(
    ({ start, end, versions }) =>
      reviewPeriodSchema.safeParse({ start, end, versions }).success
  );

function orderedPeriods(periods: { start: string; end: string }[]) {
  return periods.every((period, i) => {
    const previous = periods[i - 1];
    return !previous || previous.end < period.start;
  });
}

const trendSchema = z.strictObject({
  matchAll: z.literal(true).optional(),
  periods: z
    .array(reviewPeriodSchema)
    .min(3)
    .max(12)
    .refine(orderedPeriods)
    .refine(
      (items) => items.reduce((n, item) => n + item.versions.length, 0) <= 1200
    ),
  filters: z
    .array(
      z.enum([
        "dragging",
        "positive",
        "improving",
        "declining",
        "shrinkingLoss",
        "growingLoss",
        "shrinkingGain",
        "growingGain",
      ])
    )
    .max(8)
    .refine((items) => new Set(items).size === items.length),
  choices: z.array(z.int().positive()).max(6),
  market: z.string().min(1).max(256).optional(),
});

const positionFilter = z.enum(["加仓", "减仓", "期末持有"]);
const positionOrigin = z
  .strictObject({
    account: z.int().positive().optional(),
    symbol: z.string().min(1).max(256).optional(),
    filter: positionFilter.optional(),
    offset: z.int().nonnegative().multipleOf(positionPageSize),
    selected: z.int().positive(),
    choices: z.array(z.int().positive()).min(1).max(positionPageSize),
  })
  .refine(
    ({ offset, choices, selected }) =>
      choices.includes(selected) &&
      choices.every((choice, i) => choice === offset + i + 1)
  );

// Monthly same-day ties are re-read from the pinned revision. Keep only
// the matching criteria, never the full set of transaction references.
const tradeDaySchema = z.strictObject({
  date: z.iso.date(),
  operation: z.enum([...thsTradeActions, "成交"]).optional(),
});

// Ordinals refer to a page in the pinned period(s), never to the month
// selected in the composer. No trade amounts, notes or book IDs travel here.
const windowRowsSchema = z
  .strictObject({
    kind: z.enum(["trades", "cleared"]),
    side: z.enum(["earlier", "later"]).optional(),
    operation: z.enum(["买入", "卖出", "申购", "赎回", "买卖"]).optional(),
    date: z.iso.date().optional(),
    offset: z.int().nonnegative(),
    choices: z.array(z.int().positive()).max(6),
    selected: z.int().positive().optional(),
    saleSnapshotAt: z.iso.datetime().optional(),
    replay: z
      .strictObject({
        offset: z.int().nonnegative(),
        cycleNumber: z.int().positive().optional(),
        step: z.int().positive().optional(),
        versions: z.array(z.uuid()).min(1).max(1200),
      })
      .optional(),
  })
  .refine(
    ({ choices, selected, replay, kind, operation, saleSnapshotAt }) =>
      (!selected || choices.includes(selected)) &&
      (!replay || selected !== undefined) &&
      (!saleSnapshotAt || (kind === "trades" && !!selected && !replay)) &&
      (kind === "trades" || !operation)
  );

function monthIndex(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
}

// This context is stored on the local turn. Re-read the source at every step.
export const reviewScopeSchema = z.discriminatedUnion("kind", [
  allocationScopeSchema,
  holdingFilingsScopeSchema,
  habitScopeSchema,
  investigationScopeSchema,
  z
    .strictObject({
      kind: z.literal("ths"),
      month: thsMonthKey,
      revision: z.uuid(),
      view: z.enum([
        "summary",
        "trades",
        "cash",
        "cleared",
        "calendar",
        "contribution",
        "positions",
        "comparison",
        "trend",
        "curve",
      ]),
      position: z
        .strictObject({
          snapshotAt: z.iso.datetime().nullable(),
          choices: z.array(z.int().positive()).max(positionPageSize),
          filter: positionFilter.optional(),
          origin: positionOrigin.optional(),
        })
        .optional(),
      entry: z.int().positive().optional(),
      hold: holdScopeSchema.optional(),
      redemption: redemptionScopeSchema.optional(),
      closures: closureScopeSchema.optional(),
      saleSnapshotAt: z.iso.datetime().optional(),
      choices: z
        .array(z.string().regex(/^#[1-9]\d{0,6}-[1-9]\d{0,4}$/u))
        .max(6)
        .optional(),
      clearChoices: z
        .array(z.string().regex(/^C[1-9]\d{0,6}-[1-9]\d{0,4}$/u))
        .max(6)
        .optional(),
      tradeDay: tradeDaySchema.optional(),
      // A monthly detail may return to the exact page and filters it came from.
      timelineOrigin: z
        .strictObject({
          tradeDay: tradeDaySchema.optional(),
          offset: z.int().nonnegative().multipleOf(6),
          account: z.int().positive().optional(),
          asset: z.enum(["stock", "fund"]).optional(),
          symbol: z.string().min(1).max(256).optional(),
          choices: z
            .array(z.string().regex(/^#[1-9]\d{0,6}-[1-9]\d{0,4}$/u))
            .min(1)
            .max(6),
        })
        .optional(),
      // A cycle is tied to one closing row and every contributing local revision.
      cycle: z
        .strictObject({
          index: z.int().positive(),
          cycleNumber: z.int().positive().optional(),
          versions: z.array(z.uuid()).min(1).max(1200),
          step: z.int().positive().optional(),
        })
        .optional(),
      period: reviewPeriodSchema.optional(),
      cashDetail: z.literal(true).optional(),
      trend: trendSchema.optional(),
      curve: curveScopeSchema.optional(),
      drawdownPage: drawdownPageSchema.optional(),
      // A drill-down carries the source range and ordinal, never the curve itself.
      curveOrigin: z
        .strictObject({
          source: curveScopeSchema,
          account: z.int().positive(),
          drawdownPage: drawdownPageSchema.optional(),
        })
        .refine(({ source, account }) => source.accounts.includes(account))
        .optional(),
      calendar: calendarScopeSchema.optional(),
      windowRows: windowRowsSchema.optional(),
      comparison: z
        .strictObject({
          earlier: reviewPeriodSchema,
          later: reviewPeriodSchema,
          filter: z.enum([
            "all",
            "gainToLoss",
            "lossToGain",
            "improved",
            "declined",
            "gain",
            "loss",
          ]),
          choices: z.array(z.int().positive()).max(6),
          market: z.string().min(1).max(256).optional(),
          snapshotAt: z.iso.datetime().nullable().optional(),
        })
        .refine(
          ({ earlier, later }) =>
            earlier.end < later.start &&
            earlier.versions.length + later.versions.length <= 1200
        )
        .optional(),
      direction: z.enum(["gain", "loss"]).optional(),
      // An equity account may report a fund. Never infer the row's type from it.
      instrument: z.enum(["stock", "fund"]).optional(),
      asset: z.enum(["stock", "fund"]).optional(),
      account: z.int().positive().optional(),
      symbol: z.string().min(1).max(256).optional(),
      offset: z.int().nonnegative().optional(),
    })
    .refine(validDrawdownScope)
    .refine((s) => {
      const day = s.tradeDay ?? s.timelineOrigin?.tradeDay;
      if (!day) {
        return true;
      }
      return (
        s.view === "trades" &&
        day.date.startsWith(s.month) &&
        !(s.period || s.cycle || s.comparison || s.windowRows) &&
        (!s.tradeDay ||
          Boolean(
            !(s.timelineOrigin || s.entry) &&
              s.choices?.length &&
              s.offset !== undefined &&
              s.offset % 6 === 0
          ))
      );
    })
    .refine((s) => {
      if (!s.closures) {
        return true;
      }
      const { history } = s.closures;
      const version =
        history.versions[monthIndex(s.month) - monthIndex(history.start)];
      return (
        s.view === "cleared" &&
        !(
          s.cycle ||
          s.period ||
          s.calendar ||
          s.curve ||
          s.curveOrigin ||
          s.cashDetail ||
          s.trend ||
          s.timelineOrigin ||
          s.saleSnapshotAt ||
          s.comparison ||
          s.choices ||
          s.clearChoices ||
          s.position ||
          s.redemption ||
          s.windowRows ||
          s.entry ||
          s.account ||
          s.instrument ||
          s.direction ||
          s.asset ||
          s.symbol ||
          s.offset !== undefined
        ) &&
        (version === undefined || version === s.revision)
      );
    })
    .refine((s) => {
      const h = s.hold;
      if (!h) {
        return true;
      }
      const w = s.windowRows;
      const replay = w?.replay ?? s.cycle;
      if (s.redemption) {
        return false;
      }
      if (replay) {
        return h.ref === `T${replay.step}`;
      }
      if (w) {
        return w.kind === "trades" && h.ref === `L${w.selected}`;
      }
      return (
        s.view === "trades" &&
        h.soldOn.startsWith(s.month) &&
        h.account === s.account &&
        h.ref === `#${s.account}-${s.entry}`
      );
    })
    .refine((s) => {
      const r = s.redemption;
      if (!r) {
        return true;
      }
      if (s.cycle || s.saleSnapshotAt) {
        return false;
      }
      const day = "date" in r ? r.date : r.history.end;
      const page = s.windowRows;
      if (page) {
        const p = s.comparison;
        const periods = p ? [p.earlier, p.later] : [s.period];
        return (
          page.kind === "trades" &&
          !page.replay &&
          !page.saleSnapshotAt &&
          r.ref === `L${page.selected}` &&
          periods.some(
            (range) => range && range.start <= day && day <= range.end
          )
        );
      }
      return (
        s.view === "trades" &&
        !s.period &&
        !s.comparison &&
        r.account === s.account &&
        r.entry === s.entry &&
        r.ref === `#${s.account}-${s.entry}` &&
        Boolean(s.choices?.includes(r.ref)) &&
        day.startsWith(s.month) &&
        ("date" in r || r.history.versions.at(-1) === s.revision)
      );
    })
    .refine((s) =>
      s.view === "cash" && s.period
        ? !(
            s.symbol ||
            s.instrument ||
            s.direction ||
            s.entry ||
            s.choices ||
            s.clearChoices ||
            s.position ||
            s.cycle ||
            s.comparison
          )
        : !s.cashDetail
    )
    .refine(
      (s) =>
        !s.saleSnapshotAt ||
        (s.view === "trades" &&
          Boolean(s.account && s.entry && s.symbol) &&
          !(s.period || s.cycle || s.comparison || s.windowRows))
    )
    .refine(
      (s) =>
        !s.timelineOrigin ||
        (s.view === "trades" &&
          Boolean(
            s.account &&
              s.entry &&
              s.timelineOrigin.choices.includes(`#${s.account}-${s.entry}`)
          ) &&
          !(s.period || s.cycle || s.comparison || s.windowRows))
    )
    .refine(
      ({
        view,
        curve,
        curveOrigin,
        account,
        period,
        position,
        comparison,
        trend,
        calendar,
        cycle,
        windowRows,
        symbol,
        entry,
        choices,
        clearChoices,
        instrument,
        direction,
      }) =>
        curve
          ? view === "curve" &&
            !(
              curveOrigin ||
              period ||
              position ||
              comparison ||
              trend ||
              calendar ||
              cycle ||
              windowRows ||
              symbol ||
              entry ||
              choices ||
              clearChoices ||
              instrument ||
              direction
            ) &&
            (!account ||
              (curve.accounts.length === 1 && curve.accounts[0] === account))
          : view !== "curve" &&
            (!curveOrigin || Boolean((period || calendar) && account))
    )
    .refine(
      ({
        calendar,
        view,
        month,
        revision,
        account,
        symbol,
        period,
        position,
        comparison,
        trend,
        windowRows,
        cycle,
        choices,
        clearChoices,
        entry,
        instrument,
        direction,
      }) =>
        !calendar ||
        (view === "calendar" &&
          !(
            symbol ||
            period ||
            position ||
            comparison ||
            trend ||
            windowRows ||
            cycle ||
            choices ||
            clearChoices ||
            entry ||
            instrument ||
            direction
          ) &&
          (month !== calendar.month || revision === calendar.revision) &&
          (!account ||
            (calendar.accounts.length === 1 &&
              calendar.accounts[0] === account)))
    )
    .refine(
      ({ trend, view, comparison, period, position, windowRows, cycle }) =>
        trend
          ? view === "trend" &&
            !(comparison || period || position || windowRows || cycle)
          : view !== "trend"
    )
    .refine(
      ({ windowRows, period, comparison, view }) =>
        !windowRows ||
        (comparison
          ? view === "comparison" && !period
          : Boolean(
              period &&
                !windowRows.side &&
                (view === "contribution" || view === "positions")
            ))
    ),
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

const chartAmount = z
  .string()
  .max(120)
  .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu);
const chartPeriod = z
  .strictObject({ start: z.iso.date(), end: z.iso.date() })
  .refine((p) => p.start <= p.end);

// Stored with the answer so a historical chart never re-reads a new ledger.
export const reviewChartsSchema = z
  .array(
    z
      .strictObject({
        title: z.enum([
          "持仓占比",
          "期间盈亏贡献",
          "已实现与净分红",
          "持仓浮盈",
          "两期盈亏贡献",
          "多期盈亏贡献",
        ]),
        currency: z.string().min(1).max(32),
        count: z.int().positive(),
        periods: z.tuple([chartPeriod, chartPeriod]).optional(),
        trendPeriods: z
          .array(chartPeriod)
          .min(3)
          .max(12)
          .refine(orderedPeriods)
          .optional(),
        items: z
          .array(
            z.object({
              label: z.string().min(1).max(240),
              amount: chartAmount,
              previous: chartAmount.optional(),
              series: z.array(chartAmount).min(3).max(12).optional(),
            })
          )
          .min(1)
          .max(6),
      })
      .refine(({ title, trendPeriods, items }) => {
        if (title !== "多期盈亏贡献") {
          return !trendPeriods && items.every((item) => !item.series);
        }
        return Boolean(
          trendPeriods &&
            items.every(
              ({ series, amount: latest }) =>
                series &&
                series.length === trendPeriods.length &&
                series.at(-1) === latest
            )
        );
      })
      .refine(({ title, periods, items }) =>
        title === "两期盈亏贡献"
          ? Boolean(
              periods &&
                periods[0].end < periods[1].start &&
                items.every((item) => item.previous !== undefined)
            )
          : !periods && items.every((item) => item.previous === undefined)
      )
  )
  .max(4);
export type ReviewCharts = z.infer<typeof reviewChartsSchema>;
