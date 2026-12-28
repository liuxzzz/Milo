import type {
  ChatResponse,
  ReviewCharts,
  ReviewScope,
  StoredThsMonth,
  ThsHistoryAccount,
} from "@milo/contracts";
import {
  attributeThsAccount,
  type ContributionLine,
  contributionRanking,
} from "@milo/domain";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Report = NonNullable<ReturnType<typeof attributeThsAccount>>;
const chartSize = 6;
const pageSize = 4;
const attribution =
  /贡献|归因|拖累|赚在|亏在|谁的钱|哪几只|哪一?[只支]|各(?:个)?品种|按(?:证券|品种|股票)|最[赚亏]|赚.*(?:最多|最大)|亏.*(?:最多|最大)/u;
const gain = /赚|盈利|正贡献|正收益|获利/u;
const loss = /(?<!盈)亏|拖累|负贡献|负收益|赔/u;
const either = /盈亏|损益|赚亏|赚了多少.*亏了多少/u;
const netAmount =
  /(?:赚|亏|赔|盈利|赚到|亏损)了?(?:多少|几块|钱了吗|钱了没)|净赚|净亏/u;
const category = /(?:股票|基金)(?!账户)|个股|品种|标的|证券/u;
const securityProfit = /赚|亏|盈亏|收益|损益|盈利|获利|赔|表现/u;
const strictCurrency = /^[A-Za-z]{3}$/u;
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`<>[\]*|\\]/gu;
const contributionWords =
  /正贡献|负贡献|正收益|负收益|归因|贡献|拖累|最多|最大|最赚|最亏|哪几只|哪一?[只支]|各个|个股|品种|排名|排行|期间|到底|主要|谁的钱|获利|亏损|赔|赚钱|亏钱|哪些|又在|分别|还有|赚了多少|[靠钱也又上在是和与最按谁从中哪各对到让由给该得里]/gu;

export function contributionQuestion(
  text: string,
  symbol?: string,
  prior?: Scope
) {
  return (
    attribution.test(text) ||
    (securityProfit.test(text) &&
      (Boolean(symbol) ||
        category.test(text) ||
        (prior?.view === "contribution" &&
          (gain.test(text) || loss.test(text)))))
  );
}

export function stripContributionWords(text: string) {
  return text.replace(contributionWords, " ");
}

export function contributionDirection(
  text: string,
  focused: boolean,
  prior?: Scope
) {
  // A question about one instrument should show its actual sign.
  if (
    focused ||
    either.test(text) ||
    (netAmount.test(text) && !attribution.test(text))
  ) {
    return;
  }
  const positive = gain.test(text);
  const negative = loss.test(text);
  if (positive !== negative) {
    return positive ? ("gain" as const) : ("loss" as const);
  }
  if (!(positive || attribution.test(text) || securityProfit.test(text))) {
    return prior?.direction;
  }
}

function reconcile(report: Report) {
  const facts = [
    `账户盈亏 ${report.total?.toFixed(2) ?? "未提供"}`,
    report.lines.length
      ? `账户内已知品种小计 ${report.subtotal.toFixed(2)}`
      : "无可核对的品种金额",
  ];
  if (report.reconciled) {
    return `账户盈亏与品种小计均为 ${report.total?.toFixed(2)}，已返回记录按两位小数核对一致。`;
  }
  if (report.incomplete) {
    facts.push(`${report.incomplete} 项缺少有效金额`);
  }
  if (report.difference && !report.difference.isZero()) {
    const rounded = report.difference.toDecimalPlaces(2);
    facts.push(
      `未解释差额 ${rounded.isZero() ? report.difference.toString() : rounded.toFixed(2)}（不分摊）`
    );
  }
  if (!report.calendarAgrees) {
    facts.push(
      `日历总额 ${report.calendarTotal?.toFixed(2) ?? "未提供"}，未能与账户核对一致`
    );
  }
  if (!report.daysAgree) {
    facts.push("逐日记录缺失或未核对一致");
  }
  return `${facts.join("，")}。`;
}

function clean(s: string) {
  return s.replace(unsafe, " ").trim().slice(0, 48);
}

function chartItem(row: ContributionLine) {
  const kind = { stock: "股票", fund: "基金" };
  const type =
    row.type === "stock" || row.type === "fund" ? kind[row.type] : row.type;
  const label =
    [row.name, row.symbol, row.market, type]
      .map((s) => s && clean(s))
      .filter(Boolean)
      .join(" · ") || "未提供名称";
  return { label, amount: row.profit.toString() };
}

export interface ContributionGroup {
  currency: string;
  header: string;
  lines: ContributionLine[];
  note: string;
}
type Group = ContributionGroup;
export function itemMatches(type: string, filter: Scope["instrument"]) {
  if (!filter) {
    return true;
  }
  const normalized = type.toLowerCase();
  return filter === "fund"
    ? ["fund", "基金", "etf", "lof"].includes(normalized)
    : normalized === "stock" || normalized === "股票";
}

// Position checks compare market and type across reports. Only confirmed
// stock aliases can share an identity. Keep all other source labels intact.
export function positionInstrumentKey(row: { market: string; type: string }) {
  const type = itemMatches(row.type, "stock") ? "stock" : row.type;
  return JSON.stringify([row.market, type]);
}

export function contributionMatches(
  book: ThsHistoryAccount,
  index: number,
  scope: Scope
) {
  if (
    (scope.account && scope.account !== index) ||
    (scope.asset && scope.asset !== book.kind)
  ) {
    return false;
  }
  return Boolean(
    book.attribution?.items.some(
      (row) =>
        (!scope.symbol || row.symbol === scope.symbol) &&
        itemMatches(row.type, scope.instrument)
    ) ||
      (!scope.symbol &&
        (!scope.instrument ||
          scope.instrument === book.kind ||
          scope.account)) ||
      (scope.symbol &&
        (book.transactions.some((row) => row.symbol === scope.symbol) ||
          book.cleared?.some((row) => row.symbol === scope.symbol)))
  );
}

function accountGroup(
  account: ThsHistoryAccount,
  index: number,
  scope: Scope
): Group {
  const { kind, currency, attribution: evidence } = account;
  const units =
    currency && strictCurrency.test(currency) ? currency : "币种未知";
  const lastDay = evidence?.days
    .map(({ date }) => date)
    .sort()
    .at(-1);
  const header = `账户 ${index}（${kind === "stock" ? "股票" : "基金"} · ${units}）${lastDay && !account.profitUnavailable ? ` · 日历记录截至 ${lastDay}` : ""}`;
  const group = {
    header,
    currency: `账户 ${index} · ${units}`,
    lines: [],
    note: "",
  };
  const report = attributeThsAccount(account);
  if (!report) {
    return {
      ...group,
      note: account.profitUnavailable
        ? `${kind === "stock" ? "股票账户" : "基金"}净值日期超出所选月份，未采用该盈亏。`
        : "旧版月报缺少证券贡献，请重新同步该月。",
    };
  }
  return rankGroup(group, report, scope);
}

export function rankGroup(group: Group, report: Report, scope: Scope): Group {
  const selected = report.lines.filter(
    (r) =>
      (!scope.symbol || r.symbol === scope.symbol) &&
      itemMatches(r.type, scope.instrument)
  );
  const lines = contributionRanking(selected, scope.direction);
  if (scope.symbol && !lines.length) {
    return {
      ...group,
      note: `${group.note}该证券没有可核对的期间盈亏，不按零计算。`,
    };
  }
  const empty = lines.length ? "" : "所选范围内没有符合条件的品种金额。";
  return { ...group, lines, note: group.note + reconcile(report) + empty };
}

function highlights(rows: ContributionLine[], group: Group) {
  const gainRow = rows.find((row) => row.profit.gt(0));
  const lossRow = rows.find((row) => row.profit.lt(0));
  if (!(gainRow || lossRow)) {
    return rows.length ? "本页所列品种盈亏均为 0。" : "";
  }
  const parts: string[] = [];
  // Keep ties visible in the current slice, including identical codes traded
  // on distinct markets. List the remaining amounts in the accompanying chart.
  for (const row of rows) {
    if (!(gainRow?.profit.eq(row.profit) || lossRow?.profit.eq(row.profit))) {
      continue;
    }
    const duplicate = group.lines.some(
      (item) =>
        item !== row &&
        (item.symbol === row.symbol ||
          Boolean(item.name && item.name === row.name))
    );
    const title = duplicate
      ? chartItem(row).label
      : clean(row.name ?? row.symbol);
    const verb = row.profit.gt(0) ? "盈利" : "亏损";
    parts.push(`\`${title}\` ${verb} ${row.profit.abs().toString()}`);
  }
  return `${parts.join("，")}。`;
}

