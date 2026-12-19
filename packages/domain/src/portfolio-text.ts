import { Decimal } from "decimal.js";
import type { PortfolioReport, PortfolioScenario } from "./portfolio.js";

export type PortfolioView =
  | "overview"
  | "risk"
  | "profit"
  | "positions"
  | "changes";

type Group = PortfolioReport["groups"][number];
type Position = Group["positions"][number];
type Changes = PortfolioReport["changes"][number];
type Source = Pick<PortfolioReport, "source" | "importedAt" | "sourceTimes">;

const Money = Decimal.clone({ precision: 64 });
const importedDate = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Shanghai",
});
const titles = {
  overview: "组合体检",
  risk: "集中度与风险试算",
  profit: "持仓浮动盈亏",
  positions: "持仓明细",
  changes: "两次导入的持仓变化",
};

// Imported labels are untrusted data inside an assistant Markdown message.
const urlLike = /https?:|www\.|@/iu;
const markup = /[\p{Cc}\p{Cf}<>*[\]\\`#!~|&]/gu;
function label(text: string) {
  const value = text.replace(markup, " ").trim().slice(0, 48);
  return urlLike.test(value) ? `\`${value}\`` : value;
}

function instrument(item: Position) {
  const code = label(item.symbol);
  const name = item.name ? label(item.name) : "";
  return [item.fund ? "基金" : null, name === code ? null : name, code]
    .filter(Boolean)
    .join(" ");
}

function signed(value: string | null) {
  if (value === null) {
    return "未知";
  }
  return new Money(value).gt(0) ? `+${value}` : value;
}

function ratio(value: string | null) {
  return value === null ? "无法计算" : `${value}%`;
}

function timestamp(importedAt: string | null, times: (string | null)[]) {
  if (!importedAt) {
    return "尚未导入";
  }
  const dates = times.slice(0, 3).map((item) => (item ? label(item) : "未知"));
  const suffix = times.length > 3 ? `等 ${times.length} 个时点` : "";
  return `${importedDate.format(new Date(importedAt))}（北京时间）导入，账本数据时点 ${dates.join("、") || "未知"}${suffix}`;
}

function source(data: Source) {
  const title = data.source === "csv" ? "本地 CSV" : "同花顺投资记账本";
  return `${title} · ${timestamp(data.importedAt, data.sourceTimes)}`;
}

function risk(group: Group, detailed: boolean) {
  const [largest] = group.positions;
  if (!(largest?.weightPercent && largest.marketValue && group.total)) {
    return ["可核对的市值不完整或合计为零，无法计算集中度。"];
  }
  const leaders = group.positions.slice(0, 3);
  const lines = [
    `最大持仓 ${instrument(largest)} 占 ${largest.weightPercent}%。`,
  ];
  if (leaders.length > 1) {
    lines.push(
      `前 ${leaders.length} 项合计占 ${group.topThreePercent}%（${leaders.map(instrument).join("、")}）。`
    );
  }
  if (detailed) {
    const loss = new Money(largest.marketValue).div(10);
    const impact = loss.times(100).div(group.total).toFixed(2);
    lines.push(
      `若最大持仓下跌 10%，其余不变，本组市值将减少 ${loss.toString()}（${impact}%）。这是假设情景。行业重叠与基金底层持仓未纳入。`
    );
  }
  return lines;
}

function profit(group: Group, detailed: boolean) {
  const { ranked, positions } = group;
  if (!ranked.length) {
    return [
      "缺少可配对的持仓总成本和市值，无法核算浮动盈亏。在 CSV 中填写每项总成本后可查看。",
    ];
  }
  const lines = [
    group.profit === null
      ? `可核算 ${ranked.length}/${positions.length} 项，数据不完整，未计算整组盈亏。`
      : `浮动盈亏 ${signed(group.profit)}，相对总成本的盈亏率${group.profitPercent === null ? "无法计算" : `为 ${signed(group.profitPercent)}%`}。`,
  ];
  if (detailed) {
    lines.push("按浮动盈亏金额从高到低排列");
    const rows =
      ranked.length > 8 ? [...ranked.slice(0, 4), ...ranked.slice(-4)] : ranked;
    if (rows.length < ranked.length) {
      lines.push("仅列出前四项与后四项。");
    }
    for (const item of rows) {
      lines.push(
        `- ${instrument(item)}　${signed(item.profit)}（${ratio(item.profitPercent)}），市值 ${item.marketValue} − 总成本 ${item.costBasis}`
      );
    }
  } else {
    const [first] = ranked;
    const last = ranked.at(-1);
    if (first?.profit && new Money(first.profit).gt(0)) {
      lines.push(
        `浮盈最多的是 ${instrument(first)}（${signed(first.profit)}）。`
      );
    }
    if (last?.profit && new Money(last.profit).lt(0)) {
      lines.push(`浮亏最多的是 ${instrument(last)}（${last.profit}）。`);
    }
  }
  return lines;
}

