import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type FilingInboxCursor,
  filingInboxPageSchema,
  setFilingReadSchema,
} from "@milo/contracts";
import { createDatabase } from "@milo/db";
import { GET, PATCH } from "../app/api/filing-inbox/route";
import { encodeInboxCursor, parseInboxQuery } from "./services/filing-inbox";

const id = randomUUID();
const accession = "0000000123-26-000001";
const cursor: FilingInboxCursor = {
  collectedAt: "2026-11-30T12:01:02.123Z",
  filedOn: "2026-06-30",
  mandateId: id,
  accession,
};
const origin = "http://localhost:3000";
const url = `${origin}/api/filing-inbox`;
const host = "localhost:3000";
const urlSafeToken = /^[\w-]+$/u;

test("inbox pagination preserves millisecond precision, null legacy time, and the composite filing key", () => {
  assert.deepEqual(parseInboxQuery(new URLSearchParams()), {
    scope: "unread",
    before: null,
  });
  for (const item of [
    cursor,
    { ...cursor, collectedAt: null, accession: "smic-2026q2-0123456789abcdef" },
  ]) {
    const token = encodeInboxCursor(item);
    assert.match(token, urlSafeToken);
    assert.deepEqual(
      parseInboxQuery(new URLSearchParams({ scope: "all", before: token })),
      { scope: "all", before: item }
    );
  }
  const invalid = [
    { ...cursor, mandateId: "123" },
    { ...cursor, accession: "unknown" },
    { ...cursor, collectedAt: "2026-11-30T12:01:02.123456Z" },
    { ...cursor, collectedAt: "0000-01-01T12:01:02.123Z" },
    { ...cursor, filedOn: "2026-02-30" },
    { ...cursor, note: "not part of a cursor" },
  ];
  for (const item of invalid) {
    const token = Buffer.from(JSON.stringify(item)).toString("base64url");
    assert.throws(() =>
      parseInboxQuery(new URLSearchParams({ before: token }))
    );
  }
  for (const query of [
    "scope=",
    "scope=other",
    "scope=all&scope=unread",
    "before=",
    "before=123&before=456",
    "before=***",
    "before=YQ==",
    "before=eA",
    "owner=someone",
  ]) {
    assert.throws(() => parseInboxQuery(new URLSearchParams(query)));
  }
});

test("an inbox entry preserves its historical question, evidence and legacy state; the issuer and filing must agree", () => {
  const entry = {
    mandateId: id,
    source: "sec",
    issuerId: "0000000123",
    collectedAt: null,
    isRead: null,
    filing: {
      accession,
      form: "10-Q",
      filedOn: cursor.filedOn,
      title: "Fixture",
      summary: "Original research",
      url: "https://www.sec.gov/Archives/edgar/data/123/000000012326000001/fixture.htm",
      questionAtReview: "Original question?",
      thesisAtReview: null,
      priorDecision: null,
      latestDecision: null,
      followUpSummary: null,
    },
  };
  const page = { entries: [entry], nextCursor: null };
  assert.deepEqual(filingInboxPageSchema.parse(page), page);
  for (const invalid of [
    { ...entry, issuerId: "invalid" },
    { ...entry, source: "smic", issuerId: "688981" },
  ]) {
    assert.equal(
      filingInboxPageSchema.safeParse({ ...page, entries: [invalid] }).success,
      false
    );
  }
});

test("inbox routes require owner access, validate requests and acknowledge only a matching filing", async (t) => {
  const local = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/inbox_test",
  });
  const runtime = globalThis as typeof globalThis & {
    miloLedgerDb?: typeof local | undefined;
  };
  const previous = runtime.miloLedgerDb;
  runtime.miloLedgerDb = local;
  t.after(async () => {
    runtime.miloLedgerDb = previous;
    await local.close();
  });
  // Exercise the route and real repository mapping without opening a connection.
  t.mock.method(local.pool, "connect", () => {
    throw new Error("unexpected connection");
  });
  let rows: string[][] = [];
  const query = t.mock.method(local.pool, "query", () =>
    Promise.resolve({ rows })
  );
  const write = (body: string, from = origin) =>
    PATCH(
      new Request(url, {
        method: "PATCH",
        headers: { host, origin: from, "Content-Type": "application/json" },
        body,
      })
    );
  const mark = { mandateId: id, accession, isRead: true };
  const forbidden = await GET(
    new Request(url, { headers: { host: "foreign.invalid" } })
  );
  const foreignWrite = await write(
    JSON.stringify(mark),
    "https://foreign.invalid"
  );
  const invalid = await GET(
    new Request(`${url}?before=bad!`, { headers: { host } })
  );
  const invalidRead = await write(JSON.stringify({ ...mark, isRead: "yes" }));
  const broken = await write("{");
  assert.deepEqual(
    [forbidden, foreignWrite, invalid, invalidRead, broken].map(
      (r) => r.status
    ),
    [403, 403, 400, 400, 400]
  );
  assert.equal(query.mock.callCount(), 0);
  const empty = await GET(new Request(url, { headers: { host } }));
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await empty.json(), { entries: [], nextCursor: null });
  assert.equal((await write(JSON.stringify(mark))).status, 404);
  rows = [[id]];
  const checkRead = async (isRead: boolean) => {
    const input = { ...mark, isRead };
    const response = await write(JSON.stringify(input));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(setFilingReadSchema.parse(await response.json()), input);
  };
  await checkRead(true);
  await checkRead(true);
  await checkRead(false);
});
