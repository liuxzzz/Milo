import assert from "node:assert/strict";
import test from "node:test";
import {
  chatResponseSchema,
  parseHoldingsCsv,
  type ReviewScope,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const snapshot = (date: string, price: number) => ({
  importedAt: `${date}T00:00:00.000Z`,
  source: "csv" as const,
  accounts: parseHoldingsCsv(
    [
      "账户,代码,名称,数量,市值,币种,总成本,数据日期",
      `长期账户,TSM,台积电,5,${price},USD,900,${date}`,
      `长期账户,AAPL,苹果,5,1000,USD,900,${date}`,
      `短期账户,TSM,台积电,10,2800,USD,2500,${date}`,
    ].join("\n")
  ),
});
async function ask(content: string, review?: ReviewScope) {
  return chatResponseSchema.parse(
    await localReview(
      { local: true, messages: [{ role: "user", content }], review },
      {
        journal: () => Promise.reject(new Error("unexpected journal read")),
        snapshots: () =>
          Promise.resolve([
            snapshot("2026-06-30", 1200),
            snapshot("2026-06-01", 1000),
          ]),
      },
      new AbortController().signal
    )
  );
}
test("portfolio account selection scopes weights, subsequent scenarios and comparisons", async () => {
  const result = await ask("只看长期账户台积电的持仓");
  assert.ok(result.text.includes("数量 5") && result.text.includes("54.55%"));
  const next = await ask("把它降到10%", result.review);
  assert.ok(next.text.includes("2200 USD") && next.text.includes("→ 220"));
  const compare = await ask("这只的仓位变化呢", next.review);
  assert.ok(
    compare.text.includes("1000 → 1200") && !compare.text.includes("苹果")
  );
  const all = await ask("全部账户的台积电持仓", compare.review);
  assert.ok(all.text.includes("数量 15"));
});
test("unknown account or security never widens a portfolio request", async () => {
  await Promise.all(
    [
      "只看 AXYZ 的持仓",
      "长期账户的 xyz 持仓",
      "只看不存在账户的台积电持仓",
      "两个账户的持仓",
      "只看不存在的股票持仓",
    ].map(async (query) => {
      const result = await ask(query);
      assert.ok(
        result.text.includes("请") &&
          !result.charts &&
          !result.text.includes("1200"),
        query
      );
    })
  );
});
