import type { LedgerAccount } from "@milo/contracts";
import { accountConcentration } from "@milo/domain";

export function PortfolioBreakdown({
  accounts,
}: {
  accounts: LedgerAccount[];
}) {
  return (
    <details className="border-border border-t py-2">
      <summary className="focus-visible:outline-ring min-h-11 cursor-pointer content-center text-sm font-medium">
        每个账户的前三项持仓占多少？
      </summary>
      {accounts
        .filter((account) => account.holdings.length > 0)
        .map((account) => {
          const { reason, groups } = accountConcentration(account.holdings);
          return (
            <div
              className="pb-3 text-sm leading-6 wrap-anywhere"
              key={account.externalId}
            >
              <p className="font-medium">{account.name}</p>
              {reason ? (
                <p>{reason}</p>
              ) : (
                groups.map((group) => (
                  <div key={group.currency}>
                    <p>
                      {group.names.join("、")} ·{" "}
                      {group.percent === null
                        ? "持仓总市值为零，占比无法计算"
                        : `合计占 ${group.percent}%`}
                    </p>
                    <p className="text-muted-foreground">
                      入选持仓市值 {group.subtotal} / 同币种持仓总市值{" "}
                      {group.total} {group.currency}
                    </p>
                  </div>
                ))
              )}
              <p className="text-muted-foreground">
                账本数据时点　{account.sourceAsOf ?? "未知"}
              </p>
            </div>
          );
        })}
    </details>
  );
}
