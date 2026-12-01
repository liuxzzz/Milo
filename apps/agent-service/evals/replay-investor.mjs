import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createDatabase,
  createLedgerRepository,
  createMandateRepository,
  setFilingRead,
} from "@milo/db";

// Run only in the disposable Compose project created by run.py.
assert.equal(process.env.PGDATABASE, "milo_investor_eval");
const database = createDatabase({ fromPgEnvironment: true });
const reports = [
  {
    accession: "smic-2026q2-3063946fe4c171a4",
    filedOn: "2026-08-13",
    title: "中芯国际 2026 年第二季度业绩公告",
    url: "https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf",
    summary:
      "第二季度经营活动现金流量净额为 2,522.116 百万美元。来源：公告第 8 页。",
  },
  {
    accession: "smic-2026q3-47def3df22eaaa2b",
    filedOn: "2026-11-12",
    title: "中芯国际 2026 年第三季度业绩公告",
    url: "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf",
    summary:
      "第三季度经营活动现金流量净额为 1,182.208 百万美元，第二季度为 2,522.116 百万美元。来源：公告第 8 页。",
  },
].map((report) => ({ ...report, source: "smic", form: "季度业绩公告" }));
try {
  await createLedgerRepository(database.db).replaceAccounts(
    "local",
    [
      {
        externalId: "stock:fixture",
        name: "验收账户",
        currency: "USD",
        sourceAsOf: "2026-11-12",
        holdings: [
          {
            symbol: "QA241",
            name: "纸飞机样本",
            currency: "USD",
            marketValue: "510",
            quantity: "17",
          },
          {
            symbol: "QA903",
            name: "纸船样本",
            currency: "USD",
            marketValue: "140",
            quantity: "7",
          },
        ],
      },
    ],
    new Date()
  );
  await database.db.transaction(async (tx) => {
    const repo = createMandateRepository(tx);
    assert.deepEqual(await repo.list(), []);
    const mandate = await repo.create({
      requestId: randomUUID(),
      source: "smic",
      issuerId: "688981",
      question: "跟踪中芯国际经营现金流的变化",
      cadence: "weekly",
    });
    // Keep the simulated clock and publication atomic with respect to the live worker.
    const publish = async (report, hasMore) => {
      const claim = await repo.claimDue(["smic"]);
      assert.equal(claim?.id, mandate.id);
      assert.equal(
        await repo.completeCheck(mandate.id, claim.lease, [report], hasMore),
        true
      );
    };
    await publish(reports[0], true);
    await setFilingRead(tx, {
      mandateId: mandate.id,
      accession: reports[0].accession,
      isRead: true,
    });
    await publish(reports[1], true);
    await publish(reports[1], false);
  });
} finally {
  await database.close();
}
