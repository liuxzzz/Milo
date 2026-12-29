import type { ChatResponse, StoredThsMonth } from "@milo/contracts";
import { readAccount, securityIn, symbolIssue } from "./review-query.js";
import { parseComparisonDates } from "./ths-comparison-dates.js";
import {
  type ComparisonEvidence,
  comparisonEvidence,
} from "./ths-comparison-evidence.js";
import { comparisonGroups } from "./ths-comparison-report.js";
import { visibleSecurity } from "./ths-comparison-review.js";
import {
  accountRef,
  allAccounts as allBooks,
  comparisonTag,
  wantsOne,
} from "./ths-comparison-selection.js";
import { parseThsPeriod } from "./ths-period.js";
import {
  changedInstrument,
  type PeriodTurn,
  readPeriodContext,
} from "./ths-period-review.js";
import {
  type ReadPositionSnapshots,
  reviewThsPositions,
} from "./ths-position-review.js";
import type { RedemptionQuery } from "./ths-redemption-review.js";
import { seriesFocus } from "./ths-series-focus.js";
import { textField } from "./ths-trade-detail.js";
import {
  invalidRow,
  needsPair,
  positionTag,
  recognized,
  rowTag,
  type Scope,
  stripTag,
  unknownFilter,
} from "./ths-window-query.js";
import type { WindowSource } from "./ths-window-rows.js";

export interface Turn extends PeriodTurn {
  closureLimit?: number;
  positionSnapshots: ReadPositionSnapshots | undefined;
  redemption?: RedemptionQuery | undefined;
}
export interface WindowContext {
  directory: StoredThsMonth;
  question: string;
  resumed: boolean;
  scope: Scope;
  windows: WindowSource[];
}

const accounts = /(?:股票|基金)(?:账户|账号)/gu;
const allItems = /全部证券|所有证券|全部股票|所有股票|所有品种|全部品种/u;
const explicitTarget = /账户|账号|全部|所有|证券代码|股票|基金|个股|[a-z\d]/iu;
const holding = /股票|个股/u;
function typeOf(s: string) {
  if (s.includes("基金")) {
    return "fund" as const;
  }
  return holding.test(s) ? ("stock" as const) : undefined;
}
const bothTypes = /(?:股票|个股).*基金|基金.*(?:股票|个股)/u;
const pickBook = "请先从上一页选择一个账户和证券，再查看对应的流水。";
const rangeChanged =
  "编号属于上一轮的日期范围。请先按新日期查询列表，再选择本页编号。";

function pairSource(
  evidence: ComparisonEvidence,
  side: "earlier" | "later"
): WindowSource {
  const { period, months } = evidence[side];
  return { side, months, start: period.start, end: period.end };
}

function priorFocus(evidence: ComparisonEvidence, prior: Scope, text: string) {
  if (!prior.comparison) {
    return invalidRow;
  }
  const tag = comparisonTag.exec(text)?.[0];
  const last = { ...prior, comparison: prior.comparison };
  if (!(tag || wantsOne(text))) {
    if (
      !(prior.windowRows || prior.symbol) &&
      prior.comparison.filter !== "all" &&
      prior.comparison.choices.length === 1 &&
      !explicitTarget.test(text) &&
      recognized(text) &&
      comparisonGroups(evidence, last).flatMap((group) => group.rows).length ===
        1
    ) {
      return visibleSecurity(evidence, text, last);
    }
    return prior;
  }
  return visibleSecurity(evidence, tag ?? text, last);
}

