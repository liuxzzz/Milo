const timing =
  /追涨|追高|杀跌|(?:上涨|下跌|涨|跌)(?:了|后|完|就|再|时|的时候|了才|后才|了就|完就|后再){1,3}(?:买入?|卖出?)|交易时机|买卖时机/u;
const englishTiming =
  /\b(?:chas(?:e|ed|ing) (?:the )?(?:rall(?:y|ies)|gains?|rising prices)|panic[ -]?sell(?:ing)?|panic[ -]?sold|(?:trade|trading) timing|buy(?:ing)? (?:after|on) (?:a )?rise|sell(?:ing)? (?:after|on) (?:a )?(?:drop|fall))\b/iu;
export function isTradeTimingRequest(text: string) {
  const q = text.normalize("NFKC");
  return timing.test(q.replaceAll(/\s+/gu, "")) || englishTiming.test(q);
}
