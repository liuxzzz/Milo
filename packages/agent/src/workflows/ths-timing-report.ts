import type { TimingStatus } from "@milo/contracts";
import type { HabitAnalysis, TimingGroup } from "@milo/domain";
import { rangeLabel } from "./ths-comparison-report.js";
import type { HabitScope } from "./ths-habit-query.js";

export const timingLabels: Record<TimingStatus, string> = {
  rise: "涨后买入",
  fall: "跌后卖出",
  other: "未命中",
  mixed: "同日双向",
  missing: "缺少行情",
  identity: "身份或日期待核",
  currency: "币种冲突",
};
const excluded: Partial<Record<TimingStatus, string>> = {
  mixed: "同日有买有卖，无法判断单一方向。",
  missing: "未找到成交日、原市场及代码完全一致的行情。",
  identity: "无法唯一确认同日的股票品种、市场和代码，或入账日不是工作日。",
  currency: "行情与账户、月报或市场的币种不一致。",
};
const gapStatuses = ["missing", "identity", "currency", "mixed"] as const;

function ratio(groups: TimingGroup[], side: "buy" | "sell") {
  const rows = groups.filter((g) => g.trades[0]?.side === side);
  const label = side === "buy" ? "涨后买入" : "跌后卖出";
  if (!rows.length) {
    return `${label}暂无可核对记录`;
  }
  const hits = rows.filter((g) => g.status !== "other").length;
  return `${label} ${hits} / ${rows.length} 组（${((hits * 100) / rows.length).toFixed(1)}%）`;
}
function gaps(groups: TimingGroup[]) {
  return gapStatuses
    .flatMap((status) => {
      const n = groups.filter((g) => g.status === status).length;
      return n ? [`${timingLabels[status]} ${n} 组`] : [];
    })
    .join("，");
}

export function timingSummary(
  scope: HabitScope,
  a: HabitAnalysis,
  groups: TimingGroup[]
) {
  const range = rangeLabel(scope.period);
  const label = scope.account ? `账户 ${scope.account}` : "全部账户";
  const total = groups.reduce((n, g) => n + g.trades.length, 0);
  const covered = groups.filter((g) => g.quote);
  const unknown = covered.filter((g) => g.unspecifiedCurrency).length;
  const gap = gaps(groups);
  const result = covered.length
    ? `${ratio(covered, "buy")}，${ratio(covered, "sell")}。`
    : "没有可核对的单向买卖，暂时无法判断追涨杀跌。";
  return [
    `**${range} · ${label}**　股票账户买卖 ${total} 笔，共 ${groups.length} 组，可核对 ${covered.length} 组。`,
    result,
    gap ? `未计入比例的有${gap}。结果不能代表所有交易。` : "",
    groups.some((g) => g.status === "missing")
      ? "在「本机复盘」展开「补充交易前行情」，导入 CSV 后重新查询。"
      : "",
    unknown ? `${unknown} 组的币种仅来自 CSV，只比较价格涨跌幅。` : "",
    "同一账户、同一代码、同一入账日的拆单合为一组。前一交易日收盘较再前一日上涨至少 3% 后买入，或下跌至少 3% 后卖出，才计为命中。基金账户不参与。",
    a.warnings.join(""),
    "行情由你补充，成交日与入账日一致、交易日相邻和复权口径需自行核实。只描述行为，无法推断动机或盈亏原因。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function timingEvidence(
  group: TimingGroup,
  mask: (s: string | null) => string
) {
  const { quote: q, status, change, unspecifiedCurrency } = group;
  if (!(q && change)) {
    return excluded[status] ?? "缺少可核对的收盘价。";
  }
  const unit = unspecifiedCurrency ? "币种仅来自 CSV。" : "";
  const pct = Number(change).toFixed(4);
  return [
    `**${group.date} · ${timingLabels[status]}**　市场 ${mask(q.market)}，${q.currency}，${q.adjustment}。来源（本机 CSV）${mask(q.source)}。${unit}`,
    `${q.baseDate} 收盘 ${q.baseClose}，${q.priorDate} 收盘 ${q.priorClose}。涨跌幅 = （${q.priorClose} ÷ ${q.baseClose} − 1）× 100% ≈ ${pct}%。按未舍入的涨跌幅核对 3% 门槛。`,
  ].join("\n\n");
}
