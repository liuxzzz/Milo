import assert from "node:assert/strict";
import test from "node:test";
import {
  filingPreferences,
  type InvestmentPreferences,
  investmentPreferencesSchema,
  investmentRules,
  replaceFilingPreferences,
} from "@milo/contracts";
import { isPersonalMemoryRequest } from "@milo/domain";
import {
  type MemoryEdit,
  memoryRules,
  parseMemoryEdit,
  planMemoryEdit,
} from "../components/assistant-ui/personal-memory";

const original = {
  horizon: "5年",
  criteria: "关注毛利率\n单只持仓占比不超过20%",
};

function plan(profile: InvestmentPreferences | null, edit: MemoryEdit) {
  const result = planMemoryEdit(profile, edit);
  assert.ok("profile" in result);
  if (result.profile) {
    assert.deepEqual(
      investmentPreferencesSchema.parse(result.profile),
      result.profile
    );
  }
  return result.profile;
}

test("the editor uses the server's numbering across legacy line breaks, blank lines and duplicate text", () => {
  assert.equal(memoryRules, investmentRules);
  assert.deepEqual(memoryRules(null), []);
  const profile = Object.freeze({
    horizon: "长期",
    criteria: "甲\r\n \n 乙 \r甲\u0085丙\v丁\f戊\u2028己\u2029庚",
  });
  assert.deepEqual(memoryRules(profile), [
    "甲",
    "乙",
    "甲",
    "丙",
    "丁",
    "戊",
    "己",
    "庚",
  ]);
  assert.deepEqual(plan(profile, { kind: "remove", number: 3 }), {
    horizon: "长期",
    criteria: "甲\n乙\n丙\n丁\n戊\n己\n庚",
  });
  assert.deepEqual(
    plan(profile, { kind: "edit", number: 2, value: " 新原则 " }),
    { horizon: "长期", criteria: "甲\n新原则\n甲\n丙\n丁\n戊\n己\n庚" }
  );
  assert.deepEqual(plan(profile, { kind: "horizon", value: " 4年 " }), {
    horizon: "4年",
    criteria: profile.criteria,
  });
});

test("adding, editing and deleting a rule never drops the independent investment horizon", () => {
  const onlyRule = plan(null, { kind: "add", value: " 关注毛利率 " });
  assert.deepEqual(onlyRule, { horizon: "", criteria: "关注毛利率" });
  const both = plan(onlyRule, { kind: "horizon", value: "5年" });
  assert.deepEqual(
    plan(both, { kind: "add", value: "单只持仓占比不超过20%" }),
    original
  );
  assert.deepEqual(
    plan(original, { kind: "edit", number: 1, value: "关注经营现金流" }),
    { ...original, criteria: "关注经营现金流\n单只持仓占比不超过20%" }
  );
  assert.deepEqual(plan(both, { kind: "remove", number: 1 }), {
    horizon: "5年",
    criteria: "",
  });
  assert.deepEqual(plan(both, { kind: "clear-horizon" }), onlyRule);
  assert.equal(plan(onlyRule, { kind: "remove", number: 1 }), null);
  assert.equal(
    plan({ horizon: "5年", criteria: "" }, { kind: "clear-horizon" }),
    null
  );
  assert.equal(plan(original, { kind: "clear" }), null);
});

