import { drawdownPageSize } from "@milo/contracts";
import type { Period } from "./review-period.js";
import { nextPage } from "./review-query.js";
import { continuousDates } from "./ths-trend-dates.js";
import type { Turn } from "./ths-window-context.js";
import type { Scope } from "./ths-window-query.js";

type Anchor = NonNullable<Scope["curve"]>;
export interface CurveQuery {
  action: "curve" | "calendar" | "trades" | "contribution" | "days";
  anchor?: Anchor | undefined;
  date?: string | undefined;
  inherit: boolean;
  offset: number;
  point?: "peak" | "trough" | "recovery" | undefined;
  range: Period;
  text: string;
}

const topic =
  /曲线|净值走势|净值变化|净值趋势|收益率走势|收益走势|回撤|峰值|谷底|前高|恢复日|修复日|收复日|高水位|回本日|水下时间/u;
const back =
  /(?:回到|切回|返回|重看|再看)(?:原来|之前|刚才)?的?(?:收益率?|净值|回撤)?曲线/u;
const previous = /^(?:请|看|返回)?(?:上一页|上页)[呢吧。？！!?]*$/u;
const selected = /所选月份?|选中月份?|当月|该月|月报/u;
const accounts =
  /^(?:只看|改看|再看|切换到|换成|查看|看)?(?:全部|所有|各|这个|第?[零一二两三四五六七八九十\d]+个?)?(?:股票|基金)?(?:账户|账号)\s*[零一二两三四五六七八九十\d]*[呢吗吧。？！!?\s]*$/u;
const when =
  /(?:什么时候|何时|多久|哪一?[天日]|几号)(?:才)?(?:开始|恢复|修复|收复|跌|回到|回本|回升|见底)|(?:跌到|恢复|修复|收复|开始|回本|见底|跌了|回升)(?:了|是|的|到|多少|几)?(?:吗|没|哪天|几号|多久|天)|恢复了吗|回来了[吗没]/u;
const period =
  /(?:回撤|下跌|跌幅|这|那|此)(?:期间|段时间|段|个区间|一段)|期间|当时|同期/u;
const simpleDate =
  /^(?:那|换成|改成|看|再看|看看)?(?:上[上一]?个?(?:月|周|季度)|本月|这个?月|本周|今年|去年|(?:最近|过去|近)[一二两三四五六七八九十\d]+个?(?:完整)?(?:天|月|周|季度|年)|(?:\d{4}年)?\d{1,2}月|\d{4}[-/]\d{1,2})[呢吧。？！!?\s]*$/u;
const action = /交易|操作|买卖|流水|成交/u;
const analysis = /归因|拖累|贡献|造成|导致|哪些股票|哪几只|亏在哪/u;
const daily = /日历/u;
const dailyView =
  /每日|每天|逐日|按日|按天|日度|逐天|各日|明细表|回撤明细|哪[一几]?天(?:亏|赚|赔|盈)|最亏的?一?天/u;
const dailyFollow =
  /回撤|期间|那段|这段|(?:逐日|逐天|按日|按天)(?:归因|贡献|明细)|哪[一几]?天(?:亏|赚|赔|盈)|最亏的?一?天/u;
const dailyWords =
  /逐日|每日|每天|按日|按天|日度|逐天|各日|盈亏|损益|最多|最亏|明细表|亏(?!损|在哪)|赚|赔|分解|拆解|都是|分别/gu;
const worstDay = /最亏的?一?天/gu;
const backToDays =
  /^(?:请)?(?:返回|回到|再看)(?:原来|刚才)?的?(?:最大)?回撤(?:期间)?的?(?:逐日明细|明细|逐日归因)[呢吧。？！!?\s]*$/u;
const pointDay = /谷底|最低点|低点|高点|峰值|前高|恢复日|收复日|修复日/u;
const day = /\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d月\s*\d|今天|昨天|今日|昨日/u;
const questions =
  /哪[一几]?[天日]|几天|几号|多少天|那一天|那天|当天|当日|这一天|这天/gu;
