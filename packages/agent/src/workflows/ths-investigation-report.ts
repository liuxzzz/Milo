import type { InvestigationScope } from "@milo/contracts";
import {
  accountDrawdownLimit,
  Decimal,
  type HabitAnalysis,
} from "@milo/domain";
import { curvePercentage } from "./ths-curve-review.js";
import type {
  AccountFindings,
  InvestigationContext,
} from "./ths-investigation-tools.js";
import { textField } from "./ths-trade-field.js";

const objectives = {
  overview: "综合复盘",
  loss: "综合复盘 · 亏损排查",
  gain: "综合复盘 · 盈利来源",
  drawdown: "综合复盘 · 回撤排查",
};
function amount(value: Decimal | null) {
  if (!value) {
    return "未知";
  }
  const digits =
    !value.isZero() && value.toDecimalPlaces(2).isZero()
      ? value.toSignificantDigits(10).toString()
      : value.toFixed(2);
  return value.gt(0) ? `+${digits}` : digits;
}
function profit(ctx: InvestigationContext, item: AccountFindings) {
  const { totals, leader, ties } = item;
  const report = totals?.report;
  if (!report) {
    return totals?.note;
  }
  const head = `${totals.days} 个有记录日的盈亏小计 ${amount(report.total)}`;
  if (!report.reconciled) {
    const diff = report.difference
      ? `，与品种小计相差 ${amount(report.difference)}`
      : "";
    return `${head}${diff}。未核对一致，暂不据此判断主要品种。${totals.note}`;
  }
  let premise = "";
  if (ctx.objective === "loss" && report.total?.gte(0)) {
    premise = "，小计没有亏损";
  } else if (ctx.objective === "gain" && report.total?.lte(0)) {
    premise = "，小计没有盈利";
  }
  if (!leader) {
    return `${head}${premise}。未找到相应方向的品种贡献。`;
  }
  const accounts = [
    ...ctx.data.accounts,
    ...ctx.months.flatMap((m) => m.accounts),
  ];
  const label = textField({ accounts }, leader.name || leader.symbol);
  const sign = leader.profit.lt(0) ? "拖累" : "正贡献";
  const detail = ties && ties > 1 ? `${ties} 个品种并列，未单独选取` : label;
  return `${head}${premise}。最大${sign} ${amount(leader.profit)}（${detail}）。`;
}
function cash({ cash: flow }: AccountFindings) {
  if (!flow) {
    return;
  }
  if (flow.kind !== "monthly") {
    return flow.kind === "daily"
      ? "区间未覆盖整份月报，不能按整月资金推断净转入。"
      : `资产变动无法核对。${flow.notes[0] ?? ""}`;
  }
  const summary = `资产变动 ${amount(flow.change)}，净转入 ${amount(flow.netIn)}，月报投资盈亏 ${amount(flow.profit)}。`;
  if (!flow.reconciled) {
    return `${summary}资金未核对一致，未解释差额 ${amount(flow.unexplained)}。请查资产变动明细。`;
  }
  if (flow.change?.lt(0) && flow.profit?.gte(0)) {
    return `${summary}资产减少，但投资盈亏并未为负，需区分转出和亏损。`;
  }
  return summary;
}
function transactions({ trades, focus, overlap }: AccountFindings) {
  if (typeof trades === "string") {
    return trades;
  }
  const head = `可定位的证券流水 ${trades?.trades.length ?? 0} 条`;
  if (focus === undefined) {
    return `${head}。`;
  }
  if (typeof focus === "string") {
    return `${head}。${focus}`;
  }
  if (!focus.trades.length) {
    return `${head}。未找到该品种的同期流水，无法把贡献归到区间内的买卖。`;
  }
  const flagged = overlap ? `，其中 ${overlap} 条出现在原则偏差分组中` : "";
  return `${head}，该品种 ${focus.trades.length} 条${flagged}。最近记录日 ${focus.trades[0]?.row.date}。`;
}
function drawdown({ curve, stress }: AccountFindings) {
  if (!curve) {
    return;
  }
  if (!curve.drawdown) {
    return curve.maxDrawdownPct === null
      ? `净值不足以核对最大回撤。${curve.note}`
      : "已返回的净值点未出现回撤。";
  }
  const { peak, trough, recovery } = curve.drawdown;
  const value = curvePercentage(curve.maxDrawdownPct ?? "0");
  const head = `记录内最大回撤 ${value}（峰值 ${peak}，谷底 ${trough}），${recovery ? `${recovery} 恢复` : "截至末条净值尚未恢复"}。`;
  if (typeof stress === "string") {
    return head + stress;
  }
  const worst = stress?.items.find((day) => day.date === stress.worst[0]);
  if (!(worst && stress && worst.profit !== null)) {
    return `${head}回撤期未查到可核实的单日亏损。`;
  }
  const ties =
    stress.worst.length > 1 ? ` 等 ${stress.worst.length} 天并列` : "";
  return `${head}已知日盈亏中，${worst.date}${ties}亏损最多（${amount(new Decimal(worst.profit))}）。`;
}

