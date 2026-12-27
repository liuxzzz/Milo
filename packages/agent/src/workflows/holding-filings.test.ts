import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ChatResponse,
  chatRequestSchema,
  chatResponseSchema,
  type HoldingFilingQuery,
  type HoldingFilingRecords,
  type LedgerAccountList,
  type Mandate,
} from "@milo/contracts";
import { localReview } from "./local-review.js";

const privateSummary =
  /owner-secret|private account|98765432|1234567|理由|当时问题|当时理由/u;
const privateContext = /理由|问题|98765432|owner-secret|ER_EN/u;
const changed = /更新/u;
const csv = /CSV/u;
const changedPage = /委托列表已更新/u;
const importedAt = "2026-12-12T10:00:00.000Z";
const smic = { source: "smic", issuerId: "688981" } as const;
const apple = { source: "sec", issuerId: "0000320193" } as const;
const snapshot: LedgerAccountList = {
  importedAt,
  source: "ths",
  accounts: [
    {
      externalId: "fund_key:owner-secret",
      name: "private account",
      currency: null,
      sourceAsOf: null,
      holdingsImported: true,
      holdings: [
        {
          symbol: "688981",
          name: "中芯国际",
          quantity: "1234567",
          marketValue: "98765432",
          currency: "CNY",
        },
        {
          symbol: "00981.HK",
          name: "中芯國際",
          quantity: "1",
          marketValue: null,
          currency: null,
        },
        {
          symbol: "AAPL",
          name: "苹果",
          currency: "USD",
          quantity: "2",
          marketValue: "20",
        },
        {
          symbol: "UNKNOWN",
          name: "未识别",
          currency: "CNY",
          quantity: "1",
          marketValue: "3",
        },
      ],
    },
  ],
};
const thesis = {
  ...smic,
  id: randomUUID(),
  rationale: "本期确认理由",
  revision: 2,
  reviewQuestion: "跟踪问题",
  createdAt: importedAt,
};
const finding: Mandate["findings"][number] = {
  source: "smic",
  accession: "smic-2026q3-1234567890abcdef",
  url: "https://smic.cdn.shwebspace.com/uploads/test/ER_EN.pdf",
  form: "季度业绩公告",
  title: "季度报告",
  filedOn: "2026-11-12",
  summary: "已核对公告第 1 页。",
  questionAtReview: "当时问题",
  thesisAtReview: {
    ...thesis,
    id: randomUUID(),
    revision: 1,
    rationale: "当时理由",
  },
  followUpSummary: null,
  priorDecision: null,
  latestDecision: null,
};
const mandates = Array.from({ length: 4 }, () => ({
  id: randomUUID(),
  question: "本期问题",
  cadence: "weekly" as const,
  status: "active" as const,
  checkedAt: importedAt,
  lastCheckFailed: false,
  finding,
}));
const entries = [
  { finding, collectedAt: importedAt },
  ...["2026-08-10", "2026-05-10", "2026-02-10", "2025-11-10"].map(
    (filedOn, i) => ({
      finding: {
        ...finding,
        accession: `smic-${["2026q2", "2026q1", "2025q4", "2025q3"][i]}-aaaaaaaaaaaaaaaa`,
        filedOn,
      },
      collectedAt: null,
    })
  ),
];
function read(
  query: HoldingFilingQuery,
  records = mandates,
  findings = entries
): HoldingFilingRecords {
  const { issuers, selected, offset } = query;
  const summaries = issuers.map((issuer) => {
    const count = issuer.source === "smic" ? records.length : 0;
    return {
      issuer,
      active: count,
      paused: 0,
      stopped: 0,
      pending: count,
      latestOn: count ? finding.filedOn : null,
    };
  });
  const selectedIssuer = selected && issuers[selected - 1];
  if (!selectedIssuer) {
    return { summaries };
  }
  const own = selectedIssuer.source === "smic";
  const head = own ? records[0]?.id : undefined;
  if (query.archive) {
    const { number, offset: start } = query.archive;
    const row = own && records[number - 1];
    const first = findings[0]?.finding.accession;
    return {
      summaries,
      head,
      archive:
        row && first
          ? {
              number,
              offset: start,
              first,
              mandateId: row.id,
              question: row.question,
              total: findings.length,
              entries: findings.slice(start, start + 3),
            }
          : undefined,
    };
  }
  return {
    summaries,
    head,
    detail: {
      thesis: own ? thesis : null,
      offset,
      total: own ? records.length : 0,
      records: own ? records.slice(offset, offset + 3) : [],
    },
  };
}