const high = /高点|峰值|前高/u;
const low = /谷底|低点/u;
const recovery = /修复日|恢复日|收复日/u;
const unsupported =
  /年化|夏普|单笔|仓位|分红|资产|基准|同期比较|对比|波动率|换手|胜率|买入|卖出|清仓|推荐|预测|风险评估/u;
const calendar = /盈亏日历|收益日历|日历/gu;
const general =
  /最大回撤率?|净值指数|净值|收益率?|回撤率?|走势图?|趋势图?|曲线图?|变化|发生|才|累计|最高点|最低点|最大|峰值|谷底|高点|低点|前高|跌幅|回升|跌到|跌了|涨了|下跌|恢复日?|收复日?|修复日?|回到|回本|回来了|见底|跌|高水位|水下时间|开始|结束|持续|用了|要用|还没|还要|需要|多长时间|多久|什么时候|何时|日期|时间|哪一?天|多少天|几天|几号|明细|账户|账号|股票|基金|全部|所有|每个|这个|各个|所选月|本次|这次|最近一次|分别|展示|显示|给我|帮我|一下|看看|查查|只看|改看|换成|改成|切换到|查看|查询|切回|回到|返回|再看|重看|原来|刚才|之前|一张|一条|情况|区间|具体|多少|多大|如何|怎么样|还有|有没有|是否|已经|[从到在我想帮请给看有没问查画得的为是和与及那这了各呢吗吧呀啊几，。？！、,?!：:\s]/gu;
const connectors =
  /如果|期间|那段时间|这段时间|这段|那段|当时|同期|当天|当日|那天|这天|一共|主要|是哪|哪几只|哪些|造成|导致|做了|做过|什么|有什么|有哪些|操作|买卖|成交|交易|流水|明细|记录|归因|拖累|贡献|亏在哪|下跌|损失|亏损|盈利|钱|正贡献|负贡献|个股|证券|品种|怎么|具体|只/gu;
const loss = /拖累|造成|导致|亏损|亏在哪|负贡献|损失/u;
const gain = /盈利|正贡献/u;
const equity = /股票(?!账)|个股/u;
const fund = /基金(?!账)/u;
export const curveHint =
  "请按账户查询一个连续区间，例如「账户1最近三个月的收益曲线」或「账户1最大回撤是多少」。";
export const chooseCurve =
  "请先选择一个有曲线的账户，例如「账户1 回撤期间的收益归因」。";
export const resetAccounts = /全部账户|所有账户|各账户|每个账户/u;

export function curveFilter(q: string, type: CurveQuery["action"]) {
  if (type === "days") {
    if (
      pointDay.test(q) ||
      equity.test(q) ||
      fund.test(q) ||
      resetAccounts.test(q)
    ) {
      return;
    }
    return q
      .replace(dailyWords, "")
      .replace(connectors, "")
      .replace(general, "")
      .trim()
      ? undefined
      : "逐日归因";
  }
  const detail = type !== "curve";
  const rest = (detail ? q.replace(calendar, "").replace(connectors, "") : q)
    .replace(general, "")
    .trim();
  if (
    rest ||
    (loss.test(q) && gain.test(q)) ||
    (equity.test(q) && fund.test(q))
  ) {
    return;
  }
  const label = (equity.test(q) && "股票") || (fund.test(q) && "基金") || "";
  if (type === "trades") {
    return `${label}交易流水`;
  }
  const direction =
    (loss.test(q) && "负贡献") || (gain.test(q) && "正贡献") || "";
  return `${label}${direction}收益归因`;
}

function pointOf(q: string) {
  if (low.test(q)) {
    return "trough" as const;
  }
  if (recovery.test(q)) {
    return "recovery" as const;
  }
  if (high.test(q)) {
    return "peak" as const;
  }
}

function actionOf(q: string): CurveQuery["action"] {
  if (action.test(q)) {
    return "trades";
  }
  if (analysis.test(q)) {
    return "contribution";
  }
  if (daily.test(q)) {
    return "calendar";
  }
  return "curve";
}

function wantsDays(q: string, prior?: Scope) {
  if (q.includes("回撤")) {
    return dailyView.test(q);
  }
  // A calendar opened from a curve still owns questions about its worst day.
  return (
    !(prior?.calendar || daily.test(q)) &&
    (prior?.curve || prior?.curveOrigin) &&
    dailyView.test(q) &&
    dailyFollow.test(q)
  );
}

