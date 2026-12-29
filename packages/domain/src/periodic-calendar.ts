import type { PeriodicCadence } from "@milo/contracts";

// All supported schedules have one boundary: 09:00 China Standard Time.
// Construct it at 01:00 UTC. No host locale or DST offset enters the schedule.
function shift(boundary: Date, cadence: PeriodicCadence, step: 1 | -1) {
  const copy = new Date(boundary);
  if (cadence === "monthly") {
    copy.setUTCMonth(copy.getUTCMonth() + step, 1);
  } else {
    const days = cadence === "weekly" ? 7 : 1;
    copy.setUTCDate(copy.getUTCDate() + days * step);
  }
  return copy;
}

/** On opt-in, start at the most recent scheduled delivery, even if the
 * machine was offline. Only review completed periods. */
export function latestReviewDue(cadence: PeriodicCadence, now: Date) {
  const candidate = new Date(now);
  candidate.setUTCHours(1, 0, 0, 0);
  if (cadence === "weekly") {
    const sinceMonday = (candidate.getUTCDay() + 6) % 7;
    candidate.setUTCDate(candidate.getUTCDate() - sinceMonday);
  } else if (cadence === "monthly") {
    candidate.setUTCDate(1);
  }
  return (
    candidate > now ? shift(candidate, cadence, -1) : candidate
  ).toISOString();
}

export function reviewWindow(cadence: PeriodicCadence, dueAt: string) {
  const boundary = new Date(dueAt);
  if (latestReviewDue(cadence, boundary) !== boundary.toISOString()) {
    throw new RangeError("Invalid periodic review boundary");
  }
  const end = new Date(boundary);
  end.setUTCDate(end.getUTCDate() - 1);
  return {
    start: shift(boundary, cadence, -1).toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    nextDueAt: shift(boundary, cadence, 1).toISOString(),
  };
}

// Keep "12月报", a one-off THS ledger review, and scheduled issuer tracking
// distinct from the opt-in local digest. This check never authorizes a write.
const reminder =
  /定期复盘|(?:开启|关闭|设置|取消|暂停|订阅|启用|恢复|停用|打开)(?:我的)?(?:周度|月度)复盘|复盘(?:提醒|计划|周报|月报|收件箱|订阅)|(?:周报|月报)提醒|(?:每周|每个?月|每星期|每礼拜|定期|按周|按月|自动).{0,15}复盘|复盘.{0,8}(?:每周|每个?月|定期|自动提醒)|(?:每周|每个?月|定期).{0,12}(?:提醒我|给我|发送|推送).{0,10}(?:持仓|交易|投资|周报|月报|收益|盈亏)|(?:订阅|提醒|启用|开启|关闭|停止|暂停|推送|取消|收到|生成|设置|投资|交易|持仓|账户|收益|我的)(?:我的)?(?:周报|月报)|周报(?!告)/u;
// Detect the noun independently of the verb so "把日报打开" stays local
// even in a mixed request. Exclude date compounds and common newspaper names.
const daily =
  /每[天日].{0,15}复盘|日度复盘|(?<!人民|中国|经济|证券|光明|科技|青年)日报(?!告(?!诉)|价|收(?!件箱|到)|名|道|税|备|销)|每日报告/u;
const dailyAlert =
  /每[天日].{0,12}(?:提醒我|给我|发送|推送).{0,10}(?:持仓|交易|投资|收益|盈亏)/u;
const filing = /财报|公告|披露|季报|年报|半年报|跟踪|追踪/u;
const english =
  /\b(?:(?:daily|weekly|monthly|recurring|scheduled|periodic) (?:portfolio |investment |trading |account )?(?:reviews?|digests?|recaps?|reports?)|review (?:reminders?|inbox|schedule))\b/iu;

const holdingAlert =
  /(?:持仓|仓位)(?:数量|占比|权重|明细)?(?:有)?(?:变化|变动|改变|更新|超限|越限|超出上限|超过上限|发生变化).{0,10}(?:提醒|通知|监测|监控|推送|提示)|(?:提醒|通知|监测|监控|推送).{0,10}(?:持仓|仓位)(?:数量|占比|权重|明细)?(?:有)?(?:变化|变动|更新|超限|越限|发生变化)|(?:持仓|仓位)(?:有|发生)?(?:变化|变动|更新|超限)(?:时|后|了|就|马上|及时){1,3}告诉我|持仓提醒|仓位提醒/u;
const englishHoldings =
  /\b(?:(?:holdings?|positions?|portfolio) (?:changes? )?(?:alerts?|notifications?|monitoring)|(?:notify me|alert me|monitor).{0,24}(?:holdings?|positions?) (?:changes?|updates?))\b/iu;
export function isHoldingWatchRequest(text: string) {
  const q = text.normalize("NFKC").trim();
  return (
    holdingAlert.test(q.replaceAll(/\s+/gu, "")) ||
    englishHoldings.test(q.replaceAll(/\s+/gu, " "))
  );
}

export function isPeriodicRequest(text: string) {
  const q = text.normalize("NFKC").trim();
  const compact = q.replaceAll(/\s+/gu, "");
  return (
    isHoldingWatchRequest(q) ||
    reminder.test(compact) ||
    daily.test(compact) ||
    (dailyAlert.test(compact) && !filing.test(compact)) ||
    english.test(q.replaceAll(/\s+/gu, " "))
  );
}
