import type { LedgerAccountList } from "@milo/contracts";
import { accountConcentration, Decimal } from "@milo/domain";

const pageSize = 8;

interface Selection {
  accountNumber?: number | undefined;
  instrument?: string | undefined;
  offset: number;
  view: "summary" | "positions";
}

export function chatHoldings(
  snapshot: LedgerAccountList,
  selection: Selection
) {
  if (snapshot.source === "csv") {
    return {
      status: "local_only",
      message: "CSV 持仓仅供本机复盘。请切换到「本机复盘」查询。",
    };
  }
  const { accounts, importedAt } = snapshot;
  if (!importedAt) {
    return {
      status: "never_imported",
      message: "本机尚无持仓快照，可在对话中要求导入持仓。",
    };
  }
  const scoped = accounts
    .map((account, i) => ({ ...account, accountNumber: i + 1 }))
    .filter(
      ({ accountNumber }) =>
        !selection.accountNumber || selection.accountNumber === accountNumber
    );
  if (selection.accountNumber && scoped.length === 0) {
    return { status: "account_not_found", importedAt };
  }
  const directoryOnlyCount = scoped.filter(
    (account) => !account.holdingsImported
  ).length;
  const base = {
    source: "本机最近一次导入的同花顺快照",
    importedAt,
    accountCount: scoped.length,
    directoryOnlyCount,
    costBasisAvailability:
      "持仓快照未提供实际买入成本。市值除以数量只能得到快照时点的单位市值。",
  };
  if (selection.view === "positions") {
    const term = selection.instrument?.trim().toLowerCase();
    const positions = scoped.flatMap((account) =>
      account.holdings
        .filter(
          ({ name, symbol }) =>
            !term ||
            symbol.toLowerCase() === term ||
            name?.toLowerCase().includes(term)
        )
        .map(({ symbol, name, quantity, marketValue, currency }) => ({
          accountNumber: account.accountNumber,
          sourceAsOf: account.sourceAsOf,
          symbol,
          name,
          quantity,
          marketValue,
          currency,
        }))
    );
    return {
      ...base,
      matchingCount: positions.length,
      positions: positions.slice(selection.offset, selection.offset + pageSize),
      nextOffset:
        selection.offset + pageSize < positions.length
          ? selection.offset + pageSize
          : null,
    };
  }
  const totals = new Map<string, Decimal>();
  let incomplete = directoryOnlyCount > 0;
  const summaries = scoped.map((account) => {
    const concentration = accountConcentration(account.holdings);
    if (concentration.reason) {
      incomplete = true;
    }
    for (const group of concentration.groups) {
      totals.set(
        group.currency,
        (totals.get(group.currency) ?? new Decimal(0)).plus(group.total)
      );
    }
    return {
      accountNumber: account.accountNumber,
      holdingsImported: account.holdingsImported,
      sourceAsOf: account.sourceAsOf,
      positionCount: account.holdings.length,
      ...concentration,
    };
  });
  return {
    ...base,
    totalsIncomplete: incomplete,
    knownMarketValues: Array.from(totals, ([currency, value]) => ({
      currency,
      marketValue: value.toString(),
    })),
    accounts: summaries.slice(selection.offset, selection.offset + pageSize),
    nextOffset:
      selection.offset + pageSize < summaries.length
        ? selection.offset + pageSize
        : null,
  };
}
