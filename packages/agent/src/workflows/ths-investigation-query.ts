import {
  backToInvestigation,
  type InvestigationScope,
  investigationActions,
  investigationPageSize,
  type StoredThsMonth,
} from "@milo/contracts";
import { isInvestigationRequest } from "@milo/domain";
import type { Period } from "./review-period.js";
import { accountInQuestion, nextPage, readAccount } from "./review-query.js";
import { previousPage } from "./ths-timeline.js";
import { continuousDates } from "./ths-trend-dates.js";

type Action = ReturnType<typeof investigationActions>[number];
export interface InvestigationQuery {
  account: number | undefined;
  action?: Action;
  objective: InvestigationScope["objective"];
  offset: number;
  period: Period;
  prior?: InvestigationScope | undefined;
}
const selected = /所选月份?|选中月份?|当月|该月|月报/u;
const reset = /^(?:请|帮我)?(?:重新|刷新|重做)?(?:所选月)?综合复盘[吧。?!]*$/u;
const same = /这段时间|这段期间|这个区间|刚才那段|原区间|同一时期/u;
const owner = /这个账户|该账户|那个账户/u;
const all = /全部账[户号]|所有账[户号]|各账户|每个账户/u;
const hasEvidence = /复盘依据|主要品种流水/u;
const follow = /^(?:再看|改看|看|切到|只看|查看|那|换成|呢|吧|[。?!,])*$/u;
const details =
  /^(?:请|查看|看|再看|核对|查查|只看|看看|复盘依据·?)*(?:的)?(?<label>收益归因|资产变动|交易时间线|交易流水|收益曲线|最大回撤|主要品种流水|回撤逐日归因|逐日归因|操作习惯|原则偏差)(?:呢|吧|[。?!])*$/u;
const aliases = new Map([
  ["交易流水", "交易时间线"],
  ["最大回撤", "收益曲线"],
  ["逐日归因", "回撤逐日归因"],
]);
const loss = /亏|赔|收益下滑/u;
const gain = /赚|盈利/u;
const stress = /回撤/u;
const words =
  /只看|切到|改看|换成|钱|投资账本|同花顺|我的|这次|最近|这段时间|这段期间|这个区间|刚才那段|原区间|同一时期|这个账户|那个账户|该账户|组合|一并|顺便|全面|综合|深入|深度|分析|复盘|诊断|查明|原因|解释|拆解|收益下滑|收益|亏损|亏钱|赔钱|盈利|赚钱|盈亏|最大|回撤|决策|问题|操作|交易|错误|失误|做错|不当|不对|不合理|是否|有没有|什么|怎么回事|为何|为什么|哪里|哪些|哪儿|发生|导致|造成|发现|存在|出现|找出|看出|找找|找下|看看|看看有没有|一下|具体|实际|主要|到底|情况|表现|整体|所有|买卖|投资|个人|原则|偏差|偏离|违反|结合|资金|资产变动|收益归因|归因|贡献|品种|风险|习惯|记录|告诉|重新|重新看|查看|帮忙|[请帮我看问查想做说找有的了和并也再与及是还在为从出上对给下过一都就又没多么会这么能你该那么要啊呢吗吧呀咋错亏赔赚,。?!、:]/gu;
const unsupported =
  "综合复盘按完整账户核对。请指定一个连续区间和可选的账户序号，例如「上个月账户1亏损的原因是什么」。单只证券请单独查收益归因。";
const outside = "请从最近一次综合复盘的当前页选择依据，或先问「综合复盘」。";
const accountNumber = /(?:账[户号]\d+|第\d+个?账[户号])/u;

function objective(text: string, prior?: InvestigationScope) {
  const q = text.replaceAll("盈亏", "");
  if (stress.test(q)) {
    return "drawdown";
  }
  if (loss.test(q) !== gain.test(q)) {
    return loss.test(q) ? "loss" : "gain";
  }
  return q.includes("复盘") || q.includes("盈亏")
    ? "overview"
    : (prior?.objective ?? "overview");
}

