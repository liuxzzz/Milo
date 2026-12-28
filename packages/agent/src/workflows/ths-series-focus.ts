import type { ReviewScope } from "@milo/contracts";
import {
  accountRef,
  allAccounts,
  wantsOne,
} from "./ths-comparison-selection.js";
import type { PeriodEvidence, PeriodTurn } from "./ths-period-evidence.js";
import {
  changedInstrument,
  type PeriodAccounts,
  selectPeriodAccounts,
} from "./ths-period-review.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
const follow = /^(?:那|再看|换成|看看|改成|呢|如何|怎么样|[？?，。！!\s])*$/u;
const conflict = "请明确选择原账户、一个账户序号或全部账户。";

// A new comparison has its own ranks and pages. Only carry the user's
// subject across, after checking it against the original report.
export async function seriesFocus(
  turn: PeriodTurn,
  target: PeriodEvidence,
  text: string,
  options: { implicit?: boolean; resolved?: PeriodEvidence | undefined } = {}
): Promise<
  | { focus: Scope | undefined; text: string; market: string | undefined }
  | string
> {
  const security = wantsOne(text);
  const account = accountRef.test(text);
  const all = allAccounts.test(text);
  const continuation = !all && (options.implicit === true || follow.test(text));
  const keep = security || account || continuation;
  if (all && keep) {
    return conflict;
  }
  const context = await selectPeriodAccounts(
    turn,
    target,
    text,
    keep,
    undefined,
    options.resolved
  );
  if ("text" in context) {
    return context.text;
  }
  return bindSelection(turn, context, text, continuation);
}

function bindSelection(
  turn: PeriodTurn,
  context: PeriodAccounts,
  text: string,
  continuation: boolean
) {
  const account = accountRef.test(text);
  const security = wantsOne(text);
  const all = allAccounts.test(text);
  const {
    inherited,
    selection: { explicit },
  } = context;
  if (
    explicit &&
    (account || all || (security && inherited?.account !== explicit))
  ) {
    return conflict;
  }

  if (account && !inherited?.account) {
    return "请先指定要比较的账户序号。";
  }
  if (security && !inherited?.symbol) {
    return "请先从原列表选择一只证券，再换期比较。";
  }
  if (!inherited || (explicit && !security)) {
    return { focus: undefined, text, market: undefined };
  }
  const retainSymbol = security || (continuation && !account && !explicit);
  const symbol = retainSymbol ? inherited.symbol : undefined;
  const focus: Scope = {
    kind: "ths",
    view: "contribution",
    month: turn.data.month,
    revision: turn.data.revision,
    account: inherited.account,
    asset: inherited.asset,
    instrument: symbol ? inherited.instrument : undefined,
    symbol,
  };
  if (changedInstrument(context, focus, turn.prior)) {
    return "同一证券代码在不同区间对应不同市场或品种，请重新指定证券。";
  }
  const market = symbol
    ? (inherited.comparison?.market ?? inherited.trend?.market)
    : undefined;
  return { focus, market, text: symbol && !security ? `这只${text}` : text };
}
