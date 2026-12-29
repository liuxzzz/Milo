import type {
  ChatResponse,
  ReviewCharts,
  StoredThsMonth,
} from "@milo/contracts";
import { compareThsPeriods, type Decimal } from "@milo/domain";
import { itemMatches } from "./review-query.js";
import type {
  Comparison,
  ComparisonEvidence,
  ComparisonScope,
} from "./ths-comparison-evidence.js";
import { contributionMatches } from "./ths-contribution.js";
import { textField } from "./ths-trade-detail.js";

type Result = ReturnType<typeof compareThsPeriods>;
type Line = Result["lines"][number];
interface Choice {
  account: number;
  index: number;
  line: Line;
}
interface Group {
  account: number;
  result: Result;
  rows: Choice[];
  unknown: number;
}
interface Block {
  group: Group;
  rows: Choice[];
}
const labels = {
  all: "两期盈亏",
  gainToLoss: "由盈转亏",
  lossToGain: "扭亏为盈",
  improved: "盈亏改善",
  declined: "盈亏下降",
  gain: "后期盈利",
  loss: "后期亏损",
  flat: "盈亏不变",
  unknown: "未能比较",
};
const pageSize = 6;
const groupLimit = 3;

function matches(row: Line, filter: Comparison["filter"]) {
  switch (filter) {
    case "all":
      return true;
    case "gain":
      return row.after?.gt(0);
    case "loss":
      return row.after?.lt(0);
    case "improved":
      return row.delta?.gt(0);
    case "declined":
      return row.delta?.lt(0);
    default:
      return row.change === filter;
  }
}

export function comparisonGroups(
  evidence: ComparisonEvidence,
  scope: ComparisonScope
) {
  const { data, earlier, later } = evidence;
  const { market, filter } = scope.comparison;
  const groups: Group[] = [];
  let index = 0;
  for (const [i, book] of data.accounts.entries()) {
    if (!contributionMatches(book, i + 1, scope)) {
      continue;
    }
    const left = earlier.directory.sources.get(book.externalId) ?? [];
    const right = later.directory.sources.get(book.externalId) ?? [];
    if (!(left.length || right.length || scope.account)) {
      continue;
    }
    const result = compareThsPeriods(
      { ...earlier.period, books: left, through: earlier.through },
      { ...later.period, books: right, through: later.through }
    );
    const available = result.lines.filter(
      (row) =>
        itemMatches(row.type, scope.instrument) &&
        (!market || market === row.market) &&
        (!scope.symbol || scope.symbol === row.symbol)
    );
    const items = available.filter((row) => matches(row, filter));
    if (filter === "improved" || filter === "declined") {
      items.sort((a, b) =>
        a.delta && b.delta ? b.delta.abs().cmp(a.delta.abs()) : 0
      );
    }
    const start = index;
    const rows = items.map((line, j) => ({
      account: i + 1,
      index: start + j + 1,
      line,
    }));
    index += rows.length;
    groups.push({
      account: i + 1,
      result,
      rows,
      unknown: available.filter((r) => !r.delta).length,
    });
  }
  return groups;
}

export function comparisonPages<Row, G extends { rows: Row[] }>(
  groups: G[],
  maxGroups = groupLimit,
  maxRows = pageSize
) {
  type Page = { group: G; rows: G["rows"] }[];
  const result: Page[] = [];
  let page: Page = [];
  let used = 0;
  for (const group of groups) {
    let offset = 0;
    do {
      if (used === maxRows || page.length === maxGroups) {
        result.push(page);
        page = [];
        used = 0;
      }
      const rows = group.rows.slice(offset, offset + maxRows - used);
      page.push({ group, rows });
      offset += rows.length;
      used += Math.max(1, rows.length);
    } while (offset < group.rows.length);
  }
  if (page.length) {
    result.push(page);
  }
  return result;
}

export function signed(value: Decimal | undefined | null) {
  if (!value) {
    return "未提供";
  }
  return value.gt(0) ? `+${value}` : value.toString();
}
export function securityTitle(
  data: StoredThsMonth,
  row: Pick<Choice, "index"> & {
    line: Pick<Line, "market" | "name" | "symbol" | "type">;
  },
  tag: "B" | "R"
) {
  const { market, name, symbol, type } = row.line;
  const kinds = new Map([
    ["stock", "股票"],
    ["fund", "基金"],
  ]);
  const kind = kinds.get(type) ?? type;
  const parts = [name, symbol, market, kind].flatMap((s) =>
    s ? [textField(data, s).replaceAll("`", "").slice(0, 48)] : []
  );
  return `${tag}${row.index} · ${parts.join(" · ")}`;
}
function rowText(data: StoredThsMonth, row: Choice) {
  const { before, after, delta, change } = row.line;
  const difference = delta ? `，变化 ${signed(delta)}` : "";
  return `- \`${securityTitle(data, row, "B")}\` · ${signed(before)} → ${signed(after)}${difference}（${labels[change]}）`;
}