async function paired(
  turn: Turn,
  q: string,
  ranges: Parameters<typeof comparisonEvidence>[1],
  resumed: boolean
): Promise<WindowContext | ChatResponse> {
  const { prior } = turn;
  const evidence = await comparisonEvidence(
    turn,
    ranges,
    resumed ? prior?.comparison : undefined
  );
  if (typeof evidence === "string") {
    return { text: evidence };
  }
  const scope: Scope = {
    kind: "ths",
    view: "comparison",
    month: turn.data.month,
    revision: turn.data.revision,
    comparison: {
      earlier: evidence.earlier.period,
      later: evidence.later.period,
      choices: [],
      filter: "all",
    },
  };
  if (!resumed) {
    const bound = await seriesFocus(turn, evidence, q);
    if (typeof bound === "string") {
      return { text: bound };
    }
    if (bound.focus) {
      const { account, asset, instrument, symbol } = bound.focus;
      Object.assign(scope, { account, asset, instrument, symbol });
      if (scope.comparison && bound.market) {
        scope.comparison.market = bound.market;
      }
    }
  }
  const focus = resumed && prior ? priorFocus(evidence, prior, q) : scope;
  if (typeof focus === "string") {
    return { text: focus, review: prior };
  }
  return {
    directory: evidence.data,
    windows: [pairSource(evidence, "earlier"), pairSource(evidence, "later")],
    scope: focus,
    question: q,
    resumed,
  };
}

async function single(
  turn: Turn,
  q: string,
  range: { start: string; end: string },
  resumed: boolean
): Promise<WindowContext | ChatResponse> {
  const context = await readPeriodContext(turn, range, resumed ? "" : q);
  if ("text" in context) {
    return context;
  }
  const { current, months, period } = context;
  let scope: Scope = {
    kind: "ths",
    view: "contribution",
    month: turn.data.month,
    revision: turn.data.revision,
    period,
  };
  const tag = positionTag.exec(q)?.[0];
  if (tag) {
    if (turn.prior?.windowRows) {
      return { text: "请先回到仓位列表再选择 P 编号。", review: turn.prior };
    }
    const selected = await reviewThsPositions(turn, tag);
    if (
      !(
        selected?.review?.kind === "ths" &&
        selected.review.symbol &&
        selected.review.position &&
        !selected.review.position.choices.length
      )
    ) {
      return selected ?? { text: pickBook };
    }
    scope = selected.review;
  } else if (resumed && turn.prior?.view === "cash") {
    // The trade list has its own page and resolves rows in this same period.
    scope.account = turn.prior.account;
    scope.asset = turn.prior.asset;
  } else if (resumed && turn.prior) {
    scope = turn.prior;
  } else if (wantsOne(q) && context.inherited?.symbol) {
    const { account, asset, instrument, symbol } = context.inherited;
    scope = { ...scope, account, asset, instrument, symbol };
    if (changedInstrument(context, scope, turn.prior)) {
      return {
        text: "同一证券代码在两个区间对应不同市场或品种，请核对后重新指定。",
      };
    }
  } else if (accountRef.test(q) && context.inherited?.account) {
    scope.account = context.inherited.account;
    scope.asset = context.inherited.asset;
  }
  return {
    scope,
    directory: current.lookup,
    windows: [{ start: period.start, end: period.end, months, side: "period" }],
    question: q,
    resumed,
  };
}

export async function windowContext(
  turn: Turn,
  q: string
): Promise<WindowContext | ChatResponse | undefined> {
  const { today, prior } = turn;
  const pair = parseComparisonDates(q, today, undefined, turn.dateLikeNames);
  const range = pair ? undefined : parseThsPeriod(q, today, turn.dateLikeNames);
  const tag = rowTag.test(q) || positionTag.test(q) || comparisonTag.test(q);
  if ((range || pair) && tag) {
    return { text: rangeChanged, review: prior };
  }
  if (typeof pair === "string") {
    return { text: pair, review: prior };
  }
  if (typeof range === "string") {
    return { text: range, review: prior };
  }
  if (pair) {
    return await paired(turn, pair.text, pair, false);
  }
  if (range) {
    return await single(turn, range.text, range, false);
  }
  if (prior?.comparison) {
    return await paired(turn, q, prior.comparison, true);
  }
  if (needsPair(q)) {
    return { text: "请先指定两段日期，再查询两期流水。", review: prior };
  }
  if (prior?.period) {
    return await single(turn, q, prior.period, true);
  }
  if (rowTag.test(q)) {
    return { text: invalidRow, review: prior };
  }
}

