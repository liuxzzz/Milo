import {
  type ChatResponse,
  isFundRedemption,
  isRedemptionPeriodValid,
  parseRedemptionQuestion,
  type RedemptionTerms,
  type ReviewScope,
  type StoredThsMonth,
  timelinePageSize,
} from "@milo/contracts";
import {
  analyzeThsRedemption,
  thsRedemptionCurrencyIssue,
  thsRedemptionInstrumentIssue,
  thsTradeSide,
} from "@milo/domain";
import { nextPage } from "./review-query.js";
import { rangeMonths } from "./ths-cycle-evidence.js";
import { type PeriodTurn, readPeriodHistory } from "./ths-period-review.js";
import { renderThsList } from "./ths-review.js";
import { previousPage } from "./ths-timeline.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Saved = Extract<
  NonNullable<Scope["redemption"]>,
  { terms: RedemptionTerms }
>;
type Estimate = Exclude<ReturnType<typeof analyzeThsRedemption>, string>;
export interface RedemptionQuery {
  move?: number;
  question: string;
  selection?: NonNullable<Scope["redemption"]> | undefined;
  terms?: RedemptionTerms;
}

const pick =
  "请先查看「交易时间线」，选定一笔基金赎回，再用该笔的「试算赎回费」补充凭证。";
const stale =
  "申赎记录对应的月报已更新，请重新查看交易时间线，选定赎回并核对凭证。";
const guidance =
  "无法从流水金额倒推赎回费或到账金额。可点「试算赎回费」，按确认单和有效费率表补全净值日、单位净值与费率。";
