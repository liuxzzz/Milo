import {
  type ThsHistoryAccount,
  thsMonthKey,
  thsMonthSchema,
} from "@milo/contracts";
import {
  type Account,
  accountCurrency,
  amount,
  complete,
  directory,
  groupParameters,
  invalid,
  object,
  optionalText,
  zeroAmount,
} from "./ledger-data.js";
import { parseAttribution, parseDay, parseDayItems } from "./ths-calendar.js";
import { checkSource, readTransactions } from "./ths-transactions.js";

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
  account: Account,
  range: { startDate: string; endDate: string }
) {
  // An echo can contradict a previous summary even when the directory
  // omits its currency. It cannot supply a missing directory currency.
  let { currency } = account;
  function row(raw: unknown) {
    const data = complete(raw);
    // A merged directory account can echo its original fundId alongside
    // custId. Only accept the alias established by that same directory.
    const alias = account.fundIdAlias;
    checkSource(
      alias && optionalText(data.fundId) === alias
        ? { ...data, fundId: undefined }
        : data,
      account
    );
    currency = accountCurrency(data, currency);
    return data;
  }
  function summary(raw: unknown) {
    const data = row(raw);
    for (const key of ["startDate", "endDate"] as const) {
      const value = optionalText(data[key]);
      if (value && parseDay(value) !== range[key]) {
        return invalid();
      }
    }
    return data;
  }
  return { row, summary, range };
}

type StatementReader = ReturnType<typeof statementReader>;
function profitSummary(
  raw: unknown,
  reader: StatementReader,
  emptyFund: boolean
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
  if (emptyFund && trend.length === 1) {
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
  const daily = trend.flatMap((row, index) => {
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
  account: Account,
  startDate: string,
  endDate: string,
  call: CallHistory
) {
  const result = complete(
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
  checkSource(result, account);
  if (!Array.isArray(result.list)) {
    return invalid();
  }
  return result.list.map((item: unknown) => {
    const row = object(item);
    checkSource(row, account);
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
  account: Account,
  month: string,
  through: string,
  call: CallHistory
): Promise<ThsHistoryAccount> {
  const { group, name, externalId, currency, sourceAsOf } = account;
  const kind = group === "fund_id" || group === "cust_id" ? "fund" : "stock";
  const range = {
    startDate: `${month}-01`,
    endDate: through,
    ...accountArgs(account),
  };
  const transactions = await readTransactions(account, month, through, call);
  const reader = statementReader(account, range);
  const cash = cashSummary(
    await call("queryAssetChangeSummary", range),
    kind,
    reader
  );
  const profit = profitSummary(
    await call("queryPnlSummary", range),
    reader,
    kind === "fund" && !cash && !transactions.length
  );
  // The calendar endpoint expects the whole month. The shared schema still
  // bounds returned days by the actual Shanghai cutoff and rejects duplicates.
  const attribution = parseAttribution(
    await call("queryDayCalendarSummary", {
      ...range,
      endDate: calendarEnd(month),
    }),
    account
  );
  const cleared =
    kind === "stock"
      ? await readCleared(account, range.startDate, through, call)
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
  const books = directory(
    await call("promptAccountSelection", { scope: "all" })
  );
  // The same ordering is used by the local holdings repository.
  for (const account of books.sort((a, b) =>
    a.externalId.localeCompare(b.externalId)
  )) {
    // biome-ignore lint/performance/noAwaitInLoops: Serialize the provider's rate-limited session.
    accounts.push(await readAccount(account, month, through, call));
  }
  // Validate every account and date before using any returned date as input
  // to another tool. An incomplete day must abort the entire new revision.
  const result = thsMonthSchema.safeParse({ month, through, accounts });
  if (!result.success) {
    return invalid();
  }
  const byId = new Map(books.map((book) => [book.externalId, book]));
  for (const { externalId, attribution } of result.data.accounts) {
    const book = byId.get(externalId) ?? invalid();
    for (const day of attribution?.days ?? []) {
      // biome-ignore lint/performance/noAwaitInLoops: Use the same rate-limited session, stopping on the first bad response.
      const raw = await call("queryDayProfitSummary", {
        ...accountArgs(book),
        date: day.date,
      });
      day.items = parseDayItems(raw, book, day.date);
    }
  }
  return result.data;
}
