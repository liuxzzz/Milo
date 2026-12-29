import type {
  ChatResponse,
  ReviewScope,
  StoredThsMonth,
} from "@milo/contracts";
import { timelinePageSize } from "@milo/contracts";
import { thsTradeSide } from "@milo/domain";
import { nextPage } from "./review-query.js";
import { reviewThsCalendar } from "./ths-calendar-review.js";
import { reviewThsCash } from "./ths-cash-review.js";
import { reviewClosures } from "./ths-closure-review.js";
import { reviewThsComparison } from "./ths-comparison-review.js";
import { retainCurveOrigin, reviewThsCurve } from "./ths-curve-review.js";
import { requestedCycle } from "./ths-cycle-choice.js";
import {
  type ClosingTarget,
  closingRows,
  collectCycle,
  type ReadThsRange,
  staleHistory,
} from "./ths-cycle-evidence.js";
import { closingText, cycleOffset, cycleResponse } from "./ths-cycle-text.js";
import { holdAnswer, holdQuery } from "./ths-hold-review.js";
import { checkOpenSale } from "./ths-open-sale.js";
import { dateLikeSecurityNames } from "./ths-period.js";
import { reviewThsPeriod } from "./ths-period-review.js";
import { positionQuestion } from "./ths-position-chart.js";
import {
  type ReadPositionSnapshots,
  reviewThsPositions,
} from "./ths-position-review.js";
import {
  monthlyTradeDetail,
  redemptionQuery,
} from "./ths-redemption-review.js";
import {
  closingSelection,
  monthSource,
  renderThsList,
  reviewThsMonth,
} from "./ths-review.js";
import {
  backToTimeline,
  previousPage,
  timelineQuestion,
} from "./ths-timeline.js";
import { describeTrade, tradeFollowUp } from "./ths-trade-detail.js";
import { reviewThsTrend } from "./ths-trend-review.js";
import type { Turn } from "./ths-window-context.js";
import { requestedAction } from "./ths-window-query.js";
import { reviewWindowRows } from "./ths-window-review.js";

export type { ReadThsRange } from "./ths-cycle-evidence.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;

const closingTag = /C[1-9]\d*-[1-9]\d*/iu;
const openPosition = /(?:未|没)清仓/u;
const stepTag = /(?<![A-Z0-9])T(?<step>[1-9]\d*)(?![A-Z0-9])/iu;
const latest = /(?:上次|最近|最新|最后)(?:的)?(?:一次|一笔|一条|1次|1笔)?清仓/u;
const entireHistory = /从.*到|全程|整个持有期|完整复盘/u;
const full =
  /清仓.*复盘|复盘.*清仓|建仓.*清仓|开仓.*清仓|完整复盘|持有期复盘|交易全程|整个持有期|完整交易|清仓过程|清仓详情|清仓.*加仓/u;
const follow =
  /再看|看看|查看|请|当时|我|这次|这个|这一?笔|这一?次|那笔|刚才|从头|整个|持有期|卖出后|买入后|清仓后|这段|的|期间|一共|总共|中间|还有|到底|实际|有没有|有没|有|没|了|呢|还|剩|是多少|多少钱|多大|几次|几笔|多少|为什么|怎么|如何|买|卖|原因|理由|手续费|费用|已实现盈亏|已实现收益|净盈亏|净赚|盈利|亏损|净额|几股|利润|盈亏|收益|赚|亏|成本|余量|数量|持仓|备注|操作|记录|交易|明细|分摊|加仓|减仓|加过仓|减过仓|算|[笔钱元次的股了入出吗啊和是看，。？！、,\s?!]/gu;
const cycleWords =
  /最近|最新|最后|一次|一笔|一条|1次|1笔|上次|同花顺|投资账本|复盘|完整|全部|建仓|开仓|清仓|持有期|操作|交易|全程|编号|账户|证券|股票|个股|基金|代码|直接|查看|看看|记录|详情|明细|过程|还原|一下|再看|之前|刚才|这只|那只|这笔|这次|这个|一共|总共|已经|实际|到底|期间|当时|为什么|原因|理由|有没有|加仓|减仓|买入|卖出|手续费|费用|成本|数量|盈利|持仓|余量|已实现盈亏|已实现收益|净盈亏|净赚|亏损|净额|利润|盈亏|收益|多少|几次|几笔|备注|中间|第一次|第一|整个|下|怎么|加过仓|减过仓|分摊|几股|剩余|还剩|卖出后|后|[它帮我查想请看有了的是在从到和及呢吗啊赚亏钱元股次，。？！、,\s?!：:]/gu;