const malformed =
  /试算赎回费.*(?:[#L\d%％]|月初|净值|费率)|人民币场外基金.*先进先出/u;
const feeQuestion =
  /^(?:请|帮我)?(?:核对|试算|查看|看看|计算|复算)?\s*(?<row>#[1-9]\d{0,6}-[1-9]\d{0,4}|L[1-9]\d{0,8}|(?:最近|最早|最新|最后)的?[一1][笔条])?\s*(?:[这那该]一?笔)?的?(?<fund>基金)?赎回(?:的)?(?:费率|费用|手续费|费|净额|到账金额|持有天数|持有期)(?:是|有|了)?(?:多少[钱元天]?|怎么算|怎么计算|几天)?[吗呢啊？?。！!]*$/iu;
const lotTopic =
  /^(?:请|帮我)?(?:再看|核对|看看|查看|复算|按)?(?:[这那该]一?笔)?的?(?:申购批次|批次明细|批次|持有期|持有天数|持有了?几天|持有了?多少天|费率档位|赎回明细|净值日|单位净值|到账金额|实到账|实收费|到账差额)(?:是多少|是哪天|多少|呢|吗|[？?。！!])*$/u;
const follow =
  /^(?:[这那该]一?笔)?的?(?:赎回后)?(?:净额|费用|费率|手续费|还剩|剩余份额|剩余|差额|实际到账|到账|到账差额|明细|怎么算|复算)(?:是|了)?(?:多少[钱元份]?|几份|怎么算)?[吗呢啊？?。！!]*$/u;
const recent = /^最/u;

function selected(scope?: Scope) {
  const page = scope?.windowRows;
  if (page?.kind === "trades" && page.selected && !page.replay) {
    return `L${page.selected}`;
  }
  if (scope?.view === "trades" && scope.account && scope.entry) {
    return `#${scope.account}-${scope.entry}`;
  }
}

// Rewrite only a complete question. Extra dates, symbols and account filters
// must go through normal ledger selection, never inherit the last receipt.
export function redemptionQuery(
  q: string,
  prior?: Scope
): RedemptionQuery | string | undefined {
  const current = selected(prior);
  const parsed = parseRedemptionQuestion(q);
  const selection = prior?.redemption;
  if (parsed) {
    return current === parsed.ref
      ? {
          question: current,
          terms: parsed.terms,
          selection,
        }
      : pick;
  }
  return naturalQuery(q, prior, current);
}

function naturalQuery(
  q: string,
  prior: Scope | undefined,
  current: string | undefined
) {
  if (malformed.test(q)) {
    return `试算条件或编号无效。${pick}`;
  }
  const explicit = feeQuestion.exec(q);
  const row = explicit?.groups?.row?.toUpperCase();
  if (row && prior?.windowRows?.replay) {
    return pick;
  }
  if (row && recent.test(row)) {
    return { question: `${row}${explicit?.groups?.fund ?? ""}赎回` };
  }
  const selection = prior?.redemption;
  const saved = selection && "terms" in selection ? selection : undefined;
  const move = saved && Number(nextPage.test(q)) - Number(previousPage.test(q));
  if (
    !(
      explicit ||
      (prior?.redemption && (lotTopic.test(q) || follow.test(q))) ||
      move
    )
  ) {
    return;
  }
  const ref = row ?? current;
  if (!ref) {
    return pick;
  }
  if (ref === current && saved) {
    return {
      question: ref,
      terms: saved.terms,
      selection: saved,
      move: move ?? 0,
    };
  }
  return { question: ref };
}

function receipt(
  label: string,
  input: string | undefined,
  expected: Estimate["fee"],
  matches: boolean | null
) {
  if (input === undefined || matches === null) {
    return `${label}未提供`;
  }
  const diff = expected.minus(input);
  const result = matches
    ? "与试算一致"
    : `试算比凭证${diff.gt(0) ? "多" : "少"} ${diff.abs().toFixed(2)} 元`;
  return `${label} ${input} 元（${result}）`;
}

function decimal(value: Estimate["shares"]) {
  return value.toFixed(value.decimalPlaces());
}

function report(result: Estimate, r: Saved) {
  const { terms, offset, history } = r;
  const { lots, shares, fee, net, gross, remaining, assumedCurrency } = result;
  const shown = lots.slice(offset, offset + timelinePageSize);
  const end = offset + shown.length;
  const rates = terms.tiers.map((t) => `${t.days} 天起 ${t.rate}%`).join("、");
  return [
    `**试算赎回费 ${fee.toFixed(2)} 元，预计到账 ${net.toFixed(2)} 元**`,
    assumedCurrency &&
      "相关月报的账户目录均未注明币种，仅按你确认的人民币条件试算。",
    `赎回 ${decimal(shares)} 份 × 单位净值 ${terms.nav} 元，合计 ${gross.toFixed(2)} 元。按本次确认日计算，赎回后剩余 ${decimal(remaining)} 份。`,
    `你填写的凭证 · ${receipt("实收费", terms.fee, fee, result.feeMatches)}，${receipt("实到账", terms.net, net, result.netMatches)}。原流水金额不用于推算实收或盈亏。`,
    `你确认的净值日为 ${terms.navDate}，费率有效期为 ${terms.validFrom} 至 ${terms.validThrough}。按持有天数分档，${rates}。`,
    `从 ${terms.startMonth} 月初 0 份开始，按先进先出扣除历次赎回。持有天数按申购确认日至 ${history.end} 的自然日差计算，每批费用四舍五入到分。`,
    `**申购批次 ${offset + 1}–${end}，共 ${lots.length} 批** · 编号对应各自月报`,
    shown
      .map(
        (l) =>
          `- ${l.date} #${l.account}-${l.entry} · 本次用 ${decimal(l.shares)} 份，持有 ${l.days} 天，费率 ${decimal(l.rate)}%，费用 ${l.fee.toFixed(2)} 元`
      )
      .join("\n"),
    end < lots.length && "回复「下一页」继续核对申购批次。",
    offset > 0 && "回复「上一页」回看前面的批次。",
    "本机按你填写的条件试算，实际扣费和到账以基金确认单为准。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

interface Source {
  account: number;
  entry: number;
  month: StoredThsMonth;
  pinned: StoredThsMonth[];
}

type Turn = PeriodTurn & { redemption?: RedemptionQuery | undefined };
function lengthOf(scope: Scope) {
  return [
    scope.period,
    scope.comparison?.earlier,
    scope.comparison?.later,
    scope.curveOrigin?.source,
  ].reduce((n, p) => n + (p?.versions.length ?? 0), 0);
}
function changed(months: StoredThsMonth[], source: Source, saved?: Saved) {
  const versions = new Map(months.map((m) => [m.month, m.revision]));
  if (
    source.pinned.some(
      (m) => versions.has(m.month) && versions.get(m.month) !== m.revision
    )
  ) {
    return true;
  }
  if (!saved) {
    return false;
  }
  const { history } = saved;
  return rangeMonths(history.start.slice(0, 7), history.end.slice(0, 7)).some(
    (key, i) => versions.has(key) && versions.get(key) !== history.versions[i]
  );
}

async function calculate(
  turn: Turn,
  source: Source,
  scope: Scope,
  terms: RedemptionTerms,
  date: string
) {
  const { month, account, entry } = source;
  const start = `${terms.startMonth}-01`;
  if (!isRedemptionPeriodValid(terms, date)) {
    return "请核对起始月、净值日与确认日，费率表须覆盖净值日和赎回确认日。";
  }
  if (
    rangeMonths(terms.startMonth, month.month).length + lengthOf(scope) >
    1200
  ) {
    return "月份跨度过长，请缩短区间或从单月流水进入试算。";
  }
  const { selection, move } = turn.redemption ?? {};
  const saved = selection && "terms" in selection ? selection : undefined;
  const months = await readPeriodHistory(
    turn,
    { start, end: date },
    saved?.history.start === start ? saved.history : undefined
  );
  if (typeof months === "string") {
    return saved && start === saved.history.start ? stale : months;
  }
  if (changed(months, source, saved)) {
    return stale;
  }
  const estimate = analyzeThsRedemption(
    months,
    { month: month.month, account, entry },
    terms
  );
  if (typeof estimate === "string") {
    return estimate;
  }
  const target =
    move === undefined ? 0 : (saved?.offset ?? 0) + move * timelinePageSize;
  const offset = Math.max(
    0,
    Math.min(
      target,
      Math.floor((estimate.lots.length - 1) / timelinePageSize) *
        timelinePageSize
    )
  );
  const redemption = {
    account,
    entry,
    offset,
    terms,
    ref: scope.windowRows
      ? `L${scope.windowRows.selected}`
      : `#${account}-${entry}`,
    history: { start, end: date, versions: months.map((m) => m.revision) },
  };
  const boundary =
    target < 0 ? "已是第一页申购批次。" : "已是最后一页申购批次。";
  const notice = target === offset ? "" : boundary;
  return {
    redemption,
    text: [notice, report(estimate, redemption)].filter(Boolean).join("\n\n"),
  };
}

export async function withRedemption(
  turn: Turn,
  answer: ChatResponse,
  source: Source
): Promise<ChatResponse> {
  const scope = answer.review;
  const { account, entry, month } = source;
  const book = month.accounts[account - 1];
  const row = book?.transactions[entry - 1];
  if (
    !(
      scope?.kind === "ths" &&
      book?.kind === "fund" &&
      row &&
      isFundRedemption(row.operation)
    )
  ) {
    return turn.redemption ? { text: pick, review: turn.prior } : answer;
  }
  const { timeline } = answer;
  const ref = timeline?.selected;
  const item = timeline?.items.find((t) => t.ref === ref);
  if (!(timeline && ref && item && isFundRedemption(item.operation))) {
    return answer;
  }
  const selection = turn.redemption?.selection;
  if (
    selection &&
    (selection.entry !== entry ||
      selection.account !== account ||
      ("date" in selection ? selection.date : selection.history.end) !==
        row.date)
  ) {
    return { text: stale };
  }
  const issue =
    thsRedemptionCurrencyIssue(book) ??
    thsRedemptionInstrumentIssue(book, month.through, row.symbol, row.date);
  if (issue) {
    return {
      ...answer,
      timeline: { ...timeline, redemptionBlocked: true },
      text: `${answer.text}\n\n${issue}`,
    };
  }
  const terms = turn.redemption?.terms;
  const result = terms
    ? await calculate(turn, source, scope, terms, row.date)
    : guidance;
  if (result === stale) {
    return { text: stale };
  }
  if (typeof result === "string") {
    return {
      ...answer,
      review: { ...scope, redemption: { ref, account, entry, date: row.date } },
      text: `${answer.text}\n\n${result}`,
    };
  }
  return {
    ...answer,
    review: { ...scope, redemption: result.redemption },
    text: `${answer.text}\n\n${result.text}`,
  };
}

// A direct sale or redemption has no list origin. Rebuild its real page
// so returning to the timeline keeps the source numbering.
export async function monthlyTradeDetail(turn: Turn, answer: ChatResponse) {
  const { data } = turn;
  const scope = answer.review;
  if (
    scope?.kind !== "ths" ||
    !scope.account ||
    !scope.entry ||
    scope === turn.prior
  ) {
    return answer;
  }
  const { account, entry, symbol } = scope;
  const book = data.accounts[account - 1];
  const row = book?.transactions[entry - 1];
  if (!(book && row)) {
    return turn.redemption ? { text: pick, review: turn.prior } : answer;
  }
  const sale = book.kind === "stock" && thsTradeSide(row.operation) === "卖出";
  if (!(sale || (book.kind === "fund" && isFundRedemption(row.operation)))) {
    return turn.redemption ? { text: pick, review: turn.prior } : answer;
  }
  let detail = answer;
  if (!answer.timeline) {
    const index = book.transactions.filter(
      (t, i) =>
        (!symbol || t.symbol === symbol) &&
        (t.date > row.date || (t.date === row.date && i < entry - 1))
    ).length;
    const offset = Math.floor(index / timelinePageSize) * timelinePageSize;
    const { timeline } = renderThsList(data, {
      ...scope,
      entry: undefined,
      offset,
    });
    const ref = `#${account}-${entry}`;
    const choices = timeline?.items.map((t) => t.ref);
    if (!(timeline && choices?.includes(ref))) {
      return sale ? answer : { text: pick };
    }
    detail = {
      ...answer,
      timeline: { ...timeline, selected: ref },
      review: {
        ...scope,
        timelineOrigin: { account, symbol, offset, choices },
      },
    };
  }
  return await withRedemption(turn, detail, {
    account,
    entry,
    month: data,
    pinned: [data],
  });
}
