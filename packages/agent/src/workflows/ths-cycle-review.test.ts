import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import { localReview } from "./local-review.js";
import type { ReadThsRange } from "./ths-cycle-evidence.js";

const symbol = "000018";
const name = "演示制造";
const openDate = "2025-12-03";
const closeDate = "2026-01-15";
function fill(
  date: string,
  price: number,
  qty: number,
  operation = "买入",
  note: string | null = null
) {
  return {
    symbol,
    name,
    date,
    operation,
    price: String(price),
    quantity: String(qty),
    amount: String(price * qty),
    fee: "1",
    cost: "998877",
    note,
  };
}
const closed = {
  symbol,
  name,
  openDate,
  closeDate,
  profit: "396",
  fee: "4",
  buyPrice: "11",
  sellPrice: "13",
  cycleCount: 1,
  note: "按原计划退出",
};
const book: ThsHistoryAccount = {
  kind: "stock",
  externalId: "manual_id:private-A",
  name: "private-name",
  currency: "CNY",
  sourceAsOf: null,
  cash: null,
  profit: "66",
  daily: [],
  transactions: [],
  cleared: [],
};
function month(through: string, accounts: ThsHistoryAccount[]): StoredThsMonth {
  return {
    ...thsMonthSchema.parse({ through, month: through.slice(0, 7), accounts }),
    revision: randomUUID(),
    importedAt: `${through}T00:00:00.000Z`,
  };
}
const opening = {
  ...book,
  transactions: [
    fill("2025-12-19", 12, 100, "买入", "加仓依据已记录"),
    fill(openDate, 10, 100, "买入", "估值回到目标范围"),
    fill("2025-12-01", 5, 100, "卖出", "不在本周期内"),
  ],
};
const closing = {
  ...book,
  transactions: [
    fill(closeDate, 12, 100, "卖出", "private-A"),
    fill("2026-01-09", 14, 100, "卖出", "兑现部分收益"),
    fill("2026-01-20", 7, 200, "买入", "清仓后的另一笔"),
  ],
  cleared: [closed],
};
const other = {
  ...book,
  externalId: "manual_id:private-B",
  transactions: [fill(openDate, 9, 600, "买入", "其他账户")],
  name: book.name,
};
const a = month("2025-12-31", [other, opening]);
const b = month("2026-01-22", [closing]);
const hidden = /private-|998877|其他账户|不在本周期内|清仓后的另一笔/u;
const never = () => assert.fail("unexpected dependency");
async function ask(
  q: string,
  prior?: ChatResponse,
  data = b,
  range: ReadThsRange = asyncRange(a, data)
) {
  const req = chatRequestSchema.parse({
    local: true,
    historyMonth: data.month,
    review: prior?.review,
    messages: [{ role: "user", content: q }],
  });
  const result = chatResponseSchema.parse(
    await localReview(
      req,
      {
        history: (key) => {
          assert.equal(key, data.month);
          return Promise.resolve(data);
        },
        historyRange: range,
        journal: never,
        snapshots: never,
        plan: never,
      },
      new AbortController().signal,
      "2026-01-22"
    )
  );
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}
function asyncRange(...months: StoredThsMonth[]): ReadThsRange {
  return (first, last) => {
    assert.equal(first, a.month);
    assert.equal(last, b.month);
    return Promise.resolve(months);
  };
}
function cycle(r: ChatResponse) {
  assert.ok(r.review?.kind === "ths" && r.review.cycle, r.text);
  return r.review.cycle;
}

function pairedRows({ review, text }: ChatResponse) {
  assert.ok(
    review?.kind === "ths" && review.comparison && review.windowRows,
    text
  );
  assert.equal(review.comparison.earlier.start, "2026-01-09");
  assert.equal(review.comparison.later.start, "2026-01-15");
  assert.equal(review.cycle, undefined);
  return review.windowRows;
}

