import {
  type ThsHistoryAccount,
  thsMonthKey,
  thsMonthSchema,
} from "@milo/contracts";
import {
  type Account,
  amount,
  checkRange,
  directory,
  groupParameters,
  invalid,
  type LedgerSource,
  ledgerSource,
  optionalText,
  parseDay,
  zeroAmount,
} from "./ledger-source.js";
import { parseAttribution, parseDayItems } from "./ths-calendar.js";
import { readTransactions } from "./ths-transactions.js";

export type CallHistory = (
  name:
    | "queryMoneyHistory"
    | "queryFundSummaryHistory"
    | "queryPnlSummary"
    | "queryDayCalendarSummary"
    | "queryDayProfitSummary"
    | "queryAssetChangeSummary"
    | "queryClearedPosition"
    | "promptAccountSelection",
  args: Record<string, string>
) => Promise<unknown>;

const shanghai = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function calendarEnd(month: string) {
  const end = new Date(`${month}-01T00:00:00.000Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return end.toISOString().slice(0, 10);
}

export function monthEnd(month: string, now: Date) {
  if (!thsMonthKey.safeParse(month).success) {
    return null;
  }
  const today = shanghai.format(now);
  if (month > today.slice(0, 7)) {
    return null;
  }
  return month === today.slice(0, 7) ? today : calendarEnd(month);
}

function statementReader(
  source: LedgerSource,
  range: { startDate: string; endDate: string }
) {
  function summary(raw: unknown) {
    const data = source.row(raw);
    checkRange(data, range);
    return data;
  }
  return { row: source.row, summary, range };
}

type StatementReader = ReturnType<typeof statementReader>;
// A stock series can repeat the opening valuation once on the following
// calendar day, still before this month. Keep the original reference only
// when all three balances agree exactly and the repeat has explicit zero P&L.
function repeatedOpening(
  trend: Record<string, unknown>[],
  { startDate, endDate }: StatementReader["range"]
) {
  const [first, second, current] = trend;
  if (!(first && second && current)) {
    return false;
  }
  const date = parseDay(second.time);
  if (date >= startDate) {
    return false;
  }
  const prior = parseDay(first.time);
  const firstDay = parseDay(current.time);
  const profit = amount(second.dailyProfitLoss);
  if (
    firstDay < startDate ||
    firstDay > endDate ||
    Date.parse(date) - Date.parse(prior) !== 86_400_000 ||
    !profit ||
    !zeroAmount.test(profit)
  ) {
    return false;
  }
  const previousMonth = new Date(startDate);
  previousMonth.setUTCDate(0);
  if (!prior.startsWith(previousMonth.toISOString().slice(0, 7))) {
    return false;
  }
  return ["netValueIndex", "netAsset", "totalAsset"].every((key) => {
    const before = amount(first[key]);
    return before !== null && before === amount(second[key]);
  });
}

function profitSummary(
  raw: unknown,
  reader: StatementReader,
  kind: ThsHistoryAccount["kind"],
  inactive: boolean
) {
  const data = reader.summary(raw);
  const { startDate, endDate: through } = reader.range;
  if (
    !(
      Array.isArray(data.netValueTrend) &&
      Object.hasOwn(data, "totalProfitLoss")
    )
  ) {
    return invalid();
  }
  const trend = data.netValueTrend.map(reader.row);
  // An inactive fund can echo a single quote from a different month.
  // Never attach an undated total to the requested period in this case.
  if (kind === "fund" && inactive && trend.length === 1) {
    const date = parseDay(trend[0]?.time);
    if (date < startDate || date > through) {
      return {
        daily: [],
        profit: null,
        profitUnavailable: "outside-period" as const,
      };
    }
  }
  // Stocks can include the prior close as the opening reference point.
  // It is not a daily profit for the requested month.
  // It may precede a weekend or an exchange holiday.
  let openingNav: ThsHistoryAccount["openingNav"];
  const repeated = kind === "stock" && repeatedOpening(trend, reader.range);
  const daily = trend.flatMap((row, index) => {
    if (index === 1 && repeated) {
      return [];
    }
    const date = parseDay(row.time);
    if (index === 0 && date < startDate && trend.length > 1) {
      const netValue = amount(row.netValueIndex);
      if (netValue !== null) {
        openingNav = { date, netValue };
      }
      return [];
    }
    if (!Object.hasOwn(row, "dailyProfitLoss")) {
      return invalid();
    }
    return [
      {
        date,
        profit: amount(row.dailyProfitLoss),
        asset: amount(row.totalAsset),
        netAsset: amount(row.netAsset),
        netValue: amount(row.netValueIndex),
      },
    ];
  });
  return {
    profit: amount(data.totalProfitLoss),
    daily,
    ...(openingNav ? { openingNav } : {}),
  };
}

function cashSummary(
  raw: unknown,
  kind: ThsHistoryAccount["kind"],
  reader: StatementReader
) {
  const result = reader.summary(raw);
  if (result[kind] === null) {
    return null;
  }
  const row = reader.summary(result[kind]);
  if (
    !["start_asset", "end_asset", "money_in", "money_out", "profit"].every(
      (key) => Object.hasOwn(row, key)
    )
  ) {
    return invalid();
  }
  const cash = {
    startAsset: amount(row.start_asset),
    endAsset: amount(row.end_asset),
    moneyIn: amount(row.money_in),
    moneyOut: amount(row.money_out),
    bonus: amount(row.bonus),
    profit: amount(row.profit),
  };
  return Object.values(cash).some((v) => v !== null) ? cash : null;
}

const positiveInteger = /^[1-9]\d*$/u;
function cycleCount(value: unknown) {
  const count =
    typeof value === "string" && positiveInteger.test(value)
      ? Number(value)
      : value;
  return typeof count === "number" && Number.isSafeInteger(count) && count > 0
    ? count
    : invalid();
}

async function readCleared(
  source: LedgerSource,
  startDate: string,
  endDate: string,
  call: CallHistory
) {
  const { account } = source;
  const result = source.row(
    await call("queryClearedPosition", {
      openDate: startDate,
      closeDate: endDate,
      groupBy: "stock",
      fundKey: "",
      rzrqFundKey: "",
      manualId: "",
      [groupParameters[account.group]]: account.id,
    })
  );
  checkRange(
    { startDate: result.openDate, endDate: result.closeDate },
    { startDate, endDate }
  );
  if (!Array.isArray(result.list)) {
    return invalid();
  }
  return result.list.map((item: unknown) => {
    const row = source.row(item);
    return {
      openDate: parseDay(row.openDate),
      closeDate: parseDay(row.closeDate),
      symbol: optionalText(row.stockCode) ?? invalid(),
      name: optionalText(row.stockName),
      profit: amount(row.totalProfit),
      fee: amount(row.fee),
      buyPrice: amount(row.avgBuyPrice),
      sellPrice: amount(row.avgSellPrice),
      ...(row.ocCount === undefined
        ? {}
        : { cycleCount: cycleCount(row.ocCount) }),
      ...(row.remark === undefined ? {} : { note: optionalText(row.remark) }),
    };
  });
}

function zeroOrMissing(value: string | null) {
  return value === null || zeroAmount.test(value);
}

// An inactive stock account can return a single later quote even when
// all requested-period tools agree there is no activity. Reject any
// conflicting evidence through the normal monthly date validation.
function excludeStaleQuote(
  book: ThsHistoryAccount,
  through: string
): ThsHistoryAccount {
  const [daily] = book.daily;
  if (
    book.kind !== "stock" ||
    book.daily.length !== 1 ||
    !daily ||
    daily.date <= through
  ) {
    return book;
  }
  const calendar = book.attribution;
  if (
    !calendar ||
    calendar.days.length ||
    calendar.items.length ||
    book.transactions.length ||
    book.cleared?.length
  ) {
    return book;
  }
  const amounts = [
    book.profit,
    daily.profit,
    daily.asset,
    daily.netAsset,
    calendar.total,
    ...Object.values(book.cash ?? {}),
  ];
  if (!amounts.every(zeroOrMissing)) {
    return book;
  }
  return {
    ...book,
    openingNav: undefined,
    profit: null,
    daily: [],
    cash: null,
    profitUnavailable: "outside-period",
  };
}

function accountArgs({ group, id }: Account) {
  return {
    fundKey: "",
    rzrqFundKey: "",
    manualId: "",
    fundId: "",
    custId: "",
    [groupParameters[group]]: id,
  };
}

async function readAccount(
  source: LedgerSource,
  month: string,
  through: string,
  call: CallHistory
): Promise<ThsHistoryAccount> {
  const { account } = source;
  const { group, name, externalId, currency, sourceAsOf } = account;
  const kind = group === "fund_id" || group === "cust_id" ? "fund" : "stock";
  const range = {
    startDate: `${month}-01`,
    endDate: through,
    ...accountArgs(account),
  };
  const transactions = await readTransactions(source, month, through, call);
  const reader = statementReader(source, range);
  const cash = cashSummary(
    await call("queryAssetChangeSummary", range),
    kind,
    reader
  );
  const profit = profitSummary(
    await call("queryPnlSummary", range),
    reader,
    kind,
    !(cash || transactions.length)
  );
  // The calendar endpoint expects the whole month. The shared schema still
  // bounds returned days by the actual Shanghai cutoff and rejects duplicates.
  const calendarRange = { ...range, endDate: calendarEnd(month) };
  const attribution = parseAttribution(
    await call("queryDayCalendarSummary", calendarRange),
    source,
    calendarRange
  );
  const cleared =
    kind === "stock"
      ? await readCleared(source, range.startDate, through, call)
      : null;
  return excludeStaleQuote(
    {
      externalId,
      name,
      currency,
      sourceAsOf,
      kind,
      transactions,
      attribution,
      ...profit,
      cash,
      cleared,
    },
    through
  );
}

export async function readThsMonth(
  month: string,
  now: Date,
  call: CallHistory
) {
  const through = monthEnd(month, now);
  if (!through) {
    return invalid();
  }
  const accounts: ThsHistoryAccount[] = [];
  const directoryRows = directory(
    await call("promptAccountSelection", { scope: "all" })
  );
  // The same ordering is used by the local holdings repository.
  const sources = directoryRows
    .sort((a, b) => a.externalId.localeCompare(b.externalId))
    .map(ledgerSource);
  for (const source of sources) {
    // biome-ignore lint/performance/noAwaitInLoops: Serialize the provider's rate-limited session.
    accounts.push(await readAccount(source, month, through, call));
  }
  // Validate every account and date before using any returned date as input
  // to another tool. An incomplete day must abort the entire new revision.
  const result = thsMonthSchema.safeParse({ month, through, accounts });
  if (!result.success) {
    // The schema also rejects duplicates and malformed data. Only report a
    // period conflict for a parsed date that survived stale-quote handling.
    const outside = (date: string) => !date.startsWith(month) || date > through;
    const mismatch = accounts.some(
      (book) =>
        book.daily.some(({ date }) => outside(date)) ||
        book.attribution?.days.some(({ date }) => outside(date)) ||
        book.cleared?.some(({ closeDate }) => outside(closeDate))
    );
    return invalid(mismatch ? "period_mismatch" : "invalid_data");
  }
  const byId = new Map(
    sources.map((source) => [source.account.externalId, source])
  );
  for (const book of result.data.accounts) {
    const source = byId.get(book.externalId) ?? invalid();
    for (const day of book.attribution?.days ?? []) {
      // biome-ignore lint/performance/noAwaitInLoops: Use the same rate-limited session, stopping on the first bad response.
      const raw = await call("queryDayProfitSummary", {
        ...accountArgs(source.account),
        date: day.date,
      });
      day.items = parseDayItems(raw, source, day.date);
    }
    // The last daily detail may be the only response with a currency.
    const evidence =
      thsMonthSchema.shape.accounts.element.shape.statementCurrency.safeParse(
        source.statementCurrency
      );
    if (!evidence.success) {
      return invalid();
    }
    if (evidence.data) {
      book.statementCurrency = evidence.data;
    }
  }
  return result.data;
}
