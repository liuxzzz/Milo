import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  conversationTurnSchema,
  type HoldingFilings,
  holdingFilingsSchema,
  mandateQuestionHeaders,
} from "@milo/contracts";
import { allocationAction } from "../components/assistant-ui/allocation-ui";
import {
  allocationMode,
  chatScope,
  historyLabel,
} from "../components/assistant-ui/history-ui";
import {
  holdingMandateContext,
  saveHoldingMandate,
} from "../components/assistant-ui/holding-filings-ui";
import { chatPayload } from "../lib/chat-context";

const importedAt = "2026-12-01T12:00:00Z";
const issuer = { source: "smic", issuerId: "688981" } as const;
const company = {
  issuer,
  symbols: ["688981", "00981"],
  count: 3,
  active: 2,
  paused: 1,
  stopped: 1,
  pending: 1,
  latestOn: "2026-11-27",
};
const overview: HoldingFilings = {
  importedAt,
  items: [
    company,
    {
      ...company,
      issuer: { source: "sec", issuerId: "0001045810" },
      count: 1,
      symbols: ["NVDA"],
    },
  ],
  funds: 1,
  unmatched: 1,
  incomplete: 1,
  secConfigured: false,
};
const thesis = {
  ...issuer,
  id: randomUUID(),
  revision: 2,
  createdAt: importedAt,
  rationale: "私人理由",
  reviewQuestion: "私人问题",
};
const finding = {
  source: "smic",
  accession: "smic-2026q3-1234abcd1234abcd",
  form: "季度业绩公告",
  filedOn: "2026-11-27",
  url: "https://smic.cdn.shwebspace.com/uploads/fixture.pdf",
  title: "合成披露",
  summary: "公告第 8 页 [外部文本](https://fixture.invalid/)",
  thesisAtReview: {
    ...thesis,
    id: randomUUID(),
    revision: 1,
    rationale: "收录时的理由",
  },
  latestDecision: {
    id: randomUUID(),
    createdAt: importedAt,
    assessment: "keep",
    note: "个人判断",
    followUpQuestion: "下次复查",
  },
  priorDecision: null,
  followUpSummary: null,
  questionAtReview: "收录时的问题",
} as const;
const records = (["active", "active", "paused", "stopped"] as const).map(
  (status, i) => ({
    id: randomUUID(),
    question: `私人委托 ${i + 1}`,
    cadence: "weekly" as const,
    status,
    checkedAt: importedAt,
    lastCheckFailed: false,
    finding:
      [finding, { ...finding, latestDecision: null }, null, finding][i] ?? null,
  })
);
function report(offset: number, rank?: number): HoldingFilings {
  return {
    ...overview,
    rank,
    items: rank === undefined ? overview.items : [company],
    selected: 1,
    detail: {
      offset,
      total: 4,
      thesis,
      records: records.slice(offset, offset + 3),
    },
  };
}

function archiveReport(offset: number, rank?: number): HoldingFilings {
  const [, , , record] = records;
  assert.ok(record);
  const entries = Array.from({ length: 7 }, (_, i) => ({
    collectedAt: [importedAt, "2026-12-01T10:30:15Z"][i] ?? null,
    finding: {
      ...finding,
      accession: i ? `smic-2026q3-1234abcd1234abc${i}` : finding.accession,
      filedOn: i < 3 ? finding.filedOn : `2026-11-${27 - i}`,
      latestDecision: i ? null : finding.latestDecision,
      priorDecision: i
        ? null
        : {
            decisionId: randomUUID(),
            accession: "smic-2026q2-1234abcd1234abcd",
            filedOn: "2026-08-21",
            title: "前期披露",
            url: "https://smic.cdn.shwebspace.com/uploads/prior.pdf",
            createdAt: "2026-08-22T12:00:00Z",
            assessment: "revisit" as const,
            note: "前期判断",
            followUpQuestion: "前期复查问题",
          },
      followUpSummary: i ? null : "本期复查摘要",
    },
  }));
  return {
    ...overview,
    rank,
    items: rank === undefined ? overview.items : [company],
    selected: 1,
    archive: {
      number: 4,
      mandateId: record.id,
      question: record.question,
      offset,
      total: entries.length,
      first: finding.accession,
      entries: entries.slice(offset, offset + 3),
    },
  };
}

