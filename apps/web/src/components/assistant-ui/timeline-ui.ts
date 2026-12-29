import {
  type ConversationTurn,
  formatRedemptionQuestion,
  isFundRedemption,
  isRedemptionPeriodValid,
  parseHoldQuestion,
  parseRedemptionQuestion,
  type ReviewClosures,
  type ReviewTimeline,
  redemptionTermsSchema,
  selectedTradeRef,
} from "@milo/contracts";
import { checkHoldSale, thsTradeSide } from "@milo/domain";
import { dailyAmount } from "./calendar-ui";
import {
  bindReviewAction,
  type ReviewAction,
  type ReviewRequest,
  reviewTarget,
} from "./review-action";

export type TimelineAction = ReviewAction<string> & {
  comparison: string | undefined;
};
export type TimelineItem = ReviewTimeline["items"][number];
const wholeDays = /^\d+$/u;
const sides = { earlier: "前期", later: "后期", period: "区间" };
const profitLabels: Record<string, string> = {
  盈: "盈利",
  亏: "亏损",
  "0": "持平",
};
export const timelineTitles = {
  month: "月度交易时间线",
  window: "区间交易时间线",
  cycle: "清仓交易时间线",
};

export function timelinePage(timeline: ReviewTimeline) {
  const { offset, count, selected, items, cycleCount } = timeline;
  const end = offset + items.length;
  const cycles = cycleCount ? ` · 共 ${cycleCount} 次清仓` : "";
  return {
    direction: timeline.kind === "cycle" ? "从早到晚" : "从新到旧",
    range: `第 ${offset + 1}–${end} 笔，共 ${count} 笔${cycles}`,
    back: !selected && offset > 0,
    more: !selected && end < count,
  };
}

// A six-row page can span several cycles. Jump to the adjacent cycle
// outside this page, without changing the global T references.
export function timelineJumps(timeline: ReviewTimeline) {
  const { kind, cycleCount, items, selected } = timeline;
  const first = items[0]?.cycleNumber;
  const last = items.at(-1)?.cycleNumber;
  if (kind !== "cycle" || selected || !(cycleCount && first && last)) {
    return [];
  }
  return [first - 1, last + 1]
    .filter((n) => n > 0 && n <= cycleCount)
    .map((n) => `第${n}次清仓`);
}

// Ask with the selected ledger reference only. The agent re-reads the
// original entry and checks the evidence before attributing any profit.
export function timelineSaleQuestion({
  kind,
  selected,
  items,
}: ReviewTimeline) {
  if (!selected || kind === "cycle") {
    return;
  }
  const row = items.find((item) => item.ref === selected);
  if (row?.book === "stock" && thsTradeSide(row.operation) === "卖出") {
    return `${selected} 这笔卖出赚了多少`;
  }
}

export function timelineHoldSale(timeline: ReviewTimeline) {
  const sale = timeline.items.find(({ ref }) => ref === timeline.selected);
  return sale?.book === "stock" && thsTradeSide(sale.operation) === "卖出"
    ? sale
    : undefined;
}

function isRedemption(row: TimelineItem) {
  return row.book === "fund" && isFundRedemption(row.operation);
}

export function timelineRedemption({
  kind,
  selected,
  items,
  redemptionBlocked,
}: ReviewTimeline) {
  if (
    redemptionBlocked ||
    kind === "cycle" ||
    !selected?.startsWith(kind === "month" ? "#" : "L")
  ) {
    return;
  }
  const row = items.find(({ ref }) => ref === selected);
  if (row && isRedemption(row)) {
    return row;
  }
}

export function supportsRedemption(row: TimelineItem) {
  return isRedemption(row) && (row.currency === null || row.currency === "CNY");
}

function selectedRedemption(
  timeline: ReviewTimeline,
  review: ConversationTurn["review"]
) {
  const row = timelineRedemption(timeline);
  if (!(row && supportsRedemption(row)) || review?.kind !== "ths") {
    return;
  }
  const rows = review.windowRows;
  const ref = rows ? `L${rows.selected}` : `#${review.account}-${review.entry}`;
  const trades = rows ? rows.kind === "trades" : review.view === "trades";
  return trades && row.ref === ref ? row : undefined;
}

function readField(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim() : "";
}

function readTiers(form: FormData) {
  const rates = form.getAll("rate");
  const starts = form.getAll("days");
  if (rates.length !== starts.length) {
    return [];
  }
  return rates.map((value, index) => {
    const days = readField(starts[index] ?? null);
    return {
      days: wholeDays.test(days) ? Number(days) : Number.NaN,
      rate: readField(value),
    };
  });
}

function termsError(field: PropertyKey | undefined) {
  if (field === "tiers") {
    return "从 0 天起按整数天数递增，最多 365000 天。请填写 0 到 100 的费率，最多 6 位小数。";
  }
  if (field === "nav") {
    return "实际单位净值应大于 0，整数最多 12 位，小数最多 8 位。";
  }
  if (field === "fee" || field === "net") {
    return "实收费用和实到账金额应为非负数，整数最多 12 位，小数最多 2 位。";
  }
  return "请核对起始月份和日期，费率表的有效期须覆盖净值日和赎回确认日。";
}