test("paired sales keep their L selection through a prior-year cycle, T details, and a return to the original list", async () => {
  const list = await ask(
    "2026年1月9日和2026年1月15日的卖出流水",
    undefined,
    b,
    never
  );
  assert.deepEqual(pairedRows(list).choices, [1, 2]);
  assert.equal(pairedRows(list).operation, "卖出");
  assert.ok(list.text.includes("L2 · 前期 · 2026-01-09"), list.text);
  assert.ok(list.text.includes("L1 · 后期 · 2026-01-15"), list.text);
  const selected = await ask("L2", list, b, never);
  assert.equal(pairedRows(selected).selected, 2);
  assert.ok(
    selected.text.includes("#1-2") && selected.text.includes("兑现部分收益"),
    selected.text
  );
  const sale = await ask("这笔卖出盈亏", selected);
  assert.deepEqual(pairedRows(sale).replay, {
    offset: 0,
    step: 3,
    versions: [a.revision, b.revision],
  });
  assert.ok(
    sale.text.includes("清仓在后期") &&
      sale.text.includes("分摊成本 1101.00，已实现盈亏 298.00"),
    sale.text
  );
  const full = await ask("完整复盘", sale);
  assert.equal(pairedRows(full).replay?.step, undefined);
  assert.ok(full.text.includes("费用合计 4.00，已实现盈亏 396.00"), full.text);
  const detail = await ask("T4 的费用", full);
  assert.equal(pairedRows(detail).replay?.step, 4);
  assert.equal(pairedRows(detail).selected, 2);
  assert.ok(
    detail.text.includes("费用 1") &&
      detail.text.includes("已实现盈亏 98.00") &&
      detail.text.includes("含敏感信息，已隐藏"),
    detail.text
  );
  const back = await ask("返回列表", detail, b, never);
  assert.deepEqual(pairedRows(back), pairedRows(list));
  assert.equal(back.text, list.text);
  const closings = await ask("同期清仓记录", back, b, never);
  assert.equal(pairedRows(closings).kind, "cleared");
  assert.deepEqual(pairedRows(closings).choices, [1]);
  const closedCycle = await ask("D1", closings);
  assert.equal(pairedRows(closedCycle).selected, 1);
  assert.deepEqual(pairedRows(closedCycle).replay?.versions, [
    a.revision,
    b.revision,
  ]);
  assert.ok(
    closedCycle.text.includes("C1-1") &&
      closedCycle.text.includes("已实现盈亏 396.00"),
    closedCycle.text
  );
  const updated = asyncRange({ ...a, revision: randomUUID() }, b);
  for (const stale of await Promise.all([
    ask("完整复盘", sale, b, updated),
    ask("T4 的费用", closedCycle, b, updated),
  ])) {
    assert.ok(stale.text.includes("已更新"), stale.text);
    assert.equal(stale.review, undefined);
    assert.ok(!stale.text.includes("分摊成本"));
  }
});

