// Requires a fresh, disposable Milo stack. This writes two synthetic holdings
// snapshots and a conversation. Only the journal created by this run is cleared.
// node evals/local-review/run.mjs --isolated http://127.0.0.1:3310
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const [flag, address] = process.argv.slice(2);
const origin = address && URL.parse(address);
assert.ok(
  process.argv.length === 4 &&
    flag === "--isolated" &&
    origin?.protocol === "http:" &&
    ["127.0.0.1", "[::1]"].includes(origin.hostname) &&
    origin.port &&
    address === origin.origin,
  "仅可指定已迁移的空白隔离环境。用法 node evals/local-review/run.mjs --isolated http://127.0.0.1:端口"
);

function pass(label) {
  process.stdout.write(`PASS ${label}\n`);
}

async function request(
  path,
  body,
  expected = 200,
  method = body ? "POST" : "GET"
) {
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { Origin: origin.origin, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  assert.ok(
    [expected].flat().includes(response.status),
    `${method} ${path} 返回 ${response.status}，预期 ${expected}`
  );
  assert.ok(
    response.headers.get("cache-control")?.includes("no-store"),
    `${path} 缺少 no-store`
  );
  return { status: response.status, data: await response.json() };
}

const accountsPath = "/api/ledger/accounts";
const tradesPath = "/api/trades";
const journals = async () => (await request(tradesPath)).data;
const holdings = async () => (await request(accountsPath)).data;
const [snapshot, journal] = await Promise.all([holdings(), journals()]);
assert.ok(
  snapshot.importedAt === null &&
    snapshot.accounts.length === 0 &&
    journal.revision === null &&
    journal.importedAt === null &&
    journal.entries.length === 0,
  "存在持仓或流水，已中止，未写入。请使用新的隔离数据库。"
);
pass("隔离环境无已有持仓和流水");

// A unique account prevents an idempotent retry being mistaken for our own
// write if two invocations start concurrently against the same empty stack.
const conversationId = randomUUID();
async function sample(name) {
  const file = new URL(
    `../../apps/web/public/${name}-example.csv`,
    import.meta.url
  );
  return (await readFile(file, "utf8")).replaceAll(
    "示例账户",
    `示例账户-${conversationId.slice(0, 8)}`
  );
}
const [csv, positions] = await Promise.all([
  sample("trades"),
  sample("holdings"),
]);
const create = { csv, expectedRevision: null, confirm: true };
const preview = await request(tradesPath, { ...create, confirm: false });
assert.ok(
  preview.data.entries.length === 9 && preview.data.entries[5].id === "T06"
);
await request(
  tradesPath,
  { ...create, csv: csv.replace("卖出,100,15", "卖出,999,15") },
  400
);
assert.ok((await journals()).revision === null);
const { data: initial } = await request(tradesPath, create);
assert.ok(initial.revision && initial.entries.length === 9);
assert.ok(
  (await request(tradesPath, create)).data.revision === initial.revision
);
pass("流水预览不落库、超卖拒绝、重复导入复用原版本");

const conversationPath = `/api/conversations/${conversationId}`;
await request("/api/conversations", { id: conversationId });
const turnIds = [];
async function ask(question, ...expected) {
  const id = randomUUID();
  const payload = { id, question, after: turnIds.at(-1) ?? null, local: true };
  const {
    data: { turn },
  } = await request(`${conversationPath}/messages`, payload);
  assert.ok(
    turn.local === true && turn.id === id && turn.question === question,
    `会话不匹配 · ${question}`
  );
  for (const part of expected) {
    assert.ok(turn.answer?.includes(part), `${question} 缺少 ${part}`);
  }
  turnIds.push(id);
  return turn.review;
}
const first = await ask(
  "复盘交易 #T06",
  "#T06",
  "已实现 +396",
  "结转成本 1102",
  "200 → 100"
);
assert.ok(first?.tradeId === "T06" && first.revision === initial.revision);
await ask("这笔的成本怎么算", "#T02", "#T04", "2204 ÷ 200 = 11.02");
await ask("我当时怎么想的", "减半", "#T06");
const follow = await ask("如果没卖呢", "#T06", "#T08", "1300", "1498", "-198");
assert.ok(follow?.tradeId === "T06");
await ask("这只的收益贡献", "DEMO-A", "+613");
await ask("只看2026年10月 AAPL 的收益", "未找到唯一匹配");
await ask("复盘 #T06", "已实现 +396");
pass("单笔卖出扣费、成本、备注、持有试算与未知标的追问");

const race = await Promise.all(
  ["版本甲", "版本乙"].map((note) =>
    request(
      tradesPath,
      {
        ...create,
        expectedRevision: initial.revision,
        csv: csv.replace("减半", note),
      },
      [200, 409]
    )
  )
);
const updated = race.find((item) => item.status === 200)?.data;
assert.ok(
  updated?.revision &&
    updated.revision !== initial.revision &&
    race.some((item) => item.status === 409)
);
await request(
  tradesPath,
  { expectedRevision: initial.revision, confirm: true },
  409,
  "DELETE"
);
assert.ok((await journals()).revision === updated.revision);
await ask("如果没卖呢", "重新复盘");
const reset = await ask("重新复盘", "DEMO-A", "DEMO-B");
assert.ok(
  reset?.revision === updated.revision && !reset.tradeId && !reset.symbol
);
pass("并发替换只有一份生效、旧版本清空遭拒、旧追问需重选范围");

await ask(
  "复盘全部流水的收益贡献",
  "净转入 +9500",
  "已实现 +192",
  "净分红 +19",
  "浮盈变化 +198",
  "+409",
  "+613",
  "-204"
);
await ask(
  "2026年10月12日至14日收益",
  "2026-10-12 至 2026-10-14",
  "缺 2026-10-11",
  "无法核算期间总盈亏"
);
await ask("盈亏日历", "2026-10-13", "+415", "2026-10-14", "-204");
await ask("买卖得失", "50.00%", "#T06", "#T07");
pass("期间收益、品种贡献、日历和买卖复盘");

const initialImport = {
  csv: positions,
  confirm: true,
  expectedImportedAt: null,
};
await request("/api/ledger/csv", { ...initialImport, confirm: false }, 400);
assert.ok((await holdings()).importedAt === null);
const { data: before } = await request("/api/ledger/csv", initialImport);
assert.ok(before.source === "csv" && before.importedAt);
assert.ok(
  (await request("/api/ledger/csv", initialImport)).data.importedAt ===
    before.importedAt
);
const revised = positions
  .replace("100,9800,CNY,9000", "120,12000,CNY,10900")
  .replaceAll("2026-06-30", "2026-07-01");
await request("/api/ledger/csv", { ...initialImport, csv: revised }, 409);
const { data: current } = await request("/api/ledger/csv", {
  ...initialImport,
  csv: revised,
  expectedImportedAt: before.importedAt,
});
assert.ok(current.importedAt !== before.importedAt);
const { data: blocked } = await request(
  "/api/ledger/import?auto=1",
  undefined,
  409,
  "POST"
);
assert.equal(blocked.error.code, "ledger_source_required");
const { data: status } = await request("/api/ledger/status");
assert.deepEqual(status, {
  authorized: Boolean(status.authorized),
  source: "csv",
  importedAt: current.importedAt,
  holdingCount: 5,
});
pass("自动同步不能覆盖 CSV，连接状态只返回授权和快照摘要");
await ask("组合体检", "CNY", "37300", "USD", "1000", "2026-07-01");
await ask(
  "两次快照的持仓变化",
  "35100 → 37300",
  "数量影响 +1960",
  "单位市值影响 +240"
);
await ask("假设把中芯国际降到10%", "12000 → 3730", "8270", "假设");
assert.ok((await holdings()).importedAt === current.importedAt);
pass("两次持仓导入、版本校验、分币种体检、仓位变化和只读情景试算");

const { data: cleared } = await request(
  tradesPath,
  { expectedRevision: updated.revision, confirm: true },
  200,
  "DELETE"
);
assert.ok(
  cleared.revision &&
    cleared.revision !== updated.revision &&
    cleared.importedAt === null &&
    cleared.entries.length === 0
);
await request(tradesPath, create, 409);
assert.deepEqual(await journals(), cleared);
assert.equal((await holdings()).importedAt, current.importedAt);
pass("清空后延迟到达的首次导入请求无法恢复旧流水");
await ask("复盘全部流水的收益贡献", "尚未导入交易流水");
const {
  data: { turns },
} = await request(conversationPath);
assert.ok(
  turns.length === turnIds.length &&
    turns.every(
      (turn, index) =>
        turn.id === turnIds[index] && turn.local === true && turn.answer
    )
);
assert.ok(turns[0].review?.tradeId === "T06");
const charts = turns.flatMap((turn) => turn.charts ?? []);
assert.ok(
  charts.some((chart) => chart.title === "持仓占比" && chart.currency === "CNY")
);
assert.ok(
  charts.some(
    (chart) =>
      chart.title === "已实现与净分红" && chart.items[0].amount === "415"
  )
);
assert.ok(
  charts.some(
    (chart) =>
      chart.title === "期间盈亏贡献" &&
      chart.items.map((item) => item.amount).join(",") === "613,-204"
  )
);
pass("清空后仍可回读历史图表，缺估值时图表仅包含已实现与净分红");
pass(
  `清空流水不影响持仓及历史，回读 ${turns.length} 轮本机问答。隔离库保留合成持仓与对话。`
);
