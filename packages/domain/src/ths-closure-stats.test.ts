import assert from "node:assert/strict";
import test from "node:test";
import { compareThsClosures } from "./ths-closure-stats.js";

type Group = Parameters<typeof compareThsClosures>[0][number];
type Trade = Group["rows"][number];
const identity = { symbol: "000123", name: "private-security" };
const hidden = /private|000123|987654321/u;
const cutoff = "2024-04-30";

function trade(
  date: string,
  operation: string,
  price: string,
  fee = "0.1",
  quantity = "1",
  amount = price
): Trade {
  return {
    ...identity,
    date,
    operation,
    price,
    fee,
    quantity,
    amount,
    cost: "987654321",
    note: "private-note",
  };
}
function group(
  rows: Trade[],
  profit: string,
  fee: string,
  cycleCount = 1
): Group {
  const [open] = rows;
  const close = rows.at(-1);
  assert.ok(open && close);
  return {
    rows,
    currency: "CNY",
    closing: {
      ...identity,
      openDate: open.date,
      closeDate: close.date,
      profit,
      fee,
      buyPrice: null,
      sellPrice: null,
      cycleCount,
      note: "private-note",
    },
  };
}

const oldest = group(
  [trade("2024-01-02", "买入", "10"), trade("2024-01-04", "卖出", "10.2")],
  "0",
  "0.2"
);
const grouped = group(
  [
    trade("2024-02-28", "股票买入", "10", "0.1", "2", "-20.1"),
    trade("2024-03-01", "普通卖出", "11", "0.1", "2", "21.9"),
    trade("2024-03-04", "买入", "10", "0.1", "2", "20"),
    trade("2024-03-05", "卖出", "9"),
    trade("2024-03-06", "证券买入", "7"),
    trade("2024-03-08", "卖出成交", "8", "0.2", "2", "16"),
  ],
  "-0.7",
  "0.7",
  2
);
const latest = group(
  [
    trade("2024-04-01", "买入", "10", "0.2"),
    trade("2024-04-12", "卖出", "13", "0.2"),
  ],
  "2.6",
  "0.4"
);
const sources = [grouped, oldest, latest];

function run(groups = sources, limit = 6, through = cutoff) {
  const original = structuredClone(groups);
  const result = compareThsClosures(groups, limit, through);
  assert.deepEqual(groups, original);
  assert.doesNotMatch(JSON.stringify(result), hidden);
  return result;
}
function valid(groups = sources, limit = 6, through = cutoff) {
  const result = run(groups, limit, through);
  if (typeof result === "string") {
    assert.fail(result);
  }
  return result;
}
function reject(groups = sources, limit = 6, through = cutoff) {
  const reason = run(groups, limit, through);
  assert.ok(typeof reason === "string" && reason.length > 0);
  return reason;
}
function changed(source: Group, patch: Partial<Group["closing"]>): Group {
  return { ...source, closing: { ...source.closing, ...patch } };
}
function changeRow(source: Group, index: number, patch: Partial<Trade>): Group {
  const rows = source.rows.map((row, i) =>
    i === index ? { ...row, ...patch } : row
  );
  return { ...source, rows };
}

test("sort actual liquidations, preserving source group, local cycle and original T numbers", () => {
  const { currency, items, stats } = valid();
  assert.equal(currency, "CNY");
  assert.deepEqual(
    items.map((item) => [
      item.group,
      item.cycleNumber,
      item.first,
      item.last,
      item.openDate,
      item.closeDate,
      item.days,
      item.buys,
      item.sells,
      item.profit?.toString(),
      item.fee?.toString(),
    ]),
    [
      [2, 1, 1, 2, "2024-04-01", "2024-04-12", 11, 1, 1, "2.6", "0.4"],
      [0, 2, 3, 6, "2024-03-04", "2024-03-08", 4, 2, 2, "-2.5", "0.5"],
      [0, 1, 1, 2, "2024-02-28", "2024-03-01", 2, 1, 1, "1.8", "0.2"],
      [1, 1, 1, 2, "2024-01-02", "2024-01-04", 2, 1, 1, "0", "0.2"],
    ]
  );
  assert.ok(items.every((item) => !item.reason));
  assert.ok(stats);
  assert.deepEqual([stats.wins, stats.losses, stats.flat], [2, 1, 1]);
  assert.ok(stats.profit.eq("1.9") && stats.fees.eq("1.3"));
  assert.ok(stats.profitChange.eq("5.1") && stats.feeChange.eq("-0.1"));
});

