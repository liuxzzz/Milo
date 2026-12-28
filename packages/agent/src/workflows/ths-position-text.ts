import type {
  LedgerAccountList,
  ReviewScope,
  ThsHistoryAccount,
} from "@milo/contracts";
import {
  analyzeThsPosition,
  type Decimal,
  readThsPosition,
} from "@milo/domain";
import { itemMatches } from "./ths-contribution.js";
import type { PeriodContext } from "./ths-period-review.js";
import {
  selectPositionPoints,
  type TimedPoint,
} from "./ths-position-points.js";
import { stockCoverageIssue } from "./ths-stock-evidence.js";
import { textField } from "./ths-trade-detail.js";

interface Input {
  current: PeriodContext["current"];
  item: { symbol: string; account: number; names: Set<string> };
  period: NonNullable<Extract<ReviewScope, { kind: "ths" }>["period"]>;
  snapshots: LedgerAccountList[];
  through: string;
}
type Result = ReturnType<typeof analyzeThsPosition>;
type Position = ReturnType<typeof readThsPosition>;
const time = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});
const number = (d: Decimal | null) => d?.toString() ?? "未提供";
const money = (d: Decimal) => d.toFixed(2);
const sign = (d: Decimal) => (d.gt(0) ? `+${money(d)}` : money(d));

function percentagePoints(value: Decimal) {
  if (!value.isZero() && value.toDecimalPlaces(2).isZero()) {
    return `${value.gt(0) ? "增加" : "减少"}不足 0.01 个百分点`;
  }
  return `${sign(value)} 个百分点`;
}

