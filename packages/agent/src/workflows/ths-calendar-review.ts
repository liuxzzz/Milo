import type {
  ChatResponse,
  ReviewCalendars,
  StoredThsMonth,
} from "@milo/contracts";
import { buildThsCalendar } from "@milo/domain";
import {
  type CalendarRequest,
  calendarHint,
  calendarRequest,
  dayHint,
  explicitDay,
  inspectDay,
  onThisDay,
  plainCalendar,
  removeDay,
} from "./ths-calendar-query.js";
import { periodDirectory, reviewThsPeriod } from "./ths-period-review.js";
import { monthSource, readAccount } from "./ths-review.js";
import type { Turn } from "./ths-window-context.js";
import type { Scope } from "./ths-window-query.js";
import { reviewWindowRows } from "./ths-window-review.js";

const instrument = /(?:股票|基金)(?!账户|账号)/gu;
const more = /有哪些|有什么|有哪些笔|哪几笔/gu;
const unit = /^[A-Za-z]{3}$/u;
const all = /全部账户|所有账户|各账户|每个账户/u;
const kindConflict = /股票.*基金|基金.*股票/u;
const trade = /流水|交易|买卖|成交/u;
const analysis = /归因|贡献|拖累|哪些股票|哪只股票/u;
const details =
  /收益归因|盈亏归因|收益贡献|交易流水|交易记录|交易明细|买卖记录|买卖明细|流水|交易|买卖|成交|归因|贡献|详情|展开|具体|按日|单日/gu;
const onlyDay =
  /^(?:请|看|帮我|查|只看|再看|查看|的|复盘|详情|展开|[\s呢吧吗？?。，,！!])*$/u;
const accountRef = /这个账户|该账户/u;
const stale = "日历对应的月报已更新，请重新查询盈亏日历。";
const pageSize = 2;
type Summary = ReturnType<typeof buildThsCalendar>;
interface Account {
  account: number;
  book: StoredThsMonth["accounts"][number];
}
interface CalendarBook {
  accounts: Account[];
  directory: StoredThsMonth;
  source: StoredThsMonth;
}

async function loadMonth(
  turn: Turn,
  request: CalendarRequest
): Promise<CalendarBook | string> {
  const { month, resume, inherit } = request;
  const { data, prior } = turn;
  const source =
    month === data.month
      ? data
      : (await turn.readRange?.(month, month))?.find((m) => m.month === month);
  turn.signal.throwIfAborted();
  if (!source) {
    return `本机缺少 ${month} 月报，请先在「本机复盘」中同步这个月。`;
  }
  const period = prior?.period;
  const previousVersion =
    inherit && period?.start.startsWith(month) ? period.versions[0] : undefined;
  const pinned = resume ? prior?.calendar?.revision : previousVersion;
  if (pinned && pinned !== source.revision) {
    return stale;
  }
  const range = { start: `${month}-01`, end: source.through };
  const { lookup, sources } = periodDirectory(data, [source], range);
  const accounts = lookup.accounts.flatMap((a, i) => {
    const book = sources.get(a.externalId)?.[0];
    return book ? [{ account: i + 1, book }] : [];
  });
  return { source, directory: lookup, accounts };
}

function accountKind(input: string) {
  if (input.includes("股票")) {
    return "stock" as const;
  }
  return input.includes("基金") ? ("fund" as const) : undefined;
}

function select(turn: Turn, request: CalendarRequest, book: CalendarBook) {
  const { prior, data } = turn;
  const parsed = readAccount(request.text, book.directory);
  if (typeof parsed === "string") {
    return parsed;
  }
  const { explicit, input } = parsed;
  const reset = all.test(input);
  if (kindConflict.test(input) || (reset && explicit)) {
    return calendarHint;
  }
  const kind = accountKind(request.day ? input.replace(instrument, "") : input);
  const last = request.inherit && !reset ? prior : undefined;
  const account = explicit ?? (kind ? undefined : last?.account);
  const asset = kind ?? (explicit ? undefined : last?.asset);
  if (accountRef.test(input) && !account) {
    return dayHint;
  }
  // Account numbers beyond the selected directory are only meaningful
  // inside the historical month in which they were introduced.
  if (
    account &&
    account > data.accounts.length &&
    last &&
    !request.resume &&
    last.calendar
  ) {
    return "切换月份后无法沿用历史账户序号。请查询新月份的全部账户。";
  }
  const accounts = book.accounts.filter(
    (a) =>
      (!account || account === a.account) && (!asset || asset === a.book.kind)
  );
  if (!accounts.length) {
    return "该月没有与账户序号和类型相符的记录，请先查看全部账户的盈亏日历。";
  }
  return { accounts, account, asset, input };
}

