import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  ledgerAccountListSchema,
  ledgerImportReasonSchema,
  thsMonthSummarySchema,
} from "@milo/contracts";
import { syncMonth } from "../components/assistant-ui/history-ui";
import {
  localHoldingsNotice,
  readHoldingsStatus,
  submitHoldingsSync,
} from "../lib/holdings-sync";
import {
  ledgerImportMessage,
  readSyncRejection,
  submitLedgerSync,
} from "../lib/ledger-sync";

const targets = ["持仓", "月报"] as const;
const topics = {
  account_mismatch: "账户",
  position_mismatch: "零持仓",
  period_mismatch: "日期",
  currency_mismatch: "币种",
  incomplete: "不完整",
  pagination: "分页",
  invalid_data: "格式",
  rate_limited: "频率",
  timeout: "超时",
  unavailable: "无法读取",
};
const privateData = /私人证券户|Bearer|private-/u;
const message = "私人证券户 Bearer private-token";
const failure = "ledger_import_failed";
const auth = "ledger_auth_unavailable";

function response(status: number, code: string, reason?: string) {
  const error = { code, reason, message, fundKey: "private-account" };
  return Response.json({ message, error }, { status });
}

test("each import failure has distinct local guidance for the selected target", async () => {
  const messages = await Promise.all(
    targets.flatMap((target) =>
      ledgerImportReasonSchema.options.map(async (reason) => {
        const text = ledgerImportMessage(target, reason);
        assert.ok(text.includes(target) && text.includes(topics[reason]), text);
        assert.doesNotMatch(text, privateData);
        const result = await readSyncRejection(
          response(502, failure, reason),
          target
        );
        assert.equal(result, text);
        return text;
      })
    )
  );
  assert.equal(
    new Set(messages).size,
    targets.length * Object.keys(topics).length
  );
});

test("ambiguous sync results require a local reread, including proxy errors and malformed bodies", async () => {
  const checks = targets.flatMap((target) =>
    [
      response(502, failure, "private-unknown"),
      response(502, failure),
      response(502, "proxy_failure", "timeout"),
      response(503, failure, "incomplete"),
      response(503, "ledger_storage_error"),
      response(504, failure, "timeout"),
      new Response("<html>private-proxy", { status: 502 }),
      new Response("{", { status: 503 }),
    ].map((res) => readSyncRejection(res, target))
  );
  checks.push(
    readSyncRejection(response(400, "invalid_history_month"), "持仓")
  );
  for (const text of await Promise.all(checks)) {
    assert.equal(text, undefined);
  }
});

test("authorization, access and invalid month hints never quote the response body", async () => {
  const hints = await Promise.all([
    readSyncRejection(response(503, auth), "持仓"),
    readSyncRejection(response(403, "invalid_origin"), "月报"),
    readSyncRejection(response(400, "invalid_history_month"), "月报"),
  ]);
  for (const [i, topic] of ["授权", "设备", "月份"].entries()) {
    const text = hints[i] ?? "";
    assert.ok(text.includes(topic));
    assert.doesNotMatch(text, privateData);
  }
});

async function submit(
  target: (typeof targets)[number],
  reply: Response | Error
) {
  let sends = 0;
  const result = await submitLedgerSync(
    target,
    () => {
      sends += 1;
      return reply instanceof Error
        ? Promise.reject(reply)
        : Promise.resolve(reply);
    },
    (value) =>
      target === "持仓"
        ? ledgerAccountListSchema.parse(value)
        : thsMonthSummarySchema.parse(value)
  );
  assert.equal(sends, 1);
  assert.doesNotMatch(JSON.stringify(result), privateData);
  return result;
}

test("a holdings clock conflict explains the closing boundary without changing monthly date guidance", async () => {
  const [holdings, monthly] = await Promise.all([
    submit("持仓", response(502, failure, "period_mismatch")),
    submit("月报", response(502, failure, "period_mismatch")),
  ]);
  assert.ok(holdings.kind === "rejected");
  for (const phrase of ["本次未更新持仓", "日期", "收盘前", "收盘后"]) {
    assert.ok(holdings.message.includes(phrase), holdings.message);
  }
  assert.ok(!holdings.message.includes("复盘月份"));
  assert.deepEqual(monthly, {
    kind: "rejected",
    message:
      "本次未更新月报。同花顺返回的日期与查询范围不符。请核对复盘月份和账本日期。",
  });
});