function riskCheck(ctx: InvestigationContext, item: AccountFindings) {
  if (accountDrawdownLimit(ctx.riskPreference) === null) {
    return;
  }
  const above = item.curve?.abovePersonalLimit;
  if (above === undefined) {
    return "现有资料不足以核对个人记忆中的单账户回撤上限。";
  }
  return above
    ? "按当前风险偏好，记录内最大回撤超过了单账户上限。"
    : "按当前风险偏好，已记录的净值点未显示单账户回撤超限。";
}
function accountSummary(ctx: InvestigationContext, item: AccountFindings) {
  const header = `**账户 ${item.page.account} · ${item.kind === "stock" ? "股票" : "基金"} · ${item.gap ? "分月核对" : (item.currency ?? "币种未知，仅列原值")}**`;
  const earnings = profit(ctx, item);
  const assets = cash(item);
  const results = [earnings, assets, transactions(item)];
  const risk = [drawdown(item), riskCheck(ctx, item)].filter(Boolean).join("");
  const [, priority] = item.page.steps;
  if (priority === "cash" && ctx.objective === "overview") {
    results.splice(0, 2, assets, earnings);
  }
  if (ctx.objective === "drawdown" || priority === "curve") {
    results.unshift(risk);
  } else {
    results.push(risk);
  }
  return [header, item.gap, ...results].filter(Boolean).join("  \n");
}

function principles(a: HabitAnalysis, ruleCount: number) {
  if (!ruleCount) {
    return "尚未保存可核对的投资原则。";
  }
  if (!a.checked.length) {
    return "当前范围无法核对已保存的原则。";
  }
  const [first] = a.deviations;
  const result = first
    ? `发现 ${a.deviations.length} 组偏差，可先看 ${first.key} 的 ${first.trades.length} 笔记录`
    : "可核对的记录中未见偏差";
  return `按当前原则核对 ${a.checked.length} 条，另有 ${a.skipped.length} 条未核对。${result}。`;
}

function habits(
  scope: InvestigationScope,
  a: HabitAnalysis | string,
  ruleCount: number
) {
  const owner = scope.account ? `账户 ${scope.account}` : "全部账户";
  const title = `**${owner} · 交易与原则**`;
  if (typeof a === "string") {
    return `${title}  \n${a}`;
  }
  return [
    title,
    `识别出 ${a.trades.length} 笔买卖或申赎，涉及 ${a.days.length} 天。同日双向 ${a.both.length} 组，跨日反复交易 ${a.repeated.length} 组。另有 ${a.excluded} 条未计入。`,
    principles(a, ruleCount),
    a.warnings.join(""),
  ]
    .filter(Boolean)
    .join("  \n");
}
export function investigationReport(
  ctx: InvestigationContext,
  scope: InvestigationScope,
  items: AccountFindings[],
  ruleCount: number
) {
  const { start, end } = scope.period;
  const paging =
    scope.count > items.length
      ? ` · 第 ${scope.offset + 1}–${scope.offset + items.length} 个账户，共 ${scope.count} 个`
      : "";
  return [
    `**${objectives[scope.objective]}**  \n${start} 至 ${end}${paging}`,
    ...items.map((item) => accountSummary(ctx, item)),
    habits(scope, ctx.activity, ruleCount),
    "品种贡献包含持有期间的盈亏。同期交易或原则偏差只提供复查线索，无法证明某笔交易造成盈亏或当时的决策有误。",
    `同花顺投资账本 · ${ctx.months.length} 份本机月报，缺失日期不补零。查看依据后可问「返回综合复盘」。`,
  ].join("\n\n");
}