const pinned = /这只|那只|它|这笔|该笔|这次|上面|刚才/u;
const detailQuestion = /盈亏|盈利|赚|亏|利润|净额|成本|收益|余量|剩余|还剩/u;
const summary =
  /完整复盘|交易全程|整个持有期|建仓.*清仓|持有期|加仓|减仓|几次|几笔/u;
const unknown =
  "请指定清仓所在月、一个账户和完整证券名称或代码。可先查「清仓记录」，再回复对应的 C 编号。";

function unavailable(
  data: StoredThsMonth,
  target: ClosingTarget,
  reason: string
): ChatResponse {
  return {
    text: `${closingText(data, target)}\n\n${reason}\n\n${monthSource(data)}`,
  };
}

async function showCycle(
  turn: Turn,
  target: ClosingTarget,
  options: {
    resume?: boolean;
    question?: string;
    cycleNumber?: number | undefined;
    step?: number | undefined;
    entry?: number;
    offset?: number;
  }
): Promise<ChatResponse> {
  const { data, prior, readRange, signal } = turn;
  const { closing } = target;
  if (!closing.cycleCount) {
    return unavailable(
      data,
      target,
      "月报没有清仓次数，请重新同步清仓月。缺少次数时无法确认单次持有期。"
    );
  }
  const expected = options.resume ? prior?.cycle?.versions : undefined;
  const evidence = await collectCycle(
    data,
    target,
    readRange,
    signal,
    expected
  );
  if (typeof evidence === "string") {
    if (evidence === staleHistory) {
      return { text: evidence };
    }
    return unavailable(data, target, evidence);
  }
  const step = options.entry
    ? evidence.rows.findIndex(
        (row) =>
          row.month === data.month &&
          row.entry === options.entry &&
          row.account === target.account
      ) + 1
    : options.step;
  const offset = options.offset ?? 0;
  if (step && options.question) {
    const action = requestedAction(options.question);
    const trade = evidence.rows[step - 1]?.row;
    if (
      action === null ||
      (action && trade && thsTradeSide(trade.operation) !== action)
    ) {
      return { text: "请核对这笔流水的 T 编号与买卖方向。", review: prior };
    }
  }
  return cycleResponse(
    data,
    target,
    evidence,
    { step, offset, cycleNumber: options.cycleNumber },
    prior
  );
}

async function fromSale(
  turn: Turn,
  answer: ChatResponse
): Promise<ChatResponse> {
  const { data } = turn;
  const scope = answer.review;
  if (
    scope?.kind !== "ths" ||
    !scope.entry ||
    !scope.account ||
    !scope.symbol
  ) {
    return answer;
  }
  const book = data.accounts[scope.account - 1];
  const sale = book?.transactions[scope.entry - 1];
  if (
    book?.kind !== "stock" ||
    !sale ||
    thsTradeSide(sale.operation) !== "卖出"
  ) {
    return answer;
  }
  const matches = closingRows(data, scope).filter(
    ({ closing }) =>
      sale.date >= closing.openDate && sale.date <= closing.closeDate
  );
  const [target] = matches;
  if (!target) {
    const check = await checkOpenSale({
      source: { start: `${data.month}-01`, end: data.through, months: [data] },
      scope,
      book,
      row: sale,
      read: turn.positionSnapshots,
      signal: turn.signal,
    });
    if (check.stale) {
      return { text: check.text };
    }
    if (!check.snapshotAt) {
      return {
        ...answer,
        text: `${answer.text}\n\n该笔卖出未对应本月唯一的完整清仓记录。${check.text}若后来才清仓，请切到清仓月查询。`,
      };
    }
    const detail = describeTrade(
      data,
      { account: scope.account, entry: scope.entry, row: sale },
      check.text
    );
    return {
      ...answer,
      review: { ...scope, saleSnapshotAt: check.snapshotAt },
      text: `${detail.text}\n\n${monthSource(data)}`,
    };
  }
  if (matches.length !== 1) {
    return {
      ...answer,
      text: `${answer.text}\n\n该笔卖出未对应本月唯一的完整清仓记录。若后来才清仓，请切到清仓月查询。`,
    };
  }
  const replay = await showCycle(turn, target, { entry: scope.entry });
  if (replay.text === staleHistory) {
    return replay;
  }
  if (replay.review?.kind !== "ths" || !replay.review.cycle) {
    return { ...answer, text: `${answer.text}\n\n${replay.text}` };
  }
  return replay;
}