test("a confirmed rejection, an expired grant and a version conflict require different actions", async () => {
  const [rejected, expired, conflict] = await Promise.all([
    submit("持仓", response(502, failure, "account_mismatch")),
    submit("月报", response(401, "ledger_unauthorized")),
    submit("月报", response(409, "history_changed")),
  ]);
  assert.deepEqual(rejected, {
    kind: "rejected",
    message: ledgerImportMessage("持仓", "account_mismatch"),
  });
  assert.deepEqual(expired, { kind: "unauthorized" });
  assert.ok(conflict.kind === "recheck" && conflict.message.includes("月报"));
});

test("uncertain writes require a reread even after a malformed success, never a second submission", async () => {
  const results = await Promise.all(
    [
      response(502, failure, "private-unknown"),
      response(503, "ledger_storage_error"),
      new TypeError(message),
      new Response("<html>private-gateway"),
      Response.json({ accounts: "private-invalid", message }),
    ].map((reply) => submit("持仓", reply))
  );
  for (const result of results) {
    assert.ok(result.kind === "recheck" && result.message.includes("持仓"));
  }
});

test("a successful submission returns the validated snapshot or month summary", async () => {
  const importedAt = "2026-12-01T08:00:00.000Z";
  const snapshot = { source: "ths", accounts: [], importedAt };
  const summary = {
    importedAt,
    revision: randomUUID(),
    month: "2026-11",
    through: "2026-11-30",
    accountCount: 1,
    transactionCount: 2,
  };
  const holdings = await submit(
    "持仓",
    Response.json({ ...snapshot, message })
  );
  const history = await submit("月报", Response.json(summary));
  assert.deepEqual(holdings, { kind: "synced", value: snapshot });
  assert.deepEqual(history, { kind: "synced", value: summary });
});

test("monthly sync checks the selected month and never replays a write with a stale revision", async (t) => {
  const month = "2026-11";
  const saved = {
    month,
    through: "2026-11-30",
    importedAt: "2026-12-01T00:00:00Z",
    revision: randomUUID(),
    transactionCount: 1,
    accountCount: 1,
  };
  const next = { ...saved, revision: randomUUID() };
  const replies = [
    Response.json({ ...next, month: "2026-10", through: "2026-10-31" }),
    response(409, "history_changed"),
    Response.json(next),
  ];
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", (path: string, init: RequestInit) => {
    requests.push([path, init.method, JSON.parse(String(init.body))]);
    return Promise.resolve(replies.shift());
  });
  const controller = new AbortController();
  const sync = () => syncMonth(month, saved, controller.signal);
  assert.equal((await sync()).kind, "recheck");
  assert.equal((await sync()).kind, "recheck");
  assert.deepEqual(await sync(), { kind: "synced", value: next });
  controller.abort();
  await sync();
  assert.deepEqual(
    requests,
    new Array(3).fill([
      "/api/ledger/history",
      "POST",
      { month, expectedRevision: saved.revision },
    ])
  );
});

test("holdings sync needs a dated THS result and explicit CSV replacement, rereads only ask for status", async (t) => {
  const importedAt = "2026-12-01T00:00:00.000Z";
  const summary = {
    authorized: true,
    source: "csv",
    importedAt,
    holdingCount: 7,
  };
  const snapshot = { source: "ths", accounts: [], importedAt };
  const replies = [
    { ...snapshot, importedAt: null },
    { ...snapshot, source: "csv" },
    summary,
    snapshot,
  ];
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", (path: string, init: RequestInit) => {
    requests.push(`${init.method ?? "GET"} ${path}`);
    return Promise.resolve(Response.json(replies.shift()));
  });
  assert.equal((await submitHoldingsSync(false)).kind, "recheck");
  assert.equal((await submitHoldingsSync(false)).kind, "recheck");
  const read = await readHoldingsStatus();
  assert.deepEqual(read, summary);
  assert.ok(localHoldingsNotice(read).includes("CSV"));
  assert.ok(localHoldingsNotice(read).includes("7 项"));
  assert.ok(
    localHoldingsNotice({
      ...read,
      source: null,
      importedAt: null,
      holdingCount: 0,
    }).includes("尚无")
  );
  assert.deepEqual(await submitHoldingsSync(true), {
    kind: "synced",
    value: { ...summary, source: "ths", holdingCount: 0 },
  });
  assert.deepEqual(requests, [
    "POST /api/ledger/import?auto=1",
    "POST /api/ledger/import?auto=1",
    "GET /api/ledger/status",
    "POST /api/ledger/import",
  ]);
});
