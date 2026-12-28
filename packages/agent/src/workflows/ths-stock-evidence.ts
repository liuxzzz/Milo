import type { ThsHistoryAccount } from "@milo/contracts";

// The existing boundary reader uses the mainland 15:00 close. Do not
// apply that clock to foreign markets, even with matching balances.
export const mainlandMarket =
  /^(?:SH|SZ|BJ|SSE|SZSE|BSE|XSHG|XSHE|沪市|深市|北交所)$/iu;
export const mainlandStock =
  /^(?:00[0-3]|30[01]|60[0135]|68[89]|[48]\d{2}|92\d)\d{3}$/u;

const placeholder = /^(?:-+|未知|无|null|n\/a|unknown)$/iu;
const cashOnly =
  /^(?:银证转账|银证转入|银证转出|银行转证券|证券转银行|入金|出金|存款|取款|结息|利息入账)$/u;
const zero = /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:e[+-]?\d+)?$/iu;

export function knownSymbol(symbol: string | null | undefined) {
  const code = symbol?.trim();
  return Boolean(code && !placeholder.test(code));
}

// A named security or non-zero movement can affect the position even when
// the operation resembles a cash transfer.
export function cashMovement(row: ThsHistoryAccount["transactions"][number]) {
  return (
    !row.name &&
    (row.quantity === null || zero.test(row.quantity)) &&
    cashOnly.test(row.operation)
  );
}

// Check the account before filtering by code. A missing code could belong
// to the selected security even when the remaining rows happen to balance.
export function stockCoverageIssue(
  book: ThsHistoryAccount,
  begin: string,
  end: string
): string | undefined {
  if (
    book.cleared?.some(
      (c) => !knownSymbol(c.symbol) && c.closeDate >= begin && c.openDate <= end
    )
  ) {
    return "有清仓记录缺少证券代码，无法核对各段持仓。";
  }
  if (
    book.transactions.some(
      (row) =>
        row.date >= begin &&
        row.date <= end &&
        !knownSymbol(row.symbol) &&
        !cashMovement(row)
    )
  ) {
    return "区间内有证券流水缺少代码，无法核实完整买卖。请核对原月报流水。";
  }
}

export function collectMarkets(
  account: ThsHistoryAccount,
  coverage: { begin: string; end: string; symbol: string },
  markets: Set<string>
) {
  const { attribution } = account;
  if (!attribution) {
    return;
  }
  const record = (item: (typeof attribution.items)[number]) => {
    if (item.symbol === coverage.symbol) {
      markets.add(JSON.stringify([item.market, item.type]));
    }
  };
  attribution.items.forEach(record);
  for (const day of attribution.days) {
    if (day.date >= coverage.begin && day.date <= coverage.end) {
      day.items?.forEach(record);
    }
  }
}
