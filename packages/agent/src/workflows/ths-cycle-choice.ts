// An ordinal refers to a verified round trip in the selected ledger row.
// Keep it distinct from trade numbers, account numbers and calendar filters.
const ordinal = /第\s*(?<n>\d+|[一二两三四五六七八九十])\s*次/u;
const prefix = /^(?:请|帮我|我想|只看|再看|看|查看|打开|复盘|那|\s)*$/u;
const suffix =
  /^(?:清仓|复盘|持有期|盈亏|收益|利润|费用|手续费|数量|赚|亏|多少|一共|合计|总共|明细|详情|[的钱了呢吗和是，。？！?!\s])*$/u;

export function requestedCycle(question: string) {
  const match = ordinal.exec(question);
  const n = match?.groups?.n;
  if (!(match && n && prefix.test(question.slice(0, match.index)))) {
    return;
  }
  if (!suffix.test(question.slice(match.index + match[0].length))) {
    return 0;
  }
  const value =
    Number(n) || "零一二三四五六七八九十".indexOf(n.replace("两", "二"));
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
