export type SmicCashMetric = "netProfit" | "operatingCashFlow";

const profit =
  /净利润|淨利潤|净利(?!率|息|差)|淨利(?!率|息|差)|\b(?:net (?:profit|income)|profit for the period)\b/iu;
const cash =
  /经营(?:活动)?(?:产生的?|所得的?)?现金(?:净?流(?:量)?)(?:净额)?|营运现金流|營運現金流|營業活動現金流|\b(?:operating cash flows?|cash flows? from operat(?:ions|ing activities)|net cash (?:generated from|used in) operating activities)\b/iu;

// Mask qualified measures locally so a separate, explicit request for the
// consolidated total or operating cash flow in the same question still counts.
const unsupported: ReadonlyArray<readonly [string, RegExp]> = [
  [
    "经营现金流与净利润比值",
    /(?:经营(?:活动)?(?:产生的?)?)?现金流(?:量)?(?:净额)?\s*(?:与|和|对|除以|相对于|\/)?\s*(?:合并)?(?:净)?利润(?:的)?(?:比例|比率|比值|比)|(?:经营(?:活动)?)?现金流(?:量)?(?:净额)?\s*(?:\/|除以|÷)\s*(?:合并)?净利润|净利润(?:与|和|对|除以|\/)经营(?:活动)?现金流(?:量)?(?:净额)?(?:的)?(?:比例|比率|比值|比)|(?:经营(?:活动)?)?现金流(?:量)?(?:净额)?占(?:合并)?净利润|净现比|\b(?:operating )?cash flow(?:[- ]+to[- ]+|\s*\/\s*)(?:net )?(?:profit|income)(?: ratio)?\b/giu,
  ],
  [
    "扣非净利润",
    /(?:归母)?扣(?:除非经常性损益后|非)(?:后)?(?:的)?(?:归母)?净利(?:润)?/gu,
  ],
  [
    "少数股东损益",
    /(?:少数|非控股)股东(?:(?:应占|应享)(?:的)?净利(?:润)?|损益|净利润)|(?:应占|归属于?)(?:少数|非控股)股东(?:的|应占)?(?:净利(?:润)?)?|(?:net (?:income|profit)|profit for the period) attributable to (?:the )?(?:non[- ]?controlling|minority) (?:shareholders|interests)/giu,
  ],
  [
    "每股收益",
    /(?:基本|稀释)?每股(?:净利(?:润)?|收益|盈利)|\b(?:net (?:profit|income)|earnings) per share\b|\beps\b/giu,
  ],
  [
    "归母净利润",
    /归(?:属(?:于)?)?(?:母公司(?:股东|所有者)?|母|上市公司股东)(?:口径)?(?:的)?净利(?:润)?|净利润[（(]归母(?:口径)?[）)]|(?:净利润|net (?:profit|income)|profit for the period)\s*(?:归属于|attributable to)\s*(?:母公司(?:股东)?|上市公司股东|(?:the )?(?:owners|shareholders|parent))/giu,
  ],
  [
    "调整后净利润",
    /(?:经?调整后?)(?:的)?净利(?:润)?|\badjusted net (?:profit|income)\b/giu,
  ],
  ["净利率", /净利(?:润)?率|淨利(?:潤)?率|\bnet (?:profit|income) margin\b/giu],
  [
    "经营现金流入或流出",
    /经营(?:活动)?(?:产生的?)?现金(?:净?流(?:量)?(?:入|出)|[收支]入)|\boperating cash (?:inflows?|outflows?)\b/giu,
  ],
  ["自由现金流", /自由现金流(?:量)?|\b(?:free cash flow|fcf)\b/giu],
  [
    "资本开支",
    /资本(?:开支|支出|性支出)|\b(?:capex|capital expenditures?)\b/giu,
  ],
  [
    "投资活动现金流",
    /投资(?:活动)?(?:产生的?)?现金流|\b(?:investing cash flow|(?:net )?cash (?:flows? from|used in|generated from) investing activities)\b/giu,
  ],
  [
    "筹资活动现金流",
    /(?:筹资|融资)(?:活动)?(?:产生的?)?现金流|\b(?:financing cash flow|(?:net )?cash (?:flows? from|used in|generated from) financing activities)\b/giu,
  ],
  [
    "营业利润",
    /营业利润|经营利润|\b(?:operating (?:profit|income)|profit from operations)\b/giu,
  ],
];
function classify(text: string) {
  let direct = text;
  const gaps: string[] = [];
  for (const [label, pattern] of unsupported) {
    const remaining = direct.replace(pattern, " ");
    if (remaining !== direct) {
      gaps.push(label);
    }
    direct = remaining;
  }
  return { direct, gaps };
}

export function unsupportedSmicMetrics(text: string): string[] {
  return classify(text).gaps;
}

export function requestedSmicCashMetrics(text: string): SmicCashMetric[] {
  const { direct } = classify(text);
  const metrics: SmicCashMetric[] = [];
  if (profit.test(direct)) {
    metrics.push("netProfit");
  }
  if (cash.test(direct)) {
    metrics.push("operatingCashFlow");
  }
  return metrics;
}