function extremes(result: Summary, focus: "best" | "worst") {
  const dates = result[focus];
  if (!dates.length) {
    return focus === "best" ? "未见已知盈利日" : "未见已知亏损日";
  }
  const value = result.days.find((d) => d.date === dates[0])?.profit;
  const title = focus === "best" ? "盈利最多" : "亏损最多";
  return `${title} ${dates.map((d) => `${Number(d.slice(-2))} 日`).join("、")}（${focus === "best" ? "+" : ""}${value}）`;
}

function calendarCard(
  { book, account }: Account,
  source: StoredThsMonth,
  focus: CalendarRequest["focus"]
) {
  const result = buildThsCalendar(book, source.through);
  const { days, gains, losses, flat, note } = result;
  const currency =
    book.currency && unit.test(book.currency)
      ? book.currency.toUpperCase()
      : null;
  const calendar = {
    month: source.month,
    through: source.through,
    account,
    kind: book.kind,
    currency,
    days,
  } satisfies ReviewCalendars[number];
  const header = `**账户 ${account} · ${book.kind === "stock" ? "股票" : "基金"} · ${currency ?? "币种未知"}**`;
  const statistics =
    gains + losses + flat
      ? `盈利 ${gains} 天，亏损 ${losses} 天，持平 ${flat} 天。`
      : "没有已知的账户日盈亏。";
  const summary = (
    focus
      ? [extremes(result, focus)]
      : [gains && extremes(result, "best"), losses && extremes(result, "worst")]
  )
    .filter(Boolean)
    .join("，");
  const text = [header, statistics, summary, note].filter(Boolean).join("  \n");
  return { text, calendar };
}

function render(
  turn: Turn,
  source: StoredThsMonth,
  request: CalendarRequest,
  selection: Exclude<ReturnType<typeof select>, string>
): ChatResponse {
  const { accounts, account, asset } = selection;
  const { offset, focus } = request;
  const pages = Math.ceil(accounts.length / pageSize);
  if (offset < 0 || offset >= pages) {
    return {
      text: offset < 0 ? "已是第一页。" : "已是最后一页。",
      review: turn.prior,
    };
  }
  const cards = accounts
    .slice(offset * pageSize, (offset + 1) * pageSize)
    .map((row) => calendarCard(row, source, focus));
  const calendars = cards.map((c) => c.calendar);
  const paging =
    pages > 1
      ? `第 ${offset + 1}/${pages} 页。${offset + 1 < pages ? "回复「下一页」继续。" : ""}${offset ? "回复「上一页」返回。" : ""}`
      : "";
  const text = [
    `**${source.month} 盈亏日历**`,
    ...cards.map((c) => c.text),
    paging,
    "按账户日盈亏统计，未提供的日期不补零。选择日期可看当天归因和证券交易流水。",
    monthSource(source),
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    text,
    calendars,
    review: {
      kind: "ths",
      month: turn.data.month,
      revision: turn.data.revision,
      view: "calendar",
      account,
      asset,
      offset,
      calendar: {
        month: source.month,
        revision: source.revision,
        accounts: calendars.map((c) => c.account),
        focus,
      },
    },
  };
}

