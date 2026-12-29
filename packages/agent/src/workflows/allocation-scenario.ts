import {
  allocationTargetSchema,
  type LedgerAccountList,
  type ReviewScope,
} from "@milo/contracts";
import { findAllocationHolding } from "@milo/domain";
import { readAccount } from "./review-query.js";

type Scope = Extract<ReviewScope, { kind: "allocation" }>;
const guide =
  "请先查看「持仓分布」，再问「试算 H1 调至 10%」或用证券完整代码、全名指定一项持仓。目标为 0% 至 100%，最多四位小数。只在本机试算，不会下单。";
const start = /^(?:调仓试算|模拟调仓|试算调仓|调仓模拟|仓位试算|持仓试算)$/u;
const instructions =
  "请在图中选一项持仓，点「调仓试算」填写目标仓位，或直接问「试算 H1 调至 10%」。每次都以原持仓为准，不会修改账本或下单。";
const suffix =
  /(?:[,，]?\s*(?:会怎样|会怎么样|会如何|需要多少钱|需要多少资金|呢|看看))?[。?!]*$/u;
const prefix =
  /^(?:请(?:帮我)?|帮我)?\s*(?:(?:模拟调仓|调仓试算|试算|模拟|假设|假如|如果)(?:一下|下)?\s*)?(?:我?(?:把|将))?\s*/u;
const action =
  /(?<verb>调整?|改变|改|提高|提升|增加|上调|升|加仓|增仓|加|降低|调低|下调|降|减少|减仓|减)(?:为|至|到|成)\s*(?<percent>\d+(?:\.\d+)?)\s*%$/u;
const rank = /^H\s*(?<index>[1-9]\d*)$/iu;
const short = /^(?:那|再试算|改成)\s*(?<target>\d+(?:\.\d+)?)\s*%$/u;
const relative = /^(?:它|(?:这|那)只(?:股票|基金)?|这一项|该持仓|这项持仓)?$/u;
const qualifier = /(?:的)?(?:持仓)?(?:仓位|占比|权重|比例)$/u;
const up = /^(?:提高|提升|增加|上调|升|加仓|增仓|加)$/u;
const down = /^(?:降低|调低|下调|降|减少|减仓|减)$/u;
const blocked = /下单|委托|执行|交易|买入|卖出|撤单|[\n%]/u;
const repeat = /^(?:再|那|重新试算)$/u;

function direction(verb: string) {
  if (up.test(verb)) {
    return "up" as const;
  }
  return down.test(verb) ? ("down" as const) : undefined;
}

export function scenarioQuery(
  snapshot: LedgerAccountList,
  text: string,
  prior?: Scope
) {
  const q = text.replace(suffix, "").trim().replace(short, "调至$<target>%");
  if (start.test(q)) {
    return { ...prior, instructions };
  }
  const match = action.exec(q);
  const target = allocationTargetSchema.safeParse(match?.groups?.percent);
  if (!(match?.groups?.verb && target.success)) {
    return guide;
  }
  const raw = q.slice(0, match.index).trim();
  if (blocked.test(raw)) {
    return guide;
  }
  const parsed = readAccount(raw, snapshot, "当前快照");
  if (typeof parsed === "string") {
    return parsed;
  }
  const account = parsed.explicit ?? prior?.account;
  const subject = parsed.input
    .trim()
    .replace(prefix, "")
    .replace(qualifier, "")
    .trim();
  const scenario = {
    targetPercent: target.data,
    direction: direction(match.groups.verb),
  };
  const index = rank.exec(subject)?.groups?.index;
  if (index || relative.test(subject) || repeat.test(subject)) {
    if (!prior) {
      return { account, instructions };
    }
    if (parsed.explicit && parsed.explicit !== prior.account) {
      return "请先查看目标账户的「持仓分布」，再按该图的 H 编号试算。";
    }
    const selected = index ? Number(index) : prior.selected;
    if (!(selected && Number.isSafeInteger(selected))) {
      return "请先选中一项持仓，或直接指定图中的 H 编号，例如「试算 H1 调至 10%」。";
    }
    return { account, currency: prior.currency, selected, scenario };
  }
  const currency = account === prior?.account ? prior?.currency : undefined;
  const selected = findAllocationHolding(snapshot, subject, account, currency);
  return typeof selected === "string"
    ? selected
    : { ...selected, account, scenario };
}