test("cutoff is inclusive inside a multi-cycle record, limit applies to cycles, not rows", () => {
  const pair = valid(sources, 2);
  assert.equal(pair.items.length, 2);
  assert.ok(pair.stats?.profit.eq("0.1") && pair.stats.fees.eq("0.9"));
  const sameGroup = valid(sources, 2, "2024-03-08");
  assert.deepEqual(
    sameGroup.items.map((item) => item.cycleNumber),
    [2, 1]
  );
  assert.ok(sameGroup.stats?.profitChange.eq("-4.3"));
  assert.ok(sameGroup.stats?.feeChange.eq("0.3"));
  const inside = valid(sources, 2, "2024-03-01");
  assert.deepEqual(
    inside.items.map((item) => item.closeDate),
    ["2024-03-01", "2024-01-04"]
  );
  assert.ok(inside.stats?.profit.eq("1.8"));
  assert.deepEqual(valid(sources, 2, "2024-03-07"), inside);
  const single = valid(sources, 2, "2024-02-29");
  assert.equal(single.items.length, 1);
  assert.ok(single.items[0]?.profit?.eq(0));
  assert.equal(single.stats, null);
  assert.deepEqual(valid(sources, 2, "2024-01-01"), {
    items: [],
    currency: null,
    stats: null,
  });
  assert.deepEqual(valid([]), { items: [], currency: null, stats: null });
});

test("the latest six of seven round trips retain their original cycle numbers", () => {
  const rows = Array.from({ length: 14 }, (_, i) =>
    trade(
      `2024-02-${String(i + 1).padStart(2, "0")}`,
      i % 2 ? "卖出" : "买入",
      "10",
      "0"
    )
  );
  const result = valid([group(rows, "0", "0", 7)]);
  assert.deepEqual(
    result.items.map((item) => item.cycleNumber),
    [7, 6, 5, 4, 3, 2]
  );
  assert.equal(result.stats?.flat, 6);
});

test("a failed amount check leaves the entire group unpriced and never substitutes older cycles", () => {
  for (const source of [
    changed(grouped, { profit: "-0.8" }),
    changed(grouped, { fee: null }),
    changeRow(grouped, 0, { amount: null }),
    changeRow(grouped, 5, { price: null }),
    changeRow(grouped, 3, { fee: "-1" }),
  ]) {
    const inputs = [oldest, source, latest];
    const result = valid(inputs, 2);
    assert.equal(result.stats, null);
    assert.ok(result.items[0]?.profit?.eq("2.6"));
    const [, recent] = result.items;
    assert.ok(recent?.reason);
    assert.equal(recent.group, 1);
    assert.equal(recent.cycleNumber, 2);
    assert.equal(recent.profit, null);
    assert.equal(recent.fee, null);
    assert.equal(recent.buys, 2);
    assert.equal(recent.sells, 2);
    const early = valid(inputs, 2, "2024-03-01");
    assert.equal(early.items[0]?.profit, null);
    assert.equal(early.stats, null);
    assert.equal(valid(inputs).stats, null);
  }
  const missing = changed(latest, { profit: null });
  const first = valid([missing, grouped, oldest], 2);
  assert.equal(first.items[0]?.profit, null);
  assert.ok(first.items[1]?.profit?.eq("-2.5"));
  assert.equal(first.stats, null);
  assert.deepEqual(
    valid([grouped, changed(oldest, { fee: null }), latest], 2),
    valid(sources, 2)
  );
});

test("unknown or unrecognized currency permits quantities only, conflicting known currencies reject", () => {
  for (const currency of [null, "  ", "XXX", "XYZ", "uſd"]) {
    const source = { ...grouped, currency };
    const result = valid([source]);
    assert.equal(result.currency, null);
    assert.equal(result.stats, null);
    assert.equal(result.items.length, 2);
    assert.ok(
      result.items.every(
        (item) =>
          item.reason?.includes("币种") &&
          item.fee === null &&
          item.profit === null
      )
    );
    const mixed = valid([oldest, source]);
    assert.equal(mixed.currency, "CNY");
    assert.ok(mixed.items.at(-1)?.profit?.isZero());
    assert.equal(mixed.stats, null);
  }
  assert.deepEqual(
    valid([{ ...grouped, currency: " cNy " }, oldest, latest]),
    valid()
  );
  assert.ok(reject([oldest, { ...grouped, currency: "HKD" }]).includes("币种"));
});

