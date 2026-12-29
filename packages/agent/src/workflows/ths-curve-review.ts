import type {
  ChatResponse,
  ReviewCurves,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import { buildThsCurve, Decimal } from "@milo/domain";
import { reviewThsCalendar } from "./ths-calendar-review.js";
import {
  type CurveQuery,
  chooseCurve,
  curveFilter,
  curveHint,
  curveRequest,
  resetAccounts,
} from "./ths-curve-query.js";
import { drawdownDays } from "./ths-drawdown-days.js";
import {
  type PeriodAccounts,
  periodAccounts,
  periodDirectory,
  readPeriodHistory,
  reviewThsPeriod,
} from "./ths-period-review.js";
import type { Turn } from "./ths-window-context.js";
import type { Scope } from "./ths-window-query.js";
import { reviewWindowRows } from "./ths-window-review.js";

const pageSize = 2;
const currencyCode = /^[A-Z]{3}$/iu;
const mixed = /股票账户.*基金账户|基金账户.*股票账户/u;
const stock = /股票账[户号]/u;
const fund = /基金账[户号]/u;
const bareSecurity = /(?:股票|基金)(?!账)/u;
const relative = /这个账户|该账户/u;
const stale = "收益曲线引用的月报已更新，请重新查询收益曲线。";
const noDrawdown = "这些净值记录没有发生回撤，无法选择回撤区间。";
const dayMs = 86_400_000;
type Source = NonNullable<Scope["curve"]>;
interface Entry {
  account: number;
  book: ThsHistoryAccount;
  books: ThsHistoryAccount[];
}
interface Page {
  account: number | undefined;
  asset: Scope["asset"];
  filter: string;
  list: Entry[];
}

function selection(
  turn: Turn,
  request: CurveQuery,
  context: PeriodAccounts
): Page | string {
  const { lookup, sources } = context.current;
  const { explicit, input } = context.selection;
  const reset = resetAccounts.test(input);
  const filter = curveFilter(input, request.action);
  if (
    !filter ||
    mixed.test(input) ||
    (reset && explicit) ||
    (request.action === "curve" && bareSecurity.test(input))
  ) {
    return curveHint;
  }
  const kind =
    (stock.test(input) && "stock") || (fund.test(input) && "fund") || undefined;
  const previous = request.anchor ? turn.prior : context.inherited;
  const prev = reset ? undefined : previous;
  const focus =
    request.anchor && prev?.curveOrigin
      ? prev.curveOrigin.account
      : prev?.account;
  const account = explicit ?? (kind ? undefined : focus);
  const asset = kind ?? (explicit ? undefined : prev?.asset);
  if (!account && relative.test(input)) {
    return chooseCurve;
  }
  const list = lookup.accounts.flatMap((book, i) => {
    const books = sources.get(book.externalId);
    if (
      !books ||
      (account && account !== i + 1) ||
      (asset && asset !== book.kind)
    ) {
      return [];
    }
    return [{ book, books, account: i + 1 }];
  });
  if (!list.length) {
    return "区间内没有符合条件的账户，请确认账户和月份。";
  }
  return { account, asset, list, filter };
}

export function curvePercentage(raw: string) {
  const value = new Decimal(raw);
  if (value.isZero()) {
    return "0.00%";
  }
  if (value.abs().lt("0.01")) {
    return value.isNegative() ? "−<0.01%" : "<0.01%";
  }
  return `${value.abs().gte("1e9") ? value.toSignificantDigits(6).toString() : value.toFixed(2)}%`;
}

function card(entry: Entry, source: Source) {
  const { book, account, books } = entry;
  const { start, end } = source;
  const currency =
    book.currency && currencyCode.test(book.currency)
      ? book.currency.toUpperCase()
      : null;
  const { drawdown, maxDrawdownPct, note, points } = buildThsCurve(
    books,
    start,
    end
  );
  const last = points.at(-1);
  const title = `**账户 ${account} · ${book.kind === "stock" ? "股票" : "基金"} · ${currency ?? "币种未知"}**`;
  if (!last || maxDrawdownPct === null) {
    return { text: `${title}  \n${note}` };
  }
  const curve: ReviewCurves[number] = {
    start,
    end,
    currency,
    kind: book.kind,
    account,
    points,
    drawdown,
    maxDrawdownPct,
  };
  const lines = [
    title,
    `截至 ${last.date}，累计收益率 ${curvePercentage(last.returnPct)}，最大回撤 ${curvePercentage(maxDrawdownPct)}。`,
  ];
  if (drawdown) {
    const { peak, trough, recovery } = drawdown;
    const first = points.find((p) => p.date > peak);
    const days = (Date.parse(trough) - Date.parse(peak)) / dayMs;
    const recovered = recovery
      ? `${recovery} 首次收复前高，距峰值 ${(Date.parse(recovery) - Date.parse(peak)) / dayMs} 天。`
      : "截至末条记录尚未收复前高。";
    lines.push(
      `峰值 ${peak}，首次下跌记录 ${first?.date}，谷底 ${trough}。从峰值到谷底共 ${days} 个自然日。`,
      recovered
    );
  }
  lines.push(note);
  return { text: lines.join("  \n"), curve };
}

function sourceOf(
  request: CurveQuery,
  months: StoredThsMonth[],
  entries: Entry[]
): Source {
  const { start, end } = request.range;
  return {
    start,
    end,
    versions: months.map((m) => m.revision),
    accounts: entries.map((e) => e.account),
  };
}

function render(
  turn: Turn,
  request: CurveQuery,
  page: Page,
  months: StoredThsMonth[]
): ChatResponse {
  const { offset } = request;
  const { list, account, asset } = page;
  const pages = Math.ceil(list.length / pageSize);
  if (offset < 0 || offset >= pages) {
    return {
      text: offset < 0 ? "已是第一页。" : "已是最后一页。",
      review: turn.prior,
    };
  }
  const entries = list.slice(offset * pageSize, (offset + 1) * pageSize);
  const source = sourceOf(request, months, entries);
  const cards = entries.map((entry) => card(entry, source));
  const curves = cards.flatMap((row) => row.curve ?? []);
  const paging =
    pages > 1
      ? `第 ${offset + 1}/${pages} 页。${offset + 1 < pages ? "回复「下一页」继续。" : ""}${offset ? "回复「上一页」返回。" : ""}`
      : "";
  const text = [
    `**收益曲线与最大回撤**  \n${source.start} 至 ${source.end}`,
    ...cards.map((row) => row.text),
    paging,
    curves.some((c) => c.drawdown)
      ? "可按账户查回撤期间的逐日归因、收益归因和证券交易流水，或查看谷底当天的盈亏日历。"
      : "",
    "同花顺投资账本 · 仅用本机月报返回的账户净值指数，未推算无记录日期或盘中波动。",
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    text,
    curves: curves.length ? curves : undefined,
    review: {
      kind: "ths",
      month: turn.data.month,
      revision: turn.data.revision,
      view: "curve",
      account,
      asset,
      offset,
      curve: source,
    },
  };
}

function drawdownDates(entry: Entry, source: Source, request: CurveQuery) {
  const result = buildThsCurve(entry.books, source.start, source.end);
  const { drawdown, points } = result;
  if (!points.length) {
    return result.note;
  }
  if (!(drawdown || request.date)) {
    return noDrawdown;
  }
  const point =
    request.point ?? (request.action === "calendar" ? "trough" : undefined);
  const date = request.date ?? (point ? drawdown?.[point] : undefined);
  if (point === "recovery" && !date) {
    return "截至末条记录尚未收复前高，无法查询恢复日。";
  }
  if (date) {
    if (
      date < source.start ||
      date > source.end ||
      !points.some((p) => p.date === date)
    ) {
      return "请选择曲线区间内有净值记录的日期，期初参考点不计入区间。";
    }
    return { start: date, end: date };
  }
  if (!drawdown) {
    return noDrawdown;
  }
  const next = new Date(Date.parse(drawdown.peak) + dayMs)
    .toISOString()
    .slice(0, 10);
  return {
    start: drawdown.peak < source.start ? source.start : next,
    end: drawdown.trough,
  };
}

async function openCalendar(turn: Turn, account: number, date: string) {
  const month = date.slice(0, 7);
  const answer = await reviewThsCalendar(
    { ...turn, prior: undefined },
    `账户${account} ${month} 的盈亏日历`
  );
  const [calendar] = answer?.calendars ?? [];
  if (
    !(answer && calendar?.days.some((d) => d.date === date)) ||
    answer.review?.kind !== "ths" ||
    !answer.review.calendar
  ) {
    return;
  }
  return {
    ...answer,
    text: `已选中 ${date}。\n\n${answer.text}`,
    calendars: [{ ...calendar, selectedDate: date }],
    review: {
      ...answer.review,
      calendar: { ...answer.review.calendar, selectedDate: date },
    },
  };
}

function belongsToSelection(
  review: ChatResponse["review"],
  prior: Scope
): review is Scope {
  return (
    review?.kind === "ths" &&
    review !== prior &&
    review.account === prior.account
  );
}

function drillHint(request: CurveQuery, answer: ChatResponse) {
  if (
    request.action === "contribution" &&
    !(request.date || request.point || answer.charts?.length)
  ) {
    return "可问「回撤期间的逐日归因」，查看有记录的日期和当天流水。";
  }
  return "";
}

async function drill(
  turn: Turn,
  request: CurveQuery,
  page: Page,
  months: StoredThsMonth[]
): Promise<ChatResponse> {
  const visible = page.list.filter(
    (item) => !request.anchor || request.anchor.accounts.includes(item.account)
  );
  const [entry] = visible;
  if (!entry || visible.length !== 1) {
    return { text: chooseCurve, review: turn.prior };
  }
  const source = request.anchor ?? sourceOf(request, months, visible);
  const days = drawdownDays(turn, entry, source, request, months);
  if (days && "text" in days) {
    return days;
  }
  const dates =
    days && request.date
      ? { start: request.date, end: request.date }
      : drawdownDates(entry, source, request);
  if (typeof dates === "string") {
    return { text: dates, review: turn.prior };
  }
  // A historical account's ordinal may differ in the shorter directory.
  // Rebind using its stable key and restrict all reads to this same snapshot.
  const rows = months.filter(
    (m) =>
      m.month >= dates.start.slice(0, 7) && m.month <= dates.end.slice(0, 7)
  );
  const { lookup } = periodDirectory(turn.data, rows, dates);
  const account =
    lookup.accounts.findIndex(
      (a) =>
        a.externalId === entry.book.externalId && a.kind === entry.book.kind
    ) + 1;
  if (!account) {
    return { text: chooseCurve, review: turn.prior };
  }
  const prior: Scope = {
    kind: "ths",
    view: "contribution",
    month: turn.data.month,
    revision: turn.data.revision,
    account,
    period: { ...dates, versions: rows.map((m) => m.revision) },
  };
  const next: Turn = {
    ...turn,
    prior,
    readRange: async (first, last) =>
      rows.filter((m) => m.month >= first && m.month <= last),
  };
  const question = `账户${account} ${page.filter}`;
  let answer: ChatResponse | undefined;
  if (request.action === "calendar") {
    answer = await openCalendar(next, account, dates.start);
  } else if (request.action === "trades") {
    answer = await reviewWindowRows(next, question);
  } else {
    answer = await reviewThsPeriod(next, question);
  }
  if (!answer) {
    return { text: chooseCurve, review: turn.prior };
  }
  const { review } = answer;
  if (!belongsToSelection(review, prior)) {
    return { text: answer.text, review: turn.prior };
  }
  const single = request.date || request.point || request.action === "calendar";
  const intro = single
    ? ""
    : "回撤区间按峰值日后至谷底当天核对，限查询范围内。";
  const changed =
    account === entry.account
      ? ""
      : `曲线账户 ${entry.account} 在此区间对应账户 ${account}。`;
  return {
    ...answer,
    text: [
      intro + changed,
      answer.text,
      drillHint(request, answer),
      days
        ? "回复「返回回撤明细」回看该日所在页，或回复「返回曲线」。"
        : "回复「返回曲线」回到原区间。",
    ]
      .filter(Boolean)
      .join("\n\n"),
    review: {
      ...review,
      curveOrigin: {
        source,
        account: entry.account,
        ...(days && { drawdownPage: days.day }),
      },
    },
  };
}

export async function reviewThsCurve(
  turn: Turn,
  q: string
): Promise<ChatResponse | undefined> {
  const request = curveRequest(turn, q);
  if (!request) {
    return;
  }
  if (typeof request === "string") {
    return { text: request, review: turn.prior };
  }
  const months = await readPeriodHistory(turn, request.range, request.anchor);
  if (typeof months === "string") {
    return { text: months.includes("已更新") ? stale : months };
  }
  // Explicit numbers must match the directory the owner just saw. An
  // implicit return instead uses the original ordinal saved in curveOrigin.
  const context = await periodAccounts(
    turn,
    request.range,
    months,
    request.text,
    !(request.anchor || resetAccounts.test(request.text)) &&
      (request.inherit || relative.test(request.text))
  );
  if ("text" in context) {
    if (request.anchor && turn.prior?.curveOrigin && context.numberChanged) {
      return {
        text: "明细和原曲线的账户序号发生变化，无法按这个序号查询。可问「这个账户的最大回撤」，或回复「返回曲线」核对序号。",
        review: turn.prior,
      };
    }
    return { text: context.text };
  }
  const page = selection(turn, request, context);
  if (typeof page === "string") {
    return { text: page, review: turn.prior };
  }
  if (request.action === "curve") {
    return render(turn, request, page, months);
  }
  return await drill(turn, request, page, months);
}

// A calendar or daily lookup can replace the period object. Keep the route
// back to the source curve only within that same account and date selection.
function sameSelection(before: Scope, after: Scope) {
  if (!before.account || before.account !== after.account) {
    return false;
  }
  if (before.calendar) {
    return (
      before.calendar.month === after.calendar?.month ||
      (after.period?.start === after.period?.end &&
        after.period?.start.slice(0, 7) === before.calendar.month)
    );
  }
  return Boolean(
    before.period &&
      before.period.start === after.period?.start &&
      before.period.end === after.period.end
  );
}

export async function retainCurveOrigin(
  turn: Turn,
  reply: ChatResponse
): Promise<ChatResponse> {
  const { prior } = turn;
  const { review } = reply;
  if (!prior?.curveOrigin || review?.kind !== "ths") {
    return reply;
  }
  if (!sameSelection(prior, review)) {
    return review.curveOrigin
      ? { ...reply, review: { ...review, curveOrigin: undefined } }
      : reply;
  }
  const { source } = prior.curveOrigin;
  // A revised peak outside the smaller interval can change the entire
  // drawdown. Even a same-day follow-up must check those other months.
  const evidence = await readPeriodHistory(turn, source, source);
  if (typeof evidence === "string") {
    return { text: stale };
  }
  return { ...reply, review: { ...review, curveOrigin: prior.curveOrigin } };
}