test("the selected closing month anchors a private cross-year reconstruction despite reordered accounts", async () => {
  const result = await ask(
    "帮我复盘一下演示制造，从第一次买入到最后清仓，我一共操作了多少次？赚了多少钱？手续费多少？中间有没有加仓？当时为什么买入？"
  );
  assert.deepEqual(cycle(result).versions, [a.revision, b.revision]);
  const { timeline } = result;
  assert.equal(timeline?.kind, "cycle");
  assert.equal(timeline?.count, 4);
  assert.deepEqual(
    timeline?.items.map(
      ({ ref, account, phase, before, after, basis, realized }) => [
        ref,
        account,
        phase,
        before,
        after,
        basis,
        realized,
      ]
    ),
    [
      ["T1", 2, "建仓", "0", "100", "1001.00", undefined],
      ["T2", 2, "加仓", "100", "200", "1201.00", undefined],
      ["T3", 1, "减仓", "200", "100", "1101.00", "298.00"],
      ["T4", 1, "清仓", "100", "0", "1101.00", "98.00"],
    ]
  );
  assert.equal(timeline?.items[0]?.label, "演示制造 000018");
  assert.ok(!JSON.stringify(timeline).includes("估值回到目标范围"));
  for (const part of [
    "T1",
    "T4",
    "加仓 1 次",
    "减仓 1 次",
    "累计买入 200",
    "卖出 200",
    "持仓数量 200 → 100",
    "移动加权平均法",
    "已实现盈亏 396.00",
    "费用合计 4.00",
    "估值回到目标范围",
    "按原计划退出",
    "2 份本机月报",
  ]) {
    assert.ok(result.text.includes(part), part);
  }
  assert.ok(result.text.indexOf("T1") < result.text.indexOf("T2"));
  const first = await ask("T1", result);
  assert.ok(
    first.text.includes("含费买入成本 1001.00") &&
      first.text.includes("原月报 2025-12 · 流水 #2-2")
  );
  const sale = await ask("T3赚了多少钱", result);
  assert.equal(cycle(sale).step, 3);
  assert.deepEqual(sale.timeline, { ...timeline, selected: "T3" });
  assert.ok(sale.text.includes("分摊成本 1101.00，已实现盈亏 298.00"));
  assert.ok((await ask("这笔的备注呢", sale)).text.includes("兑现部分收益"));
  assert.equal(cycle(await ask("完整复盘", sale)).step, undefined);
  assert.ok((await ask("T4", result)).text.includes("含敏感信息，已隐藏"));
  assert.ok((await ask("T7", result)).text.includes("未找到该笔流水"));
  assert.ok((await ask("还有没有加仓", result)).text.includes("加仓 1 次"));
});
test("single sale requests can use a verified cycle but unrelated questions cannot inherit or trigger it", async () => {
  const list = await ask("交易流水", undefined, b, never);
  const detail = await ask("#1-2", list, b, never);
  const checked = await ask("这笔卖出到底赚了多少", detail);
  assert.equal(cycle(checked).step, 3);
  assert.ok(checked.text.includes("移动加权平均"));
  assert.ok(
    (await ask("这笔卖出后还剩多少股", detail)).text.includes(
      "持仓数量 200 → 100"
    )
  );
  assert.ok(checked.text.includes("已实现盈亏 298.00"));
  const latest = await ask("最近一笔卖出赚了多少");
  assert.equal(cycle(latest).step, 4);
  assert.ok(latest.text.includes("已实现盈亏 98.00"));
  assert.ok(
    !(await ask("未知代码收益", detail, b, never)).text.includes("298.00")
  );
  const reset = await ask("各账户盈亏", latest, b, never);
  assert.ok(
    reset.review?.kind === "ths" &&
      !reset.review.cycle &&
      reset.review.view === "summary"
  );
  assert.ok(
    !(await ask("未知证券清仓复盘", undefined, b, never)).text.includes("396")
  );
  const previous = await ask(
    "上个月的清仓复盘",
    undefined,
    b,
    (first, last) => {
      assert.equal(first, a.month);
      assert.equal(last, a.month);
      return Promise.resolve([a]);
    }
  );
  assert.ok(
    previous.text.includes("2025-12-01") &&
      previous.text.includes("未找到") &&
      !previous.text.includes("396"),
    previous.text
  );
});
test("current page closing IDs clarify ties, reject stale choices and pin the right security", async () => {
  const many = month(b.through, [
    {
      ...closing,
      cleared: [closed, { ...closed, name: "城北商业", symbol: "002200" }],
    },
  ]);
  const picks = await ask("最近一次清仓", undefined, many, never);
  assert.ok(picks.review?.kind === "ths");
  assert.deepEqual(picks.review.clearChoices, ["C1-1", "C1-2"]);
  assert.ok(picks.text.includes("多条记录"));
  assert.equal(cycle(await ask("C1-1", picks, many)).index, 1);
  const page = await ask("清仓记录", undefined, many, never);
  assert.equal(cycle(await ask("复盘 c1-1", page, many)).index, 1);
  assert.ok((await ask("C1-3", page, many, never)).text.includes("上一页"));
  assert.ok(
    (await ask("C1-1", undefined, many, never)).text.includes("上一页")
  );
  assert.ok((await ask("C1-1", page, b, never)).text.includes("已更新"));
  assert.ok(
    (
      await ask("城北商业和演示制造清仓复盘", undefined, many, never)
    ).text.includes("唯一")
  );
  const selected = await ask("演示制造清仓记录", undefined, many, never);
  assert.equal(cycle(await ask("这只从建仓到清仓", selected, many)).index, 1);
});
test("missing, short, unrelated, overlapping or changed monthly evidence does not authorize reconstruction", async () => {
  const current = await ask("清仓复盘");
  const changed = { ...a, revision: randomUUID() };
  await Promise.all(
    [
      asyncRange(changed, b),
      asyncRange(b),
      asyncRange(a, { ...b, revision: randomUUID() }),
    ].map(async (reader) => {
      const stale = await ask("T3", current, b, reader);
      assert.ok(stale.text.includes("已更新"));
      assert.equal(stale.review, undefined);
    })
  );
  const pairs: [StoredThsMonth[], string][] = [
    [[b], "缺少完整月报"],
    [[month("2025-12-20", [opening]), b], "缺少完整月报"],
    [[month(a.through, [other]), b], "未找到原股票账户"],
    [[month(a.through, [{ ...opening, currency: "USD" }]), b], "币种不一致"],
    [
      [
        month(a.through, [
          {
            ...opening,
            transactions: [{ ...fill(openDate, 10, 100), name: "错配标的" }],
          },
        ]),
        b,
      ],
      "不同名称",
    ],
    [
      [
        month(a.through, [
          { ...opening, cleared: [{ ...closed, closeDate: "2025-12-15" }] },
        ]),
        b,
      ],
      "重叠",
    ],
  ];
  await Promise.all(
    pairs.map(async ([months, reason]) => {
      const incomplete = await ask(
        "清仓复盘",
        undefined,
        b,
        asyncRange(...months)
      );
      assert.ok(incomplete.text.includes(reason), reason);
      assert.ok(!incomplete.text.includes("分摊成本"));
      assert.equal(incomplete.review, undefined);
    })
  );
});
test("known quantities stay separate when currency or costs are missing and unproven groupings are not split", async () => {
  const partial = await ask(
    "清仓复盘",
    undefined,
    b,
    asyncRange(month(a.through, [{ ...opening, currency: null }]), b)
  );
  assert.ok(
    partial.text.includes("缺少明确币种") && partial.text.includes("加仓 1 次")
  );
  assert.ok(!partial.text.includes("分摊成本"));
  assert.equal(partial.timeline?.items[2]?.phase, "减仓");
  assert.equal(partial.timeline?.items[2]?.after, "100");
  assert.ok(
    partial.timeline?.items.every(
      (item) =>
        item.currency === null &&
        item.basis === undefined &&
        item.realized === undefined
    )
  );
  await Promise.all(
    [undefined, 2].map(async (cycleCount) => {
      const grouped = month(b.through, [
        { ...closing, cleared: [{ ...closed, cycleCount }] },
      ]);
      const answer = await ask(
        "清仓复盘",
        undefined,
        grouped,
        cycleCount ? asyncRange(a, grouped) : never
      );
      assert.ok(answer.text.includes(cycleCount ? "汇总了 2 次" : "重新同步"));
      if (cycleCount) {
        assert.ok(answer.text.includes("归零次数"));
      }
      assert.equal(answer.timeline, undefined);
      assert.equal(answer.review, undefined);
    })
  );
});
test("same-month queries avoid range reads and paginate without claiming an order within a day", async () => {
  const rows = Array.from({ length: 8 }, () =>
    fill(closeDate, 12, 100, "卖出")
  );
  const same = month(b.through, [
    {
      ...closing,
      transactions: rows,
      cleared: [{ ...closed, openDate: closeDate }],
    },
  ]);
  const result = await ask("账户1的清仓复盘", undefined, same, never);
  assert.ok(
    result.text.includes("同日") &&
      result.text.includes("T6") &&
      !result.text.includes("T7")
  );
  assert.ok(!result.text.includes("分摊成本"));
  assert.equal(result.timeline?.count, 8);
  assert.ok(
    result.timeline?.items.every(
      (item) =>
        !(
          item.phase ||
          item.before ||
          item.after ||
          item.basis ||
          item.realized
        )
    )
  );
  const second = await ask("下一页", result, same, never);
  assert.ok(
    second.text.includes("T7") &&
      second.text.includes("T8") &&
      !second.text.includes("T1")
  );
  assert.ok(
    (await ask("下一页", second, same, never)).text.includes("最后一页")
  );
});