function groupPage(group: Group, offset: number, focused: boolean) {
  const rows = group.lines.slice(offset, offset + chartSize);
  const items = rows.map(chartItem);
  const exact = items.every((item) => item.amount.length <= 120);
  const summary = exact
    ? highlights(rows, group)
    : items
        .map(({ label, amount }) => `\`${label}\` 盈亏 ${amount}`)
        .join("，");
  const lines = focused ? [summary, group.note] : [group.note, summary];
  const text = [group.header, ...lines].filter(Boolean).join("\n\n");
  const charts: ReviewCharts = [];
  if (items.length && exact) {
    charts.push({
      title: "期间盈亏贡献",
      currency: group.currency,
      count: group.lines.length,
      items,
    });
  }
  return { text, charts };
}

// Show one slice per account per page. Cycle through eligible accounts
// before moving on to the next six items of any one account.
function pages(groups: Group[]) {
  const result: { group: Group; offset: number }[][] = [];
  let remaining = groups;
  for (let offset = 0; remaining.length; offset += chartSize) {
    for (let i = 0; i < remaining.length; i += pageSize) {
      result.push(
        remaining.slice(i, i + pageSize).map((group) => ({ group, offset }))
      );
    }
    remaining = remaining.filter(
      (group) => group.lines.length > offset + chartSize
    );
  }
  return result;
}

