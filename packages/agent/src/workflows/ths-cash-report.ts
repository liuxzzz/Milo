import type {
  ChatResponse,
  ReviewScope,
  ThsHistoryAccount,
} from "@milo/contracts";
import { analyzeThsCash, type Decimal } from "@milo/domain";
import { endDay } from "./ths-cycle-evidence.js";
import {
  accountsInRange,
  missingAccountRecords,
} from "./ths-period-evidence.js";
import type { PeriodContext } from "./ths-period-review.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Report = ReturnType<typeof analyzeThsCash>;
type Month = Report["months"][number];
type Amount = Decimal | null;

const pageSize = 6;
const sourceTime =
  /^\d{4}[-/]?\d{2}[-/]?\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/u;
const time = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Shanghai",
});

function amount(value: Amount, signed = false) {
  if (!value) {
    return "未提供";
  }
  // A sub-cent residual must not read as a perfect balance. Bound the
  // precision of very small figures as well as the number of rows per page.
  const text =
    !value.isZero() && value.toDecimalPlaces(2).isZero()
      ? value.toSignificantDigits(12).toString()
      : value.toFixed(2);
  return signed && value.gt(0) ? `+${text}` : text;
}

function assets(data: Month | Report) {
  const change = data.change ? amount(data.change, true) : "无法核实";
  return `- 资产变化 ${change}，期初 ${amount(data.startAsset)} → 期末 ${amount(data.endAsset)}`;
}

function monthly(data: Month | Report, raw?: Amount) {
  const { netIn, moneyIn, moneyOut, profit, cashProfit, bonus, unexplained } =
    data;
  const original = raw?.lt(0) ? `（原报转出 ${amount(raw)}）` : "";
  const other =
    profit && cashProfit?.eq(profit)
      ? ""
      : `，资金汇总盈亏 ${amount(cashProfit, true)}`;
  return [
    assets(data),
    `- 净转入 ${netIn ? amount(netIn, true) : "无法核实"}，转入 ${amount(moneyIn)}，转出 ${amount(moneyOut)}${original}`,
    `- 投资盈亏 ${amount(profit, true)}${other}，分红 ${amount(bonus)}`,
    `- 未解释差额 ${unexplained ? amount(unexplained, true) : "无法核实"}`,
  ].join("\n");
}

function daily(report: Report) {
  const known = report.dayProfit
    ? `已知 ${report.days} 天日盈亏小计 ${amount(report.dayProfit, true)}`
    : "缺少有效日盈亏";
  return [
    assets(report),
    `- ${known}，净转入无法核实。`,
    `\n${report.notes.join("")}`,
  ].join("\n");
}

function residuals(months: Month[]) {
  if (months.length < 2) {
    return "";
  }
  const gaps = months.filter((m) => m.unexplained && !m.unexplained.isZero());
  if (!gaps.length) {
    return "";
  }
  const items = gaps
    .slice(0, 3)
    .map((m) => `${m.month} ${amount(m.unexplained, true)}`);
  const more = gaps.length > items.length ? `等 ${gaps.length} 个月` : "";
  return `各月差额为 ${items.join("、")}${more}。`;
}

function profitIssues(months: Month[]) {
  const issues = months.flatMap((m) =>
    m.profitIssue ? [`${m.month} ${m.profitIssue}`] : []
  );
  const more = issues.length > 3 ? "其余月份见「按月明细」。" : "";
  return issues.slice(0, 3).join("") + more;
}

function monthList(months: string[]) {
  const more = months.length > 12 ? `等 ${months.length} 个月` : "";
  return months.slice(0, 12).join("、") + more;
}

function peak(
  label: "盈利" | "亏损",
  row: NonNullable<Report["extremes"]>["gain"]
) {
  if (!row) {
    return `没有${label}月份`;
  }
  const { profit, months } = row;
  const value =
    profit.decimalPlaces() > 2 ? profit.toString() : amount(profit, true);
  return months.length > 1
    ? `${monthList(months)} 并列${label}最多，各 ${value}`
    : `${monthList(months)} ${label}最多，${value}`;
}

function extremes(report: Report) {
  if (report.months.length < 2) {
    return "";
  }
  const data = report.extremes;
  if (!data) {
    return "币种未知，无法比较各月盈亏。";
  }
  if (data.blocked) {
    return `${monthList(data.blocked)} 的月盈亏缺失或与其他记录不一致，无法比较各月盈亏。`;
  }
  return `${peak("盈利", data.gain)}。${peak("亏损", data.loss)}。`;
}

