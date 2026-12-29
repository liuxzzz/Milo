import type {
  ReviewScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import { holdCurrencyConflict, thsCurrencyCode } from "@milo/domain";
import {
  collectMarkets,
  knownSymbol,
  stockCoverageIssue,
} from "./ths-stock-evidence.js";

export type ReadThsRange = (
  first: string,
  last: string
) => Promise<StoredThsMonth[]>;
export type Closing = NonNullable<ThsHistoryAccount["cleared"]>[number];

export interface ClosingTarget {
  account: number;
  book: ThsHistoryAccount;
  closing: Closing;
  index: number;
}
type Scope = Extract<ReviewScope, { kind: "ths" }>;
export function closingRows(data: StoredThsMonth, scope: Scope) {
  const result: ClosingTarget[] = [];
  data.accounts.forEach((book, i) => {
    if (
      (scope.account && scope.account !== i + 1) ||
      scope.asset === "fund" ||
      book.kind !== "stock"
    ) {
      return;
    }
    book.cleared?.forEach((closing, j) => {
      if (!scope.symbol || scope.symbol === closing.symbol) {
        result.push({ book, account: i + 1, closing, index: j + 1 });
      }
    });
  });
  return result.sort((a, b) =>
    b.closing.closeDate.localeCompare(a.closing.closeDate)
  );
}

export interface SourceRow {
  account: number;
  entry: number;
  month: string;
  row: ThsHistoryAccount["transactions"][number];
}
interface SourceBook {
  account: number;
  book: ThsHistoryAccount;
  month: string;
}

export function rangeMonths(first: string, last: string) {
  const result: string[] = [];
  const date = new Date(`${first}-01T00:00:00Z`);
  while (result.length <= 1200) {
    const key = date.toISOString().slice(0, 7);
    result.push(key);
    if (key === last) {
      break;
    }
    date.setUTCMonth(date.getUTCMonth() + 1);
  }
  return result;
}
export function endDay(key: string) {
  const date = new Date(`${key}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.toISOString().slice(0, 10);
}
function checkMonths(
  target: ClosingTarget,
  keys: string[],
  months: StoredThsMonth[]
) {
  const sources: SourceBook[] = [];
  const missing: string[] = [];
  const absent: string[] = [];
  const { book, closing } = target;
  const lookup = new Map(months.map((m) => [m.month, m]));
  for (const key of keys) {
    const saved = lookup.get(key);
    const needed =
      key === closing.closeDate.slice(0, 7) ? closing.closeDate : endDay(key);
    if (!saved || saved.through < needed) {
      missing.push(key);
      continue;
    }
    const index = saved.accounts.findIndex(
      (item) => item.externalId === book.externalId && item.kind === "stock"
    );
    const found = saved.accounts[index];
    if (!found) {
      absent.push(key);
      continue;
    }
    sources.push({ month: key, account: index + 1, book: found });
  }
  if (missing.length) {
    return `缺少完整月报（${missing.slice(0, 12).join("、")}${missing.length > 12 ? " 等" : ""}）。请按月同步后切回清仓月，再查清仓复盘。`;
  }
  if (absent.length) {
    return `${absent.slice(0, 12).join("、")} 的账户目录未找到原股票账户，不能按账户名称或序号拼接流水。`;
  }
  return sources;
}

function overlaps(book: ThsHistoryAccount, target: ClosingTarget) {
  const { closing, index } = target;
  return book.cleared?.some(
    (c, i) =>
      !(book === target.book && i + 1 === index) &&
      c.symbol === closing.symbol &&
      c.closeDate >= closing.openDate &&
      c.openDate <= closing.closeDate
  );
}

function joinRecords(sources: SourceBook[], target: ClosingTarget) {
  const { closing } = target;
  if (!(closing.symbol && knownSymbol(closing.symbol))) {
    return "清仓行缺少证券代码，无法匹配原流水。";
  }
  const rows: SourceRow[] = [];
  const instruments = new Set<string>();
  const names = new Set<string>();
  const currencies = new Set<string | null>();
  if (closing.name) {
    names.add(closing.name);
  }
  for (const { month, account, book } of sources) {
    if (overlaps(book, target)) {
      return "同一证券有重叠的清仓记录，无法把流水唯一分配给这一段持仓。";
    }
    if (book.profitUnavailable) {
      return `${month} 的股票账户只返回区间外的净值点，不能确认持有期内的交易覆盖。`;
    }
    currencies.add(thsCurrencyCode(book.currency));
    const issue = stockCoverageIssue(book, closing.openDate, closing.closeDate);
    if (issue) {
      return issue;
    }
    collectMarkets(
      book,
      {
        begin: closing.openDate,
        end: closing.closeDate,
        symbol: closing.symbol,
      },
      instruments
    );
    book.transactions.forEach((row, i) => {
      if (
        row.symbol === closing.symbol &&
        row.date >= closing.openDate &&
        row.date <= closing.closeDate
      ) {
        if (row.name) {
          names.add(row.name);
        }
        rows.push({ month, account, entry: i + 1, row });
      }
    });
  }
  if (names.size > 1 || instruments.size > 1) {
    return "同一代码对应不同名称、市场或品种类型，无法确认是同一证券。";
  }
  if ([...currencies].filter(Boolean).length > 1) {
    return "不同月份的账户币种不一致，无法合并复盘。";
  }
  const currency = currencies.size === 1 ? ([...currencies][0] ?? null) : null;
  return {
    rows: rows.sort((a, b) => a.row.date.localeCompare(b.row.date)),
    currency,
    currencyConflict: holdCurrencyConflict(sources.map(({ book }) => book)),
  };
}

export const staleHistory = "相关月份的月报已更新，请重新查询清仓复盘。";
export async function collectCycle(
  data: StoredThsMonth,
  target: ClosingTarget,
  readRange: ReadThsRange | undefined,
  signal: AbortSignal,
  expected?: string[]
) {
  const { closing } = target;
  const first = closing.openDate.slice(0, 7);
  const keys = rangeMonths(first, data.month);
  if (keys.length > 1200) {
    return "持有期超过可核对的月份范围。";
  }
  const history =
    first === data.month || !readRange
      ? [data]
      : await readRange(first, data.month);
  signal.throwIfAborted();
  const versions = history.map((item) => item.revision);
  if (
    history.at(-1)?.revision !== data.revision ||
    (expected &&
      (expected.length !== versions.length ||
        expected.some((rev, i) => rev !== versions[i])))
  ) {
    return staleHistory;
  }
  // The range was read in one DB snapshot. The anchor must be identical
  // to the closing record already selected in that revision.
  const months = history.map((item) =>
    item.month === data.month ? data : item
  );
  const sources = checkMonths(target, keys, months);
  if (typeof sources === "string") {
    return sources;
  }
  const result = joinRecords(sources, target);
  if (typeof result === "string") {
    return result;
  }
  return { ...result, versions, accounts: months.flatMap((m) => m.accounts) };
}
export type CycleEvidence = Exclude<
  Awaited<ReturnType<typeof collectCycle>>,
  string
>;
