import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { createDeepSeekChat } from "@milo/agent";
import { type ChatRequest, chatRequestSchema } from "@milo/contracts";
import { createDatabase } from "@milo/db";
import { reviewEntryHint } from "./chat-privacy.js";
import { replyToResearch } from "./research-reply.js";

const user = (content: string) => ({ role: "user" as const, content });
const assistant = (content: string) => ({
  role: "assistant" as const,
  content,
});

function session(t: TestContext) {
  // No fixture needs to issue a database query or reach a remote endpoint.
  const database = createDatabase({
    connectionString: "postgresql://127.0.0.1:1/unused",
  });
  t.after(() => database.close());
  t.mock.method(database.db, "transaction", () =>
    assert.fail("unexpected write transaction")
  );
  t.mock.method(database.db.query.chatResearchDrafts, "findFirst", () =>
    assert.fail("unexpected draft lookup")
  );
  const requests: string[] = [];
  const conversation = createDeepSeekChat(
    { apiKey: "fixture", model: "fixture" },
    (_url, init) => {
      requests.push(String(init?.body));
      return Promise.resolve(
        Response.json({
          id: "fixture",
          object: "chat.completion",
          created: 1,
          model: "fixture",
          choices: [
            { index: 0, finish_reason: "stop", message: assistant("普通回答") },
          ],
        })
      );
    }
  );
  t.after(() => conversation.close());
  return {
    requests,
    send(messages: ChatRequest["messages"], requestId?: string) {
      return replyToResearch(
        chatRequestSchema.parse({ messages }),
        new AbortController().signal,
        {
          database: database.db,
          conversation,
          requestId,
          review: () => assert.fail("unexpected disclosure lookup"),
          secConfigured: false,
        }
      );
    },
  };
}

test("memory reads and edits do not invoke ordinary research or note extraction", async (t) => {
  const { send, requests } = session(t);
  await Promise.all(
    [
      "你记得我什么",
      "你记住了什么",
      "我的研究标准",
      "记住我的投资原则，先看现金流",
      "个人记忆中的期限",
      "我的投资目标是十年后退休",
      "修改风险偏好",
      "我能承受的最大回撤是多少",
      "What are my investment objectives?",
      "请忘记第1条原则",
      "M1 改成分散投资",
      "修改我的投资判断，并保存为我的投资原则",
      "按我的投资原则每周跟踪中芯国际",
      "每周跟踪英伟达，按我的投资原则，记录我的投资判断",
      "Remember my investing preferences",
      "每日交易不超过3笔",
      "每月交易不超过10笔",
      "同一证券同日不双向交易",
      "记住我不频繁交易",
    ].map(async (question) => {
      const { text } = await send([user(question)], randomUUID());
      assert.ok(
        text.includes("本机复盘") && text.includes("个人记忆"),
        question
      );
    })
  );
  assert.deepEqual(requests, []);
});

test("habit questions cannot trigger research, draft extraction or a tracking command", async (t) => {
  const { send, requests } = session(t);
  await Promise.all(
    [
      "哪些操作偏离了我的投资原则",
      "我的操作符合投资原则吗",
      "记录英伟达的投资判断，结合我的操作习惯",
      "分析我的投资风格",
      "根据过去一年的交易记录分析投资风格",
      "每周跟踪英伟达的同日双向交易",
      "我最近是不是频繁交易",
      "G1",
      "E1 费用",
    ].map(async (question) => {
      const { text } = await send([user(question)], randomUUID());
      assert.ok(
        text.includes("本机复盘") && text.includes("已同步的月份"),
        question
      );
    })
  );
  assert.deepEqual(requests, []);
});

test("scenario routing preserves local holdings, CSV and monthly workflows", () => {
  const messages = [user("试算 H1 调至 10%")];
  for (const mode of [
    { local: true, allocation: true },
    { local: true },
    { local: true, historyMonth: "2026-10" },
  ]) {
    const request = chatRequestSchema.parse({ ...mode, messages });
    assert.equal(reviewEntryHint(request), undefined);
  }
  for (const mode of [{}, { holdingsOnly: true }]) {
    const hint = reviewEntryHint(
      chatRequestSchema.parse({ ...mode, messages })
    );
    assert.ok(hint?.includes("「本机复盘」→「查看持仓分布」"));
  }
  assert.equal(
    reviewEntryHint({ messages: [user("中芯国际毛利率是否降到10%")] }),
    undefined
  );
});

