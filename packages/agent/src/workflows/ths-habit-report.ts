import type {
  ChatResponse,
  HabitEntry,
  HabitItem,
  ReviewHabits,
  StoredThsMonth,
} from "@milo/contracts";
import { habitPageSize as size } from "@milo/contracts";
import {
  type HabitAnalysis,
  type HabitGroup,
  type HabitTrade,
  habitRule,
  type TimingGroup,
} from "@milo/domain";
import { rangeLabel } from "./ths-comparison-report.js";
import type { HabitScope } from "./ths-habit-query.js";
import { tradingStyleReport } from "./ths-style-report.js";
import {
  timingEvidence,
  timingLabels,
  timingSummary,
} from "./ths-timing-report.js";
import { textField } from "./ths-trade-detail.js";

type Mask = (value: string | null) => string;
function instrument(
  item: { name?: string | null; symbol?: string | null },
  mask: Mask
) {
  const label = [item.name, item.symbol]
    .flatMap((v) => (v ? [mask(v).replaceAll("`", "")] : []))
    .join(" ")
    .trim();
  return label || "未提供";
}
function title(g: HabitGroup, mask: Mask) {
  if (g.kind === "day" || g.kind === "month") {
    return g.key;
  }
  const date = g.kind === "both" ? `${g.key} · ` : "";
  return `${date}账户 ${g.account} · ${instrument(g, mask)}`;
}
function counts(rows: HabitTrade[]) {
  const buys = rows.filter((t) => t.side === "buy").length;
  return { buys, sells: rows.length - buys };
}
function limitSummary(g: HabitGroup, rules: string[]) {
  if (g.kind !== "day" && g.kind !== "month") {
    return "";
  }
  const amounts = g.breaches.slice(0, 3).flatMap((i) => {
    const rule = habitRule(rules[i - 1] ?? "");
    return rule && rule.kind !== "both"
      ? [`超出 M${i} 上限 ${g.trades.length - rule.limit} 笔`]
      : [];
  });
  if (!amounts.length) {
    return "";
  }
  const remaining = g.breaches.length - amounts.length;
  const more = remaining > 0 ? `，另有 ${remaining} 条超限` : "";
  const label = g.kind === "month" ? "所选日期内" : "当日";
  return ` · ${label}共 ${g.trades.length} 笔，${amounts.join("，")}${more}`;
}
function cardGroup(
  g: HabitGroup | TimingGroup,
  number: number,
  mask: Mask,
  limits?: string[]
): HabitItem {
  if (g.kind === "timing") {
    const { date, account, status } = g;
    const name = instrument(g.trades[0]?.row ?? {}, mask);
    return {
      number,
      kind: "timing",
      breaches: [],
      days: 1,
      timing: { date, account, status },
      title: `${date} · 账户 ${account} · ${name} · ${timingLabels[status]}`,
      ...counts(g.trades),
    };
  }
  return {
    number,
    kind: g.kind,
    breaches: g.breaches,
    title: title(g, mask) + (limits ? limitSummary(g, limits) : ""),
    ...counts(g.trades),
    days: new Set(g.trades.map((t) => t.row.date)).size,
  };
}
function cardEntry(t: HabitTrade, number: number, mask: Mask): HabitEntry {
  const { account, entry, side, sourceAccount, row } = t;
  return {
    number,
    account,
    entry,
    side,
    sourceAccount,
    date: row.date,
    name: instrument(row, mask),
    operation: row.operation,
  };
}
function detail(
  selected: number,
  t: HabitTrade,
  months: StoredThsMonth[],
  mask: Mask
) {
  const { month, sourceAccount, entry, row } = t;
  const book = months.find((m) => m.month === month)?.accounts[
    sourceAccount - 1
  ];
  const currency = book?.currency ? mask(book.currency) : "币种未知";
  const dateLabel = book?.kind === "fund" ? "确认日" : "入账日";
  const name = [row.name, row.symbol]
    .flatMap((v) => (v ? [mask(v)] : []))
    .join(" ");
  return [
    `**E${selected} · ${dateLabel} ${row.date}** · ${month} 月报 #${sourceAccount}-${entry}`,
    `${mask(row.operation)} ${name} · ${currency}`,
    `数量 ${row.quantity ?? "未提供"}，单价 ${row.price ?? "未提供"}，金额 ${row.amount ?? "未提供"}，费用 ${row.fee ?? "未提供"}。`,
    `备注　${mask(row.note)}`,
    "金额保留原流水正负号。单笔记录无法证明持仓成本或已实现盈亏。",
  ].join("\n\n");
}
function ruleSummary(analysis: HabitAnalysis, rules: string[]) {
  const { checked, skipped, deviations } = analysis;
  if (!checked.length) {
    return rules.length
      ? `受数据范围或规则类型限制，本次无法核对已保存的 ${rules.length} 条原则。`
      : "还没有可核对的交易原则。可在「个人记忆」单独保存「每日交易不超过3笔」等规则。";
  }
  const compared = checked.slice(0, 8).map((i) => {
    const rule = habitRule(rules[i - 1] ?? "");
    if (!rule || rule.kind === "both") {
      return `M${i} 同一账户同一证券同日不双向交易`;
    }
    return `M${i} 全部账户每${rule.kind === "day" ? "日" : "月"}最多 ${rule.limit} 笔`;
  });
  const extra = checked.length > 8 ? `等 ${checked.length} 条` : "";
  const outcome = deviations.length
    ? `有 ${deviations.length} 组偏差，分组之间可能含有同一笔交易。`
    : "在可核对的记录里未发现偏差。";
  return [
    `按当前原则回看（${compared.join("，")}${extra}），${outcome}不能据此判断当时是否违反原则。`,
    skipped.length
      ? `另有 ${skipped.length} 条原则因范围、数据或规则类型未核对。`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
function frequency(a: HabitAnalysis) {
  const max = a.days[0]?.trades.length;
  if (!max) {
    return "";
  }
  const peak = a.days.filter((d) => d.trades.length === max);
  const dates = peak
    .slice(0, 3)
    .map((g) => g.key)
    .join("、");
  const avg = (a.trades.length / a.days.length).toFixed(2);
  const multiple = a.days.filter((d) => d.trades.length > 1).length;
  const extra = peak.length > 3 ? `等 ${peak.length} 天` : "";
  return `单日最多 ${max} 笔（${dates}${extra}）。有交易的 ${a.days.length} 天里，平均每天 ${avg} 笔，其中 ${multiple} 天有多笔交易。仅凭笔数无法判断是否交易过多。`;
}
function summary(view: HabitScope["view"], a: HabitAnalysis, rules: string[]) {
  if (view === "deviations") {
    return ruleSummary(a, rules);
  }
  if (view === "both") {
    const days = new Set(a.both.map((g) => g.key)).size;
    return `同一账户、同一代码在同一天既买又卖的记录有 ${a.both.length} 组，涉及 ${days} 天。无法从日流水推断成交先后或交易动机。`;
  }
  if (view === "repeated") {
    const [first] = a.repeated;
    const days = new Set(first?.trades.map((t) => t.row.date)).size;
    return (
      `同一账户内，同一代码在至少两天有交易的共 ${a.repeated.length} 组。` +
      (days ? `最多的一组涉及 ${days} 天。按交易天数、笔数从多到少排列。` : "")
    );
  }
  const breaches = a.deviations.length
    ? `按当前原则回看，有 ${a.deviations.length} 组偏差。可在「原则偏差」核对依据。`
    : "";
  return frequency(a) + breaches;
}
function describe(scope: HabitScope, a: HabitAnalysis, rules: string[]) {
  const label = scope.account ? `账户 ${scope.account}` : "全部账户";
  const range = rangeLabel(scope.period);
  return [
    `**${range} · ${label} · 共 ${a.trades.length} 笔**`,
    scope.view === "style"
      ? tradingStyleReport(a, scope.period)
      : summary(scope.view, a, rules),
    a.warnings.join(""),
    "按同花顺月报的入账日或基金确认日统计，每条可识别的买卖或申赎流水计一笔。",
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function renderHabits(
  scope: HabitScope,
  analysis: HabitAnalysis,
  rules: string[],
  directory: StoredThsMonth,
  months: StoredThsMonth[],
  notice?: string,
  timing: TimingGroup[] = []
): ChatResponse {
  const accounts = [
    ...directory.accounts,
    ...months.flatMap((m) => m.accounts),
  ];
  const mask: Mask = (v) => textField({ accounts }, v);
  const { period, account, offset, count, view, evidence } = scope;
  const groups = view === "timing" ? timing : analysis[view];
  const limits = view === "deviations" ? rules : undefined;
  const page = groups
    .slice(offset, offset + size)
    .map((g, i) => cardGroup(g, offset + i + 1, mask, limits));
  const habits: ReviewHabits = {
    ...(scope.priceRevision === undefined
      ? {}
      : { priceRevision: scope.priceRevision }),
    start: period.start,
    end: period.end,
    account,
    view,
    count,
    offset,
    groups: page,
    total: analysis.trades.length,
    ...counts(analysis.trades),
    excluded: analysis.excluded,
    activeDays: analysis.days.length,
    repeatCount: analysis.repeated.length,
    bothCount: analysis.both.length,
    deviationCount: analysis.deviations.length,
  };
  let body =
    view === "timing"
      ? timingSummary(scope, analysis, timing)
      : describe(scope, analysis, rules);
  if (evidence) {
    const g = groups[evidence.group - 1];
    if (!g) {
      return { text: "这组记录已失效，请重新查看操作习惯。" };
    }
    const { selected, group } = evidence;
    const rows = g.trades
      .slice(evidence.offset, evidence.offset + size)
      .map((t, i) => cardEntry(t, evidence.offset + i + 1, mask));
    habits.evidence = { ...evidence, rows };
    const trade = selected ? g.trades[selected - 1] : undefined;
    body =
      trade && selected
        ? detail(selected, trade, months, mask)
        : `G${group} 共 ${g.trades.length} 笔。按日期从新到旧排列，同日仅按原记录展示，无法确认成交先后。选 E 编号查看原始月报中的费用和备注。`;
    if (g.kind === "timing") {
      body = `${timingEvidence(g, mask)}\n\n${body}`;
    }
  }
  return {
    review: scope,
    habits,
    text: [notice, body].filter(Boolean).join("\n\n"),
  };
}