function sameChoice(
  scope: Scope,
  q: string,
  account?: number,
  symbol?: string | null
) {
  if (
    (wantsOne(q) && !scope.symbol) ||
    (accountRef.test(q) && !scope.account)
  ) {
    return false;
  }
  if (
    (wantsOne(q) || comparisonTag.test(q) || positionTag.test(q)) &&
    ((account && account !== scope.account) ||
      (symbol && symbol !== scope.symbol))
  ) {
    return false;
  }
  return true;
}

function checkInstrument(
  directory: StoredThsMonth,
  books: StoredThsMonth["accounts"],
  scope: Scope,
  q: string,
  selected: string | undefined
) {
  if (selected) {
    if (textField(directory, selected) === "含敏感信息，已隐藏") {
      return unknownFilter;
    }
    const issue = symbolIssue(books, selected);
    if (issue) {
      return issue;
    }
  }
  if (
    !selected &&
    (scope.position?.filter ||
      scope.direction ||
      (scope.comparison && scope.comparison.filter !== "all")) &&
    !allItems.test(q)
  ) {
    return scope.comparison
      ? "请先用本页 B 编号选择一只证券，再查看对应流水。"
      : pickBook;
  }
}
function readSelection(context: WindowContext) {
  const { scope, directory, question: q } = context;
  if (
    (positionTag.test(q) && !scope.position) ||
    (comparisonTag.test(q) && !scope.comparison)
  ) {
    return invalidRow;
  }
  const parsed = readAccount(stripTag(q), directory);
  if (typeof parsed === "string") {
    return parsed;
  }
  if (allBooks.test(q) && (parsed.explicit || accountRef.test(q))) {
    return unknownFilter;
  }
  const account =
    parsed.explicit ?? (allBooks.test(q) ? undefined : scope.account);
  const books = directory.accounts.filter(
    (_, i) => !account || account === i + 1
  );
  const { text, symbol, ambiguous } = securityIn(parsed.input, books);
  if (
    ambiguous ||
    !recognized(text) ||
    !sameChoice(scope, q, parsed.explicit, symbol)
  ) {
    return unknownFilter;
  }
  return { account, books, explicit: parsed.explicit, text, symbol };
}

function conflictingTarget(
  scope: Scope,
  q: string,
  instrument: Scope["instrument"]
) {
  if (!(comparisonTag.test(q) || positionTag.test(q) || wantsOne(q))) {
    return false;
  }
  return (
    allBooks.test(q) ||
    allItems.test(q) ||
    (scope.instrument && instrument && instrument !== scope.instrument)
  );
}

export function selectWindow(
  context: WindowContext
): { scope: Scope; text: string } | string {
  const { directory, scope, question: q } = context;
  const selection = readSelection(context);
  if (typeof selection === "string") {
    return selection;
  }
  const { account, books, explicit, symbol, text } = selection;
  const labels = text.match(accounts)?.join(" ") ?? "";
  const types = text.replace(accounts, " ");
  if (bothTypes.test(labels) || bothTypes.test(types)) {
    return unknownFilter;
  }
  const asset =
    typeOf(labels) ?? (allBooks.test(q) || explicit ? undefined : scope.asset);
  if (account && asset && directory.accounts[account - 1]?.kind !== asset) {
    return unknownFilter;
  }
  const selected = symbol ?? (allItems.test(q) ? undefined : scope.symbol);
  const instrument = typeOf(types) ?? (symbol ? undefined : scope.instrument);
  if (conflictingTarget(scope, q, instrument)) {
    return unknownFilter;
  }
  const issue = checkInstrument(directory, books, scope, q, selected);
  if (issue) {
    return issue;
  }
  const comparison = scope.comparison && {
    ...scope.comparison,
    market: selected === scope.symbol ? scope.comparison.market : undefined,
  };
  return {
    scope: {
      ...scope,
      account,
      asset,
      instrument,
      symbol: selected,
      comparison,
    },
    text,
  };
}