export function renderContribution(
  data: StoredThsMonth,
  scope: Scope,
  prior?: Scope
): ChatResponse {
  const selected = data.accounts
    .map((account, i) => ({ account, index: i + 1 }))
    .filter(({ account, index }) => contributionMatches(account, index, scope));
  if (!selected.length) {
    return { text: "所选范围内没有匹配的账户或证券。" };
  }
  if (selected.every(({ account }) => !account.attribution)) {
    return { text: "旧版月报缺少证券贡献，请重新同步该月后查看。" };
  }
  const groups = selected.map(({ account, index }) =>
    accountGroup(account, index, scope)
  );
  return renderGroups(groups, scope, prior);
}

export function renderGroups(
  groups: Group[],
  scope: Scope,
  prior?: Scope
): ChatResponse {
  const all = pages(groups);
  const pageIndex = scope.offset ?? 0;
  const page = all[pageIndex];
  if (!page) {
    return { text: "已是最后一页。", review: prior };
  }
  const parts = page.map(({ group, offset }) =>
    groupPage(
      group,
      offset,
      Boolean(scope.direction || scope.symbol || scope.instrument)
    )
  );
  const charts: ReviewCharts = parts.flatMap((p) => p.charts);
  const direction = scope.direction === "gain" ? "盈利品种" : "亏损品种";
  const title = scope.direction ? direction : "品种盈亏贡献";
  const filter = scope.instrument === "stock" ? "股票" : "基金";
  const paging =
    all.length > 1
      ? `第 ${pageIndex + 1}/${all.length} 页。${pageIndex + 1 < all.length ? "回复「下一页」继续。" : ""}`
      : "";
  return {
    review: scope,
    ...(charts.length ? { charts } : {}),
    text: [
      scope.period ? title : `${title} · 同花顺盈亏日历`,
      scope.instrument &&
        `按账本品种类型只列${filter}，账户盈亏核对仍含全部品种。`,
      ...parts.map((p) => p.text),
      paging,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
