import type { ChatResponse, LedgerAccountList } from "@milo/contracts";
import type {
  ComparisonEvidence,
  ComparisonScope,
} from "./ths-comparison-evidence.js";
import { rangeLabel } from "./ths-comparison-report.js";
import { chooseComparison } from "./ths-comparison-selection.js";
import { itemMatches } from "./ths-contribution.js";
import { positionItem } from "./ths-position-chart.js";
import {
  positionDirectory,
  type ReadPositionSnapshots,
} from "./ths-position-review.js";
import { positionEvidence, positionText } from "./ths-position-text.js";
import { symbolIssue } from "./ths-review.js";

type Side = ComparisonEvidence["earlier"];
interface Target {
  account: number;
  symbol: string;
}

async function read(side: Side, readSnapshots?: ReadPositionSnapshots) {
  const { start, end } = side.period;
  const saved = (await readSnapshots?.(start, end)) ?? [];
  return saved[0]?.source === "ths" && saved[0].importedAt
    ? saved.filter((s) => s.source === "ths" && s.importedAt)
    : [];
}
function show(
  side: Side,
  snapshots: LedgerAccountList[],
  target: Target,
  label: string
) {
  const { period, through, directory: current } = side;
  const item = positionDirectory(current, snapshots).entries.find(
    (row) => row.account === target.account && target.symbol === row.symbol
  ) ?? { ...target, names: new Set<string>() };
  const input = { current, item, period, snapshots, through };
  const evidence = positionEvidence(input);
  return {
    item: positionItem(input, evidence),
    text: `**${label} · ${rangeLabel(period)}**\n\n${positionText(input, undefined, evidence)}`,
  };
}

function issue(
  evidence: ComparisonEvidence,
  target: Target,
  scope: ComparisonScope
): string | undefined {
  const book = evidence.data.accounts[target.account - 1];
  if (book?.kind !== "stock" || scope.instrument === "fund") {
    return "两期仓位核对仅支持股票账户中的股票。";
  }
  const rows =
    book.attribution?.items.filter((r) => r.symbol === target.symbol) ?? [];
  const names = new Set(
    book.transactions
      .filter((row) => row.symbol === target.symbol && row.name)
      .map((row) => row.name)
  );
  if (
    names.size > 1 ||
    symbolIssue([book], target.symbol, undefined, { position: true }) ||
    rows.some(
      (r) =>
        !itemMatches(r.type, "stock") ||
        (scope.comparison.market && r.market !== scope.comparison.market)
    )
  ) {
    return "两期中的证券名称、市场或品种无法唯一对应，不能拼接这只证券的交易流水。";
  }
  if (!(rows.length || names.size)) {
    return chooseComparison;
  }
}

export async function comparisonPositions(
  evidence: ComparisonEvidence,
  scope: ComparisonScope,
  readSnapshots: ReadPositionSnapshots | undefined,
  signal: AbortSignal
): Promise<ChatResponse> {
  const { symbol, account, comparison } = scope;
  if (!(account && symbol)) {
    return { text: chooseComparison, review: scope };
  }
  const target = { symbol, account };
  const problem = issue(evidence, target, scope);
  if (problem) {
    return { text: problem, review: scope };
  }
  const [left, right] = await Promise.all([
    read(evidence.earlier, readSnapshots),
    read(evidence.later, readSnapshots),
  ]);
  signal.throwIfAborted();
  const snapshotAt = left[0]?.importedAt ?? null;
  if (
    snapshotAt !== (right[0]?.importedAt ?? null) ||
    (comparison.snapshotAt !== undefined &&
      comparison.snapshotAt !== snapshotAt)
  ) {
    return { text: "持仓快照已更新，请重新查询两期仓位。" };
  }
  const earlier = show(evidence.earlier, left, target, "前期");
  const later = show(evidence.later, right, target, "后期");
  return {
    positionChart: {
      kind: "comparison",
      offset: 0,
      count: 2,
      canReturn: false,
      snapshotAt,
      items: [earlier.item, later.item],
    },
    review: {
      ...scope,
      comparison: { ...comparison, choices: [], snapshotAt },
    },
    text: [
      earlier.text,
      later.text,
      "同花顺投资账本 · 净买卖只统计普通买卖。两期独立核对，最新快照不能代替历史持仓。",
    ].join("\n\n"),
  };
}