test("a T detail highlights the matching page and can return to it without resetting the cycle", async () => {
  const transactions = Array.from({ length: 8 }, (_, i) =>
    fill(`2026-01-0${i + 2}`, i < 4 ? 10 : 11, 10, i < 4 ? "买入" : "卖出")
  );
  const data = month(b.through, [
    {
      ...book,
      transactions,
      cleared: [
        {
          ...closed,
          openDate: "2026-01-02",
          closeDate: "2026-01-09",
          fee: "8",
          profit: "32",
        },
      ],
    },
  ]);
  const query = (q: string, prior?: ChatResponse) => ask(q, prior, data, never);
  const first = await query("清仓复盘");
  assert.equal(first.timeline?.items.length, 6);
  const detail = await query("T7", first);
  assert.ok(detail.review?.kind === "ths" && detail.review.cycle);
  assert.equal(detail.review.offset, 6);
  assert.equal(detail.timeline?.selected, "T7");
  assert.equal(detail.timeline?.offset, 6);
  assert.deepEqual(
    detail.timeline?.items.map(({ ref, phase, before, after, realized }) => [
      ref,
      phase,
      before,
      after,
      realized,
    ]),
    [
      ["T7", "减仓", "20", "10", "8.00"],
      ["T8", "清仓", "10", "0", "8.00"],
    ]
  );
  assert.ok(!detail.text.includes("T8"));
  const second = await query("返回时间线", detail);
  assert.equal(second.timeline?.selected, undefined);
  assert.equal(second.timeline?.offset, 6, second.text);
  assert.deepEqual(second.timeline?.items, detail.timeline?.items);
  assert.deepEqual((await query("上一页", second)).timeline, first.timeline);
  assert.deepEqual((await query("完整复盘", detail)).timeline, first.timeline);
  const legacy = { ...detail, review: { ...detail.review, offset: 0 } };
  assert.deepEqual(
    (await query("返回时间线", legacy)).timeline,
    second.timeline
  );
  const boundary = await query("上一页", first);
  assert.ok(boundary.text.includes("第一页"));
  assert.equal(boundary.timeline, undefined);
  assert.deepEqual(boundary.review, first.review);
});