export function redemptionRequest(row: TimelineItem, form: FormData) {
  if (!supportsRedemption(row) || form.get("confirmed") !== "yes") {
    return { error: "请确认这笔赎回符合试算条件。" };
  }
  const field = (name: string) => readField(form.get(name));
  const parsed = redemptionTermsSchema.safeParse({
    startMonth: field("startMonth"),
    nav: field("nav"),
    navDate: field("navDate"),
    validFrom: field("validFrom"),
    validThrough: field("validThrough"),
    tiers: readTiers(form),
    fee: field("fee") || undefined,
    net: field("net") || undefined,
  });
  if (!parsed.success) {
    return { error: termsError(parsed.error.issues[0]?.path[0]) };
  }
  if (!isRedemptionPeriodValid(parsed.data, row.date)) {
    return {
      error:
        "起始月份和净值日不能晚于赎回确认日，费率表须同时覆盖净值日和确认日。",
    };
  }
  return { question: formatRedemptionQuestion(row.ref, parsed.data) };
}

function cycleQuestion(turn: ConversationTurn | undefined) {
  if (turn?.timeline?.kind !== "cycle" || turn.review?.kind !== "ths") {
    return;
  }
  return turn.review.closures?.selected ? "返回清仓比较" : "对比最近3次清仓";
}

export function closureAmounts({
  profit,
  fee,
}: Pick<ReviewClosures["items"][number], "profit" | "fee">) {
  const { sign, text } = dailyAmount(profit);
  return {
    sign,
    label: profitLabels[sign] ?? "盈亏",
    profit: profit === null ? "未核实" : text,
    fee: fee ?? "未核实",
  };
}

function closureTarget(
  latest: ConversationTurn,
  month: string | null,
  blocked: boolean
) {
  const { review, closures, timeline } = latest;
  const scope = review?.kind === "ths" ? review.closures : undefined;
  if (
    !closures ||
    timeline ||
    !scope ||
    scope.selected ||
    scope.limit !== closures.limit ||
    scope.choices.length !== closures.items.length ||
    !closures.items.every(({ ref }, index) => ref === scope.choices[index])
  ) {
    return null;
  }
  return reviewTarget<string>(latest, month, blocked, "cleared", (value) =>
    scope.choices.includes(value) ? value : null
  );
}

export function timelineTarget(
  latest: ConversationTurn | undefined,
  month: string | null,
  blocked: boolean
) {
  if (latest?.closures) {
    return closureTarget(latest, month, blocked);
  }
  if (!latest?.timeline) {
    return null;
  }
  const { timeline } = latest;
  const { back, more } = timelinePage(timeline);
  const options = new Set(timeline.items.map(({ ref }) => ref));
  const comparison = cycleQuestion(latest);
  if (comparison) {
    options.add(comparison);
  }
  for (const question of timelineJumps(timeline)) {
    options.add(question);
  }
  if (timeline.selected) {
    options.delete(timeline.selected);
    options.add("返回时间线");
    const sale = timelineSaleQuestion(timeline);
    if (sale) {
      options.add(sale);
    }
  }
  if (back) {
    options.add("上一页");
  }
  if (more) {
    options.add("下一页");
  }
  const redemption = selectedRedemption(timeline, latest.review);
  const sale = timelineHoldSale(timeline);
  const selected =
    latest.review?.kind === "ths" && selectedTradeRef(latest.review);
  return reviewTarget<string>(latest, month, blocked, "timeline", (value) => {
    if (options.has(value)) {
      return value;
    }
    if (sale && selected === sale.ref) {
      const hold = parseHoldQuestion(value);
      return hold?.ref === sale.ref &&
        hold.terms.date >= sale.date &&
        typeof checkHoldSale(sale) !== "string"
        ? value
        : null;
    }
    if (!redemption) {
      return null;
    }
    const request = parseRedemptionQuestion(value);
    if (
      request?.ref !== redemption.ref ||
      !isRedemptionPeriodValid(request.terms, redemption.date)
    ) {
      return null;
    }
    return value;
  });
}

export function timelineAction(
  latest: ConversationTurn | undefined,
  month: string | null,
  blocked: boolean,
  submit: (request: ReviewRequest, after: string) => void
): TimelineAction | undefined {
  const action = bindReviewAction(
    timelineTarget(latest, month, blocked),
    submit
  );
  if (action) {
    return { ...action, comparison: cycleQuestion(latest) };
  }
}

export function timelineDetails(item: TimelineItem) {
  const { before, after, phase, basis, realized, side, cycleNumber } = item;
  const cost = realized === undefined ? "含费买入成本" : "分摊成本";
  return {
    side: side ? sides[side] : undefined,
    dateKind: item.book === "fund" ? "确认日" : "入账日",
    phase: phase && cycleNumber ? `第 ${cycleNumber} 次 · ${phase}` : phase,
    balance:
      before !== undefined && after !== undefined
        ? `${before} → ${after}`
        : undefined,
    cost: basis === undefined ? undefined : `${cost} ${basis}`,
    realized: realized === undefined ? undefined : `已实现盈亏 ${realized}`,
  };
}