test("allocation scenarios bypass research, notes and issuer commands", async (t) => {
  const { send, requests } = session(t);
  const questions = [
    "试算 H1 调至 10%",
    "假设把中芯国际降到10%",
    "再调至5%",
    "调仓试算",
    "记录中芯国际的投资理由，假设把中芯国际降到10%",
    "每周跟踪中芯国际的毛利率，并试算 H1 调至 10%",
    "每周跟踪中芯国际毛利率，假设把中芯国际降到10%",
    "每周跟踪中芯国际毛利率同时假设把持仓降到10%",
    "每周跟踪中芯国际，假设我的持仓目标10%",
    "每周跟踪中芯国际，试算 H1",
    "记住我的投资原则，试算 H1 调至 10%",
  ];
  const answers = await Promise.all(
    questions.map((q) => send([user(q)], randomUUID()))
  );
  for (const { text } of answers) {
    assert.ok(text.includes("「本机复盘」→「查看持仓分布」"));
    assert.ok(!text.includes("10%"));
  }
  const subsequent = await send(
    [
      user("英伟达的营收怎样"),
      assistant("公开研究回答"),
      user("假设把中芯国际降到10%"),
      assistant("本机提示"),
      user("每周跟踪它"),
    ],
    randomUUID()
  );
  assert.ok(subsequent.text.includes("明确的公司名称"));
  assert.deepEqual(requests, []);
});

test("research removes a whole scenario exchange even if only the answer identifies it", async (t) => {
  const { send, requests } = session(t);
  const prior = [user("中芯国际毛利率是否降到10%"), assistant("公司公开指标")];
  const latest = user("继续看毛利率");
  await send([
    ...prior,
    user("试算 H1 调至 10%"),
    assistant("预计余额 3700 元"),
    user("假如当时没卖 #1-1，估值日 2026-11-18，按原币单价 99.5"),
    assistant("持有市值 99500 元"),
    user("那 16 呢"),
    assistant("假如当时没卖 · 卖出净额 12345 元"),
    user("那 13.75% 呢"),
    assistant("调仓试算结果，余额 2560 元"),
    user("再调至5%"),
    assistant("余额 1500 元"),
    user("假设中芯国际仓位为10%"),
    assistant("已保留 5200 元"),
    latest,
  ]);
  assert.equal(requests.length, 1);
  const [body] = requests;
  assert.ok(body);
  assert.deepEqual(
    JSON.parse(body).messages.filter(
      ({ role }: { role: string }) => role !== "system"
    ),
    [...prior, latest]
  );
});

test("research retains ordinary exchanges and tools without private memory history or capabilities", async (t) => {
  const { send, requests } = session(t);
  const prior = [user("中芯国际的财报"), assistant("仅公开信息")];
  const latest = user("继续看毛利率");
  const answer = await send([
    assistant("裁剪后留在开头的私人回答"),
    ...prior,
    user("开启每日复盘"),
    assistant("私人日报内容"),
    user("给我发日报"),
    assistant("私人日报数据"),
    user("每周一帮我复盘"),
    assistant("私人复盘内容"),
    user("记住我的投资期限为37年"),
    assistant("有敏感内容的旧回答"),
    user("删除第2条原则"),
    assistant("本机记忆管理提示"),
    user("每日交易不超过3笔"),
    assistant("有交易上限的旧回答"),
    user("我的操作符合投资原则吗"),
    assistant("过往交易习惯回答"),
    user("E1 费用"),
    assistant("个人手续费"),
    latest,
  ]);
  assert.equal(answer.text, "普通回答");
  assert.equal(requests.length, 1);
  const [body] = requests;
  assert.ok(body);
  const { messages, tools } = JSON.parse(body);
  assert.deepEqual(
    messages.filter(({ role }: { role: string }) => role !== "system"),
    [...prior, latest]
  );
  const names = tools.map(
    (tool: { function: { name: string } }) => tool.function.name
  );
  assert.ok(names.includes("research_public_disclosures"));
  assert.ok(names.includes("read_mandates"));
  assert.ok(names.includes("read_investment_thesis"));
  assert.ok(!names.includes("read_preferences"));
  assert.ok(!names.includes("save_preference"));
});