function chartFor(
  block: Block,
  data: StoredThsMonth,
  comparison: Comparison
): ReviewCharts {
  const { group, rows } = block;
  const items = rows.flatMap((row) => {
    const previous = row.line.before?.toString();
    const amount = row.line.after?.toString();
    return amount && previous && amount.length <= 120 && previous.length <= 120
      ? [{ label: securityTitle(data, row, "B"), previous, amount }]
      : [];
  });
  if (!items.length) {
    return [];
  }
  const { earlier, later } = comparison;
  return [
    {
      title: "两期盈亏贡献",
      currency: `账户 ${group.account} · ${group.result.currency ?? "币种未知"}`,
      periods: [
        { start: earlier.start, end: earlier.end },
        { start: later.start, end: later.end },
      ],
      count: group.rows.filter((r) => r.line.delta).length,
      items,
    },
  ];
}

function coverage(label: string, side: Result["earlier"]) {
  const { report, note, lastDay, days } = side;
  if (!report) {
    return `${label} · ${note}`;
  }
  const { difference } = report;
  const gap =
    difference && !difference.isZero()
      ? `未解释差额 ${signed(difference)}。`
      : "";
  const reason = note.replace("币种未知，仅按同一账户的账本原值汇总。", "");
  const check = report.reconciled ? "已核对" : `未完全核对。${gap}${reason}`;
  return `${label} ${days} 天有记录，最近 ${lastDay}，${check}`;
}

function groupText(
  { group, rows }: Block,
  data: StoredThsMonth,
  comparison: Comparison
) {
  const { earlier, later, delta, currency, note } = group.result;
  const heading = `**账户 ${group.account} · ${currency ?? "币种未知"}**`;
  const totals = delta
    ? `账户盈亏 ${signed(earlier.report?.total)} → ${signed(later.report?.total)}，变化 ${signed(delta)}。`
    : "";
  const results =
    rows.map((row) => rowText(data, row)).join("\n") ||
    "没有可确认的匹配品种。";
  const unpaired =
    group.unknown && comparison.filter !== "all"
      ? `${group.unknown} 项缺少可比金额。`
      : "";
  return [
    [heading, totals].filter(Boolean).join("  \n"),
    results,
    [coverage("前期", earlier), coverage("后期", later)].join("  \n"),
    unpaired + note,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function rangeLabel({ start, end }: { start: string; end: string }) {
  return start === end ? start : `${start} 至 ${end}`;
}

export function comparisonReport(
  evidence: ComparisonEvidence,
  scope: ComparisonScope,
  groups: Group[],
  prior?: ComparisonScope
): ChatResponse {
  const all = comparisonPages(groups);
  const pageIndex = scope.offset ?? 0;
  const page = all[pageIndex];
  if (!page) {
    return pageIndex
      ? { text: "已是最后一页。", review: prior }
      : { text: "两期内未找到匹配账户或证券，不按零计算。", review: scope };
  }
  const { earlier, later, filter } = scope.comparison;
  const comparison = {
    ...scope.comparison,
    snapshotAt: undefined,
    choices: page.flatMap((block) => block.rows.map((row) => row.index)),
  };
  const charts = page.flatMap((block) =>
    chartFor(block, evidence.data, comparison)
  );
  const counts =
    all.length > 1
      ? `第 ${pageIndex + 1}/${all.length} 页。${pageIndex + 1 < all.length ? "回复「下一页」继续。" : ""}`
      : "";
  const [tag] = comparison.choices;
  const guide = tag
    ? `可回复「B${tag}」聚焦一只证券，或问「B${tag} 同期有没有加仓？」。`
    : "";
  const text = [
    `**${labels[filter]}** · 前期 ${rangeLabel(earlier)} → 后期 ${rangeLabel(later)}`,
    ...page.map((block) => groupText(block, evidence.data, comparison)),
    counts + guide,
    "同花顺投资账本 · 按已有记录比较，差额为后期减前期。未返回的金额不补零。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    text,
    review: { ...scope, comparison },
    ...(charts.length ? { charts } : {}),
  };
}