const origin = {
  kind: "allocation",
  currency: "CNY",
  offset: 0,
  importedAt,
  selected: 1,
} as const;
function answer(holdingFilings: HoldingFilings, legacy = false) {
  const { detail, archive } = holdingFilings;
  const page = archive ? report(3).detail : detail;
  return conversationTurnSchema.parse({
    id: randomUUID(),
    local: true,
    allocation: true,
    question: "持仓财报",
    answer: "本机记录",
    holdingFilings,
    review: {
      kind: "holding-filings",
      importedAt,
      issuers: holdingFilings.items.map((item) => item.issuer),
      selected: holdingFilings.selected,
      offset: page?.offset ?? 0,
      head: page ? records[0]?.id : undefined,
      pageIds: legacy ? undefined : page?.records.map((row) => row.id),
      archive: archive && {
        number: archive.number,
        mandateId: archive.mandateId,
        first: archive.first,
        total: archive.total,
        offset: archive.offset,
      },
      origin: holdingFilings.rank ? origin : undefined,
    },
  });
}

function allocation(selected?: number) {
  return conversationTurnSchema.parse({
    id: randomUUID(),
    local: true,
    allocation: true,
    question: "分布",
    answer: "本机分布",
    allocationChart: {
      importedAt,
      offset: 0,
      selected,
      accountCount: 1,
      count: 1,
      currency: "CNY",
      currencies: ["CNY"],
      total: "40",
      largestPercent: "100.00",
      topThreePercent: "100.00",
      items: [
        {
          rank: 1,
          symbol: "688981",
          name: "样例",
          fund: false,
          quantity: "80",
          marketValue: "40",
          weightPercent: "100.00",
        },
      ],
    },
    review: { ...origin, selected },
  });
}
function choices(turn: ConversationTurn, commands: string[]) {
  const calls: string[] = [];
  const action = allocationAction(
    turn,
    allocationMode,
    false,
    (question, after) => {
      assert.equal(after, turn.id);
      calls.push(question);
    }
  );
  assert.ok(action);
  assert.equal(action.messageId, `${turn.id}-answer`);
  for (const command of commands) {
    action.ask(command);
  }
  return calls;
}
test("allocation accepts all-company filings and only the selected holding's exact question", () => {
  const options = [
    "持仓财报",
    "H1 的财报",
    "H2 的财报",
    "F1",
    "刷新财报",
    "H1 的财报 备注",
  ];
  assert.deepEqual(choices(allocation(), options), ["持仓财报"]);
  assert.deepEqual(choices(allocation(1), options), ["持仓财报", "H1 的财报"]);
});

test("filing actions are constrained to the displayed F directory, detail page and origin", () => {
  const options = [
    "F1",
    "F2",
    "F3",
    "下一页",
    "上一页",
    "返回持仓财报",
    "返回分布",
    "刷新财报",
    "账户1",
    "新建委托",
  ];
  assert.deepEqual(choices(answer(overview), options), [
    "F1",
    "F2",
    "刷新财报",
  ]);
  assert.deepEqual(choices(answer(report(0)), options), [
    "下一页",
    "返回持仓财报",
    "刷新财报",
  ]);
  assert.deepEqual(choices(answer(report(3, 1)), options), [
    "上一页",
    "返回持仓财报",
    "返回分布",
    "刷新财报",
  ]);
  assert.deepEqual(
    choices(answer({ ...overview, rank: 1, items: [] }), options),
    ["返回持仓财报", "返回分布", "刷新财报"]
  );
  assert.equal(
    historyLabel(allocationMode, answer(overview).review),
    "持仓财报"
  );
});

test("only a numbered mandate with evidence on the current page can open its archive", () => {
  const questions = [
    "第1项委托的历史披露",
    "第2项委托的历史披露",
    "第3项委托的历史披露",
    "第4项委托的历史披露",
    "第4项委托的历史披露 备注",
    `第${records[3]?.id}项委托的历史披露`,
  ];
  assert.deepEqual(choices(answer(overview), questions), []);
  assert.deepEqual(
    choices(answer(report(0)), questions),
    questions.slice(0, 2)
  );
  assert.deepEqual(choices(answer(report(3, 1)), questions), [questions[3]]);
  assert.deepEqual(
    choices(answer(report(0), true), [...questions, "刷新财报"]),
    ["刷新财报"]
  );
});