function navigate(
  q: string,
  prior: InvestigationScope
): InvestigationQuery | string | undefined {
  const base = {
    account: prior.account,
    objective: prior.objective,
    offset: prior.offset,
    period: prior.period,
    prior,
  };
  if (backToInvestigation.test(q)) {
    return base;
  }
  if (nextPage.test(q) || previousPage.test(q)) {
    const offset =
      prior.offset + (nextPage.test(q) ? 1 : -1) * investigationPageSize;
    if (offset < 0 || offset >= prior.count) {
      return offset < 0 ? "已经是第一页。" : "已经是最后一页。";
    }
    return { ...base, offset };
  }
  return evidence(q, prior, base);
}
function evidence(
  q: string,
  prior: InvestigationScope,
  base: InvestigationQuery
): InvestigationQuery | string | undefined {
  const parsed = accountInQuestion(
    q,
    Math.max(...prior.page.map((p) => p.account)),
    "当前页"
  );
  if (typeof parsed === "string") {
    return hasEvidence.test(q) || details.test(q.replace(accountNumber, ""))
      ? outside
      : undefined;
  }
  const global = all.test(parsed.input);
  const label = details.exec(parsed.input.replace(all, "").replaceAll(" ", ""))
    ?.groups?.label;
  if (!label) {
    return hasEvidence.test(q) ? outside : undefined;
  }
  const options = investigationActions(prior).filter(
    (a) =>
      a.label === (aliases.get(label) ?? label) &&
      (!parsed.explicit || a.account === parsed.explicit) &&
      !(global && a.account)
  );
  const [action] = options;
  if (!action || (global && parsed.explicit)) {
    return outside;
  }
  if (
    options.length > 1 ||
    (!(global || parsed.explicit || prior.account) &&
      prior.count > 1 &&
      action.account)
  ) {
    return "请指定本页的一个账户序号，例如「账户1的收益归因」。";
  }
  return { ...base, action };
}

function report(
  q: string,
  data: StoredThsMonth,
  today: string,
  prior: InvestigationScope | undefined,
  topic: boolean
): InvestigationQuery | string | undefined {
  const parsed = readAccount(q, data, "所选月");
  if (typeof parsed === "string") {
    return topic || follow.test(q.replace(accountNumber, ""))
      ? parsed
      : undefined;
  }
  const { input, explicit } = parsed;
  const global = all.test(input);
  const chosen = selected.test(input);
  const range = continuousDates(
    input.replace(all, "").replace(selected, "").trim(),
    today
  );
  if (typeof range === "string") {
    return topic ? range : undefined;
  }
  const rest = (
    range?.text ?? input.replace(all, "").replace(selected, "")
  ).replaceAll(" ", "");
  return selection({
    topic,
    prior,
    chosen,
    range,
    data,
    explicit,
    global,
    rest,
  });
}
interface Selection {
  chosen: boolean;
  data: StoredThsMonth;
  explicit: number | undefined;
  global: boolean;
  prior: InvestigationScope | undefined;
  range: Period | undefined;
  rest: string;
  topic: boolean;
}
function selection({
  topic,
  prior,
  chosen,
  range,
  data,
  explicit,
  global,
  rest,
}: Selection): InvestigationQuery | string | undefined {
  if (
    !(
      topic ||
      (prior && (explicit || global || chosen || range) && follow.test(rest))
    )
  ) {
    return;
  }
  if ((global && explicit) || (chosen && range) || rest.replace(words, "")) {
    return unsupported;
  }
  if (
    (same.test(rest) && (!prior || range || chosen)) ||
    (owner.test(rest) && (!prior?.account || global || explicit))
  ) {
    return "请重新指定复盘区间和账户序号。";
  }
  const period = range ??
    (chosen ? undefined : prior?.period) ?? {
      start: `${data.month}-01`,
      end: data.through,
    };
  return {
    period,
    account: global ? undefined : (explicit ?? prior?.account),
    objective: objective(rest, prior),
    offset: 0,
    prior,
  };
}

export function investigationQuery(
  question: string,
  data: StoredThsMonth,
  today: string,
  prior?: InvestigationScope
) {
  const q = question
    .normalize("NFKC")
    .trim()
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/(?<!\d) | (?!\d)/gu, "");
  if (reset.test(q)) {
    return report(q, data, today, undefined, true);
  }
  if (prior) {
    const navigation = navigate(q, prior);
    if (navigation) {
      return navigation;
    }
  } else if (backToInvestigation.test(q) || hasEvidence.test(q)) {
    return outside;
  }
  const topic = isInvestigationRequest(q);
  if (prior || topic) {
    return report(q, data, today, prior, topic);
  }
}