test("reject impossible limits, dates and missing counts even when quantities look flat", () => {
  for (const limit of [
    0,
    1,
    1.99,
    2.5,
    7,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    reject(sources, limit);
  }
  for (const through of [
    "",
    "2024-02-30",
    "2024-00-01",
    "2024-03-1",
    "2024-01-01T00:00:00Z",
  ]) {
    reject(sources, 2, through);
  }
  const legacy = structuredClone(oldest);
  Reflect.deleteProperty(legacy.closing, "cycleCount");
  assert.ok(reject([legacy]).includes("清仓次数"));
  for (const cycleCount of [-1, 0, 1, 1.5, 3, Number.NaN]) {
    reject([changed(grouped, { cycleCount })]);
  }
});

test("reject conflicting names or codes and overlapping original groups, including same-day reopening", () => {
  for (const symbol of [null, "  ", "000999"]) {
    reject([oldest, changed(grouped, { symbol })]);
    reject([oldest, changeRow(grouped, 3, { symbol })]);
  }
  const renamed = { name: "private-renamed" };
  reject([oldest, changed(grouped, renamed)]);
  reject([oldest, changeRow(grouped, 2, renamed)]);
  assert.deepEqual(
    valid([
      changed(grouped, { name: null }),
      oldest,
      changeRow(latest, 0, { name: null }),
    ]),
    valid()
  );
  for (const open of ["2024-03-01", "2024-03-02", "2024-03-08"]) {
    const overlap = changeRow(changed(latest, { openDate: open }), 0, {
      date: open,
    });
    assert.ok(reject([grouped, overlap]).includes("重叠"));
  }
  reject([grouped, grouped]);
});

test("unverifiable quantity, dates or execution order cannot be bypassed by a prior complete group", () => {
  for (const source of [
    changed(grouped, { closeDate: "2024-03-09" }),
    changed(grouped, { openDate: "2024-02-26" }),
    changeRow(grouped, 2, { date: "2024-03-01" }),
    changeRow(grouped, 3, { date: "2024-02-30" }),
    changeRow(grouped, 4, { date: "2024-03-02" }),
    changeRow(grouped, 3, { operation: "分红" }),
    changeRow(grouped, 3, { quantity: "3" }),
    changeRow(grouped, 5, { quantity: "1" }),
    changeRow(grouped, 2, { quantity: null }),
    { ...grouped, rows: [] },
  ]) {
    reject([oldest, source, latest], 2);
    reject([oldest, { ...source, currency: null }], 2);
  }
});

test("sub-cent wins and losses survive cancellation with amounts above default Decimal precision", () => {
  const large = "900719925474099300000";
  const gain = group(
    [
      trade("2024-02-01", "买入", "1", "0"),
      trade("2024-02-02", "卖出", large, "0"),
    ],
    "900719925474099299999",
    "0"
  );
  const loss = group(
    [
      trade("2024-02-05", "买入", large, "0"),
      trade("2024-02-06", "卖出", "1", "0.001"),
    ],
    "-900719925474099299999",
    "0"
  );
  const small = group(
    [
      trade("2024-03-01", "买入", "1", "0"),
      trade("2024-03-02", "卖出", "1", "0.004"),
      trade("2024-03-03", "买入", "1", "0"),
      trade("2024-03-04", "卖出", "1.003", "0"),
    ],
    "0",
    "0",
    2
  );
  const { stats } = valid([gain, loss, small]);
  assert.ok(stats);
  assert.deepEqual([stats.wins, stats.losses, stats.flat], [2, 2, 0]);
  assert.ok(stats.profit.eq("-0.002") && stats.fees.eq("0.005"));
  assert.ok(stats.profitChange.eq("0.007") && stats.feeChange.eq("-0.004"));
  const big = valid([gain, loss]);
  assert.ok(big.stats?.profitChange.eq("-1801439850948198599998.001"));
});