test("archive navigation keeps the original mandate page and the H origin private", () => {
  const common = ["刷新历史披露", "返回委托列表", "返回持仓财报"];
  const options = [
    ...common,
    "返回分布",
    "上一页",
    "下一页",
    "持仓财报",
    "F1",
    "H1 的财报",
    "刷新财报",
    "第4项委托的历史披露",
    "新建委托",
  ];
  assert.deepEqual(choices(answer(archiveReport(0)), options), [
    ...common,
    "下一页",
  ]);
  assert.deepEqual(choices(answer(archiveReport(3)), options), [
    ...common,
    "上一页",
    "下一页",
  ]);
  const turn = answer(archiveReport(6, 1));
  assert.deepEqual(choices(turn, options), [...common, "返回分布", "上一页"]);
  assert.ok(turn.review?.kind === "holding-filings");
  assert.equal(turn.review.offset, 3);
  assert.equal(turn.review.archive?.offset, 6);
  assert.deepEqual(turn.review.pageIds, [records[3]?.id]);
  const question = "返回委托列表";
  const payload = chatPayload([
    turn,
    { id: randomUUID(), question, answer: null, ...chatScope(allocationMode) },
  ]);
  assert.deepEqual(JSON.parse(payload.body), {
    local: true,
    allocation: true,
    review: JSON.parse(JSON.stringify(turn.review)),
    messages: [{ role: "user", content: question }],
  });
});