function session(
  current = snapshot,
  reader: (input: HoldingFilingQuery) => HoldingFilingRecords | null = read
) {
  const calls: HoldingFilingQuery[] = [];
  const unexpected = () => assert.fail("unexpected external or journal access");
  return {
    calls,
    async ask(question: string, previous?: ChatResponse) {
      const request = chatRequestSchema.parse({
        local: true,
        allocation: true,
        review: previous?.review,
        messages: [{ role: "user", content: question }],
      });
      const result = await localReview(
        request,
        {
          snapshots: () => Promise.resolve([current]),
          journal: unexpected,
          history: unexpected,
          plan: unexpected,
          filings: {
            secConfigured: false,
            read(query) {
              calls.push(query);
              return Promise.resolve(reader(query));
            },
          },
        },
        new AbortController().signal
      );
      return chatResponseSchema.parse(result);
    },
  };
}

test("the whole snapshot joins both listings once and does not load questions, holdings or private notes into the index", async () => {
  const { ask, calls } = session();
  const index = await ask("我的持仓里哪些公司有新财报？");
  assert.deepEqual(
    index.holdingFilings?.items.map((i) => [
      i.issuer,
      i.symbols,
      i.count,
      i.pending,
    ]),
    [
      [smic, ["688981", "00981"], 2, 4],
      [apple, ["AAPL"], 1, 0],
    ]
  );
  assert.equal(index.holdingFilings.unmatched, 1);
  assert.deepEqual(calls, [
    { importedAt, issuers: [smic, apple], selected: undefined, offset: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(index), privateSummary);
  const opened = await ask("Ｆ１ 的财报", index);
  assert.equal(opened.holdingFilings?.detail?.thesis?.revision, 2);
  const first = opened.holdingFilings?.detail?.records[0];
  assert.equal(first?.finding?.thesisAtReview?.revision, 1);
  assert.equal(first?.finding?.questionAtReview, "当时问题");
  assert.equal(first?.question, "本期问题");
  assert.equal(first?.finding?.url, finding.url);
  assert.doesNotMatch(JSON.stringify(opened.review), privateContext);
  const more = await ask("下一页", opened);
  assert.equal(more.holdingFilings?.detail?.records[0]?.id, mandates[3]?.id);
  assert.deepEqual(
    (await ask("上一页", more)).holdingFilings,
    opened.holdingFilings
  );
  assert.deepEqual(
    (await ask("刷新财报", more)).holdingFilings,
    opened.holdingFilings
  );
  assert.deepEqual(
    (await ask("返回持仓财报", more)).holdingFilings,
    index.holdingFilings
  );
  const unknown = await ask("F2", index);
  assert.deepEqual(unknown.holdingFilings?.detail, {
    thesis: null,
    offset: 0,
    total: 0,
    records: [],
  });
});

test("H references reopen only the current page and currency, and can return to the same distribution", async () => {
  const { ask, calls } = session();
  const chart = await ask("持仓分布");
  const usd = await ask("只看 USD", chart);
  const stock = await ask("H1", usd);
  await Promise.all(
    ["H1 的财报", "它的最新公告", "这只股票的跟踪委托", "H1 的委托"].map(
      async (q) => {
        const report = await ask(q, stock);
        assert.deepEqual(
          report.holdingFilings?.items.map((c) => c.issuer),
          [apple],
          q
        );
        assert.equal(report.holdingFilings.rank, 1);
        assert.deepEqual(
          (await ask("返回分布", report)).allocationChart,
          usd.allocationChart
        );
      }
    )
  );
  assert.equal((await ask("H2 的财报", chart)).holdingFilings?.unmatched, 1);
  assert.equal((await ask("H3 的财报", chart)).holdingFilings, undefined);
  assert.equal(calls.length, 4);
  assert.ok(
    calls.every((c) => c.issuers.length === 1 && c.issuers[0]?.source === "sec")
  );
});

test("failed selections clear the prior company and a single H row never reassigns F numbers", async () => {
  const { ask, calls } = session();
  const list = await ask("持仓财报");
  const appleReport = await ask("F2", list);
  const usd = await ask("只看 USD", await ask("持仓分布"));
  const row = await ask("H1 的财报", usd);
  assert.deepEqual(row.holdingFilings?.items[0]?.issuer, apple);
  const currentReports = [row, appleReport];
  const reasons = await Promise.all(
    currentReports.map((current) => ask("我的持有理由", current))
  );
  for (const selected of reasons) {
    assert.deepEqual(
      selected.holdingFilings?.detail,
      appleReport.holdingFilings?.detail
    );
  }
  const before = calls.length;
  const invalid = [
    "腾讯的财报",
    "苹果和中芯国际的投资理由",
    "F9",
    "H9 的财报",
    "中芯国际的历史披露",
    "F1 和 F2 的历史公告",
  ];
  await Promise.all(
    currentReports.flatMap((current) =>
      invalid.map(async (q) => {
        const failed = await ask(q, current);
        assert.equal(failed.holdingFilings, undefined, q);
        assert.equal(
          (await ask("这家公司的投资理由", failed)).holdingFilings,
          undefined,
          q
        );
      })
    )
  );
  assert.equal(calls.length, before);
  const wrongList = await ask("F1", row);
  assert.equal(wrongList.holdingFilings, undefined);
  const index = await ask("返回持仓财报", wrongList);
  assert.deepEqual(
    (await ask("F1 的持有理由", index)).holdingFilings?.detail?.thesis,
    thesis
  );
  const failed = await ask("腾讯的公告", appleReport);
  assert.deepEqual(
    (await ask("F1", failed)).holdingFilings?.detail?.thesis,
    thesis
  );
});

test("company and number selections must match the current snapshot and cannot broaden ambiguous requests", async () => {
  const { ask, calls } = session();
  const index = await ask("持仓财报");
  const detail = await ask("中芯国际的最新财报");
  assert.equal(detail.holdingFilings?.selected, 1);
  assert.equal(
    (await ask("这家公司的投资理由", detail)).holdingFilings?.selected,
    1
  );
  await Promise.all(
    [
      "F3",
      "F0",
      "F1 和 F2 的财报",
      "英伟达的财报",
      "中芯国际和苹果的财报",
      "这只股票的财报",
      "AAPL.HK 的公告",
    ].map(async (q) => {
      assert.equal((await ask(q, index)).holdingFilings, undefined, q);
    })
  );
  assert.equal(calls.length, 3);
  assert.equal((await ask("F1")).holdingFilings, undefined);
  assert.ok(index.review?.kind === "holding-filings");
  const altered = {
    ...index,
    review: { ...index.review, issuers: [apple, smic] },
  };
  assert.match((await ask("F1", altered)).text, changed);
  const newer = session({
    ...snapshot,
    importedAt: "2026-12-13T10:00:00.000Z",
  });
  assert.match((await newer.ask("F1", index)).text, changed);
  assert.equal(newer.calls.length, 0);
  assert.ok((await newer.ask("持仓财报", index)).holdingFilings);
  const other = session({ ...snapshot, source: "csv" });
  assert.match((await other.ask("持仓财报")).text, csv);
  assert.equal(other.calls.length, 0);
  assert.match(
    (await session(snapshot, () => null).ask("持仓财报")).text,
    changed
  );
});

test("new mandates invalidate numbered pages and wrong-company evidence is withheld", async () => {
  const { ask } = session();
  const detail = await ask("中芯国际的财报");
  const changedMandates = session(snapshot, (q) => ({
    ...read(q),
    head: randomUUID(),
  }));
  assert.match((await changedMandates.ask("下一页", detail)).text, changedPage);
  const corrupted = session(snapshot, (q) => {
    const result = structuredClone(read(q));
    const current = result.detail?.records[0]?.finding?.thesisAtReview;
    if (current) {
      Object.assign(current, apple);
    }
    return result;
  });
  assert.equal(
    (await corrupted.ask("中芯国际的财报")).holdingFilings,
    undefined
  );
  const foreign = {
    form: "10-K",
    accession: "0000320193-26-000001",
    title: "Annual",
    filedOn: "2026-11-11",
    summary: "Revenue",
    url: "https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/report.htm",
  };
  const selected = await ask("苹果的财报");
  const report = selected.holdingFilings;
  assert.ok(report?.detail && report.items[1] && mandates[0]);
  const entry = { ...mandates[0], finding: foreign };
  const body = {
    ...report,
    items: report.items.map((i) =>
      i.issuer.source === "sec"
        ? { ...i, active: 1, latestOn: foreign.filedOn }
        : i
    ),
    detail: { ...report.detail, total: 1, records: [entry] },
  };
  const answer = {
    ...selected,
    review: { ...selected.review, head: entry.id, pageIds: [entry.id] },
    holdingFilings: body,
  };
  assert.ok(chatResponseSchema.safeParse(answer).success);
  for (const url of [
    foreign.url.replace("data/320193", "data/1045810"),
    foreign.url.replace("26000001", "26000002"),
    finding.url,
  ]) {
    entry.finding.url = url;
    assert.equal(chatResponseSchema.safeParse(answer).success, false);
  }
});

const alreadyLast = /最后一页/u;
const alreadyFirst = /第一页/u;
const needsRefresh = /刷新财报/u;
const needsArchiveRefresh = /刷新历史披露/u;
const noFilings = /尚未收录/u;
const noMandates = /还没有委托/u;
const openFirst = "第1项委托的历史披露";

test("archive and mandate pages retain separate offsets, evidence and a minimal navigation context", async () => {
  const { ask, calls } = session();
  const list = await ask("持仓财报");
  const detail = await ask("F1", list);
  const page = await ask("下一页", detail);
  const archive = await ask("第4项委托的历史披露", page);
  const id = mandates[3]?.id;
  assert.ok(archive.review?.kind === "holding-filings");
  assert.deepEqual(archive.review.pageIds, [id]);
  assert.deepEqual(archive.review.archive, {
    mandateId: id,
    number: 4,
    offset: 0,
    first: finding.accession,
    total: entries.length,
  });
  assert.doesNotMatch(JSON.stringify(archive.review), privateContext);
  assert.equal(archive.holdingFilings?.detail, undefined);
  assert.deepEqual(
    archive.holdingFilings?.archive?.entries,
    entries.slice(0, 3)
  );
  const before = await ask("上一页", archive);
  assert.match(before.text, alreadyFirst);
  const more = await ask("下一页", before);
  assert.deepEqual(more.holdingFilings?.archive?.entries, entries.slice(3));
  assert.deepEqual(calls.at(-1), {
    importedAt,
    issuers: [smic, apple],
    selected: 1,
    offset: 3,
    archive: { number: 4, offset: 3 },
  });
  const end = await ask("下一页", more);
  assert.match(end.text, alreadyLast);
  assert.deepEqual(end.review, more.review);
  assert.equal(end.holdingFilings, undefined);
  assert.deepEqual(await ask("上一页", end), archive);
  assert.deepEqual(await ask("刷新历史披露", end), archive);
  const restored = await ask("返回委托列表", end);
  assert.deepEqual(restored, page);
  assert.deepEqual(await ask("返回持仓财报", restored), list);
  assert.deepEqual(await ask("返回持仓财报", more), list);
});

test("archive questions resolve explicit numbers and preserve the original H chart", async () => {
  const { ask } = session();
  const chart = await ask("持仓分布");
  const report = await ask("H1 的财报", chart);
  const history = await ask(openFirst, report);
  assert.equal(history.holdingFilings?.archive?.mandateId, mandates[0]?.id);
  assert.equal(history.holdingFilings?.rank, 1);
  assert.deepEqual(
    (await ask("返回分布", history)).allocationChart,
    chart.allocationChart
  );
  assert.deepEqual(await ask("返回委托列表", history), report);
  await Promise.all(
    [
      "请查看第一项委托的往期财报",
      "委托 １ 的公告历史",
      "第１项跟踪委托的历史披露记录",
    ].map(async (q) => {
      assert.deepEqual(await ask(q, report), history, q);
    })
  );
  const single = session(snapshot, (q) => read(q, mandates.slice(0, 1)));
  const only = await single.ask("中芯国际的财报");
  const one = await single.ask("历史财报", only);
  assert.equal(one.holdingFilings?.archive?.mandateId, mandates[0]?.id);
  assert.deepEqual(await single.ask("这项委托的历史公告", one), one);
});

test("ambiguous, cross-page, empty and missing selections never default to a different mandate", async () => {
  const { ask, calls } = session();
  const list = await ask("持仓财报");
  const none = await ask("F2", list);
  const detail = await ask("F1", list);
  const page = await ask("下一页", detail);
  const archive = await ask(openFirst, detail);
  const before = calls.length;
  assert.equal((await ask(openFirst)).holdingFilings, undefined);
  assert.equal((await ask(openFirst, list)).holdingFilings, undefined);
  assert.match((await ask("历史财报", none)).text, noMandates);
  await Promise.all(
    [
      "历史披露",
      "该委托的历史财报",
      "第4项委托的历史披露",
      "第0项委托的历史披露",
      "第1和2项委托的历史公告",
      "苹果的历史财报",
    ].map(async (q) => {
      assert.equal((await ask(q, detail)).holdingFilings, undefined, q);
    })
  );
  await Promise.all(
    [openFirst, "第5项委托的历史公告", "历史财报"].map(async (q) => {
      assert.equal((await ask(q, page)).holdingFilings, undefined, q);
    })
  );
  const switchAttempt = await ask("第2项委托的历史披露", archive);
  assert.equal(switchAttempt.holdingFilings, undefined);
  assert.equal(calls.length, before);
  assert.deepEqual(await ask("返回委托列表", switchAttempt), detail);
  const missing = session(snapshot, (q) => read(q, mandates, []));
  const unavailable = await missing.ask(openFirst, detail);
  assert.match(unavailable.text, noFilings);
  assert.equal(unavailable.holdingFilings, undefined);
  assert.deepEqual(await ask(openFirst, unavailable), archive);
});

test("legacy pages must refresh before using numbers and issuer or snapshot changes stop the read", async () => {
  const { ask } = session();
  const detail = await ask("中芯国际的财报");
  assert.ok(detail.review?.kind === "holding-filings");
  const legacy = {
    ...detail,
    review: { ...detail.review, pageIds: undefined },
  };
  const newer = session({
    ...snapshot,
    importedAt: "2026-12-13T10:00:00.000Z",
  });
  const current = session();
  const retry = await current.ask(openFirst, legacy);
  assert.match(retry.text, needsRefresh);
  assert.match((await current.ask("下一页", legacy)).text, needsRefresh);
  assert.match((await newer.ask(openFirst, detail)).text, changed);
  const reordered = {
    ...detail,
    review: { ...detail.review, issuers: [apple, smic] },
  };
  assert.match((await current.ask(openFirst, reordered)).text, changed);
  assert.equal(newer.calls.length, 0);
  assert.equal(current.calls.length, 0);
  assert.deepEqual(await current.ask("刷新财报", retry), detail);
});

test("opening, paging and refreshing must stay on the displayed mandate, and returning checks all displayed ids", async () => {
  const { ask } = session();
  const detail = await ask("中芯国际的财报");
  const second = "第2项委托的历史披露";
  const history = await ask(second, detail);
  await Promise.all(
    [0, 1].map(async (index) => {
      const replaced = mandates.map((m, i) =>
        i === index ? { ...m, id: randomUUID() } : m
      );
      const newer = session(snapshot, (q) => read(q, replaced));
      const rejected = await newer.ask(second, detail);
      assert.match(rejected.text, changedPage);
      assert.equal(rejected.holdingFilings, undefined);
      await Promise.all(
        ["下一页", "刷新历史披露", "返回委托列表"].map(async (q) => {
          const stale = await newer.ask(q, history);
          assert.match(stale.text, changedPage);
          assert.equal(stale.holdingFilings, undefined);
        })
      );
      const refreshed = await newer.ask("刷新财报", rejected);
      assert.equal(
        refreshed.holdingFilings?.detail?.records[index]?.id,
        replaced[index]?.id
      );
    })
  );
  const sibling = mandates.map((m, i) =>
    i === 2 ? { ...m, id: randomUUID() } : m
  );
  const changedSibling = session(snapshot, (q) => read(q, sibling));
  assert.match(
    (await changedSibling.ask("返回委托列表", history)).text,
    changedPage
  );
});

test("a changed first filing or total requires an explicit archive refresh, even past the last page", async () => {
  const { ask } = session();
  const detail = await ask("中芯国际的财报");
  const history = await ask(openFirst, detail);
  const newer = {
    finding: {
      ...finding,
      accession: "smic-2026q4-bbbbbbbbbbbbbbbb",
      filedOn: "2027-02-11",
    },
    collectedAt: "2027-02-12T10:00:00.000Z",
  };
  await Promise.all(
    [[newer, ...entries.slice(1)], entries.slice(0, 3)].map(async (updated) => {
      const next = session(snapshot, (q) => read(q, mandates, updated));
      const stale = await next.ask("下一页", history);
      assert.match(stale.text, needsArchiveRefresh);
      assert.equal(stale.holdingFilings, undefined);
      const refreshed = await next.ask("刷新历史披露", stale);
      assert.deepEqual(
        refreshed.holdingFilings?.archive?.entries,
        updated.slice(0, 3)
      );
      assert.equal(refreshed.holdingFilings?.archive?.total, updated.length);
    })
  );
});

test("changed issuers, mismatched pagination and invalid evidence are withheld together", async () => {
  const detail = await session().ask("中芯国际的财报");
  await Promise.all(
    ["issuer", "offset", "number", "evidence", "detail"].map(async (defect) => {
      const corrupt = session(snapshot, (q) => {
        const result = structuredClone(read(q));
        const a = result.archive;
        assert.ok(a);
        if (defect === "issuer") {
          result.summaries.reverse();
        }
        if (defect === "offset") {
          a.offset = 3;
        }
        if (defect === "number") {
          a.number = 2;
        }
        if (defect === "detail") {
          result.detail = detail.holdingFilings?.detail;
        }
        if (defect === "evidence") {
          const reviewed = a.entries[0]?.finding.thesisAtReview;
          assert.ok(reviewed);
          Object.assign(reviewed, apple);
        }
        return result;
      });
      const answer = await corrupt.ask(openFirst, detail);
      assert.equal(answer.holdingFilings, undefined, defect);
      assert.doesNotMatch(JSON.stringify(answer), privateContext);
    })
  );
});
