import type { ThsHistoryAccount } from "@milo/contracts";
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
const pageSize = 100;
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
  if (
    !date.startsWith(month) ||
    date > through ||
    (money === null && quantity === null)
  ) {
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

function stockPage(response: Record<string, unknown>, page: number) {
  const { list, count, maxPage } = response;
  if (!Array.isArray(list) || typeof maxPage !== "string") {
    return invalid();
  }
  // Empty accounts can return an all-zero header even for a page-one request.
  if (
    page === 1 &&
    response.page === "0" &&
    count === "0" &&
    maxPage === "0" &&
    list.length === 0
  ) {
    return { rows: [], pages: 1 };
  }
  const pages = Number(maxPage);
  if (
    response.page !== String(page) ||
    count !== String(pageSize) ||
    !Number.isSafeInteger(pages) ||
    maxPage !== String(pages) ||
    pages < page ||
    pages > maxRecords / pageSize ||
    list.length > pageSize ||
    (page < pages && list.length !== pageSize) ||
    (page > 1 && !list.length)
  ) {
    return invalid();
  }
  return { rows: list, pages };
}

export async function readTransactions(
  source: LedgerSource,
  month: string,
  through: string,
  call: CallHistory
): Promise<Transactions> {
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
      return invalid();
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
    const { pages: total, rows } = stockPage(response, page);
    if (page > 1 && total !== pages) {
      return invalid();
    }
    pages = total;
    // The upstream has no transaction ID. Two identical trades can both be real.
    entries.push(...rows.map(read));
  }
  return entries;
}