test("filing cards distinguish same-day versions, show saved evidence and make older cards read only", () => {
  // The Web tests run with react-server conditions. Use the ordinary React
  // renderer in a separate process to exercise the actual client component.
  const html = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
      import {readFileSync} from "node:fs";
      import React from "react";
      import {renderToStaticMarkup} from "react-dom/server";
      import {ReviewHoldingFilings} from "./src/components/assistant-ui/review-holding-filings.tsx";
      globalThis.React = React;
      const [detail, archive] = JSON.parse(readFileSync(0, "utf8"));
      function render(report, active, canOpenArchive) {
        const ask = active ? () => {} : undefined;
        return renderToStaticMarkup(React.createElement(ReviewHoldingFilings, {
          report, ask, canOpenArchive
        }));
      }
      process.stdout.write(JSON.stringify([
        render(detail, true, true), render(detail, true, false),
        render(archive, true, false), render(archive, false, false),
      ]));
    `,
    ],
    {
      cwd: new URL("../../", import.meta.url),
      encoding: "utf8",
      input: JSON.stringify([report(3), archiveReport(0, 1)]),
    }
  );
  const [detail, legacy, archive, past]: string[] = JSON.parse(html);
  assert.ok(detail && legacy && archive && past);
  assert.ok(detail.includes("查看历史披露（第 4 项委托）"));
  assert.ok(legacy.includes("刷新财报后可查看历史披露"));
  assert.ok(!legacy.includes("查看历史披露（"));
  assert.ok(archive.includes("返回委托列表") && archive.includes("返回分布"));
  for (const card of [archive, past]) {
    assert.ok(records.every(({ id }) => !card.includes(id)));
    for (const label of [
      "第 4 项委托的历史披露",
      "私人委托 4",
      "第 1–3 份，共 7 份",
      "20:00:00",
      "18:30:15",
      "北京时间",
      "收录时间未记录",
      finding.accession,
      "smic-2026q3-1234abcd1234abc1",
      "收录时的问题",
      "收录时的理由",
      "个人判断",
      "前期判断",
      "前期复查问题",
      "本期复查摘要",
      "尚未记录判断",
      `href="${finding.url}"`,
    ]) {
      assert.ok(card.includes(label), label);
    }
    for (const forbidden of [
      "新建委托",
      "私人委托 1",
      "私人理由",
      "NVDA",
      'href="https://fixture.invalid/',
    ]) {
      assert.ok(!card.includes(forbidden), forbidden);
    }
  }
  assert.ok(past.includes("历史记录"));
  assert.ok(!past.includes("<button"));
});

test("other modes do not inherit holdings, rationale, findings or decisions", () => {
  const turn = answer(report(0));
  const fail = () => assert.fail("unexpected submit");
  for (const mode of [null, "2026-11"]) {
    assert.equal(allocationAction(turn, mode, false, fail), undefined);
  }
  assert.equal(allocationAction(turn, allocationMode, true, fail), undefined);
  for (const invalid of [
    { ...turn, holdingFilings: undefined },
    { ...turn, answer: null },
    { ...turn, local: undefined },
  ]) {
    assert.equal(
      allocationAction(invalid, allocationMode, false, fail),
      undefined
    );
  }
  const messages = [{ role: "user", content: "刷新财报" }];
  const payload = (mode: string | null) =>
    JSON.parse(
      chatPayload([
        turn,
        {
          id: randomUUID(),
          question: "刷新财报",
          answer: null,
          ...chatScope(mode),
        },
      ]).body
    );
  assert.deepEqual(payload(allocationMode), {
    local: true,
    allocation: true,
    review: JSON.parse(JSON.stringify(turn.review)),
    messages,
  });
  assert.deepEqual(payload(null), { holdingsOnly: true, messages });
  assert.deepEqual(payload("2026-11"), {
    local: true,
    historyMonth: "2026-11",
    messages,
  });
});

test("untrusted filing links, unrelated issuers, and cross-company rationale cannot populate evidence", () => {
  const valid = report(0);
  const [first] = records;
  assert.ok(first && valid.detail);
  assert.ok(holdingFilingsSchema.safeParse(valid).success);
  for (const alternate of [
    { url: "https://fixture.invalid/fake.pdf" },
    { url: "javascript:1" },
    { thesisAtReview: { ...thesis, source: "sec", issuerId: "0001045810" } },
  ]) {
    const values: unknown[] = [
      { ...first, finding: { ...finding, ...alternate } },
      ...records.slice(1, 3),
    ];
    assert.equal(
      holdingFilingsSchema.safeParse({
        ...valid,
        detail: { ...valid.detail, records: values },
      }).success,
      false
    );
  }
  const swapped = { ...valid, items: valid.items.slice().reverse() };
  assert.equal(holdingFilingsSchema.safeParse(swapped).success, false);
});

const request = {
  ...issuer,
  requestId: randomUUID(),
  question: "跟踪营收",
  cadence: "daily",
} as const;
const mandate = {
  id: randomUUID(),
  ...issuer,
  cik: null,
  status: "active",
  question: request.question,
  cadence: request.cadence,
  checkedAt: null,
  createdAt: importedAt,
  nextCheckAt: importedAt,
  lastCheckFailed: false,
  findings: [],
};
test("an explicit mandate save posts only the confirmed fields, preserves the request id and checks the saved issuer", async (t) => {
  const context = holdingMandateContext(company);
  assert.equal(context.issuer?.issuerId, issuer.issuerId);
  assert.equal(context.symbol, "688981 / 00981");
  const sent: { url: unknown; init: RequestInit }[] = [];
  let response = Response.json({ mandate });
  t.mock.method(globalThis, "fetch", (url: unknown, init: RequestInit) => {
    sent.push({ url, init });
    return Promise.resolve(response);
  });
  const { signal } = new AbortController();
  const result = await saveHoldingMandate(request, signal);
  assert.deepEqual(result, { name: context.name });
  assert.equal(sent.length, 1);
  const [call] = sent;
  assert.ok(call);
  assert.equal(call.url, "/api/mandates");
  assert.equal(call.init.method, "POST");
  assert.deepEqual(JSON.parse(String(call.init.body)), request);
  assert.deepEqual(call.init.headers, {
    "Content-Type": "application/json",
    ...mandateQuestionHeaders,
  });
  response = Response.json({
    mandate: { ...mandate, source: "sec", issuerId: "0000320193" },
  });
  assert.ok("error" in (await saveHoldingMandate(request, signal)));
  assert.equal(sent[1]?.init.body, call.init.body);
  response = Response.json(
    { error: { code: "thesis_conflict", message: "undisclosed fixture" } },
    { status: 409 }
  );
  const conflict = await saveHoldingMandate(request, signal);
  assert.ok("error" in conflict);
  assert.ok(conflict.error.includes("已有投资理由"));
  assert.ok(!conflict.error.includes("undisclosed"));
  assert.ok(
    "error" in (await saveHoldingMandate({ ...request, question: " " }, signal))
  );
  assert.equal(sent.length, 3);
});
