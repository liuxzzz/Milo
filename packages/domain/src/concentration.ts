import { Decimal } from "decimal.js";

interface Position {
  currency: string | null;
  marketValue: string | null;
  name: string | null;
  symbol: string;
}

const amount = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/iu;

export function accountConcentration(positions: readonly Position[]) {
  const currencies = new Map<string, { name: string; value: Decimal }[]>();
  for (const row of positions) {
    if (!(row.currency && row.marketValue && amount.test(row.marketValue))) {
      return {
        reason: "部分持仓缺少币种或有效市值，无法确定排名。",
        groups: [],
      };
    }
    const value = new Decimal(row.marketValue);
    if (value.isNegative()) {
      return {
        reason: "账户含空头市值，需要分别核对多头和空头敞口。",
        groups: [],
      };
    }
    const currency = row.currency.toUpperCase();
    const entries = currencies.get(currency) ?? [];
    entries.push({ name: row.name ?? row.symbol, value });
    currencies.set(currency, entries);
  }
  return {
    reason: null,
    groups: Array.from(currencies, ([currency, entries]) => {
      entries.sort((left, right) => right.value.comparedTo(left.value));
      const total = entries.reduce(
        (sum, entry) => sum.plus(entry.value),
        new Decimal(0)
      );
      const largest = entries.slice(0, 3);
      const subtotal = largest.reduce(
        (sum, entry) => sum.plus(entry.value),
        new Decimal(0)
      );
      return {
        currency,
        names: largest.map((entry) => entry.name),
        total: total.toSignificantDigits(18).toString(),
        subtotal: subtotal.toSignificantDigits(18).toString(),
        percent: total.isZero()
          ? null
          : subtotal.dividedBy(total).times(100).toFixed(2),
      };
    }),
  };
}
