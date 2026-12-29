import { isPersonalMemoryRequest } from "./memory-intent.js";

// Route the whole exchange locally even when the instruction is ambiguous.
// Only the local allocation workflow may resolve an H number or a target.
const scenario =
  /调仓试算|模拟调仓|调仓模拟|试算调仓|目标(?:仓位|持仓|占比|权重)|(?:仓位|持仓|占比|权重)(?:试算|目标)/u;
const change =
  /(?:调整?|降低?|减少?|压低|增加?|提高?|提升|上调|下调|升|加|改变?|设|变)(?:到|至|为|成)|调[高低]到?/u;
const digit = /\d/u;
const personal =
  /持仓|仓位|占比|权重|这只|那只|这项|它|再调|再降|再升|再减|再加/u;
const corporate =
  /(?:利润率|毛利|净利|营收|费用率|负债率|税率|利率|股息率|增长率|市盈率|市净率)(?!ETF|指数|基金)/iu;
const percent = /%|百分之|[零一二两三四五六七八九十\d]成/u;
const explicit = /H\d|试算|调仓|仓位|权重/iu;
const estimate = /试算(?!(?:基金)?赎回)/u;
const position = /H\d|[加减调增]仓|仓位|权重/iu;
const holding = /持仓|占比/u;
const hypothesis = /假设|假如|模拟|如果/u;
const clauses = /[,。!?;、]|顺便|并且?|然后|同时/gu;
// Route the whole follow-up before parsing any trailing instructions.
const short = /^(?:那|再试算|改成)\d+(?:\.\d+)?%/u;

function privateTarget(q: string) {
  if (estimate.test(q) && (position.test(q) || holding.test(q))) {
    return true;
  }
  return percent.test(q) && (estimate.test(q) || position.test(q));
}

export function isAllocationScenarioRequest(text: string): boolean {
  const q = text.normalize("NFKC").replaceAll(/\s+/gu, "");
  if (scenario.test(q) || short.test(q) || privateTarget(q)) {
    return true;
  }
  const adjustment = change.test(q);
  if (explicit.test(q) && adjustment) {
    return true;
  }
  // An edit such as “把风险偏好改成单账户最大回撤不超过 10%”
  // contains both a change verb and a percentage without a holding.
  if (isPersonalMemoryRequest(text)) {
    return false;
  }
  return q
    .split(clauses)
    .some(
      (part) =>
        !corporate.test(part) &&
        ((change.test(part) &&
          (percent.test(part) || (personal.test(part) && digit.test(part)))) ||
          (hypothesis.test(part) && personal.test(part) && percent.test(part)))
    );
}