test("a closing with no matching transactions has no timeline or fabricated figures", async () => {
  const empty = month(b.through, [
    {
      ...book,
      cleared: [{ ...closed, openDate: closeDate }],
    },
  ]);
  const result = await ask("清仓复盘", undefined, empty, never);
  assert.ok(result.text.includes("查到 0 条流水"));
  assert.equal(result.timeline, undefined);
});

test("monthly and range sale details navigate cycle pages independently of the source list page", async () => {
  const transactions = [
    fill("2026-01-01", 10, 140),
    ...Array.from({ length: 14 }, (_, i) =>
      fill(`2026-01-${String(i + 2).padStart(2, "0")}`, 11, 10, "卖出")
    ),
  ];
  const data = month(b.through, [
    {
      ...book,
      transactions,
      cleared: [
        { ...closed, openDate: "2026-01-01", fee: "15", profit: "125" },
      ],
    },
  ]);
  const query = (q: string, prior?: ChatResponse) => ask(q, prior, data, never);
  const monthly = await query("下一页", await query("交易流水"));
  const trade = await query("#1-8", monthly);
  const sale = await query("这笔卖出赚了多少", trade);
  assert.equal(sale.timeline?.selected, "T8", sale.text);
  assert.equal(sale.timeline?.offset, 6);
  const list = await query("下一页", await query("1月1日到1月15日的交易流水"));
  const selection = await query("L8", list);
  const window = await query("这笔卖出赚了多少", selection);
  assert.equal(window.timeline?.selected, "T8", window.text);
  assert.deepEqual(window.timeline, sale.timeline);
  const detail = await query("T14", window);
  assert.ok(
    detail.review?.kind === "ths" && detail.review.windowRows?.replay,
    detail.text
  );
  assert.equal(detail.review.windowRows.offset, 6);
  assert.equal(detail.review.windowRows.replay.offset, 12);
  assert.equal(detail.timeline?.selected, "T14");
  assert.deepEqual(
    detail.timeline?.items.map((item) => item.ref),
    ["T13", "T14", "T15"]
  );
  const tail = await query("返回时间线", detail);
  assert.equal(tail.timeline?.offset, 12, tail.text);
  assert.equal(tail.timeline?.selected, undefined);
  const previous = await query("上一页", tail);
  assert.deepEqual(
    previous.timeline,
    (await query("返回时间线", sale)).timeline
  );
  const original = await query("返回列表", previous);
  assert.deepEqual(original.review, list.review);
  assert.deepEqual(original.timeline, list.timeline);
});

function replayWithOpening(
  primary: ThsHistoryAccount,
  secondary: ThsHistoryAccount = other
) {
  const earlier = month(a.through, [secondary, primary]);
  return ask("清仓复盘", undefined, b, asyncRange(earlier, b));
}

const unassignedBuy = {
  ...fill("2025-12-10", 9, 100),
  symbol: null,
  name: null,
};
const codeGap = /缺少(?:证券)?代码|代码缺失/u;
const marketConflict = /市场/u;
const pricedCycle = /已实现盈亏\s*[+-]?\d|分摊成本\s*\d|T[1-9]\d*/u;

function expectBlockedCycle(answer: ChatResponse, reason: RegExp) {
  assert.match(answer.text, reason);
  assert.doesNotMatch(answer.text, pricedCycle);
  assert.equal(answer.timeline, undefined);
}

test("a nameless purchase on the second stock page cannot be silently excluded from a cross-year cycle", async () => {
  const firstPage = [
    ...opening.transactions,
    ...Array.from({ length: 100 - opening.transactions.length }, () => ({
      ...fill("2025-12-11", 8, 100),
      symbol: "600001",
      name: "另一只股票",
    })),
  ];
  await Promise.all(
    [null, "--"].map(async (code) => {
      const transactions = [...firstPage, { ...unassignedBuy, symbol: code }];
      assert.equal(transactions.length, 101);
      const result = await replayWithOpening({ ...opening, transactions });
      expectBlockedCycle(result, codeGap);
    })
  );
});

