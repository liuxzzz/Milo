import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  chatRequestSchema,
  conversationMessageSchema,
  conversationTurnSchema,
} from "@milo/contracts";
import { GET, POST } from "../app/api/ledger/history/route";

const origin = "http://localhost:3000";
const path = `${origin}/api/ledger/history`;
const month = { month: "2026-01", expectedRevision: null };
const sync = (data: unknown, from = origin) =>
  POST(
    new Request(path, {
      method: "POST",
      headers: { origin: from, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
  );

test("only the owner may read month metadata or initiate a sync, and account selectors never come from the browser", async () => {
  const evil = "https://example.invalid";
  const cases = await Promise.all([
    GET(new Request(path, { headers: { origin: evil } })),
    sync(month, evil),
    sync({ ...month, month: "2999-03" }),
    sync({ ...month, month: "2026-13" }),
    sync({ ...month, fundKey: "private-test-id" }),
    sync({ ...month, expectedRevision: "bad" }),
    sync({ month: month.month }),
  ]);
  assert.deepEqual(
    cases.map((r) => r.status),
    [403, 403, 400, 400, 400, 400, 400]
  );
  for (const result of cases) {
    assert.equal(result.headers.get("cache-control"), "private, no-store");
  }
});

test("a history month and its revision cannot be used in cloud or other-source turns", () => {
  const input = {
    id: randomUUID(),
    question: "月报",
    historyMonth: month.month,
  };
  const messages = [{ role: "user", content: input.question }];
  const review = {
    kind: "ths",
    month: month.month,
    view: "trades",
    revision: randomUUID(),
  };
  for (const extra of [
    {},
    { holdingsOnly: true },
    { local: true, holdingsOnly: true },
  ]) {
    assert.equal(
      conversationMessageSchema.safeParse({ ...input, after: null, ...extra })
        .success,
      false
    );
    assert.equal(
      conversationTurnSchema.safeParse({ ...input, answer: null, ...extra })
        .success,
      false
    );
    assert.equal(
      chatRequestSchema.safeParse({
        messages,
        historyMonth: month.month,
        ...extra,
      }).success,
      false
    );
  }
  for (const historyMonth of ["2026-02", undefined]) {
    const local = { local: true, historyMonth, review };
    assert.equal(
      chatRequestSchema.safeParse({ ...local, messages }).success,
      false
    );
    assert.equal(
      conversationTurnSchema.safeParse({ ...input, ...local, answer: "完成" })
        .success,
      false
    );
  }
});
