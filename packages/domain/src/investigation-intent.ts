import { isTradeTimingRequest } from "./timing-intent.js";

// This check is intentionally broader than execution. A mixed or unsupported
// personal review request must never get forwarded to a provider.
const report =
  /综合复盘|全面复盘|深度复盘|复盘依据|主要品种流水|综合诊断|复盘诊断|全面诊断/u;
const analysis =
  /全面|综合|深入|深度|详细复盘|一并分析|从.+入手|找出|查明(?=.{0,26}(?:原因|问题|得失))|拆解|诊断|分析一下原因|问题出在哪/u;
const finances =
  /盈亏|收益|投资|账户|亏|赔|赚|盈利|交易|回撤|买卖|操作|复盘|组合/u;
const specific =
  /清仓|持有期|手续费|入场理由|当时为什么(?:买入|卖出)|交易备注|[单这那]笔/u;
const result = /亏(?:损)?|赔钱|赚钱|赚了|盈利|回撤|亏钱|收益下滑/u;
const why =
  /原因|为什么|怎么回事|主要问题|哪里出了问题|怎么会|怎么亏|怎么赚|为何|出在哪|是什么导致|哪些因素/u;
const decision =
  /(?:决策|投资操作|操作|交易)(?:中|上|的|有|存在|出现|出了|犯了|到底|哪些|什么|哪里|是|不当|不对){0,8}(?:问题|失误|做错|错误|不对|不当)/u;
const tradingStyle = /(?:操作|交易|投资|买卖)风格|历史决策|决策质量/u;
const english =
  /\b(?:comprehensive|in.depth|diagnose|investigate|explain|why)\b.{0,50}\b(?:portfolio|trades?|investment[s]?|loss(?:es)?|lost|gains?|drawdown)\b/iu;
export function isInvestigationRequest(text: string): boolean {
  if (isTradeTimingRequest(text)) {
    return false;
  }
  const normalized = text.normalize("NFKC");
  const q = normalized.replaceAll(/\s+/gu, "");
  return (
    report.test(q) ||
    decision.test(q) ||
    (analysis.test(q) && finances.test(q) && !tradingStyle.test(q)) ||
    (result.test(q) && why.test(q) && !specific.test(q)) ||
    english.test(normalized)
  );
}