test("a day without trades inside the holding period can contradict the monthly market", async () => {
  const item = { symbol, name, type: "stock", market: "SZ", profit: "2" };
  const replay = (market: string) =>
    replayWithOpening({
      ...opening,
      attribution: {
        total: "2",
        items: [item],
        days: [
          {
            date: "2025-12-10",
            profit: "2",
            items: [{ ...item, market }],
          },
        ],
      },
    });
  expectBlockedCycle(await replay("HK"), marketConflict);
  assert.ok((await replay("SZ")).text.includes("已实现盈亏 396.00"));
});

test("unidentified cash, earlier purchases and purchases in a different account do not affect verified sales", async () => {
  const deposit = {
    ...unassignedBuy,
    operation: "银证转入",
    quantity: null,
    price: null,
    amount: "900",
    fee: null,
    cost: null,
  };
  const results = await Promise.all([
    replayWithOpening({
      ...opening,
      transactions: [...opening.transactions, deposit],
    }),
    replayWithOpening({
      ...opening,
      transactions: [
        ...opening.transactions,
        { ...unassignedBuy, date: "2025-12-02" },
      ],
    }),
    replayWithOpening(opening, {
      ...other,
      transactions: [...other.transactions, unassignedBuy],
    }),
  ]);
  for (const result of results) {
    assert.ok(result.text.includes("已实现盈亏 396.00"), result.text);
    assert.equal(result.timeline?.count, 4);
  }
});

test("calendar abbreviations cannot alter a cycle, but conflicting market evidence stops it", async () => {
  const calendar = (market: string) => ({
    total: "98765",
    days: [],
    items: [{ symbol, name: "演示", market, type: "stock", profit: "98765" }],
  });
  const anchor = month(b.through, [
    { ...closing, attribution: calendar("SZ") },
  ]);
  const result = await ask("清仓复盘", undefined, anchor);
  assert.ok(result.text.includes("已实现盈亏 396.00"));
  assert.ok(!result.text.includes("98765"));
  const earlier = month(a.through, [
    { ...opening, attribution: calendar("HK") },
  ]);
  const ambiguous = await ask(
    "清仓复盘",
    undefined,
    anchor,
    asyncRange(earlier, anchor)
  );
  assert.ok(ambiguous.text.includes("市场"));
  assert.equal(ambiguous.review, undefined);
});

test("window and replay filters retain the list kind and reject conflicting T directions", async () => {
  const sales = await ask(
    "2026年1月9日和2026年1月15日的卖出流水",
    undefined,
    b,
    never
  );
  const earlier = await ask("只看前期", sales, b, never);
  assert.equal(pairedRows(earlier).operation, "卖出");
  const full = await ask("L1 完整复盘", earlier);
  assert.equal(pairedRows(full).replay?.step, undefined);
  assert.ok(full.text.includes("费用合计 4.00"), full.text);
  const step = await ask("T3 这笔卖出后还剩多少股？", full);
  assert.equal(pairedRows(step).replay?.step, 3);
  assert.ok(step.text.includes("持仓数量"), step.text);
  const mismatch = await ask("T3 买入金额", full);
  assert.doesNotMatch(mismatch.text, hidden);
  assert.ok(!mismatch.text.includes("原流水金额"), mismatch.text);
  const records = await ask("同期清仓记录", sales, b, never);
  const empty = await ask("只看前期", records, b, never);
  assert.equal(pairedRows(empty).kind, "cleared");
  assert.deepEqual(pairedRows(empty).choices, []);
  const later = await ask("只看后期", empty, b, never);
  assert.equal(pairedRows(later).kind, "cleared");
  assert.deepEqual(pairedRows(later).choices, [1]);
});

function multiMonth() {
  const first = month(a.through, [
    other,
    { ...book, transactions: [fill(openDate, 10, 100)] },
  ]);
  const last = month(b.through, [
    {
      ...book,
      transactions: [
        fill(closeDate, 19, 50, "卖出"),
        fill("2026-01-12", 20, 50, "买入", "重新建仓"),
        fill("2026-01-09", 8, 100, "卖出"),
        fill("2026-01-08", 14, 100, "卖出", "兑现部分收益"),
        fill("2026-01-07", 12, 100),
        fill("2026-01-06", 10, 100),
        fill("2026-01-02", 12, 100, "卖出"),
      ],
      cleared: [
        {
          ...closed,
          cycleCount: 3,
          profit: "142",
          fee: "8",
          buyPrice: null,
          sellPrice: null,
        },
      ],
    },
  ]);
  return { first, last };
}