function tradeSummary(result: Result, count: number) {
  if (!count) {
    return "区间未查到买卖流水";
  }
  const { bought, sold, net } = result;
  let balance = "净买卖数量未核实";
  if (net) {
    balance = net.isZero()
      ? "净买卖 0"
      : `${net.gt(0) ? "净买入" : "净卖出"} ${net.abs()}`;
  }
  return `买入 ${number(bought)}，卖出 ${number(sold)}，${balance}`;
}
function moves(result: Result) {
  const { effects, reconciled, inferredOpening, inferredClosing } = result;
  if (inferredOpening || inferredClosing) {
    return `仅按完整流水假设推算，${inferredOpening ? "期初" : "期末"}数量约 ${inferredOpening ?? inferredClosing}，未核实。`;
  }
  if (!reconciled) {
    return "无法确认区间加减仓。";
  }
  if (!effects.length) {
    return "两端持仓数量与流水核对一致。";
  }
  const heading = `数量核对一致。加仓 ${effects.filter((e) => e.action === "加仓").length} 次，减仓 ${effects.filter((e) => e.action === "减仓").length} 次。`;
  const rows = effects
    .slice(0, 8)
    .map((e) => `- ${e.date} ${e.action}，数量 ${e.before} → ${e.after}`);
  if (effects.length > 8) {
    rows.push(`- 共 ${effects.length} 笔，仅列前 8 笔。`);
  }
  return [heading, ...rows].join("\n");
}
function pointLine(label: string, point: TimedPoint, pos: Position) {
  const cost = pos.costPrice ? `，账本单位成本 ${pos.costPrice}` : "";
  const weight = pos.weightPercent
    ? `，占账户总资产 ${pos.totalAsset} 的 ${pos.weightPercent.toFixed(2)}%`
    : "";
  const asOf = point.asOf ? `账本时点 ${point.asOf}` : "账本时点未知";
  const when = `${asOf}，北京时间 ${time.format(new Date(point.importedAt))} 导入`;
  const quantity = point.point.holding
    ? `数量 ${number(pos.quantity)}`
    : "完整快照中未列出该证券";
  return `- ${label}（${when}）${quantity}${cost}，市值 ${number(pos.marketValue)}（${pos.currency ?? "币种未知"}）${weight}。`;
}
function decomposition(result: Result) {
  const { closing, valuation, cost, weightChange, weightEffects } = result;
  const lines: string[] = [];
  if (weightChange) {
    lines.push(
      `仓位变化 ${percentagePoints(weightChange)}，按两端持仓市值分别除以当时账户总资产计算。`
    );
  }
  if (weightEffects) {
    const { quantityEffect, unitValueEffect, assetEffect } = weightEffects;
    lines.push(
      `按期初账户总资产折算，数量变化影响 ${percentagePoints(quantityEffect)}，单位市值变化影响 ${percentagePoints(unitValueEffect)}。保持期末持仓市值不变，将分母换为期末账户总资产，影响 ${percentagePoints(assetEffect)}。各项单独四舍五入，合计可能有尾差。这项拆分无法判断交易动机。`
    );
  }
  if (valuation) {
    lines.push(
      `市值变化 ${sign(valuation.change)} ${closing?.currency}。按期初单位市值计算，数量变化贡献 ${sign(valuation.quantityEffect)}，按期末数量计算，单位市值变化贡献 ${sign(valuation.unitValueEffect)}。市值变化含买卖影响，不能当作投资收益。`
    );
  }
  if (cost) {
    let match = "期末没有可核对的账本单位成本";
    if (cost.matches !== null) {
      match = cost.matches
        ? "与期末账本单位成本核对一致"
        : "与期末账本单位成本有差异，请核对成本口径";
    }
    lines.push(
      `按含费移动均价复算，期末剩余成本 ${money(cost.basis)} ${closing?.currency}，单位成本 ${cost.costPrice.toDecimalPlaces(8)}。${match}。`
    );
  }
  return lines;
}
function detail(
  result: Result,
  points: ReturnType<typeof selectPositionPoints>
) {
  const lines: string[] = [];
  const notes = [...result.notes, ...points.notes];
  for (const [label, point, pos] of [
    ["期初", points.opening, result.opening],
    ["期末", points.closing, result.closing],
  ] as const) {
    if (point && pos) {
      lines.push(
        pointLine(
          point.importedAt === points.latest?.importedAt
            ? `${label} · 最新快照`
            : label,
          point,
          pos
        )
      );
      notes.push(...pos.notes);
    } else {
      lines.push(`- ${label}持仓未核实。`);
    }
  }
  if (
    points.latest &&
    points.latest.importedAt !== points.closing?.importedAt &&
    points.latest.importedAt !== points.opening?.importedAt
  ) {
    const current = readThsPosition(points.latest.point);
    lines.unshift(pointLine("最新快照，仅供参考", points.latest, current));
    notes.push(...current.notes);
  }
  if (!points.latest) {
    notes.push("没有可匹配的最新同花顺持仓，无法确认当前余量和单位成本。");
  }
  return [
    lines.join("\n"),
    moves(result),
    ...decomposition(result),
    [...new Set(notes)].join(""),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function conflict(
  books: ThsHistoryAccount[],
  input: Input
): string | undefined {
  if (
    books.length !== input.period.versions.length ||
    books.some((b) => b.kind !== "stock" || b.profitUnavailable)
  ) {
    return "部分月份缺少该股票账户的有效记录，无法核实完整区间。";
  }
  const instruments = new Set<string>();
  for (const book of books) {
    const issue = stockCoverageIssue(
      book,
      input.period.start,
      input.period.end
    );
    if (issue) {
      return issue;
    }
    const report = book.attribution;
    for (const row of [
      ...(report?.items ?? []),
      ...(report?.days.flatMap((d) => d.items ?? []) ?? []),
    ]) {
      if (row.symbol === input.item.symbol) {
        if (!itemMatches(row.type, "stock")) {
          return "该代码并非明确的股票品种，暂不核对。";
        }
        instruments.add(row.market);
      }
    }
  }
  if (input.item.names.size > 1 || instruments.size > 1) {
    return "相同代码对应不同名称或市场，无法唯一定位。";
  }
}

function short(
  result: Result,
  points: ReturnType<typeof selectPositionPoints>
) {
  const stats =
    result.reconciled && result.effects.length
      ? result.effects
          .map((e) => e.action)
          .filter((v, i, list) => list.indexOf(v) === i)
          .join("、")
      : "";
  const checked = result.reconciled
    ? `期末数量 ${result.closing?.quantity}，数量已核对`
    : "未核实加减仓";
  const recent = points.latest?.point.holding
    ? readThsPosition(points.latest.point)
    : undefined;
  const current =
    points.latest && points.latest.importedAt !== points.closing?.importedAt
      ? `最新快照${recent ? `数量 ${number(recent.quantity)}` : "未列出该证券"}（${points.latest.asOf ?? "时点未知"}）`
      : "";
  return [stats, checked, current].filter(Boolean).join("，");
}
export function positionEvidence(input: Input) {
  const { current, period, snapshots, through, item } = input;
  const { account, symbol } = item;
  const book = current.lookup.accounts[account - 1];
  if (!book) {
    return "未找到该股票账户。";
  }
  const books = current.sources.get(book.externalId) ?? [];
  const issue = conflict(books, input);
  if (issue) {
    return issue;
  }
  const rows = book.transactions.filter((t) => t.symbol === symbol);
  const points = selectPositionPoints({
    books,
    snapshots,
    symbol,
    start: period.start,
    end: period.end,
    through,
  });
  const currency = book.currency?.trim().toUpperCase() ?? null;
  const result = analyzeThsPosition({
    rows,
    currency: books.every((b) => b.currency?.trim().toUpperCase() === currency)
      ? currency
      : null,
    opening: points.opening?.point,
    closing: points.closing?.point,
  });
  return { result, points, count: rows.length };
}

type Evidence = ReturnType<typeof positionEvidence>;
export function positionMatches(
  evidence: Evidence,
  filter: "期末持有" | "加仓" | "减仓"
) {
  if (typeof evidence === "string") {
    return;
  }
  const { result, count } = evidence;
  if (filter === "期末持有") {
    return result.closing?.quantity?.gt(0);
  }
  if (!result.reconciled || result.effects.length !== count) {
    return;
  }
  return result.effects.some((e) => e.action === filter);
}

export function positionText(
  input: Input,
  index: number | undefined,
  evidence: Evidence
) {
  const { account, symbol, names } = input.item;
  const [name] = names;
  const { lookup } = input.current;
  const title = [
    index ? `- P${index}` : "",
    `账户 ${account}`,
    name && textField(lookup, name),
    textField(lookup, symbol),
  ]
    .filter(Boolean)
    .join(" ");
  if (typeof evidence === "string") {
    return `${title} · ${evidence}`;
  }
  const { result, points, count } = evidence;
  const summary = `${title} · ${tradeSummary(result, count)}`;
  return index
    ? `${summary}，${short(result, points)}。`
    : `${summary}。\n\n${detail(result, points)}`;
}
