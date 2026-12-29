import {
  type HoldTerms,
  holdTermsSchema,
  type ReviewTimeline,
  type ThsHistoryAccount,
} from "@milo/contracts";
import { directoryUnit, thsReportCurrencyIssue } from "./ths-currency.js";
import { thsCurrencyCode, thsSaleCash, thsTradeSide } from "./ths-cycle.js";

type Sale = ReviewTimeline["items"][number];
const topic =
  /没(?:有)?卖|未卖|不卖|卖飞|卖早|持有对照|一直持有|继续持有至|估值日|按原币单价|假设单价/u;
export function isHoldScenarioRequest(text: string) {
  return topic.test(text.normalize("NFKC").replaceAll(/\s+/gu, ""));
}

export function holdCurrencyConflict(books: ThsHistoryAccount[]) {
  return (
    !!thsReportCurrencyIssue(books) ||
    books.some((book) => {
      const code = directoryUnit(book);
      return (
        (code && !thsCurrencyCode(code)) ||
        (book.statementCurrency && !thsCurrencyCode(book.statementCurrency))
      );
    })
  );
}

export function checkHoldSale(row: Sale) {
  if (row.book !== "stock" || thsTradeSide(row.operation) !== "卖出") {
    return "持有对照只适用于股票账户的普通卖出。";
  }
  if (
    row.holdCurrencyConflict ||
    (row.currency && !thsCurrencyCode(row.currency))
  ) {
    return "账户币种无法识别或与月报不一致，无法核对卖出净额。";
  }
  return thsSaleCash(row);
}

// Compare one fill with a cash balance, independently of the cost basis,
// today's positions and any later trades. Never infer a price from daily P&L.
export function simulateThsHold(row: Sale, input: HoldTerms) {
  const sale = checkHoldSale(row);
  if (typeof sale === "string") {
    return sale;
  }
  const parsed = holdTermsSchema.safeParse(input);
  if (!parsed.success || parsed.data.date < row.date) {
    return "估值日不能早于卖出日，假设单价应大于 0，整数最多 12 位，小数最多 8 位。";
  }
  const marketValue = sale.quantity.mul(parsed.data.price);
  return { ...sale, marketValue, difference: marketValue.minus(sale.cash) };
}
