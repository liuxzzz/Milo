import type { ReviewCharts } from "@milo/contracts";
import {
  type attributeTrades,
  Decimal,
  type PortfolioReport,
  type PortfolioView,
} from "@milo/domain";

type Chart = ReviewCharts[number];

function series(
  title: Chart["title"],
  currency: string,
  items: Chart["items"]
): ReviewCharts {
  if (items.length < 2 || !currency || currency.length > 32) {
    return [];
  }
  const ranked = items.sort((a, b) =>
    new Decimal(b.amount).abs().cmp(new Decimal(a.amount).abs())
  );
  return [{ title, currency, count: items.length, items: ranked.slice(0, 6) }];
}

export function journalCharts(books: ReturnType<typeof attributeTrades>) {
  return books
    .flatMap((book) =>
      series(
        book.profit ? "期间盈亏贡献" : "已实现与净分红",
        book.currency,
        book.lines.map((line) => ({
          label: [line.name, line.symbol, line.account]
            .filter(Boolean)
            .join(" · "),
          amount: (book.profit && line.profit ? line.profit : line.settled)
            .toSignificantDigits(18)
            .toString(),
        }))
      )
    )
    .slice(0, 4);
}

export function portfolioCharts(report: PortfolioReport, view: PortfolioView) {
  if (view === "changes") {
    return;
  }
  return report.groups
    .flatMap((group) => {
      const gain = view === "profit";
      const items = group.positions.flatMap((item) => {
        const value = gain ? item.profit : item.weightPercent;
        if (value === null) {
          return [];
        }
        return [
          {
            label: [item.name, item.symbol]
              .filter(Boolean)
              .join(" ")
              .slice(0, 200),
            amount: new Decimal(value).toSignificantDigits(18).toString(),
          },
        ];
      });
      return series(gain ? "持仓浮盈" : "持仓占比", group.currency, items);
    })
    .slice(0, 4);
}
