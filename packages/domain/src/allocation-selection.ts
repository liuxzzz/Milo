import type { LedgerAccountList } from "@milo/contracts";
import { labelsFor, scopedHoldings } from "./allocation.js";

// Resolve only a complete visible label, in exactly the same groups and order
// as the chart. A symbol may refer to both a stock and a fund.
export function findAllocationHolding(
  snapshot: LedgerAccountList,
  subject: string,
  account?: number,
  currency?: string
) {
  const { report, unknown } = scopedHoldings(snapshot, account);
  const label = labelsFor(snapshot);
  const normalize = (s: string) => s.normalize("NFKC").trim().toUpperCase();
  const matches = (value: string | null) =>
    value &&
    value.length <= 160 &&
    label(value) === value.trim() &&
    normalize(value) === normalize(subject);
  const positions = report.groups.flatMap((group) =>
    currency && group.currency !== currency
      ? []
      : group.positions.flatMap((row, index) =>
          matches(row.symbol) || matches(row.name)
            ? [{ selected: index + 1, currency: group.currency }]
            : []
        )
  );
  if (
    (!currency || currency === "unknown") &&
    unknown.some((row) => matches(row.symbol) || matches(row.name))
  ) {
    return "匹配到币种未知的持仓，请核对持仓币种后再试算。";
  }
  if (positions.length > 1) {
    return "匹配到多项持仓，请先切换到目标币种，再按图中的 H 编号试算。";
  }
  return (
    positions[0] ??
    "当前范围内没有唯一匹配的持仓，请核对账户、币种与证券全名或代码，或按图中的 H 编号试算。"
  );
}
