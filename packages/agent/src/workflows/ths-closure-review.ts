import { type ChatResponse, timelinePageSize } from "@milo/contracts";
import { nextPage } from "./review-query.js";
import type { ClosureScope } from "./ths-closure-evidence.js";
import { closureReport, type Drill } from "./ths-closure-report.js";
import { requestedCycle } from "./ths-cycle-choice.js";
import { closingRows, staleHistory } from "./ths-cycle-evidence.js";
import { type CyclePage, cycleOffset } from "./ths-cycle-text.js";
import { closingSelection, renderThsList } from "./ths-review.js";
import {
  backToTimeline,
  previousPage,
  timelineQuestion,
} from "./ths-timeline.js";
import type { Turn } from "./ths-window-context.js";
import { recognized, requestedAction, stepTag } from "./ths-window-query.js";
import { reviewWindowRows } from "./ths-window-review.js";

const near =
  /(?:最近|近|最新|最后)(?:的)?\s*(?<n>\d+|[零一二两三四五六七八九十几]+)\s*次(?:的)?\s*清仓/u;
const pair =
  /(?:这次|本次|最近一次)(?:清仓)?(?:和|与|跟|相比|比)(?:上次|上一次)(?:清仓)?/u;
const compare = /对比|比较|相比|比一比|差别|差异|比一下|对照|比/u;
const comparisonWords =
  /请问|帮我|看看|查看|再看|这只|这次|同一只|同一|这笔|那只|它|比较|对比|对照|相比|比一比|比一下|差异|差别|有什么区别|有什么不同|交易备注|复盘|分析|一下|加仓|减仓|次数|天数|持有|买卖|交易|记录|情况|具体|分别|手续费|费用|盈亏|收益|备注|原因|有什么|哪些|多少|如何|怎样|[还看想我请和的与及比呢吗，。？！、,\s?!：:]/gu;
const category = /证券|个股|股票|代码|账户|同花顺|投资账本/gu;
const reference = /(?<!\w)K\d+(?!\w)/iu;
const choose =
  /^(?:请|查看|打开|看|复盘|\s)*(?<key>K[1-6])(?:交易|时间线|详情|盈亏|备注|费用|复盘|的|[？。?\s])*$/iu;
const back =
  /^(?:请)?(?:返回|回到|再看)(?:刚才的?|原来?的?)?(?:清仓)(?:比较|对比)[呢吧。？！!?\s]*$/u;
const stepDetail =
  /^(?:这笔|这次|的|分摊|成本|价格|单价|金额|卖出|买入|数量|实际|已实现|盈亏|手续费|费用|为什么|如何|计算|怎么|算|多少|赚|亏|还剩|余量|几股|备注|理由|原因|写了|什么|呢|吗|和|[钱，、。？！?!\s])+$/u;
const repeat =
  /^(?:这几次|最近几次|这次|这一次|这一笔|这笔|当时|到底|实际|合计|总共|一共|总|的|费用|手续费|已实现盈亏|盈亏|备注|收益|利润|盈利|亏损|加仓|减仓|次数|持有|天数|多少|赚|亏|了|呢|吗|和|差异|几次|几天|元|[钱，、。？！?!\s])+$/u;
const all =
  /^(?:请|查看|看)?(?:完整复盘|整个持有期|从建仓到清仓|交易全程|清仓复盘)[呢吧。？！!?\s]*$/u;
const invalid =
  "请先对比同一证券的清仓记录，再选择一个本页 K 编号，例如「K1」。";
const range = "请选择最近 2 到 6 次清仓进行比较。";
const unsupported =
  "请指定一个账户和证券全名或完整代码，例如「账户1 001234 最近3次清仓对比」。";

function request(q: string) {
  if (q.includes("清仓") && pair.test(q) && compare.test(q)) {
    return { limit: 2, filter: q.replace(pair, " ") };
  }
  const sample = near.exec(q);
  if (sample?.groups?.n) {
    const { n } = sample.groups;
    const limit =
      n === "几"
        ? 3
        : Number(n) || "零一二三四五六".indexOf(n.replace("两", "二"));
    if (limit === 1 && !compare.test(q)) {
      return;
    }
    return { limit, filter: q.replace(near, " ") };
  }
}

function resume(turn: Turn, prior: ClosureScope, limit: number, drill?: Drill) {
  const { history, account, index } = prior;
  const revision = history.versions.at(-1);
  if (!revision) {
    return { text: staleHistory };
  }
  return closureReport(
    turn,
    { month: history.end.slice(0, 7), revision, account, index },
    limit,
    prior,
    drill
  );
}

