import { describeTradingStyle, type HabitAnalysis } from "@milo/domain";
import type { Period } from "./review-period.js";

type Stats = ReturnType<typeof describeTradingStyle>;

function pace(stats: Stats, days: number, period: Period) {
  const { busiest, activeMonths, maxMonthly, medianDaily } = stats;
  const first = new Date(period.start);
  const last = new Date(period.end);
  const span =
    (last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
    last.getUTCMonth() -
    first.getUTCMonth() +
    1;
  const labels = busiest.slice(0, 3).join("、");
  const extra = busiest.length > 3 ? `等 ${busiest.length} 个月` : "";
  const peak =
    activeMonths > 1 ? `${labels}${extra}最活跃，单月 ${maxMonthly} 笔。` : "";
  return `**交易节奏**　区间涉及 ${span} 个月，其中 ${activeMonths} 个月有交易。共 ${days} 个有交易的日期，每日笔数中位数 ${medianDaily}。${peak}`;
}

function focus(stats: Stats, a: HabitAnalysis) {
  const { repeatedActivity, repeatedTrades, unclassified, bothDays } = stats;
  const repeat = `同一账户、同一代码在不同日期反复交易的有 ${a.repeated.length} 组，共 ${repeatedTrades} 笔，占全部记录的 ${((repeatedActivity ?? 0) * 100).toFixed(1)}%。`;
  const gap = unclassified
    ? `${unclassified} 笔因代码缺失或身份冲突未参与分组。`
    : "";
  const both = `同日双向 ${a.both.length} 组，涉及 ${bothDays} 天。`;
  return `**交易对象**　${repeat}${gap}${both}两种分组可重叠。`;
}

function directions({
  compared,
  changed,
  buysAfterSells,
  sellsAfterBuys,
  ambiguous,
  medianDays,
}: Stats["switches"]) {
  const uncertain = ambiguous
    ? `另有 ${ambiguous} 对涉及同日双向，未判断先后。`
    : "";
  if (!compared) {
    return `没有足够的单向交易日核对同一股票的跨日买卖方向。${uncertain}`;
  }
  const gap =
    medianDays === null
      ? ""
      : `方向改变的日期间隔中位数为 ${medianDays} 个自然日，无法据此确定持有时长。`;
  return `**买卖方向**　同一账户、同一股票的相邻交易日期中，${compared} 对可比较，${changed} 对改变方向（买后卖 ${sellsAfterBuys}，卖后买 ${buysAfterSells}）。${uncertain}${gap}`;
}

function discipline(a: HabitAnalysis, stats: Stats) {
  if (!a.checked.length) {
    return "没有可核对的交易原则。";
  }
  if (!a.deviations.length) {
    return "按本次可核对的原则回看，已识别的交易中未发现偏差。";
  }
  return `按当前原则回看，有 ${a.deviations.length} 组偏差，去重后涉及 ${stats.affected} 笔。可点「原则偏差」核对原记录，不能据此认定当时违反了原则。`;
}

function takeaway(stats: Stats, total: number) {
  if (stats.activeMonths < 2) {
    return "目前只有一个月有记录，无法判断长期风格。";
  }
  if (stats.repeatedTrades > total / 2) {
    return "超过一半的记录集中在跨日反复交易的同一批标的上。";
  }
  if (stats.unclassified === 0 && stats.repeatedTrades < total / 2) {
    return "超过一半的记录来自区间内只在一天交易过的标的。";
  }
  return "从能确认的记录里看不出明确的跨日重复交易倾向。";
}

export function tradingStyleReport(a: HabitAnalysis, period: Period) {
  if (!a.trades.length) {
    return "没有可识别的交易，无法描述这一期间的投资风格。";
  }
  const s = describeTradingStyle(a);
  const split = `股票账户 ${s.stocks} 笔，基金账户 ${s.funds} 笔。买入或申购 ${s.buys} 笔，卖出或赎回 ${s.sells} 笔。`;
  const notes = s.notes
    ? `${s.notes} 笔带有备注，可按月份和流水编号回看。`
    : "没有可读的交易备注。";
  return [
    `${takeaway(s, a.trades.length)}${split}`,
    pace(s, a.days.length, period),
    focus(s, a),
    s.stocks ? directions(s.switches) : "",
    `**决策回顾**　${discipline(a, s)}${notes}`,
    "仅描述这段时间的操作。笔数不代表资金占比，无法证明决策动机、策略优劣或盈亏原因。",
  ]
    .filter(Boolean)
    .join("\n\n");
}
