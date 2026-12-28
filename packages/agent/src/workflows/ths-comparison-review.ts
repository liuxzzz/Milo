import type { ChatResponse, ReviewScope } from "@milo/contracts";
import { parseComparisonDates } from "./ths-comparison-dates.js";
import {
  type ComparisonEvidence,
  type ComparisonScope,
  comparisonEvidence,
} from "./ths-comparison-evidence.js";
import { comparisonPositions } from "./ths-comparison-positions.js";
import { comparisonGroups, comparisonReport } from "./ths-comparison-report.js";
import {
  chooseComparison,
  comparisonSelection,
  comparisonTag,
  pickIndex,
  positionIntent,
  wantsOne,
} from "./ths-comparison-selection.js";
import { itemMatches } from "./ths-contribution.js";
import { parseThsPeriod } from "./ths-period.js";
import type { PeriodTurn } from "./ths-period-review.js";
import type { ReadPositionSnapshots } from "./ths-position-review.js";
import { nextPage } from "./ths-review.js";
import { seriesFocus } from "./ths-series-focus.js";
import { textField } from "./ths-trade-detail.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Groups = ReturnType<typeof comparisonGroups>;
const leave =
  /所选月|选中月|当月|该月|月报|交易流水|清仓|资金变动|每日|日历|成交明细|手续费|备注|#/u;
function previous(scope?: Scope): ComparisonScope | undefined {
  return scope?.view === "comparison" && scope.comparison
    ? { ...scope, comparison: scope.comparison }
    : undefined;
}

function focus(
  evidence: ComparisonEvidence,
  scope: ComparisonScope,
  groups: Groups,
  index?: number
): ComparisonScope | string {
  const choices = groups.flatMap((group) => group.rows);
  const row =
    index === undefined && choices.length === 1
      ? choices[0]
      : choices.find((c) => c.index === index);
  if (!row) {
    return chooseComparison;
  }
  const { symbol, market, type } = row.line;
  if (
    [symbol, market].some(
      (value) => textField(evidence.data, value) === "含敏感信息，已隐藏"
    )
  ) {
    return "该证券标识含敏感信息，无法继续追问。";
  }
  const instrument = (["stock", "fund"] as const).find((kind) =>
    itemMatches(type, kind)
  );
  if (!instrument) {
    return "账本没有提供可识别的品种类型，无法单独跟踪这项记录。";
  }
  return {
    ...scope,
    account: row.account,
    symbol,
    instrument,
    offset: 0,
    comparison: { ...scope.comparison, choices: [], filter: "all", market },
  };
}

export function visibleSecurity(
  evidence: ComparisonEvidence,
  text: string,
  last: ComparisonScope
) {
  const tagged = comparisonTag.test(text);
  if (!tagged && last.symbol) {
    return last;
  }
  const { choices } = last.comparison;
  if (!tagged && choices.length !== 1) {
    return chooseComparison;
  }
  const index = tagged ? pickIndex(text, last.comparison) : choices[0];
  if (index === undefined) {
    return chooseComparison;
  }
  return focus(evidence, last, comparisonGroups(evidence, last), index);
}

function resolve(
  evidence: ComparisonEvidence,
  text: string,
  prior: Scope | undefined
): ComparisonScope | string {
  const last = previous(prior);
  if (last && nextPage.test(text)) {
    return { ...last, offset: (last.offset ?? 0) + 1 };
  }
  if (comparisonTag.test(text)) {
    return last ? visibleSecurity(evidence, text, last) : chooseComparison;
  }
  if (last && wantsOne(text)) {
    const selected = visibleSecurity(evidence, text, last);
    return typeof selected === "string"
      ? selected
      : comparisonSelection(evidence, text, selected);
  }
  return comparisonSelection(evidence, text, prior);
}

interface Turn extends PeriodTurn {
  positionSnapshots: ReadPositionSnapshots | undefined;
}

async function answer(
  turn: Turn,
  evidence: ComparisonEvidence,
  text: string,
  prior?: Scope,
  market?: string
): Promise<ChatResponse> {
  const scope = resolve(evidence, text, prior);
  if (typeof scope === "string") {
    return { text: scope, review: turn.prior };
  }
  if (market && scope.symbol === prior?.symbol) {
    scope.comparison.market = market;
  }
  const groups = comparisonGroups(evidence, scope);
  if (positionIntent.test(text)) {
    const target =
      scope.symbol && scope.account ? scope : focus(evidence, scope, groups);
    if (typeof target === "string") {
      const list = comparisonReport(evidence, scope, groups, previous(prior));
      return { ...list, text: `${target}\n\n${list.text}` };
    }
    return await comparisonPositions(
      evidence,
      target,
      turn.positionSnapshots,
      turn.signal
    );
  }
  return comparisonReport(evidence, scope, groups, previous(prior));
}

function resume(turn: Turn, q: string) {
  const prior = previous(turn.prior);
  if (
    !prior ||
    leave.test(q) ||
    parseThsPeriod(q, turn.today, turn.dateLikeNames)
  ) {
    return;
  }
  return prior;
}

// A displayed ordinal belongs to the ranking that produced it. Resolve it
// against those revisions before applying a new pair of dates.
async function linkedSecurity(
  turn: Turn,
  text: string,
  prior: ComparisonScope
): Promise<
  { selected: ComparisonScope; original: ComparisonEvidence } | ChatResponse
> {
  const original = await comparisonEvidence(
    turn,
    prior.comparison,
    prior.comparison
  );
  if (typeof original === "string") {
    return { text: original };
  }
  const selected = visibleSecurity(original, text, prior);
  if (typeof selected === "string") {
    return { text: selected, review: prior };
  }
  return { selected, original };
}

export async function reviewThsComparison(
  turn: Turn,
  q: string
): Promise<ChatResponse | undefined> {
  const { prior, today } = turn;
  const explicit = parseComparisonDates(
    q,
    today,
    undefined,
    turn.dateLikeNames
  );
  const parsed =
    explicit ??
    (prior?.period
      ? parseComparisonDates(q, today, prior.period, turn.dateLikeNames)
      : undefined);
  if (typeof parsed === "string") {
    return { text: parsed, review: prior };
  }
  const last = parsed ? undefined : resume(turn, q);
  const ranges = parsed ?? last?.comparison;
  if (!ranges) {
    return comparisonTag.test(q)
      ? { text: chooseComparison, review: prior }
      : undefined;
  }
  const evidence = await comparisonEvidence(turn, ranges, last?.comparison);
  if (typeof evidence === "string") {
    return { text: evidence };
  }
  if (!parsed) {
    return answer(turn, evidence, q, last);
  }
  let { text } = parsed;
  let source = turn;
  let resolved: ComparisonEvidence | undefined;
  const old = previous(prior);
  if (old && (comparisonTag.test(text) || (wantsOne(text) && !old.symbol))) {
    const linked = await linkedSecurity(turn, text, old);
    if ("text" in linked) {
      return linked;
    }
    source = { ...turn, prior: linked.selected };
    resolved = linked.original;
    text = text.replace(comparisonTag, "这只");
  }
  const bound = await seriesFocus(source, evidence, text, {
    implicit: !explicit,
    resolved,
  });
  if (typeof bound === "string") {
    return { text: bound };
  }
  return answer(turn, evidence, bound.text, bound.focus, bound.market);
}