function intent(q: string, prior?: Scope) {
  const last = prior?.curve;
  const link = last ?? prior?.curveOrigin?.source;
  if (wantsDays(q, prior)) {
    return unsupported.test(q) || action.test(q) || daily.test(q)
      ? curveHint
      : ({ link, byDay: false, mode: "days" } as const);
  }
  const drill = action.test(q) || analysis.test(q) || daily.test(q);
  const byDay = Boolean(last && day.test(q) && drill && !topic.test(q));
  const follow = link && (when.test(q) || (period.test(q) && drill));
  if (
    !(
      topic.test(q) ||
      byDay ||
      follow ||
      (last && (accounts.test(q) || simpleDate.test(q)))
    )
  ) {
    return;
  }
  if (unsupported.test(q)) {
    return curveHint;
  }
  if ([action, analysis, daily].filter((r) => r.test(q)).length > 1) {
    return chooseCurve;
  }
  const mode = actionOf(q);
  if (
    mode !== "curve" &&
    pointDay.test(q) &&
    [low, high, recovery].filter((r) => r.test(q)).length !== 1
  ) {
    return chooseCurve;
  }
  return { link, byDay, mode } as const;
}

function navigateDays(
  q: string,
  prior?: Scope
): CurveQuery | string | undefined {
  const restore = backToDays.test(q);
  const page =
    prior?.drawdownPage ??
    (restore ? prior?.curveOrigin?.drawdownPage : undefined);
  const link = prior?.curve ?? prior?.curveOrigin?.source;
  if (restore && !(page && link)) {
    return "请先查「回撤期间的逐日归因」，再返回回撤明细。";
  }
  if (link && page && (restore || nextPage.test(q) || previous.test(q))) {
    const delta = nextPage.test(q) ? drawdownPageSize : -drawdownPageSize;
    const shift = restore ? 0 : delta;
    return {
      action: "days",
      range: link,
      anchor: link,
      inherit: true,
      text: "",
      offset: page.offset + shift,
    };
  }
}

export function curveRequest(
  turn: Turn,
  q: string
): CurveQuery | string | undefined {
  const { prior } = turn;
  const last = prior?.curve;
  const days = navigateDays(q, prior);
  if (days) {
    return days;
  }
  if (last && (nextPage.test(q) || previous.test(q))) {
    return {
      action: "curve",
      range: last,
      anchor: last,
      inherit: true,
      text: "",
      offset: (prior?.offset ?? 0) + (nextPage.test(q) ? 1 : -1),
    };
  }
  const request = intent(q, prior);
  if (!request || typeof request === "string") {
    return request;
  }
  return target(
    turn,
    request.mode === "days" ? q.replace(worstDay, "最亏") : q,
    request
  );
}
function target(
  turn: Turn,
  q: string,
  {
    link,
    byDay,
    mode,
  }: { link: Anchor | undefined; byDay: boolean; mode: CurveQuery["action"] }
): CurveQuery | string | undefined {
  const { today, data } = turn;
  const last = turn.prior?.curve;
  if (back.test(q) && !link) {
    return "请先查询收益曲线，再返回原区间。";
  }
  const fixed = selected.test(q);
  const clean = q.replace(questions, " ").replace(selected, " ");
  const parsed = continuousDates(clean, today);
  if (typeof parsed === "string") {
    return byDay ? chooseCurve : parsed;
  }
  if (fixed && parsed) {
    return curveHint;
  }
  if (byDay && (!parsed || parsed.start !== parsed.end)) {
    return;
  }
  const date = byDay ? parsed?.start : undefined;
  const anchor = (!parsed || date) && !fixed ? link : undefined;
  const range = anchor ??
    parsed ?? { start: `${data.month}-01`, end: data.through };
  if (mode !== "curve" && !anchor && !topic.test(q)) {
    return chooseCurve;
  }
  return {
    action: mode,
    range,
    anchor,
    date,
    point: pointOf(q),
    inherit: Boolean(anchor || (last && simpleDate.test(q))),
    text: parsed?.text ?? clean,
    offset: 0,
  };
}