function positionLines(group: Group) {
  const rows = group.positions
    .slice(0, 12)
    .map(
      (item) =>
        `- ${instrument(item)}　数量 ${item.quantity ?? "未知"}，市值 ${item.marketValue ?? "未知"}，占比${ratio(item.weightPercent)}`
    );
  if (rows.length < group.positions.length) {
    rows.push(
      `共 ${group.positions.length} 项，仅列市值排名靠前的 ${rows.length} 项。`
    );
  }
  return rows;
}

function weightChange(item: Changes["positions"][number]) {
  const weights = `仓位 ${ratio(item.previousWeight)} → ${ratio(item.currentWeight)}`;
  if (!item.weightDelta) {
    return weights;
  }
  const delta = new Money(item.weightDelta);
  if (!delta.isZero() && delta.toDecimalPlaces(2).isZero()) {
    return `${weights}（${delta.gt(0) ? "升幅" : "降幅"}不足 0.01 个百分点）`;
  }
  return `${weights}（${signed(delta.toFixed(2))} 个百分点）`;
}

function changeLine(item: Changes["positions"][number]) {
  const { now, before, delta } = item;
  if (!(before && now)) {
    const row = now ?? before;
    return row
      ? `- ${instrument(row)}　${now ? "本次新增" : "本次未见"}，市值变化 ${signed(delta)}，${weightChange(item)}。`
      : "";
  }
  const effects =
    item.quantityEffect === null
      ? "数据不足，无法分解"
      : `数量影响 ${signed(item.quantityEffect)}，单位市值影响 ${signed(item.unitValueEffect)}`;
  return `- ${instrument(now)}　市值 ${before.marketValue ?? "未知"} → ${now.marketValue ?? "未知"}（${signed(delta)}），数量 ${before.quantity ?? "未知"} → ${now.quantity ?? "未知"}，${weightChange(item)}。\n  ${effects}。`;
}

function changes(group: Changes, symbol?: string) {
  const lines = [
    `**${label(group.currency)}**　市值 ${group.previous ?? "未知"} → ${group.current ?? "未知"}（${signed(group.delta)}）`,
  ];
  const rows = symbol
    ? group.positions.filter(
        (row) => (row.now ?? row.before)?.symbol === symbol
      )
    : group.positions;
  if (!rows.length) {
    lines.push(
      symbol ? "这项持仓未见变化。" : "两次记录的代码、可见数量与市值一致。"
    );
  }
  lines.push(...rows.map(changeLine));
  return lines;
}

function details(group: Group, view: PortfolioView) {
  const amount = group.total ?? "无法合计（请核对缺失、重复或空头持仓）";
  const lines = [
    `**${label(group.currency)}**　持仓市值 ${amount} · ${group.positions.length} 项`,
  ];
  if (view === "overview" || view === "risk") {
    lines.push(...risk(group, view === "risk"));
  }
  if (view === "overview" || view === "profit") {
    lines.push(...profit(group, view === "profit"));
  }
  if (view === "positions") {
    lines.push(...positionLines(group));
  }
  return lines;
}

// Bound output by complete lines so the reply can be used as a later chat turn.
function compose(lines: string[]) {
  const parts: string[] = [];
  let count = 0;
  for (const line of lines) {
    count += line.length + 2;
    if (count > 3900) {
      parts.push("结果较多，仅展示部分记录。完整明细见本机持仓快照。");
      break;
    }
    parts.push(line);
  }
  return parts.join("\n\n");
}

