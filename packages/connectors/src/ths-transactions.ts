import { type ThsHistoryAccount, thsMonthKey } from "@milo/contracts";
import {
  amount,
  checkRange,
  groupParameters,
  invalid,
  type LedgerSource,
  optionalText,
  parseDay,
} from "./ledger-source.js";
import type { CallHistory } from "./ths-history.js";

type Transactions = ThsHistoryAccount["transactions"];
export const stockPageSize = 100;
const maxRecords = 10_000;

function transaction(
  raw: unknown,
  source: LedgerSource,
  month: string,
  through: string
): Transactions[number] {
  const row = source.row(raw);
  const { account } = source;
  const fund = account.group === "fund_id" || account.group === "cust_id";
  const date = parseDay(fund ? row.confirmDate : row.entryDate);
  const money = amount(fund ? row.transAmount : row.entryMoney);
  const quantity = amount(fund ? row.transCount : row.entryCount);
  if (!date.startsWith(month) || date > through) {
    return invalid("period_mismatch");
  }
  if (money === null && quantity === null) {
    return invalid();
  }
  const base = {
    date,
    operation: optionalText(row.opName) ?? invalid(),
    quantity,
    amount: money,
  };
  if (fund) {
    return {
      ...base,
      symbol: optionalText(row.fundCode) ?? invalid(),
      name: optionalText(row.fundName),
      price: null,
      fee: null,
      cost: null,
      note: null,
    };
  }
  return {
    ...base,
    symbol: optionalText(row.stockCode),
    name: optionalText(row.stockName),
    price: amount(row.entryPrice),
    fee: amount(row.feeTotal),
    cost: amount(row.entryCost),
    note: optionalText(row.remark),
  };
}

function pageNumber(value: unknown) {
  if (typeof value !== "string") {
    return invalid();
  }
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 && String(n) === value
    ? n
    : invalid();
}

function stockPage(
  response: Record<string, unknown>,
  page: number,
  pageSize: number
) {
  const { list } = response;
  if (!Array.isArray(list)) {
    return invalid();
  }
  const current = pageNumber(response.page);
  const count = pageNumber(response.count);
  const pages = pageNumber(response.maxPage);
  // Empty accounts can return an all-zero header even for a page-one request.
  if (
    page === 1 &&
    current === 0 &&
    count === 0 &&
    pages === 0 &&
    list.length === 0
  ) {
    return { rows: [], pages: 1 };
  }
  if (
    current !== page ||
    count !== pageSize ||
    pages < page ||
    pages > (pageSize === stockPageSize ? maxRecords / stockPageSize : 2) ||
    list.length > pageSize ||
    (page < pages && list.length !== pageSize) ||
    (page > 1 && !list.length)
  ) {
    return invalid("pagination");
  }
  return { rows: list, pages };
}

export async function readTransactions(
  source: LedgerSource,
  month: string,
  through: string,
  call: CallHistory,
  pageSize = stockPageSize
): Promise<Transactions> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > stockPageSize) {
    return invalid("pagination");
  }
  const { group, id } = source.account;
  const read = (row: unknown) => transaction(row, source, month, through);
  if (group === "fund_id" || group === "cust_id") {
    const result = source.row(
      await call("queryFundSummaryHistory", {
        monthList: month,
        fundId: "",
        custId: "",
        [groupParameters[group]]: id,
      })
    );
    const echoed = optionalText(result.monthList);
    if (echoed && echoed !== month) {
      return invalid(
        thsMonthKey.safeParse(echoed).success
          ? "period_mismatch"
          : "invalid_data"
      );
    }
    if (!Array.isArray(result.data) || result.data.length > maxRecords) {
      return invalid();
    }
    return result.data.map(read);
  }

  const range = { startDate: `${month}-01`, endDate: through };
  const entries: Transactions = [];
  let pages = 1;
  for (let page = 1; page <= pages; page += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: Only the previous response establishes the next valid page.
    const raw = await call("queryMoneyHistory", {
      page: String(page),
      count: String(pageSize),
      ...range,
      fundKey: "",
      rzrqFundKey: "",
      manualId: "",
      [groupParameters[group]]: id,
    });
    const response = source.stockPage(raw);
    checkRange(response, range);
    const { pages: total, rows } = stockPage(response, page, pageSize);
    if (page > 1 && total !== pages) {
      return invalid("pagination");
    }
    pages = total;
    // The upstream has no transaction ID. Two identical trades can both be real.
    entries.push(...rows.map(read));
  }
  return entries;
}
