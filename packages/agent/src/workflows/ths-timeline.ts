import type {
  ReviewScope,
  ReviewTimeline,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import { holdCurrencyConflict, thsTradeSide } from "@milo/domain";
import { textField } from "./ths-trade-field.js";

export const previousPage =
  /^(?:请|继续|再看)?(?:上一页|上页)[呢吧。？！!?]*$/u;
export const backToTimeline =
  /^(?:请)?(?:返回|回到|再看)(?:原来的?|刚才的?)?(?:交易|买卖|流水|成交|持有期)?时间[线轴][呢吧。？！!?]*$/u;
const safeCurrency = /^[A-Za-z]{3}$/u;

type Books = Pick<StoredThsMonth, "accounts">;
interface Source {
  account: number;
  book: "stock" | "fund";
  currency: string | null;
  currencyConflict: boolean;
  ref: string;
  row: ThsHistoryAccount["transactions"][number];
}
export function timelineItem(
  data: Books,
  { ref, account, book, currency, row, currencyConflict }: Source
): ReviewTimeline["items"][number] {
  function label(raw: string) {
    const escaped = textField(data, raw);
    return escaped.startsWith("`") ? escaped.slice(1, -1).trim() : escaped;
  }
  const instrument = [row.name, row.symbol]
    .flatMap((s) => (s ? [label(s)] : []))
    .filter(Boolean)
    .join(" ");
  return {
    ref,
    account,
    book,
    currency:
      currency && safeCurrency.test(currency) ? currency.toUpperCase() : null,
    date: row.date,
    label: instrument || "未提供证券",
    operation: label(row.operation) || "操作未知",
    quantity: row.quantity,
    price: row.price,
    amount: row.amount,
    fee: row.fee,
    ...(currencyConflict &&
      book === "stock" &&
      thsTradeSide(row.operation) === "卖出" && {
        holdCurrencyConflict: true as const,
      }),
  };
}

const request = /(?:交易|买卖|流水|成交)?时间[轴线]/u;
const closing = /清仓|建仓|持有期|(?<!\w)C[1-9]\d*-[1-9]\d*/iu;
const stepRef = /(?<!\w)T[1-9]\d*(?!\w)/iu;
const open = /^(?:请|帮我)?(?:打开|画出?|展示)(?=.+)/u;
const rowRef = /(?<!\w)[LD][1-9]\d*(?!\w)/iu;
const bare =
  /^(?:请|帮我)?(?:看[看下]?|查看|显示|打开|画出?)?(?:这段|刚才的?)?(?:交易|买卖|流水|成交|持有期)?时间[轴线][呢吧。？！!?]*$/u;

// Keep the existing date, instrument, account and revision checks. Only
// translate the requested presentation, never any part of the scope.
export function timelineQuestion(input: string, inCycle: boolean) {
  if (!request.test(input) || backToTimeline.test(input)) {
    return input;
  }
  const question = input.replace(open, "");
  if (inCycle && bare.test(question)) {
    return "返回时间线";
  }
  if (inCycle && stepRef.test(question)) {
    return question.replace(request, "详情");
  }
  if (rowRef.test(question)) {
    return question.replace(request, "完整复盘");
  }
  return question.replace(
    request,
    closing.test(question) ? "复盘" : "交易流水"
  );
}

export function monthlyTimeline(
  data: StoredThsMonth,
  scope: Extract<ReviewScope, { kind: "ths" }>,
  count: number
): ReviewTimeline | undefined {
  if (
    scope.view !== "trades" ||
    !scope.choices?.length ||
    scope.offset === undefined
  ) {
    return;
  }
  const items = scope.choices.map((ref) => {
    const [account, entry] = ref.slice(1).split("-").map(Number);
    const book = account && data.accounts[account - 1];
    const row = book && entry && book.transactions[entry - 1];
    if (!(book && row && account)) {
      throw new Error("Missing source of a monthly ledger entry");
    }
    return timelineItem(data, {
      ref,
      account,
      book: book.kind,
      currency: book.currency,
      currencyConflict: holdCurrencyConflict([book]),
      row,
    });
  });
  return { kind: "month", offset: scope.offset, count, items };
}