function chooseDay(
  turn: Turn,
  book: CalendarBook,
  request: CalendarRequest,
  accounts: Account[]
) {
  const last = request.resume && turn.prior?.calendar;
  const visible = last
    ? accounts.filter((a) => last.accounts.includes(a.account))
    : accounts;
  const [entry] = visible;
  if (!entry || visible.length !== 1) {
    return dayHint;
  }
  const result = buildThsCalendar(entry.book, book.source.through);
  const ranked = request.focus ? result[request.focus] : [];
  const dates = request.day ? [request.day] : ranked;
  const [date] = dates;
  if (!date) {
    return "这个账户没有符合条件的已知盈亏日，不能推断日期。";
  }
  if (dates.length !== 1) {
    return `有多个并列日期（${dates.join("、")}），请明确指定其中一天。`;
  }
  if (date > book.source.through || !result.days.some((d) => d.date === date)) {
    return `${date} 没有同步到可核对的账户记录，不能按零计算。`;
  }
  return { date, account: entry.account };
}

async function openDay(
  turn: Turn,
  book: CalendarBook,
  request: CalendarRequest,
  selection: Exclude<ReturnType<typeof select>, string>
): Promise<ChatResponse> {
  const { input, accounts } = selection;
  if (
    (trade.test(input) && analysis.test(input)) ||
    (request.focus && !plainCalendar(input.replace(details, " ")))
  ) {
    return { text: dayHint, review: turn.prior };
  }
  const choice = chooseDay(turn, book, request, accounts);
  if (typeof choice === "string") {
    return { text: choice, review: turn.prior };
  }
  const { date, account } = choice;
  const prior: Scope = {
    kind: "ths",
    month: turn.data.month,
    revision: turn.data.revision,
    view: "contribution",
    account,
    period: { start: date, end: date, versions: [book.source.revision] },
  };
  // A direct date may also carry a security, an instrument kind or a
  // direction. Resolve it using the same filters as any single-day request.
  const next = { ...turn, prior };
  const topic = trade.test(input) ? "交易流水" : "收益归因";
  const question = request.focus ? topic : removeDay(input);
  const reply = await detail(next, question);
  // Rejected filters must leave the original selection intact. The
  // temporary single-day scope is only a source anchor for lookups.
  if (reply?.review === prior) {
    return { ...reply, review: turn.prior };
  }
  return reply ?? { text: dayHint, review: turn.prior };
}

async function detail(turn: Turn, text: string) {
  const { prior } = turn;
  if (trade.test(text)) {
    const request = text.replace(more, " ");
    const question = onlyDay.test(request.replace(details, ""))
      ? "交易流水"
      : request;
    return await reviewWindowRows(turn, question);
  }
  const account = prior?.account ? `账户${prior.account} ` : "";
  const topic = onlyDay.test(text.replace(details, "")) ? "收益归因" : text;
  return await reviewThsPeriod(turn, account + topic);
}

async function onDay(turn: Turn, q: string) {
  if (!(onThisDay(q) && inspectDay(q))) {
    return;
  }
  const dated = explicitDay(q, turn.today);
  if (dated === false || (trade.test(q) && analysis.test(q))) {
    return { text: dayHint, review: turn.prior };
  }
  if (dated) {
    const question = removeDay(q);
    return trade.test(q)
      ? await reviewWindowRows(turn, question)
      : await reviewThsPeriod(turn, question);
  }
  const period = turn.prior?.period;
  if (!period || period.start !== period.end) {
    return { text: dayHint, review: turn.prior };
  }
  return (
    (await detail(turn, removeDay(q))) ?? { text: dayHint, review: turn.prior }
  );
}

export async function reviewThsCalendar(
  turn: Turn,
  q: string
): Promise<ChatResponse | undefined> {
  const { prior, data, today } = turn;
  const request = calendarRequest(q, prior, today, data.month);
  if (!request) {
    return await onDay(turn, q);
  }
  if (typeof request === "string") {
    return { text: request, review: prior };
  }
  const book = await loadMonth(turn, request);
  if (typeof book === "string") {
    return { text: book, review: book === stale ? undefined : prior };
  }
  const selected = select(turn, request, book);
  if (typeof selected === "string") {
    return { text: selected, review: prior };
  }
  if (request.day || (request.focus && inspectDay(q))) {
    return await openDay(turn, book, request, selected);
  }
  if (!plainCalendar(selected.input)) {
    return { text: calendarHint, review: prior };
  }
  return render(turn, book.source, request, selected);
}
