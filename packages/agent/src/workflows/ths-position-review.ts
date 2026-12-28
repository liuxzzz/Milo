import type {
  ChatResponse,
  LedgerAccountList,
  ReviewScope,
  ThsHistoryAccount,
} from "@milo/contracts";
import { positionPageSize as pageSize } from "@milo/contracts";
import { parseThsPeriod } from "./ths-period.js";
import {
  changedInstrument,
  type PeriodContext,
  type PeriodTurn,
  readPeriodContext,
} from "./ths-period-review.js";
import { positionItem } from "./ths-position-chart.js";
import {
  positionEvidence,
  positionMatches,
  positionText,
} from "./ths-position-text.js";
import {
  nextPage,
  readAccount,
  securityIn,
  symbolIssue,
} from "./ths-review.js";
import { cashMovement, knownSymbol } from "./ths-stock-evidence.js";
import { previousPage } from "./ths-timeline.js";
import { textField } from "./ths-trade-detail.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
export type ReadPositionSnapshots = (
  start: string,
  end: string
) => Promise<LedgerAccountList[]>;
interface Turn extends PeriodTurn {
  positionSnapshots: ReadPositionSnapshots | undefined;
}
type Security = Pick<
  ThsHistoryAccount["transactions"][number],
  "name" | "symbol"