function pageOf(
  q: string,
  replay: NonNullable<ClosureScope["replay"]>
): CyclePage | string | undefined {
  const { step, offset, cycleNumber } = replay;
  if (backToTimeline.test(q)) {
    return { offset: step ? cycleOffset(step) : offset };
  }
  if (nextPage.test(q) || previousPage.test(q)) {
    if (step) {
      return "请先回复「返回时间线」再翻页。";
    }
    return {
      offset:
        offset + (previousPage.test(q) ? -timelinePageSize : timelinePageSize),
    };
  }
  if (all.test(q)) {
    return { offset: 0 };
  }
  const choice = requestedCycle(q);
  if (choice !== undefined) {
    return { offset: 0, cycleNumber: choice };
  }
  const tag = stepTag.exec(q)?.[0];
  if (tag) {
    if (!recognized(q.replace(stepTag, " "))) {
      return "请使用原时间线中的一个 T 编号。";
    }
    return { offset: 0, step: Number(tag.slice(1)) };
  }
  if (repeat.test(q) || (step && stepDetail.test(q))) {
    return { offset, step, cycleNumber };
  }
}

function followUp(turn: Turn, prior: ClosureScope, question: string) {
  const { selected, replay, limit } = prior;
  if (back.test(question) || (!selected && repeat.test(question))) {
    return resume(turn, prior, limit);
  }
  if (!(selected && replay)) {
    if (stepTag.test(question) || backToTimeline.test(question)) {
      return { text: invalid, review: turn.prior };
    }
    return;
  }
  const q = timelineQuestion(question, true);
  const page = pageOf(q, replay);
  if (typeof page === "string") {
    return { text: page, review: turn.prior };
  }
  if (page) {
    const action = requestedAction(q);
    if (action === null) {
      return { text: "请只指定一笔交易及其买卖方向。", review: turn.prior };
    }
    return resume(turn, prior, limit, { selected, page, action });
  }
}

function direct(turn: Turn, filter: string, limit: number) {
  const { data, today } = turn;
  const selected = closingSelection(data, filter, undefined, today);
  if (typeof selected === "string") {
    return { text: selected };
  }
  const { scope, text } = selected;
  if (text.replace(comparisonWords, " ").replace(category, " ").trim()) {
    return { text: unsupported };
  }
  const rows = closingRows(data, scope);
  const [first, second] = rows;
  if (!first) {
    return { text: "所选月份和筛选范围内没有股票清仓记录。请切到清仓所在月。" };
  }
  if (
    rows.some(
      (r) =>
        r.account !== first.account || r.closing.symbol !== first.closing.symbol
    ) ||
    second?.closing.closeDate === first.closing.closeDate
  ) {
    const list = renderThsList(data, scope);
    return {
      ...list,
      text: [
        "请先选一个 C 编号，再对比同一账户、同一证券的清仓。",
        list.text,
      ].join("\n\n"),
    };
  }
  return closureReport(
    turn,
    {
      month: data.month,
      revision: data.revision,
      account: first.account,
      index: first.index,
    },
    limit
  );
}

export async function reviewClosures(
  turn: Turn,
  question: string
): Promise<ChatResponse | undefined> {
  const q = question.trim();
  const { prior } = turn;
  const scope = prior?.closures;
  if (reference.test(q)) {
    const key = choose.exec(q)?.groups?.key?.toUpperCase();
    if (!(scope && key && scope.choices.includes(key))) {
      return { text: invalid, review: scope ? prior : undefined };
    }
    return resume(turn, scope, scope.limit, { selected: key });
  }
  const match = request(q);
  if (!match) {
    return scope ? followUp(turn, scope, q) : undefined;
  }
  const { limit, filter } = match;
  if (limit < 2 || limit > 6) {
    return { text: range, review: prior?.redemption ? undefined : prior };
  }
  if (filter.replace(comparisonWords, " ").trim()) {
    return direct(turn, filter, limit);
  }
  return await fromSelection(turn, limit, filter);
}

async function fromSelection(
  turn: Turn,
  limit: number,
  filter: string
): Promise<ChatResponse> {
  const { prior, data } = turn;
  const scope = prior?.closures;
  if (scope) {
    return resume(turn, scope, limit);
  }
  if (prior?.windowRows?.replay) {
    return (
      (await reviewWindowRows(
        { ...turn, closureLimit: limit },
        "返回时间线"
      )) ?? { text: staleHistory }
    );
  }
  if (prior?.cycle && prior.account) {
    const { index, step, cycleNumber, versions } = prior.cycle;
    return closureReport(
      turn,
      {
        month: data.month,
        revision: data.revision,
        account: prior.account,
        index,
        step,
        cycleNumber,
        versions,
      },
      limit
    );
  }
  if (prior?.windowRows || prior?.period || prior?.comparison) {
    return {
      text: "请先选择一个 D 编号查看清仓复盘，再对比最近几次清仓。",
      review: prior,
    };
  }
  return direct(turn, filter, limit);
}
