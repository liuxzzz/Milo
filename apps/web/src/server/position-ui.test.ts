import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  conversationTurnSchema,
  type ReviewPositionChart,
  reviewPositionChartSchema,
} from "@milo/contracts";
import { allocationMode } from "../components/assistant-ui/history-ui";
import {
  type PositionData,
  positionBar,
  positionNumber,
  positionScales,
  positionTarget,
  signedQuantity,
  tradeMix,
} from "../components/assistant-ui/position-ui";
import { bindReviewAction } from "../components/assistant-ui/review-action";
import { chatPayload } from "../lib/chat-context";

const month = "2026-12";
const revision = randomUUID();
const snapshotAt = "2026-12-08T08:00:00Z";
const base = { kind: "ths", month, revision, asset: "stock" } as const;
const period = { start: "2026-12-01", end: "2026-12-04", versions: [revision] };
const later = { ...period, start: "2026-12-05", end: "2026-12-08" };
const stock = { account: 2, symbol: "S1" };
const opening = {
  quantity: "10",
  marketValue: "100",
  currency: "CNY",
  accountCurrency: "CNY",
  totalAsset: "1000",
  weightPercent: "10",
};
const closing = {
  ...opening,
  quantity: "20",
  marketValue: "300",
  totalAsset: "2000",
  weightPercent: "15",
};
const full: PositionData = {
  trades: 2,
  bought: "12",
  sold: "2",
  net: "10",
  reconciled: true,
  opening,
  closing,
  weightChange: "5",
  weightEffects: {
    quantityEffect: "10",
    unitValueEffect: "10",
    assetEffect: "-15",
  },
  valuation: { change: "200", quantityEffect: "100", unitValueEffect: "100" },
  steps: [
    { date: period.start, action: "加仓", before: "10", after: "22" },
    { date: period.end, action: "减仓", before: "22", after: "20" },
  ],
};
const unverified: PositionData = {
  ...full,
  reconciled: false,
  opening: null,
  closing: null,
  weightChange: null,
  weightEffects: null,
  valuation: null,
  steps: [],
};
const item = {
  ...stock,
  label: "合成股票",
  start: period.start,
  end: period.end,
  data: full,
};
const detail: ReviewPositionChart = {
  kind: "detail",
  offset: 0,
  count: 1,
  canReturn: false,
  snapshotAt,
  items: [item],
};
const pair: ReviewPositionChart = {
  ...detail,
  kind: "comparison",
  count: 2,
  items: [
    item,
    {
      ...item,
      start: later.start,
      end: later.end,
      data: {
        ...full,
        bought: "30",
        sold: "40",
        net: "-10",
        opening: closing,
        closing: opening,
        weightChange: "-5",
        weightEffects: {
          quantityEffect: "-7.5",
          unitValueEffect: "-2.5",
          assetEffect: "5",
        },
        valuation: {
          change: "-200",
          quantityEffect: "-150",
          unitValueEffect: "-50",
        },
        steps: [],
      },
    },
  ],
};
function answer(
  chart: ReviewPositionChart,
  review: ConversationTurn["review"]
) {
  return conversationTurnSchema.parse({
    id: randomUUID(),
    question: "仓位变化图",
    answer: "记录",
    local: true,
    historyMonth: month,
    positionChart: chart,
    review,
  });
}
function page(offset: number) {
  const choices = offset ? [6] : [1, 2, 3, 4, 5];
  return answer(
    {
      kind: "list",
      snapshotAt,
      offset,
      count: 6,
      canReturn: false,
      items: choices.map((n) => ({
        ...item,
        symbol: `S${n}`,
        ref: `P${n}`,
        data: n === 1 ? { ...full, steps: [] } : unverified,
      })),
    },
    {
      ...base,
      view: "positions",
      period,
      position: { snapshotAt, choices },
      offset,
    }
  );
}
const list = page(0);
const one = {
  ...base,
  ...stock,
  view: "positions",
  period,
  position: { snapshotAt, choices: [] },
} satisfies ConversationTurn["review"];
const comparison = answer(pair, {
  ...base,
  ...stock,
  view: "comparison",
  comparison: {
    earlier: period,
    later,
    choices: [],
    filter: "all",
    snapshotAt,
  },
});

test("a list compares only weight changes, and never compares share counts across securities", () => {
  assert.ok(list.positionChart);
  const { weight, quantity, money } = positionScales(list.positionChart);
  assert.equal(weight.toString(), "5");
  assert.equal(quantity, null);
  assert.equal(money.size, 0);
  assert.equal(
    tradeMix({ ...unverified, bought: "1.00000000", sold: "3" }),
    "25%"
  );
  assert.equal(tradeMix({ ...unverified, bought: "0", sold: "1" }), "0%");
  assert.equal(tradeMix({ ...unverified, bought: "0", sold: "0" }), null);
  assert.equal(tradeMix({ ...unverified, sold: null, net: null }), null);
});