test("nonexistent ordinals, unchanged fields and cosmetic duplicates are rejected", () => {
  for (const number of [
    0,
    -1,
    1.5,
    3,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.ok("error" in planMemoryEdit(original, { kind: "remove", number }));
    assert.ok(
      "error" in
        planMemoryEdit(original, { kind: "edit", number, value: "关注估值" })
    );
  }
  const edits: MemoryEdit[] = [
    { kind: "add", value: " 关注毛利率 " },
    { kind: "edit", number: 1, value: "单只持仓占比不超过２０％" },
    { kind: "edit", number: 2, value: "单只持仓占比不超过20%" },
    { kind: "horizon", value: "5年 " },
  ];
  for (const edit of edits) {
    assert.ok("error" in planMemoryEdit(original, edit));
  }
  for (const edit of [
    { kind: "clear" },
    { kind: "clear-horizon" },
    { kind: "remove", number: 1 },
  ] as const) {
    assert.ok("error" in planMemoryEdit(null, edit));
  }
});

test("new fields reject hidden lines, empty values and contract overflows including separators", () => {
  for (const value of [
    " ",
    "\u0000",
    ...["\r", "\n", "\v", "\f", "\u0085", "\u2028", "\u2029"].map(
      (breakChar) => `甲${breakChar}乙`
    ),
  ]) {
    assert.ok("error" in planMemoryEdit(original, { kind: "add", value }));
    assert.ok(
      "error" in planMemoryEdit(original, { kind: "edit", number: 1, value })
    );
    assert.ok("error" in planMemoryEdit(original, { kind: "horizon", value }));
  }
  const horizon = "期".repeat(240);
  assert.deepEqual(plan(null, { kind: "horizon", value: horizon }), {
    horizon,
    criteria: "",
  });
  assert.ok(
    "error" in planMemoryEdit(null, { kind: "horizon", value: `${horizon}期` })
  );
  const many = { horizon, criteria: "甲".repeat(1998) };
  const limit = plan(many, { kind: "add", value: "乙" });
  assert.equal(limit?.criteria.length, 2000);
  assert.ok("error" in planMemoryEdit(many, { kind: "add", value: "乙丙" }));
  assert.ok(
    "error" in planMemoryEdit(limit, { kind: "edit", number: 2, value: "乙丙" })
  );
  assert.ok(
    "error" in planMemoryEdit(null, { kind: "add", value: "甲".repeat(2001) })
  );
});

test("explicit single-operation prompts can prefill a local confirmation form", () => {
  const cases: [string, MemoryEdit][] = [
    ["记住我的投资期限是5年", { kind: "horizon", value: "5年" }],
    [
      "请帮我记住投资期限：3 至 5 年。",
      { kind: "horizon", value: "3 至 5 年" },
    ],
    ["把投资期限改成中长期", { kind: "horizon", value: "中长期" }],
    ["记住我的投资原则：关注毛利率", { kind: "add", value: "关注毛利率" }],
    ["记住我的投资原则，先看现金流", { kind: "add", value: "先看现金流" }],
    [
      "记住单只持仓占比不超过20%",
      { kind: "add", value: "单只持仓占比不超过20%" },
    ],
    ["记住，以后先看经营现金流", { kind: "add", value: "以后先看经营现金流" }],
    ["新增一条原则：不买亏损股", { kind: "add", value: "不买亏损股" }],
    ["把第2条原则改为不追涨", { kind: "edit", number: 2, value: "不追涨" }],
    [
      "将第二条投资原则改成现金流为正",
      { kind: "edit", number: 2, value: "现金流为正" },
    ],
    ["M1 改成看估值", { kind: "edit", number: 1, value: "看估值" }],
    ["忘记第1条原则", { kind: "remove", number: 1 }],
    ["请删除 Ｍ ２", { kind: "remove", number: 2 }],
    ["删除第２条原则", { kind: "remove", number: 2 }],
    ["清空个人记忆", { kind: "clear" }],
    ["清除投资期限", { kind: "clear-horizon" }],
  ];
  for (const [text, edit] of cases) {
    assert.deepEqual(parseMemoryEdit(text), edit, text);
    assert.equal(isPersonalMemoryRequest(text), true, text);
  }
});

test("queries, ambiguity, negation, hypothetical edits and multiple operations never prefill a change", () => {
  for (const text of [
    "",
    "我的投资期限是5年",
    "我有哪些投资原则",
    "我的个人记忆",
    "你记住了什么",
    "记住了吗",
    "清空个人记忆？",
    "忘记第1条原则吗",
    "记住我的投资期限是多少",
    "记住这个",
    "记住我的投资原则：",
    "记住我的生日",
    "记住这个股票",
    "记住我喜欢喝咖啡",
    "记住我当前持仓占比为20%",
    "记住我的投资原则：，",
    "记住我的投资原则：不需要了",
    "M1 改成 M2",
    "M1 改成现金流优先，可以不",
    "记住我的投资原则：库存优先，忘掉M1",
    "记住我的投资期限是0年",
    "别清空个人记忆",
    "请不要记住单只持仓占比不超过20%",
    "不用删除M1",
    "暂时不要改我的投资期限",
    "如果把第2条原则改为现金流优先",
    "假设我想清空个人记忆",
    "记住我的投资期限可能是5年",
    "M1改成如果股价下跌就卖出",
    "M1改成之前的",
    "删除M0",
    "忘记M01",
    "删除M1和M2",
    "删除第1条原则再删第2条原则",
    "记住我的投资原则：关注毛利率；清除投资期限",
    "记住单只持仓占比不超过20%，同时删除M2",
    "M1 改成低负债，M2改成现金流优先",
    "记住我的投资期限是5年，单只持仓占比不超过20%",
    "记住我的投资原则：关注现金流\n第二条规则",
    "清空个人记忆\n",
    "M1 改成…",
    "M1",
    "H1 的财报",
  ]) {
    assert.equal(parseMemoryEdit(text), null, text);
  }
});

test("personal goals and risk preferences survive rule edits and can each be removed without touching legacy fields", () => {
  const goal = "十年后退休";
  const riskPreference = "单账户最大回撤不超过15%";
  const first = plan(original, { kind: "goal", value: goal });
  const full = plan(first, { kind: "riskPreference", value: riskPreference });
  assert.deepEqual(full, { ...original, goal, riskPreference });
  assert.deepEqual(filingPreferences(full), original);
  const cleared = replaceFilingPreferences(full, null);
  assert.deepEqual(cleared, {
    horizon: "",
    criteria: "",
    goal,
    riskPreference,
  });
  assert.deepEqual(replaceFilingPreferences(cleared, original), full);
  assert.equal(replaceFilingPreferences(original, null), null);
  const added = plan(full, { kind: "add", value: "关注估值" });
  const back = plan(added, { kind: "remove", number: 3 });
  assert.deepEqual(back, full);
  const shorter = plan(back, { kind: "clear-preference", field: "goal" });
  assert.deepEqual(shorter, { ...original, riskPreference });
  assert.deepEqual(
    plan(shorter, { kind: "clear-preference", field: "riskPreference" }),
    original
  );
  for (const kind of ["goal", "riskPreference"] as const) {
    const only = plan(null, { kind, value: "单独保留" });
    assert.deepEqual(only, { horizon: "", criteria: "", [kind]: "单独保留" });
    assert.equal(filingPreferences(only), null);
    assert.equal(plan(only, { kind: "clear-preference", field: kind }), null);
    assert.ok("error" in planMemoryEdit(only, { kind, value: " 单独保留 " }));
    assert.ok(
      "error" in planMemoryEdit(null, { kind: "clear-preference", field: kind })
    );
    for (const value of [
      " ",
      "甲".repeat(241),
      "甲\n乙",
      "\n甲",
      "甲\u0000乙",
      "甲\u2028乙",
    ]) {
      assert.ok("error" in planMemoryEdit(original, { kind, value }));
      assert.equal(
        investmentPreferencesSchema.safeParse({ ...original, [kind]: value })
          .success,
        false
      );
    }
  }
});

test("only explicit single-field goal and risk requests prefill, and all stay in memory management", () => {
  const cases: [string, MemoryEdit][] = [
    ["记住我的投资目标是退休", { kind: "goal", value: "退休" }],
    ["请把理财目标修改为子女教育", { kind: "goal", value: "子女教育" }],
    ["记住风险偏好：稳健", { kind: "riskPreference", value: "稳健" }],
    [
      "将我的风险偏好设为单账户最大回撤不超过 8%",
      { kind: "riskPreference", value: "单账户最大回撤不超过 8%" },
    ],
    ["忘记投资目标", { kind: "clear-preference", field: "goal" }],
    [
      "请删除我的风险偏好",
      { kind: "clear-preference", field: "riskPreference" },
    ],
  ];
  for (const [text, expected] of cases) {
    assert.equal(isPersonalMemoryRequest(text), true, text);
    assert.deepEqual(parseMemoryEdit(text), expected, text);
  }
  for (const text of [
    "我的投资目标是退休",
    "我有哪些理财目标",
    "不想记住风险偏好",
    "请问我的风险偏好",
    "记住投资目标是养老，风险偏好是稳健",
    "把风险偏好改成保守并删除投资目标",
    "把风险偏好改成激进吗",
    "清除投资目标和风险偏好",
    "what is my risk appetite?",
    "my investment goal is retirement",
  ]) {
    assert.equal(isPersonalMemoryRequest(text), true, text);
    assert.equal(parseMemoryEdit(text), null, text);
  }
});