test("only existing, locally recognized mandate and research commands keep their command paths", async (t) => {
  const { send, requests } = session(t);
  const daily = user("每日跟踪英伟达的财报");
  assert.ok((await send([daily], randomUUID())).text.includes("尚未配置 SEC"));
  const command = user("每周跟踪英伟达，按我的投资原则");
  assert.ok((await send([command])).text.includes("缺少操作编号"));
  assert.ok(
    (await send([command], randomUUID())).text.includes("尚未配置 SEC")
  );
  const afterPrivate = await send(
    [
      user("英伟达的营收怎样"),
      assistant("公开研究回答"),
      user("我的投资原则是重点看苹果"),
      assistant("个人记忆提示"),
      user("每周跟踪它"),
    ],
    randomUUID()
  );
  assert.ok(afterPrivate.text.includes("明确的公司名称"));
  await Promise.all(
    ["记录", "记下"].map(async (verb) => {
      const note = await send([user(`${verb}中芯国际的投资理由：关注产能`)]);
      assert.ok(note.text.includes("重新发送要保存的判断"));
    })
  );
  assert.deepEqual(requests, []);
});

test("periodic reviews cannot become issuer mandates or remote requests", async (t) => {
  const { send, requests } = session(t);
  for (const answer of await Promise.all(
    [
      "开启每日复盘",
      "订阅交易日报",
      "每天提醒我复盘交易",
      "开启每日复盘并帮我跟踪中芯国际",
      "每天跟踪中芯国际的毛利率，并把日报打开",
      "每周复盘",
      "每月提醒我复盘交易",
      "订阅周报",
      "每周复盘并帮我跟踪中芯国际",
    ].map((q) => send([user(q)], randomUUID()))
  )) {
    assert.ok(answer.text.includes("定期复盘"));
  }
  assert.deepEqual(requests, []);
});

test("sale scenarios take precedence over cloud research, tracking and note writes", async (t) => {
  const { send, requests } = session(t);
  await Promise.all(
    [
      "如果我当时没有卖掉中芯国际，现在能多赚多少钱？",
      "每周跟踪中芯国际，假如没卖 #1-1，估值日 2026-11-20，按原币单价 123.5",
      "记下中芯国际的投资理由，持有对照试算",
    ].map(async (question) => {
      const result = await send([user(question)], randomUUID());
      assert.ok(result.text.includes("交易时间线"));
      assert.ok(!result.text.includes("123.5"));
    })
  );
  assert.deepEqual(requests, []);
});

test("personal investigations preempt remote tools, notes and tracking", async (t) => {
  const { send, requests } = session(t);
  await Promise.all(
    [
      "跟踪中芯国际，帮我查明上个月的亏损原因",
      "记下这次投资理由，帮我综合复盘交易",
      "复盘依据 · 账户1的交易时间线",
      "我操作到底出了什么问题？",
    ].map(async (question) => {
      const reply = await send([user(question)], randomUUID());
      assert.ok(reply.text.includes("综合复盘"), reply.text);
    })
  );
  assert.deepEqual(requests, []);
});

test("private market timing prompts and prior evidence never enter research messages", async (t) => {
  const { send, requests } = session(t);
  const timing = user("追涨杀跌");
  assert.ok((await send([timing])).text.includes("已同步的月份"));
  assert.equal(requests.length, 0);
  await send([
    timing,
    assistant("private-example"),
    user("上一页"),
    assistant("涨后买入 private-page"),
    user("毛利率如何"),
  ]);
  assert.equal(requests.length, 1);
  assert.ok(!requests[0]?.includes("private-"));
});