test("both periods use symmetric bars around zero and one scale per unit, including opposing effects", () => {
  const { weight, quantity, money } = positionScales(pair);
  assert.equal(weight.toString(), "15");
  assert.equal(quantity?.toString(), "40");
  assert.equal(money.get("CNY")?.toString(), "200");
  assert.deepEqual(positionBar("-15", weight), {
    width: "50%",
    negative: true,
  });
  assert.deepEqual(positionBar("7.5", weight), {
    width: "25%",
    negative: false,
  });
  assert.deepEqual(positionBar("0", weight), { width: "0%", negative: false });
  const foreign = reviewPositionChartSchema.parse({
    ...pair,
    items: [
      item,
      {
        ...item,
        start: later.start,
        end: later.end,
        data: {
          ...full,
          steps: [],
          opening: { ...opening, currency: "HKD", accountCurrency: "HKD" },
          closing: {
            ...closing,
            currency: "HKD",
            accountCurrency: "HKD",
            marketValue: "400",
            weightPercent: "20",
          },
          valuation: {
            change: "300",
            quantityEffect: "100",
            unitValueEffect: "200",
          },
          weightChange: "10",
          weightEffects: {
            quantityEffect: "10",
            unitValueEffect: "20",
            assetEffect: "-20",
          },
        },
      },
    ],
  });
  const split = positionScales(foreign);
  assert.equal(split.money.get("CNY")?.toString(), "200");
  assert.equal(split.money.get("HKD")?.toString(), "300");
});

test("raw quantity precision, small signed changes and missing evidence survive formatting", () => {
  assert.equal(signedQuantity(null), "未核实");
  assert.equal(signedQuantity("0"), "0");
  assert.equal(signedQuantity("90.04000"), "+90.04000");
  assert.equal(signedQuantity("-1e-32"), "-1e-32");
  assert.equal(
    positionNumber("999999999999999999.666", true),
    "+999999999999999999.67"
  );
  assert.equal(positionNumber("0", true), "0.00");
  assert.equal(positionNumber("0.001", true), "增加不足 0.01");
  assert.equal(positionNumber("-1e-40", true), "减少不足 0.01");
  assert.equal(positionNumber("-0.005", true), "-0.01");
  const missing = reviewPositionChartSchema.parse({
    ...detail,
    snapshotAt: null,
    items: [{ ...item, data: unverified }],
  });
  assert.equal(positionScales(missing).weight.toString(), "0");
  assert.equal(positionScales(missing).money.size, 0);
  assert.deepEqual(positionBar("0", positionScales(missing).weight), {
    width: "0%",
    negative: false,
  });
  for (const added of [
    { steps: full.steps },
    { weightChange: "3" },
    { valuation: full.valuation },
  ]) {
    assert.equal(
      reviewPositionChartSchema.safeParse({
        ...missing,
        items: [{ ...item, data: { ...unverified, ...added } }],
      }).success,
      false
    );
  }
});

test("only a visible P number or a valid page action can continue a position list", () => {
  const first = positionTarget(list, month, false);
  assert.equal(first?.messageId, `${list.id}-answer`);
  for (const question of ["P1", "P5", "下一页"]) {
    assert.deepEqual(first?.request(question), {
      question,
      local: true,
      historyMonth: month,
      answer: null,
    });
  }
  for (const value of [
    "P6",
    "上一页",
    "返回仓位图",
    "P1 交易流水",
    "这只股票的交易流水",
  ]) {
    assert.equal(first?.request(value), null);
  }
  const last = positionTarget(page(5), month, false);
  assert.equal(last?.request("P6")?.question, "P6");
  assert.equal(last?.request("上一页")?.question, "上一页");
  assert.equal(last?.request("下一页"), null);
  assert.equal(last?.request("P1"), null);
});

test("direct detail, list drill-down and comparison questions preserve only their own scope", () => {
  const direct = positionTarget(answer(detail, one), month, false);
  const back = answer(
    { ...detail, canReturn: true },
    {
      ...one,
      position: {
        ...one.position,
        origin: { offset: 0, selected: 1, choices: [1, 2, 3, 4, 5] },
      },
    }
  );
  assert.equal(direct?.request("返回仓位图"), null);
  const choices = ["这只股票的收益归因", "这只股票的交易流水", "返回仓位图"];
  const calls: string[] = [];
  const follow = bindReviewAction(
    positionTarget(back, month, false),
    (turn, after) => {
      assert.equal(after, back.id);
      assert.equal(turn.historyMonth, month);
      assert.equal(turn.local, true);
      calls.push(turn.question);
    }
  );
  assert.ok(follow);
  for (const value of [...choices, "这只股票的两期盈亏", "P2"]) {
    follow.ask(value);
  }
  assert.deepEqual(calls, choices);
  const both = positionTarget(comparison, month, false);
  for (const q of ["这只股票的同期交易流水", "这只股票的两期盈亏"]) {
    assert.equal(both?.request(q)?.question, q);
  }
  for (const choice of choices) {
    assert.equal(both?.request(choice), null);
  }
});

test("stale modes and blocked requests stay read-only, and chart data never enters chat payloads", () => {
  for (const other of [null, allocationMode, "2026-11"]) {
    assert.equal(positionTarget(list, other, false), null);
  }
  assert.equal(positionTarget(undefined, month, false), null);
  assert.equal(positionTarget(list, month, true), null);
  assert.equal(positionTarget({ ...list, answer: null }, month, false), null);
  assert.equal(
    positionTarget({ ...list, positionChart: undefined }, month, false),
    null
  );
  assert.equal(
    positionTarget({ ...list, review: comparison.review }, month, false),
    null
  );
  const next = positionTarget(list, month, false)?.request("P1");
  assert.ok(next);
  const request = chatPayload([list, { ...next, id: randomUUID() }]);
  assert.deepEqual(JSON.parse(request.body), {
    local: true,
    historyMonth: month,
    review: list.review,
    messages: [{ role: "user", content: "P1" }],
  });
  const remote = chatPayload([
    list,
    { id: randomUUID(), holdingsOnly: true, question: "持仓", answer: null },
  ]);
  assert.deepEqual(JSON.parse(remote.body), {
    holdingsOnly: true,
    messages: [{ role: "user", content: "持仓" }],
  });
});