export function formatPortfolioReport(
  report: PortfolioReport,
  view: PortfolioView = "overview",
  symbol?: string
) {
  if (!report.importedAt) {
    return "本机还没有持仓快照。请先导入同花顺持仓，或用本地 CSV 导入。";
  }
  const lines = [
    `**${titles[view]}** · ${report.accountCount} 个账户`,
    source(report),
    ...report.warnings,
  ];
  if (report.sourceTimes.length > 1) {
    lines.push(
      "账户数据时点不完全一致，汇总反映导入记录，无法代表同一时点市值。"
    );
  }
  if (view === "changes") {
    if (report.comparisonIssue) {
      return compose([...lines, report.comparisonIssue]);
    }
    lines.push(
      `上次 · ${timestamp(report.previousImportedAt, report.previousSourceTimes)}`,
      "按同币种、同代码合并后比较。市值差不能代表投资收益，也不能据此推断买卖、分红或拆股。",
      "仓位按各期同币种持仓总市值计算。市值或合计缺失、合计为零时不计算仓位差。",
      "数量影响 = 数量变化 × 上次单位市值。单位市值影响 = 市值差 − 数量影响。",
      ...(symbol
        ? [`以下市值合计覆盖同币种持仓，单项只列 ${label(symbol)}。`]
        : []),
      ...report.changes
        .filter(
          (group) =>
            !symbol ||
            group.positions.some(
              (p) => (p.now ?? p.before)?.symbol === symbol
            ) ||
            report.groups.some(
              (g) =>
                g.currency === group.currency &&
                g.positions.some((p) => p.symbol === symbol)
            )
        )
        .flatMap((group) => changes(group, symbol))
    );
    if (!report.changes.length) {
      lines.push("两次快照都没有持仓。");
    }
    return compose(lines);
  }
  if (!report.groups.length) {
    return compose([...lines, "本次快照没有可分析的持仓。"]);
  }
  lines.push(
    report.source === "ths"
      ? "所选账户内的同币种持仓按代码合并，股票与基金账户分别识别。不含未列出的现金。"
      : "所选账户内按币种和证券代码合并，不含未列出的现金。不同证券请使用不同代码。"
  );
  if (view === "profit" || view === "overview") {
    lines.push("浮动盈亏按当前市值减去持仓总成本计算，不含已实现收益。");
  }
  lines.push(...report.groups.flatMap((group) => details(group, view)));
  return compose(lines);
}

export function formatPortfolioHolding(
  report: PortfolioReport,
  symbol: string
) {
  const code = symbol.trim().toUpperCase();
  const items = report.groups.flatMap((group) =>
    group.positions
      .filter((item) => item.symbol === code)
      .map((item) => {
        const gain =
          item.profit === null ? "缺少成本或市值" : signed(item.profit);
        return `**${label(group.currency)} · ${instrument(item)}**　数量 ${item.quantity ?? "未知"}，市值 ${item.marketValue ?? "未知"}，同币种占比 ${ratio(item.weightPercent)}。持仓总成本 ${item.costBasis ?? "未知"}，浮动盈亏 ${gain}。`;
      })
  );
  if (!items.length) {
    return compose(["本次快照没有匹配的代码。", source(report)]);
  }
  return compose([
    "**持仓快照**",
    source(report),
    ...report.warnings,
    ...items,
    "同币种、同代码在所选范围内汇总。可追问「假设把它降到 10%」。",
  ]);
}

export function formatPortfolioScenario(scenario: PortfolioScenario) {
  if (scenario.error !== null) {
    return `${scenario.error}\n\n${source(scenario)}`;
  }
  const { item, currency, total, cash, delta } = scenario;
  const funding = new Money(delta).gt(0)
    ? "加仓资金由其余同币种持仓按市值比例转出。"
    : `调出部分留作现金，现金为 ${cash} ${label(currency)}。`;
  return compose([
    `**假设情景 · ${instrument(item)}**`,
    source(scenario),
    `以 ${total} ${label(currency)} 为固定基数，仓位从 ${item.weightPercent}% 调至 ${scenario.targetPercent}%。市值 ${item.marketValue} → ${scenario.targetValue}（${signed(delta)}）。`,
    `前三项持仓占比 ${scenario.topThreeBefore}% → ${scenario.topThreeAfter}%，按调整后市值重新排名，现金仅计入分母。`,
    `${funding}假设价格不变，忽略税费、滑点与最小交易单位，不跨币种调拨。仅作试算，不写入账本或下单。`,
  ]);
}