test("a grouped closing splits only on verified flats and retains global trade numbers across pages", async () => {
  const { first, last } = multiMonth();
  const query = (q: string, prior?: ChatResponse) =>
    ask(q, prior, last, asyncRange(first, last));
  const result = await query("清仓复盘");
  assert.equal(result.timeline?.cycleCount, 3, result.text);
  assert.deepEqual(
    result.timeline.items.map((r) => [
      r.ref,
      r.cycleNumber,
      r.phase,
      r.realized,
    ]),
    [
      ["T1", 1, "建仓", undefined],
      ["T2", 1, "清仓", "198.00"],
      ["T3", 2, "建仓", undefined],
      ["T4", 2, "加仓", undefined],
      ["T5", 2, "减仓", "298.00"],
      ["T6", 2, "清仓", "-302.00"],
    ]
  );
  assert.ok(
    result.text.includes("加仓 1 次") && result.text.includes("减仓 1 次"),
    result.text
  );
  assert.ok(result.text.includes("已实现盈亏 142.00"), result.text);
  assert.ok(
    result.text.includes("第 1 次") && result.text.includes("盈亏 198.00"),
    result.text
  );
  assert.ok(
    result.text.includes("第 2 次") && result.text.includes("盈亏 -4.00"),
    result.text
  );
  const page2 = await query("下一页", result);
  assert.equal(page2.timeline?.offset, 6);
  assert.deepEqual(
    page2.timeline.items.map((r) => [
      r.ref,
      r.cycleNumber,
      r.basis,
      r.realized,
    ]),
    [
      ["T7", 3, "1001.00", undefined],
      ["T8", 3, "1001.00", "-52.00"],
    ]
  );
  const sale = await query("T8", page2);
  assert.equal(sale.timeline?.selected, "T8");
  assert.ok(
    sale.text.includes("第 3 次") &&
      sale.text.includes("原月报 2026-01 · 流水 #1-1"),
    sale.text
  );
  assert.deepEqual((await query("返回时间线", sale)).timeline, page2.timeline);
  assert.deepEqual((await query("上一页", page2)).timeline, result.timeline);
  const latest = await query("最近一次清仓的交易时间线");
  assert.equal(latest.timeline?.offset, 6, latest.text);
  assert.equal(cycle(latest).cycleNumber, 3);
  const again = await query("这次一共赚了多少", latest);
  assert.equal(cycle(again).cycleNumber, 3, again.text);
  assert.ok(again.text.includes("盈亏 -52.00"));
  const entire = await query(
    "帮我复盘一下演示制造，从第一次买入到最后清仓，我一共操作了多少次？"
  );
  assert.equal(entire.timeline?.offset, 0, entire.text);
  assert.ok(entire.text.includes("8 条流水"));
  const reduction = await query("第一次减仓赚了多少", latest);
  assert.ok(
    !(reduction.timeline || reduction.text.includes("198.00")),
    reduction.text
  );
  const second = await query("第2次清仓", sale);
  assert.equal(cycle(second).cycleNumber, 2);
  assert.equal(second.timeline?.offset, 0);
  assert.ok(
    !second.text.includes("T1　") && second.text.includes("T3　"),
    second.text
  );
  assert.ok(
    second.text.includes("盈亏 -4.00") && !second.text.includes("第 1 次"),
    second.text
  );
  assert.equal(cycle(await query("费用呢", second)).cycleNumber, 2);
  assert.equal(cycle(await query("第三次赚了多少", second)).cycleNumber, 3);
  assert.equal(cycle(await query("完整复盘", second)).cycleNumber, undefined);
  const invalid = await query("第4次清仓", second);
  assert.deepEqual(invalid.review, second.review);
  assert.ok(
    !(invalid.timeline || invalid.text.includes("盈亏 142")),
    invalid.text
  );
  const changed = await ask(
    "第3次清仓",
    second,
    last,
    asyncRange({ ...first, revision: randomUUID() }, last)
  );
  assert.ok(changed.text.includes("已更新") && !changed.review, changed.text);
});