function chooseClosing(
  data: StoredThsMonth,
  scope: Scope,
  tag: string | undefined,
  recent: boolean,
  prior?: Scope
): ClosingTarget | ChatResponse {
  const rows = closingRows(data, scope);
  if (tag) {
    const match = rows.find((t) => `C${t.account}-${t.index}` === tag);
    return match && prior?.clearChoices?.includes(tag)
      ? match
      : { text: "请使用上一页清仓记录中显示的 C 编号。", review: prior };
  }
  const [first, second] = rows;
  if (!first) {
    return {
      text: `所选月份和筛选范围内没有股票清仓记录。请切到清仓所在月。\n\n${monthSource(data)}`,
    };
  }
  if (
    !second ||
    (recent && first.closing.closeDate !== second.closing.closeDate)
  ) {
    return first;
  }
  const list = renderThsList(data, scope);
  const note = recent
    ? "最近的清仓日有多条记录，请从该日的 C 编号中选择。"
    : "有多条清仓记录，请回复一个 C 编号。";
  return { ...list, text: `${note}\n\n${list.text}\n\n${monthSource(data)}` };
}

async function explicitCycle(turn: Turn, q: string): Promise<ChatResponse> {
  const { data, prior, today } = turn;
  const tag = closingTag.exec(q)?.[0].toUpperCase();
  const anchored = pinned.test(q) || q === "完整复盘";
  const anchor = anchored && !tag ? prior : undefined;
  const selection = closingSelection(
    data,
    q.replace(closingTag, " "),
    anchor,
    today
  );
  if (typeof selection === "string") {
    return { text: selection };
  }
  const { text, scope } = selection;
  if (
    (pinned.test(q) && !scope.symbol && !scope.account) ||
    text.replace(cycleWords, "").trim()
  ) {
    return { text: unknown };
  }
  const recent = latest.test(text);
  const result = chooseClosing(data, scope, tag, recent, prior);
  if ("text" in result) {
    return result;
  }
  return await showCycle(turn, result, {
    cycleNumber:
      recent && !entireHistory.test(text) && result.closing.cycleCount !== 1
        ? result.closing.cycleCount
        : undefined,
  });
}

function resumeCycle(turn: Turn, q: string, scope: Scope) {
  const tag = stepTag.exec(q);
  const next = nextPage.test(q);
  const previous = previousPage.test(q);
  const { cycle } = scope;
  const target = closingRows(turn.data, scope).find(
    (t) => t.index === cycle?.index && t.account === scope.account
  );
  if (!(target && cycle)) {
    return { text: "清仓记录已变化，请重新查询。" };
  }
  const choice = requestedCycle(q);
  if (choice !== undefined) {
    return showCycle(turn, target, { resume: true, cycleNumber: choice });
  }
  if (tag && q.replace(stepTag, " ").replace(cycleWords, "").trim()) {
    return { text: unknown };
  }
  if (backToTimeline.test(q)) {
    return showCycle(turn, target, {
      resume: true,
      offset: cycle.step ? cycleOffset(cycle.step) : (scope.offset ?? 0),
    });
  }
  if ((next || previous) && cycle.step) {
    return {
      text: "这是单笔详情。回复「完整复盘」查看持有期流水，再翻页。",
      review: scope,
    };
  }
  if (next || previous) {
    const delta = next ? timelinePageSize : -timelinePageSize;
    return showCycle(turn, target, {
      resume: true,
      offset: (scope.offset ?? 0) + delta,
    });
  }
  if (tag) {
    return showCycle(turn, target, {
      resume: true,
      step: Number(tag.groups?.step),
      question: q,
    });
  }
  const reset = cycle.cycleNumber ? entireHistory.test(q) : summary.test(q);
  const focus = reset
    ? {}
    : { step: cycle.step, cycleNumber: cycle.cycleNumber };
  return showCycle(turn, target, { resume: true, question: q, ...focus });
}