function summary(report: Report) {
  if (report.kind === "unavailable") {
    return report.notes.join("");
  }
  if (report.kind === "daily") {
    return daily(report);
  }
  const raw = report.months.length === 1 ? report.months[0]?.rawMoneyOut : null;
  const status = report.reconciled ? "已对平。" : "未完全核对。";
  const limit = report.months.length === 1 ? report.notes.length : 2;
  const more = report.notes.length > limit ? "其余说明见「按月明细」。" : "";
  return [
    extremes(report),
    monthly(report, raw),
    status +
      profitIssues(report.months) +
      residuals(report.months) +
      report.notes.slice(0, limit).join("") +
      more,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function detail(report: Report, row: Month) {
  // The account-level diagnostics also include gaps between adjacent
  // months. Keep them visible even when a page splits the two months.
  const notes = report.notes.filter((note) => note.includes(row.month));
  if (!report.currency) {
    notes.push("仅列同一账户原值，无法核对币种。");
  }
  if (!report.reconciled && row.reconciled && !notes.length) {
    notes.push("区间仍有未核实的变动。");
  }
  return [monthly(row, row.rawMoneyOut), row.profitIssue, notes.join("")]
    .filter(Boolean)
    .join("\n\n");
}

function block(
  label: string,
  report: Report,
  books: ThsHistoryAccount[],
  index?: number
) {
  const row = index === undefined ? undefined : report.months[index];
  const title = row ? `${label} · ${row.month}` : label;
  const stamp = (row && index !== undefined ? books[index] : books.at(-1))
    ?.sourceAsOf;
  const labelTime = row ? "当月" : "末月";
  const when =
    report.kind !== "unavailable" &&
    stamp &&
    stamp.length <= 40 &&
    sourceTime.test(stamp)
      ? ` · ${books.length > 1 ? labelTime : ""}账本时点 ${stamp}`
      : "";
  const body = row ? detail(report, row) : summary(report);
  return `**${title}**${when}\n\n${body}`;
}

function records(context: PeriodContext, scope: Scope, offset: number) {
  const { current, months, period } = context;
  const start = offset * pageSize;
  const through = months.at(-1)?.through ?? "";
  const entries: string[] = [];
  let count = 0;
  let hasMonthly = false;
  for (const { account, number, books } of accountsInRange(current, scope)) {
    const kind = account.kind === "stock" ? "股票" : "基金";
    if (books.length < months.length) {
      if (count >= start && count < start + pageSize) {
        const note = missingAccountRecords(months, account.externalId);
        entries.push(`**账户 ${number} · ${kind}**\n\n${note}`);
      }
      count += 1;
      continue;
    }
    const report = analyzeThsCash(books, period.start, period.end, through);
    hasMonthly ||= report.kind === "monthly";
    const unit = report.currency ?? "币种未知";
    const label = `账户 ${number} · ${kind} · ${unit}`;
    // An account without complete monthly evidence still gets a visible
    // explanation. Format only the requested page, even on a long range.
    const size = scope.cashDetail ? Math.max(report.months.length, 1) : 1;
    const first = Math.max(0, start - count);
    const limit = Math.min(size, start + pageSize - count);
    for (let i = first; i < limit; i += 1) {
      entries.push(
        block(label, report, books, scope.cashDetail ? i : undefined)
      );
    }
    count += size;
  }
  return { entries, pages: Math.ceil(count / pageSize), hasMonthly };
}

function source(context: PeriodContext) {
  const { months } = context;
  const last = months.at(-1);
  if (!last) {
    return "";
  }
  const stamp = time.format(new Date(last.importedAt));
  const label =
    months.length > 1 ? `${months.length} 份本机月报，末月` : "本机月报";
  return `同花顺投资账本 · ${label}截至 ${last.through}，该月报同步于北京时间 ${stamp}。`;
}

function navigation(
  offset: number,
  pages: number,
  detailMode: boolean,
  hasMonthly: boolean
) {
  const actions = [
    offset > 0 && "「上一页」",
    offset + 1 < pages && "「下一页」",
    detailMode ? "「返回资产变动」" : hasMonthly && "「按月明细」",
    "「交易时间线」",
    "「收益归因」",
  ];
  const page = pages > 1 ? `第 ${offset + 1}/${pages} 页。` : "";
  return `${page}可回复${actions.filter(Boolean).join("、")}。`;
}

export function renderCashReport(
  context: PeriodContext,
  scope: Scope
): ChatResponse {
  const offset = scope.offset ?? 0;
  if (offset < 0) {
    return { text: "已经是第一页。", review: { ...scope, offset: 0 } };
  }
  const { entries, pages, hasMonthly } = records(context, scope, offset);
  if (!pages) {
    return {
      text: "所选范围没有匹配的账户，无法核实资产变动。",
      review: scope,
    };
  }
  if (!entries.length) {
    return {
      text: "已经是最后一页。",
      review: { ...scope, offset: pages - 1 },
    };
  }
  const { start, end } = context.period;
  const partial =
    hasMonthly &&
    !scope.cashDetail &&
    context.months.length > 1 &&
    end !== endDay(end.slice(0, 7));
  const title =
    scope.cashDetail && hasMonthly ? "资产变动 · 按月明细" : "账户资产变动";
  return {
    review: { ...scope, offset },
    text: [
      `**${title}** · ${start} 至 ${end}`,
      partial && `末月仅截至 ${end}，盈亏为本月至该日的累计值。`,
      ...entries,
      hasMonthly &&
        "投资盈亏取自账户月报，分红单列，不重复计入。未解释差额为资产变化减去净转入和投资盈亏。",
      source(context),
      navigation(offset, pages, Boolean(scope.cashDetail), hasMonthly),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