test("single and paired windows locate the correct cycle for D, L, and T follow-ups", async () => {
  const { first, last } = multiMonth();
  const range: ReadThsRange = async (start, end) =>
    [first, last].filter((m) => m.month >= start && m.month <= end);
  const query = (q: string, prior?: ChatResponse) => ask(q, prior, last, range);
  await Promise.all(
    ["2026年1月2日到2026年1月15日", "2026年1月9日和2026年1月15日"].map(
      async (dates) => {
        const list = await query(`${dates}的清仓记录`);
        assert.ok(
          list.text.includes("D1") && list.text.includes("汇总 3 次"),
          list.text
        );
        const all = await query("D1", list);
        assert.equal(all.timeline?.cycleCount, 3, all.text);
        assert.ok(
          all.text.includes("第 1 次") && all.text.includes("第 2 次"),
          all.text
        );
        const third = await query("第3次清仓", all);
        assert.equal(third.timeline?.offset, 6, third.text);
        assert.ok(
          third.review?.kind === "ths" &&
            third.review.windowRows?.replay?.cycleNumber === 3,
          third.text
        );
        const fees = await query("费用呢", third);
        const again = await query("这次一共赚了多少", third);
        assert.equal(again.timeline?.offset, 6, again.text);
        assert.ok(again.text.includes("盈亏 -52.00"));
        const compare = "2026年1月9日和2026年1月15日哪些股票扭亏为盈？";
        const fresh = await query(compare);
        assert.ok(!fresh.text.includes("未能确认要查看的记录"), fresh.text);
        assert.deepEqual(await query(compare, third), fresh);
        assert.ok(
          fees.text.includes("第 3 次") && fees.text.includes("复算费用 2.00"),
          fees.text
        );
        assert.ok(!(await query("第9次清仓", third)).timeline);
        assert.deepEqual((await query("返回列表", third)).review, list.review);
        const sale = await query("T5", third);
        assert.equal(sale.timeline?.selected, "T5", sale.text);
        assert.ok(
          sale.text.includes("第 2 次") &&
            sale.text.includes("盈亏 -4.00") &&
            sale.text.includes("已实现盈亏 298.00"),
          sale.text
        );
        assert.equal((await query("返回时间线", sale)).timeline?.offset, 0);
        const trades = await query(`${dates}的卖出流水`);
        const check = await query("L2 这笔卖出赚了多少", trades);
        const total = await query("L2 这笔卖出一共赚了多少", trades);
        assert.equal(total.timeline?.selected, "T6", total.text);
        assert.equal(check.timeline?.selected, "T6", check.text);
        assert.ok(
          check.text.includes("第 2 次") &&
            check.text.includes("已实现盈亏 -302.00"),
          check.text
        );
        const stale = await ask("第二次清仓", third, last, async (start, end) =>
          (await range(start, end)).map((m) =>
            m.month === first.month ? { ...m, revision: randomUUID() } : m
          )
        );
        assert.ok(
          stale.text.includes("已更新") && !stale.timeline && !stale.review,
          stale.text
        );
      }
    )
  );
});

const uncheckedPnl = /分摊成本|盈亏 198|盈亏 -52|盈亏 -4|复算费用/u;
const unpricedReason = /缺少明确币种|核对不一致/u;
test("a grouped clearing can trace quantities without pricing any segment when reconciliation fails", async () => {
  const { first, last } = multiMonth();
  const [, priorBook] = first.accounts;
  const [lastBook] = last.accounts;
  const clearing = lastBook?.cleared?.[0];
  assert.ok(priorBook && lastBook && clearing);
  await Promise.all(
    (
      [
        [month(a.through, [{ ...priorBook, currency: null }]), last],
        [
          first,
          month(b.through, [
            { ...lastBook, cleared: [{ ...clearing, profit: "92" }] },
          ]),
        ],
        [
          first,
          month(b.through, [
            { ...lastBook, cleared: [{ ...clearing, fee: "9" }] },
          ]),
        ],
      ] as const
    ).map(async ([early, late]) => {
      const query = (q: string, prior?: ChatResponse) =>
        ask(q, prior, late, asyncRange(early, late));
      const all = await query("清仓复盘");
      const results = await Promise.all([
        all,
        query("T2", all),
        query("第3次清仓", all),
      ]);
      for (const result of results) {
        assert.equal(result.timeline?.cycleCount, 3, result.text);
        assert.ok(
          result.timeline.items.every(
            (r) => r.phase && r.cycleNumber && !r.realized && !r.basis
          )
        );
        assert.doesNotMatch(result.text, uncheckedPnl);
        assert.match(result.text, unpricedReason);
      }
    })
  );
  const sameDay = month(b.through, [
    {
      ...lastBook,
      transactions: lastBook.transactions.map((r, i) =>
        i === 1 ? { ...r, date: closeDate } : r
      ),
    },
  ]);
  const rejected = await ask(
    "清仓复盘",
    undefined,
    sameDay,
    asyncRange(first, sameDay)
  );
  assert.ok(
    rejected.text.includes("同日") && rejected.text.includes("汇总了 3 次"),
    rejected.text
  );
  assert.ok(!(rejected.review || rejected.timeline));
});