>;
interface Candidate {
  account: number;
  names: Set<string>;
  symbol: string;
  traded: boolean;
}
const unsafeSymbol = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`]/u;
const identifier = /(?<!\w)P(?<index>[1-9]\d{0,6})(?!\w)/iu;
const choose =
  /^(?:请|帮我|看|查看|打开|本页|只看|的|明细|详情|持仓|仓位|成本|变化|变动|占比|拆分|呢|[，。？！\s?!])*$/u;
const positionTopic =
  /持仓|持股|仓位|加过?仓|减过?仓|增持|减持|净买|净卖|还剩|剩余|还持有|市值|单位成本|未清仓|没清仓|尚未清仓|还没清仓|未平仓|还有多少股/u;
const otherView =
  /清仓|流水|交易|买卖|成交|手续费|备注|资金|资产变动|分红|转入|转出|收益|贡献|归因|盈亏|赚|亏|日历|每日|月报|净值/u;
const saleBalance = /^还剩(?:多少|几股|多少股)?[呢吗？?]*$/u;
const single = /#|单笔|第.{1,6}[笔条]|[那这该]一?[笔条]|一笔/u;
const tradeCost = /交易成本/gu;
const reset = /所选月份?|选中月份?|当月|该月|月报|月度/gu;
const symbolRef = /这只|那只|它|该股|这支|那支/u;
const accountRef = /这个账户|该账户|那个账户/u;
const globalAccounts = /所有账户|全部账户|各账户|每个账户/u;
const globalSymbols = /全部|所有|哪些|哪几只|哪只|各股/u;
const follow =
  /呢|继续|再看|只看|还有|刚才|那|这只|这支|它|该股|这个账户|该账户|还剩|成本|上面|目前|现在|最新|还持有|主动买入|市价变化/u;
const filler =
  /未清仓|还没清仓|尚未清仓|没清仓|未平仓|这只|那只|这支|那支|该股|同花顺|投资账本|这个账户|那个账户|该账户|证券|代码|股票|个股|标的|账户|账号|仓位|持仓|持股|持有|占比|比例|比重|加过?仓|减过?仓|增持|减持|建仓|变化|变动|变了|变大|变小|增加|减少|上涨|下跌|提高|下降|涨了|跌了|主动|被动|净买入?|净卖出?|买入|卖出|买卖|市值|市场价格|市价|股价|价格|估值|影响|引起|导致|带来|因为|多少|几股|几次|成本价?|均价|单位|数量|余量|剩余|还剩|快照|单价|复盘|盈余|总计|一共|怎么|如何|为什么|原因|查询|分析|核对|计算|解释|拆分|展示|显示|详情|明细|期间|期初|期末|目前|现在|当前|最新|今天|这段时间|实际|到底|主要|所有|全部|各股|哪些|哪几只|哪只|每个|只看|再看|刚才|继续|上面|一下|帮我|请问|还是|有没有|有没|到底|是否|[各谁它我查想请看有没吗呢的了啊呀呢吧和与及还剩是多少钱股元么那后为算，。？！、,\s?!：:]/gu;
const stillOpen = /未清仓|没清仓|未平仓|期末持有/u;
const requestSubset = /哪些|哪几只|哪只|[加减]过?仓的|只看|[加减]仓股/u;
const added = /加过?仓/u;
const reduced = /减过?仓/u;
type Filter = NonNullable<Scope["position"]>["filter"];

function requestedFilter(text: string, prior?: Scope): Filter {
  if (stillOpen.test(text)) {
    return "期末持有";
  }
  if (requestSubset.test(text) && added.test(text) !== reduced.test(text)) {
    return added.test(text) ? "加仓" : "减仓";
  }
  if (!text) {
    return prior?.position?.filter;
  }
}

const remaining = "未能唯一定位持仓，请核对账户序号、证券全名或完整代码。";
const badTag = "请使用上一页仓位列表中显示的一个 P 编号。";

function interested(q: string, prior?: Scope) {
  if (single.test(q) || (prior?.entry && saleBalance.test(q))) {
    return false;
  }
  if (identifier.test(q) || positionTopic.test(q)) {
    return true;
  }
  if (otherView.test(q)) {
    return false;
  }
  return prior?.view === "positions" || (!prior?.entry && q.includes("成本"));
}

function positionDates(turn: Turn, q: string) {
  const text = q.replace(reset, " ");
  const parsed = parseThsPeriod(text, turn.today, turn.dateLikeNames);
  if (parsed && q !== text) {
    return "请选择所选月份或一个明确区间，暂不合并两次查询。";
  }
  if (parsed) {
    return parsed;
  }
  const period = q === text ? turn.prior?.period : undefined;
  return {
    start: period?.start ?? `${turn.data.month}-01`,
    end: period?.end ?? turn.data.through,
    text,
  };
}

// Keep original account ordinals even when the account directory was
// reordered. Holdings provide additional labels, never synthetic trades.
export function positionDirectory(
  current: PeriodContext["current"],
  snapshots: LedgerAccountList[]
) {
  const { lookup } = current;
  const entries: Candidate[] = [];
  const extra = new Map<number, Security[]>();
  const warnings: string[] = [];
  for (const [index, book] of lookup.accounts.entries()) {
    if (book.kind !== "stock") {
      continue;
    }
    const account = index + 1;
    const holdings = snapshots.flatMap((s) =>
      s.accounts
        .filter((a) => a.externalId === book.externalId && a.holdingsImported)
        .flatMap((a) => a.holdings)
    );
    extra.set(account, holdings);
    const candidates = new Map<string, Candidate>();
    const add = (item: Security, traded: boolean) => {
      if (
        !(item.symbol && knownSymbol(item.symbol)) ||
        unsafeSymbol.test(item.symbol) ||
        item.symbol.length > 256 ||
        textField(lookup, item.symbol) === "含敏感信息，已隐藏"
      ) {
        if (traded) {
          warnings.push(
            `账户 ${account} 有流水缺少可核实的证券代码，未归入持仓。`
          );
        }
        return;
      }
      const row = candidates.get(item.symbol) ?? {
        account,
        symbol: item.symbol,
        names: new Set<string>(),
        traded,
      };
      if (item.name) {
        row.names.add(item.name);
      }
      candidates.set(item.symbol, row);
    };
    for (const row of book.transactions) {
      if (knownSymbol(row.symbol) || !cashMovement(row)) {
        add(row, true);
      }
    }
    for (const item of holdings) {
      add(item, false);
    }
    entries.push(...candidates.values());
  }
  entries.sort(
    (a, b) =>
      Number(b.traded) - Number(a.traded) ||
      a.account - b.account ||
      a.symbol.localeCompare(b.symbol)
  );
  return { entries, extra, warnings: [...new Set(warnings)].slice(0, 5) };
}
type Catalog = ReturnType<typeof positionDirectory>;

function ambiguousAccounts(
  books: ThsHistoryAccount[],
  catalog: Catalog,
  symbol: string
) {
  if (books.length < 2) {
    return false;
  }
  if (symbolIssue(books, symbol, undefined, { position: true })) {
    return true;
  }
  const names = new Set<string>();
  for (const row of catalog.entries) {
    if (row.symbol === symbol) {
      for (const name of row.names) {
        names.add(name);
      }
    }
  }
  for (const book of books) {
    for (const row of [
      ...(book.cleared ?? []),
      ...(book.attribution?.items ?? []),
    ]) {
      if (row.symbol === symbol && row.name) {
        names.add(row.name);
      }
    }
  }
  return names.size > 1;
}

function select(context: PeriodContext, catalog: Catalog): Scope | string {
  const {
    current: { lookup },
    inherited,
    question,
  } = context;
  const parsed = readAccount(question, lookup);
  if (typeof parsed === "string") {
    return parsed;
  }
  const keep =
    (!question ||
      follow.test(question) ||
      !(positionTopic.test(question) || otherView.test(question))) &&
    !globalAccounts.test(question);
  const prior = keep ? inherited : undefined;
  const account = parsed.explicit ?? prior?.account;
  const books = lookup.accounts.filter(
    (b, i) => b.kind === "stock" && (!account || account === i + 1)
  );
  const extra = account
    ? catalog.extra.get(account)
    : [...catalog.extra.values()].flat();
  const { text, symbol, ambiguous } = securityIn(parsed.input, books, extra);
  if (
    !books.length ||
    text.includes("基金") ||
    (!symbol && prior?.instrument === "fund")
  ) {
    return "仓位与成本核对目前只支持股票账户中的股票。";
  }
  const selected =
    symbol ?? (globalSymbols.test(text) ? undefined : prior?.symbol);
  if (
    ambiguous ||
    text.replace(tradeCost, "成本").replace(filler, "").trim() ||
    (accountRef.test(text) && !account) ||
    (symbolRef.test(text) && !selected)
  ) {
    return remaining;
  }
  if (selected && ambiguousAccounts(books, catalog, selected)) {
    return "多个股票账户中的同一代码对应不同名称、市场或品种，请指定账户序号。";
  }
  return {
    kind: "ths",
    position: {
      snapshotAt: null,
      choices: [],
      filter: selected ? undefined : requestedFilter(text, prior),
    },
    month: lookup.month,
    revision: lookup.revision,
    view: "positions",
    asset: "stock",
    account,
    symbol: selected,
    period: context.period,
  };
}

function matchingPositions(
  context: PeriodContext,
  catalog: Catalog,
  snapshots: LedgerAccountList[],
  scope: Scope
) {
  const { current, period, months } = context;
  const through = months.at(-1)?.through ?? period.end;
  const filter = scope.position?.filter;
  let unknown = 0;
  const entries = catalog.entries.flatMap((item) => {
    if (
      (scope.account && item.account !== scope.account) ||
      (scope.symbol && scope.symbol !== item.symbol)
    ) {
      return [];
    }
    const input = { current, period, snapshots, item, through };
    const evidence = filter ? positionEvidence(input) : undefined;
    if (filter && evidence !== undefined) {
      const match = positionMatches(evidence, filter);
      if (match === undefined) {
        unknown += 1;
      }
      if (!match) {
        return [];
      }
    }
    return [{ input, evidence }];
  });
  const note = unknown
    ? `另有 ${unknown} 项未核实，未计入筛选结果。问「全部股票仓位变化」可查看净买卖。`
    : "";
  return { entries, note };
}

function validChoices(scope: Scope) {
  const offset = scope.offset ?? 0;
  const choices = scope.position?.choices;
  return Boolean(
    choices?.length &&
      offset % pageSize === 0 &&
      choices.every((n, i) => n === offset + i + 1)
  );
}

function matchesOrigin(
  prior: Scope | undefined,
  entries: ReturnType<typeof matchingPositions>["entries"]
) {
  if (!prior?.position?.origin) {
    return true;
  }
  const { origin } = prior.position;
  // P numbers are assigned after filtering. Verify the saved detail against
  // the rebuilt page before presenting its other securities.
  const page = entries.slice(origin.offset, origin.offset + pageSize);
  const item = page[origin.choices.indexOf(origin.selected)]?.input.item;
  return Boolean(
    entries.length > 1 &&
      page.length === origin.choices.length &&
      item &&
      item.account === prior.account &&
      item.symbol === prior.symbol
  );
}

function restorePage(scope: Scope) {
  const { position } = scope;
  const origin = position?.origin;
  if (!(origin && position)) {
    return validChoices(scope)
      ? scope
      : "请先问「仓位变化图」，再从列表选择一只股票。";
  }
  return {
    ...scope,
    offset: origin.offset,
    account: origin.account,
    symbol: origin.symbol,
    position: {
      choices: origin.choices,
      filter: origin.filter,
      snapshotAt: position.snapshotAt,
    },
  };
}

function resolveRequest(
  context: PeriodContext,
  catalog: Catalog,
  prior: Scope | undefined,
  q: string
) {
  const match = identifier.exec(q);
  const next = nextPage.test(q);
  const prev = previousPage.test(q);
  if (!(match || next || prev || q === "返回仓位图")) {
    return select(context, catalog);
  }
  if (!prior?.position || prior.view !== "positions" || !prior.period) {
    return badTag;
  }
  if (q === "返回仓位图") {
    return restorePage(prior);
  }
  if (!validChoices(prior)) {
    return badTag;
  }
  if (next || prev) {
    const offset = (prior.offset ?? 0) + (next ? pageSize : -pageSize);
    return offset < 0 ? "已经是第一页。" : { ...prior, offset };
  }
  const index = Number(match?.groups?.index);
  if (
    !(
      prior.position.choices.includes(index) &&
      choose.test(q.replace(identifier, ""))
    )
  ) {
    return badTag;
  }
  return { ...prior, offset: index - 1 };
}

function listOrigin(prior: Scope | undefined, scope: Scope, picked: boolean) {
  if (!prior?.position) {
    return;
  }
  if (picked) {
    const { account, symbol, position } = prior;
    return {
      account,
      symbol,
      filter: position.filter,
      choices: position.choices,
      offset: prior.offset ?? 0,
      selected: (scope.offset ?? 0) + 1,
    };
  }
  if (
    prior.account === scope.account &&
    prior.symbol === scope.symbol &&
    prior.period?.start === scope.period?.start &&
    prior.period?.end === scope.period?.end
  ) {
    return prior.position.origin;
  }
}
function emptyPage(
  dates: string,
  filter: Filter,
  note: string,
  catalog: Catalog,
  offset: number,
  prior?: Scope
): ChatResponse {
  if (offset) {
    return { text: "已是最后一页。", review: prior };
  }
  return {
    text: [
      filter
        ? `${dates} 未查到可核实的「${filter}」标的。`
        : `${dates} 未找到匹配的股票流水或同花顺持仓，无法判断是否加减仓。`,
      note,
      ...catalog.warnings,
    ].join("\n\n"),
  };
}
function show(
  context: PeriodContext,
  catalog: Catalog,
  snapshots: LedgerAccountList[],
  scope: Scope,
  picked: boolean,
  prior?: Scope
): ChatResponse {
  const { period, months } = context;
  const { entries, note } = matchingPositions(
    context,
    catalog,
    snapshots,
    scope
  );
  if (context.question === "返回仓位图" && !matchesOrigin(prior, entries)) {
    return { text: "原仓位列表与所选证券不匹配，请重新查询仓位变化图。" };
  }
  const filter = scope.position?.filter;
  const offset = scope.offset ?? 0;
  const page = entries.slice(offset, offset + (picked ? 1 : pageSize));
  const dates =
    period.start === period.end
      ? period.start
      : `${period.start} 至 ${period.end}`;
  if (!page.length) {
    return emptyPage(dates, filter, note, catalog, offset, prior);
  }
  const detail = picked || entries.length === 1;
  const choices = detail ? [] : page.map((_, i) => offset + i + 1);
  const origin = detail ? listOrigin(prior, scope, picked) : undefined;
  const snapshotAt = snapshots[0]?.importedAt ?? null;
  const review: Scope = {
    ...scope,
    position: {
      snapshotAt,
      origin,
      choices,
      filter: detail ? undefined : filter,
    },
  };
  const lines = page.map(({ input, evidence }, i) => {
    if (detail) {
      review.account = input.item.account;
      review.symbol = input.item.symbol;
      review.offset = 0;
    }
    const checked = evidence ?? positionEvidence(input);
    return {
      text: positionText(input, choices[i], checked),
      item: positionItem(input, checked, choices[i]),
    };
  });
  const more =
    offset + page.length < entries.length ? "回复「下一页」继续。" : "";
  const guide = detail
    ? ""
    : `共 ${entries.length} 项，回复本页 P 编号核对数量、成本和市值。${more}`;
  const source = `同花顺投资账本 · ${months.length} 份本机月报。净买卖只统计普通买卖，最新快照单列。`;
  return {
    review,
    positionChart: {
      kind: detail ? "detail" : "list",
      count: detail ? 1 : entries.length,
      offset: detail ? 0 : offset,
      snapshotAt,
      canReturn: Boolean(origin),
      items: lines.map((line) => line.item),
    },
    text: [
      `${dates} · 股票仓位${filter && !picked ? ` · 已核实${filter}` : ""}`,
      lines.map((line) => line.text).join(detail ? "\n\n" : "\n"),
      guide,
      !picked && note,
      ...catalog.warnings,
      source,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export async function reviewThsPositions(
  turn: Turn,
  q: string
): Promise<ChatResponse | undefined> {
  const { prior } = turn;
  if (!interested(q, prior)) {
    return;
  }
  const range = positionDates(turn, q);
  if (typeof range === "string") {
    return { text: range, review: prior };
  }
  const context = await readPeriodContext(turn, range, range.text);
  if ("text" in context) {
    return context;
  }
  const saved = (await turn.positionSnapshots?.(range.start, range.end)) ?? [];
  turn.signal.throwIfAborted();
  const snapshots =
    saved[0]?.source === "ths" && saved[0].importedAt
      ? saved.filter((s) => s.source === "ths" && s.importedAt)
      : [];
  if (
    prior?.position &&
    prior.position.snapshotAt !== (snapshots[0]?.importedAt ?? null)
  ) {
    return { text: "持仓快照已更新，请重新查询仓位后再选择证券。" };
  }
  const catalog = positionDirectory(context.current, snapshots);
  const scope = resolveRequest(context, catalog, prior, q);
  if (typeof scope === "string") {
    return { text: scope, review: prior };
  }
  if (changedInstrument(context, scope, prior)) {
    return {
      text: "同一证券代码在两个区间对应不同市场或品种，请核对后重新指定。",
    };
  }
  return show(context, catalog, snapshots, scope, identifier.test(q), prior);
}
