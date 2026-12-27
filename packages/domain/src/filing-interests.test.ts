import assert from "node:assert/strict";
import test from "node:test";
import {
  filingSelectionText,
  matchSecMetrics,
  matchSmicMetrics,
  secMetricSchema,
  smicMetricSchema,
} from "./filing-interests.js";
import { unsupportedSmicMetrics } from "./smic-cash-profit.js";

test("a source emits each supported metric once, in its original tool order", () => {
  const question =
    "先看经营现金流和净利润，再看毛利率、营收、产能利用率、库存、现金余额、存货和毛利率。";
  assert.deepEqual(secMetricSchema.options, [
    "inventory",
    "cash",
    "revenue",
    "operatingCashFlow",
    "grossMargin",
  ]);
  assert.deepEqual(smicMetricSchema.options, [
    "grossMargin",
    "revenue",
    "utilization",
    "netProfit",
    "operatingCashFlow",
  ]);
  assert.deepEqual(matchSecMetrics(question), secMetricSchema.options);
  assert.deepEqual(matchSmicMetrics(question), smicMetricSchema.options);
});

test("generic cash flow, allocation limits and personal habits do not select filing metrics", () => {
  for (const criterion of [
    "先看现金流",
    "优先观察自由现金流和资本开支",
    "单只持仓占比不超过 20%",
    "单项持仓上限15%",
    "长期持有，看重管理层是否守信",
    "回复简短一些，先说结论",
    "",
  ]) {
    assert.deepEqual(matchSecMetrics(criterion), [], criterion);
    assert.deepEqual(matchSmicMetrics(criterion), [], criterion);
  }
  for (const criterion of [
    "先看经营现金流",
    "经营活动产生的现金流量净额",
    "Cash flow from operations",
  ]) {
    assert.deepEqual(matchSecMetrics(criterion), ["operatingCashFlow"]);
    assert.deepEqual(matchSmicMetrics(criterion), ["operatingCashFlow"]);
  }
});

test("source-specific inventory, cash, sales and utilization language stays distinct", () => {
  for (const question of [
    "先看现金及现金等价物和存货",
    "Check inventories and cash reserves",
  ]) {
    assert.deepEqual(matchSecMetrics(question), ["inventory", "cash"]);
    assert.deepEqual(matchSmicMetrics(question), []);
  }
  assert.deepEqual(matchSecMetrics("销售收入和稼動率"), []);
  assert.deepEqual(matchSmicMetrics("销售收入和稼動率"), [
    "revenue",
    "utilization",
  ]);
  assert.deepEqual(matchSecMetrics("Sales, utilisation and gross margin"), [
    "revenue",
    "grossMargin",
  ]);
  assert.deepEqual(matchSmicMetrics("Sales, utilisation and gross margin"), [
    "grossMargin",
    "revenue",
    "utilization",
  ]);
});

test("qualified profits never stand in for SMIC consolidated profit", () => {
  for (const question of [
    "归母净利润",
    "扣非净利润",
    "归属于上市公司股东的净利润",
    "净利率",
    "adjusted net income",
  ]) {
    assert.deepEqual(matchSecMetrics(question), [], question);
    assert.deepEqual(matchSmicMetrics(question), [], question);
  }
  assert.deepEqual(matchSmicMetrics("归母净利润和经营现金流"), [
    "operatingCashFlow",
  ]);
  const profit = "分别看归母净利润和合并本期净利润";
  assert.deepEqual(matchSmicMetrics(profit), ["netProfit"]);
  assert.deepEqual(matchSecMetrics(profit), []);
});

test("negative clauses and replacements remove the old metric from both disclosure sources", () => {
  for (const q of [
    "不要看毛利率和产能利用率",
    "不要核对毛利率",
    "不要查看毛利率",
    "不再关注毛利率和存货",
    "无需再看营收及现金余额",
    "别看库存、营收和净利润",
    "营收不看了",
    "不要毛利率",
    "不看营收也不分析经营现金流",
  ]) {
    assert.deepEqual(matchSecMetrics(q), [], q);
    assert.deepEqual(matchSmicMetrics(q), [], q);
  }
  for (const q of [
    "不再关注毛利率，只看产能利用率",
    "不看毛利率改看产能利用率",
    "不看毛利率而是关注产能利用率",
    "之前关注毛利率，现在仅核对产能利用率",
    "跟踪产能利用率而非毛利率",
    "毛利率不看，核对产能利用率",
    "不是毛利率而是产能利用率",
  ]) {
    assert.deepEqual(matchSmicMetrics(q), ["utilization"], q);
    assert.deepEqual(matchSecMetrics(q), [], q);
  }
  const q = "不再关注库存，只看经营现金流和营收";
  assert.deepEqual(matchSecMetrics(q), ["revenue", "operatingCashFlow"]);
  assert.deepEqual(matchSmicMetrics(q), ["revenue", "operatingCashFlow"]);
  const revised = "原先核对营收环比和毛利率同比，现在不看毛利率";
  assert.deepEqual(matchSmicMetrics(revised), ["revenue"]);
  assert.deepEqual(matchSecMetrics(revised), ["revenue"]);
  assert.equal(filingSelectionText(revised).includes("同比"), false);
  assert.deepEqual(matchSecMetrics("营收和存货，不再查库存"), ["revenue"]);
  assert.deepEqual(matchSmicMetrics("净利润和营收，不看净利润"), ["revenue"]);
});

