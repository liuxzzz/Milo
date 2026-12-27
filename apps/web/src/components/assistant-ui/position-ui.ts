import type { ConversationTurn, ReviewPositionChart } from "@milo/contracts";
import { Decimal } from "@milo/domain";
import { type ReviewAction, reviewTarget } from "./review-action";

export type PositionAction = ReviewAction<string>;
export type PositionItem = ReviewPositionChart["items"][number];
export type PositionData = NonNullable<PositionItem["data"]>;

export function positionQuestions({
  kind,
  offset,
  count,
  items,
  canReturn,
}: ReviewPositionChart) {
  if (kind === "comparison") {
    return ["这只股票的同期交易流水", "这只股票的两期盈亏"];
  }
  if (kind === "detail") {
    return [
      ...(canReturn ? ["返回仓位图"] : []),
      "这只股票的交易流水",
      "这只股票的收益归因",
    ];
  }
  return [
    ...(offset > 0 ? ["上一页"] : []),
    ...(offset + items.length < count ? ["下一页"] : []),
  ];
}

export function positionTarget(
  latest: ConversationTurn | undefined,
  month: string | null,
  blocked: boolean
) {
  if (!latest?.positionChart) {
    return null;
  }
  const chart = latest.positionChart;
  const options = new Set(positionQuestions(chart));
  if (chart.kind === "list") {
    for (const { ref } of chart.items) {
      if (ref) {
        options.add(ref);
      }
    }
  }
  const view = chart.kind === "comparison" ? "comparison" : "positions";
  return reviewTarget<string>(latest, month, blocked, view, (value) =>
    options.has(value) ? value : null
  );
}

export function signedQuantity(value: string | null) {
  if (value === null) {
    return "未核实";
  }
  return new Decimal(value).gt(0) && !value.startsWith("+")
    ? `+${value}`
    : value;
}

export function positionNumber(raw: string, signed = false) {
  const value = new Decimal(raw);
  if (!value.isZero() && value.toDecimalPlaces(2).isZero()) {
    if (signed) {
      return value.lt(0) ? "减少不足 0.01" : "增加不足 0.01";
    }
    return value.lt(0) ? "负值，绝对值不足 0.01" : "不足 0.01";
  }
  return `${signed && value.gt(0) ? "+" : ""}${value.toFixed(2)}`;
}

function peak(values: (string | null)[]) {
  return Decimal.max(
    0,
    ...values.flatMap((value) =>
      value === null ? [] : [new Decimal(value).abs()]
    )
  );
}

// A chart compares weights in percentage points. Quantities only share a
// scale for one security, and market values only within a single currency.
export function positionScales({ items, kind }: ReviewPositionChart) {
  const data = items.flatMap((item) => item.data ?? []);
  const changes = data.map(({ weightChange }) => weightChange);
  const effects = data.flatMap(({ weightEffects }) =>
    weightEffects && kind !== "list" ? Object.values(weightEffects) : []
  );
  const quantities = data.flatMap(({ bought, sold }) => [bought, sold]);
  const money = new Map<string, Decimal>();
  for (const { valuation, closing } of data) {
    if (valuation && closing?.currency && kind !== "list") {
      const { currency } = closing;
      money.set(
        currency,
        Decimal.max(money.get(currency) ?? 0, peak(Object.values(valuation)))
      );
    }
  }
  return {
    weight: peak([...changes, ...effects]),
    quantity: kind === "list" ? null : peak(quantities),
    money,
  };
}

export type PositionScales = ReturnType<typeof positionScales>;

// Convert only the final CSS ratio to Number. Missing and zero are distinct.
export function positionBar(raw: string, scale: Decimal) {
  const value = new Decimal(raw);
  const width = scale.gt(0) ? value.abs().div(scale).mul(50).toNumber() : 0;
  return {
    negative: value.lt(0),
    width: `${width}%`,
  };
}

export function tradeMix({ bought, sold }: PositionData) {
  if (bought === null || sold === null) {
    return null;
  }
  const total = new Decimal(bought).plus(sold);
  if (!total.gt(0)) {
    return null;
  }
  return `${new Decimal(bought).div(total).mul(100).toNumber()}%`;
}
