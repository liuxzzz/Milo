import { positionStepLimit, type ReviewPositionChart } from "@milo/contracts";
import type { Decimal } from "@milo/domain";
import type { positionEvidence } from "./ths-position-text.js";
import { textField } from "./ths-trade-detail.js";

type Input = Parameters<typeof positionEvidence>[0];
type Evidence = ReturnType<typeof positionEvidence>;
type Result = Exclude<Evidence, string>["result"];
type Item = ReviewPositionChart["items"][number];
type Data = NonNullable<Item["data"]>;

// Do not convert source amounts or share counts through JavaScript numbers.
// Only round repeating ratios for the display payload, after all calculations.
function derived(value: Decimal | null) {
  return value?.toSignificantDigits(16).toString() ?? null;
}
function point(p: Result["opening"]): Data["opening"] {
  if (!p) {
    return null;
  }
  return {
    quantity: p.quantity?.toString() ?? null,
    marketValue: p.marketValue?.toString() ?? null,
    currency: p.currency,
    accountCurrency: p.accountCurrency,
    totalAsset: p.totalAsset?.toString() ?? null,
    weightPercent: derived(p.weightPercent),
  };
}
function contributions(
  effects:
    | NonNullable<Result["weightEffects"]>
    | NonNullable<Result["valuation"]>
) {
  return {
    quantityEffect: effects.quantityEffect.toSignificantDigits(16).toString(),
    unitValueEffect: effects.unitValueEffect.toSignificantDigits(16).toString(),
  };
}
function amounts(
  { count, result }: Exclude<Evidence, string>,
  detail: boolean
): Data {
  const { valuation, weightEffects } = result;
  return {
    trades: count,
    bought: result.bought?.toString() ?? null,
    sold: result.sold?.toString() ?? null,
    net: result.net?.toString() ?? null,
    reconciled: result.reconciled,
    opening: point(result.opening),
    closing: point(result.closing),
    weightChange: derived(result.weightChange),
    weightEffects: weightEffects && {
      ...contributions(weightEffects),
      assetEffect: weightEffects.assetEffect.toSignificantDigits(16).toString(),
    },
    valuation: valuation && {
      ...contributions(valuation),
      change: valuation.change.toString(),
    },
    steps: detail
      ? result.effects
          .slice(0, positionStepLimit)
          .map(({ action, after, before, date }) => ({
            date,
            action,
            before: before.toString(),
            after: after.toString(),
          }))
      : [],
  };
}

export function positionItem(
  input: Input,
  evidence: Evidence,
  index?: number
): Item {
  const { account, symbol, names } = input.item;
  const [name] = names;
  const { start, end } = input.period;
  const safe = name ? textField(input.current.lookup, name) : "";
  const label = safe.startsWith("`") ? safe.slice(1, -1).trim() : safe;
  const failure = typeof evidence === "string";
  return {
    account,
    symbol,
    start,
    end,
    label: label || "名称未提供",
    ...(index ? { ref: `P${index}` } : {}),
    ...(failure ? { issue: evidence } : {}),
    data: failure ? null : amounts(evidence, !index),
  };
}

const chart =
  /(?<metric>(?:持仓|仓位|持股)(?:占比)?(?:变化|变动)?)(?:对比图|图表?)/u;
const show =
  /^(?:请|帮我)?(?:给我)?(?:打开|显示|展示|生成|画出?|绘制)(?:一张|一下|个)?/u;
const back =
  /^(?:请)?(?:返回|回到)(?:原来|刚才)?的?(?:持仓|仓位)(?:变化|变动)?(?:图表?|列表)[呢吧。？！!?]*$/u;
const specific = /这只|它/u;
const cause =
  /^(?:这只股票|这只|它|这次)?(?:的)?(?:主动买入和股价各影响多少|单位市值变化|总资产(?:变化)?影响|账户总资产(?:变化)?影响|数量变化贡献|仓位变化拆分)(?:了多少|多少)?(?:个百分点)?[呢吧。？！!?]*$/u;

// Normalize the requested presentation before the existing month, range,
// comparison and trend routers. Do not consume account or security filters.
export function positionQuestion(q: string, fromWindow: boolean) {
  if (back.test(q)) {
    return fromWindow ? "返回仓位" : "返回仓位图";
  }
  if (cause.test(q)) {
    return specific.test(q) ? "这只股票的仓位变化拆分呢" : "仓位变化拆分呢";
  }
  if (!chart.test(q)) {
    return q;
  }
  return q.replace(chart, "$<metric>").replace(show, "");
}
