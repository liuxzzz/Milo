import type { ThsHistoryAccount } from "@milo/contracts";
import { z } from "zod";
import {
  type Account,
  amount,
  complete,
  groupParameters,
  invalid,
  object,
  optionalText,
} from "./ledger-data.js";
import type { CallHistory } from "./ths-history.js";

type Transactions = ThsHistoryAccount["transactions"];
const dateSchema = z.iso.date();
const compactDate = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$/u;
const pageSize = 100;
const maxRecords = 10_000;

// A row may omit account identifiers. If the provider echoes one, never
// attribute a different account's records to the requested directory entry.
export function checkSource(data: Record<string, unknown>, account: Account) {
  for (const parameter of Object.values(groupParameters)) {
    const id = optionalText(data[parameter]);
    if (
      id &&
      (parameter !== groupParameters[account.group] || id !== account.id)
    ) {
      return invalid();
    }
  }
}

function transaction(
  raw: unknown,
  account: Account,
  month: string,
  through: string
): Transactions[number] {
  const row = object(raw);
  checkSource(row, account);
  const fund = account.group === "fund_id" || account.group === "cust_id";
  const date = optionalText(fund ? row.confirmDate : row.entryDate)?.replace(
    compactDate,
    "$<year>-$<month>-$<day>"
  );
  const money = amount(fund ? row.transAmount : row.entryMoney);
  const quantity = amount(fund ? row.transCount : row.entryCount);
  if (
    !(date && dateSchema.safeParse(date).success && date.startsWith(month)) ||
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

function stockPage(raw: unknown, account: Account, page: number) {
  const response = complete(raw);
  checkSource(response, account);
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
  account: Account,
  month: string,
  through: string,
  call: CallHistory
): Promise<Transactions> {
  const { group, id } = account;
  const read = (row: unknown) => transaction(row, account, month, through);
  if (group === "fund_id" || group === "cust_id") {
    const result = complete(
      await call("queryFundSummaryHistory", {
        monthList: month,
        fundId: "",
        custId: "",
        [groupParameters[group]]: id,
      })
    );
    checkSource(result, account);
    if (!Array.isArray(result.data) || result.data.length > maxRecords) {
      return invalid();
    }
    return result.data.map(read);
  }

  const entries: Transactions = [];
  let pages = 1;
  for (let page = 1; page <= pages; page += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: Only the previous response establishes the next valid page.
    const raw = await call("queryMoneyHistory", {
      page: String(page),
      count: String(pageSize),
      startDate: `${month}-01`,
      endDate: through,
      fundKey: "",
      rzrqFundKey: "",
      manualId: "",
      [groupParameters[group]]: id,
    });
    const { pages: total, rows } = stockPage(raw, account, page);
    if (page > 1 && total !== pages) {
      return invalid();
    }
    pages = total;
    // The upstream has no transaction ID. Two identical trades can both be real.
    entries.push(...rows.map(read));
  }
  return entries;
}