function continuesCycle(q: string) {
  return (
    requestedCycle(q) !== undefined ||
    nextPage.test(q) ||
    previousPage.test(q) ||
    backToTimeline.test(q) ||
    stepTag.test(q) ||
    q.replace(follow, "") === "" ||
    q === "完整复盘"
  );
}

export async function reviewThsHistory(
  data: StoredThsMonth,
  question: string,
  previous: Scope | undefined,
  today: string,
  readRange: ReadThsRange | undefined,
  signal: AbortSignal,
  positionSnapshots?: ReadPositionSnapshots
): Promise<ChatResponse> {
  if (
    previous &&
    (previous.month !== data.month || previous.revision !== data.revision)
  ) {
    return reviewThsMonth(data, question, previous, today);
  }
  const hold = holdQuery(question, data, previous);
  if (hold && "text" in hold) {
    return hold;
  }
  const prior = previous?.hold ? { ...previous, hold: undefined } : previous;
  // Resolve the original row again through the revision-checked timeline.
  const answer = await resolveHistory(
    { data, prior, today, readRange, signal, positionSnapshots },
    hold?.ref ?? question
  );
  return hold ? holdAnswer(answer, hold, previous) : answer;
}

async function resolveHistory(
  source: Turn,
  question: string
): Promise<ChatResponse> {
  const { data, prior: previous } = source;
  const closure = await reviewClosures(source, question);
  if (closure) {
    return closure;
  }
  const context = previous?.closures ? undefined : previous;
  const redemption = redemptionQuery(question, context);
  // Receipt terms never carry over to another trade or a different view.
  const prior = context?.redemption
    ? { ...context, redemption: undefined }
    : context;
  if (typeof redemption === "string") {
    return { text: redemption, review: prior };
  }
  const q =
    redemption?.question ??
    timelineQuestion(
      positionQuestion(
        tradeFollowUp(question, prior),
        Boolean(prior?.windowRows)
      ),
      Boolean(prior?.cycle || prior?.windowRows?.replay)
    );
  const turn = {
    ...source,
    dateLikeNames: dateLikeSecurityNames(q, data.accounts),
    prior,
    redemption,
  };
  return await routeHistory(turn, q);
}

async function routeHistory(turn: Turn, q: string): Promise<ChatResponse> {
  const { prior, data, today } = turn;
  const cash = await reviewThsCash(turn, q);
  if (cash) {
    return await retainCurveOrigin(turn, cash);
  }
  const curve = await reviewThsCurve(turn, q);
  if (curve) {
    return curve;
  }
  const calendar = await reviewThsCalendar(turn, q);
  if (calendar) {
    return await retainCurveOrigin(turn, calendar);
  }
  const trend = await reviewThsTrend(turn, q);
  if (trend) {
    return trend;
  }
  const windowAnswer = await reviewWindowRows(turn, q);
  if (windowAnswer) {
    return await retainCurveOrigin(turn, windowAnswer);
  }
  const comparison = await reviewThsComparison(turn, q);
  if (comparison) {
    return comparison;
  }
  if (prior?.cycle && continuesCycle(q)) {
    return resumeCycle(turn, q, prior);
  }
  if (
    !openPosition.test(q) &&
    (full.test(q) || latest.test(q) || closingTag.test(q))
  ) {
    return explicitCycle(turn, q);
  }
  const position = await reviewThsPositions(turn, q);
  if (position) {
    return position;
  }
  const period = await reviewThsPeriod(turn, q);
  if (period) {
    return await retainCurveOrigin(turn, period);
  }
  const result = await monthlyTradeDetail(
    turn,
    reviewThsMonth(data, q, prior, today)
  );
  return detailQuestion.test(q) && result.review !== prior
    ? await fromSale(turn, result)
    : result;
}