test("English exclusion, switching and restricted lists keep only the requested measures", () => {
  for (const q of [
    "Do not check inventory and gross margin. Focus on revenue.",
    "Don't track gross margin; only check revenue",
    "Don't look at inventory, look at revenue",
    "No longer focus on gross margin, review revenue",
    "Only revenue, not gross margin",
    "Review revenue instead of inventory and gross margin.",
    "Track revenue rather than gross margin",
    "Ignore inventory and monitor revenue",
    "Stop tracking gross margin and look only at revenue",
    "Review gross margin; instead focus on revenue",
  ]) {
    assert.deepEqual(matchSecMetrics(q), ["revenue"], q);
    assert.deepEqual(matchSmicMetrics(q), ["revenue"], q);
  }
  assert.deepEqual(matchSecMetrics("Exclude inventory and cash reserves."), []);
  assert.deepEqual(matchSmicMetrics("Don’t track utilization or revenue"), []);
  const list =
    "Do not check inventory, cash reserves, or gross margin. Review sales.";
  assert.deepEqual(matchSecMetrics(list), ["revenue"]);
  assert.deepEqual(
    matchSecMetrics("Only operating cash flow and inventories"),
    ["inventory", "operatingCashFlow"]
  );
});

test("each profile line keeps its own positive scope and exclusions cannot supply a comparison or unsupported gap", () => {
  const profile =
    "只看毛利率同比\r\n不要营收，改看产能利用率环比\u2028仅关注经营现金流";
  const filtered = filingSelectionText(profile);
  assert.equal(filtered, "毛利率同比\r\n产能利用率环比\u2028经营现金流");
  assert.equal(filingSelectionText(filtered), filtered);
  assert.deepEqual(matchSmicMetrics(profile), [
    "grossMargin",
    "utilization",
    "operatingCashFlow",
  ]);
  assert.deepEqual(matchSecMetrics(profile), [
    "operatingCashFlow",
    "grossMargin",
  ]);
  const q = "不看归母净利润和营收同比，只核对经营现金流环比";
  assert.equal(filingSelectionText(q), "经营现金流环比");
  assert.deepEqual(unsupportedSmicMetrics(filingSelectionText(q)), []);
  assert.deepEqual(matchSmicMetrics(q), ["operatingCashFlow"]);
  for (const qualified of [
    "归母净利润",
    "扣非净利润",
    "净利率",
    "经营现金流与净利润比值",
    "adjusted net income",
  ]) {
    const text = `以前看毛利率，改看${qualified}`;
    assert.deepEqual(matchSmicMetrics(text), []);
    assert.equal(filingSelectionText(text), qualified);
    assert.ok(unsupportedSmicMetrics(filingSelectionText(text)).length);
  }
});

test("inclusive phrases, qualifications and comparison-only restrictions do not replace the metric", () => {
  for (const q of [
    "不要只看毛利率，还要看营收",
    "分别看营收和毛利率",
    "特别关注毛利率和营收",
    "不仅要看营收，还要核对毛利率。",
    "营收同比是否下降，毛利率不低于20%",
    "营收增长，毛利率不要低于 20%",
    "不要忽略毛利率和营收",
    "要不要关注营收和毛利率？",
    "营收只看同比，毛利率只看环比",
    "营收和毛利率只看同比变化情况",
    "看营收、毛利率，仅看同比和环比",
    "Do not just check revenue; review gross margin too.",
    "Don't look only at revenue. Also check gross margin.",
    "Not only gross margin but also revenue.",
    "Revenue only if gross margin is not less than 12.5%.",
  ]) {
    assert.equal(filingSelectionText(q), q);
    assert.deepEqual(matchSmicMetrics(q), ["grossMargin", "revenue"], q);
    assert.deepEqual(matchSecMetrics(q), ["revenue", "grossMargin"], q);
  }
  for (const q of [
    "按我的投资原则核对最新披露，只做环比比较",
    "按我的投资原则核对最新披露，只看同比",
    "营收只看同比",
  ]) {
    assert.equal(filingSelectionText(q), q);
  }
});
