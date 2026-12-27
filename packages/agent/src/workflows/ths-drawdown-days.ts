import {
  type ChatResponse,
  drawdownPageSize,
  type ReviewDrawdownDays,
  type StoredThsMonth,
  type ThsHistoryAccount,
} from "@milo/contracts";
import { buildThsDrawdownDays, Decimal } from "@milo/domain";
import type { CurveQuery } from "./ths-curve-query.js";
import type { PeriodTurn } from "./ths-period-review.js";
import { textField } from "./ths-trade-detail.js";
import type { Scope } from "./ths-window-query.js";

type Source = NonNullable<Scope["curve"]>;
type Page = NonNullable<Scope["drawdownPage"]>;
type Analysis = Exclude<ReturnType<typeof buildThsDrawdownDays>, string>;
type Day = Analysis["items"][number];
type Row = ReviewDrawdownDays["items"][number];
type Leader = NonNullable<Row["drag"]>;
interface Evidence {
  account: number;
  books: ThsHistoryAccount[];
}
const expired = "回撤明细与原曲线不一致，请重新查询收益曲线。";

function publicLeader(
  accounts: ThsHistoryAccount[],
  item: NonNullable<Day["drag"]>
): Leader {
  const { name, symbol, profit, ties } = item;
  const safe = (raw: string) =>
    textField({ accounts }, raw).replaceAll("`", "").trim();
  const code = safe(symbol);
  const label = name ? safe(name) : "";
  const clipped = label.length > 60 ? `${label.slice(0, 60)}…` : label;
  return {
    profit,
    ties,
    label: [clipped, code.slice(0, 120)].filter(Boolean).join(" ") || "未提供",
  };
}

function visible(accounts: ThsHistoryAccount[], day: Day): Row {
  const { drag, gain, ...values } = day;
  return {
    ...values,
    ...(drag && { drag: publicLeader(accounts, drag) }),
    ...(gain && { gain: publicLeader(accounts, gain) }),
  };
}

function amount(value: string) {
  const number = new Decimal(value);
  if (!number.isZero() && number.abs().lt("0.005")) {
    return number.toString();
  }
  return number.toFixed(2);
}
function leader(label: string, item: Leader | undefined) {
  if (!item) {
    return "";
  }
  const tied = item.ties > 1 ? `（并列 ${item.ties} 项）` : "";
  return `${label} \`${item.label}\` ${amount(item.profit)}${tied}`;
}
function contribution(row: Row) {
  if (row.status === "mismatch") {
    return "账户、日历或品种小计有差异，未列主要贡献";
  }
  if (row.status === "incomplete") {
    return "资料不全，无法核对贡献";
  }
  return (
    [leader("主要拖累", row.drag), leader("主要正贡献", row.gain)]
      .filter(Boolean)
      .join("，") || "品种盈亏均为零"
  );
}
function detail(row: Row) {
  const profit = row.profit === null ? "未知" : amount(row.profit);
  const percent =
    row.drawdownPct === null
      ? "无净值记录"
      : `回撤 ${amount(row.drawdownPct)}%`;
  return `- ${row.date} · 账户盈亏 ${profit} · ${percent} · ${row.entries} 条流水。${contribution(row)}。`;
}
function extreme(report: Analysis, dates: string[], label: string) {
  const first = report.items.find((i) => i.date === dates[0]);
  if (!first?.profit) {
    return "";
  }
  const others = dates.length > 6 ? ` 等 ${dates.length} 天` : "";
  return `${label} ${amount(first.profit)}（${dates.slice(0, 6).join("、")}${others}）。`;
}
function summary(report: Analysis) {
  const { items, profit, known, worst, best } = report;
  const matched = items.filter((r) => r.status === "matched").length;
  const mismatch = items.filter((r) => r.status === "mismatch").length;
  return [
    profit === null
      ? "缺少账户日盈亏。"
      : `已知 ${known} 天账户盈亏合计 **${amount(profit)}**。`,
    extreme(report, worst, "单日最大亏损"),
    extreme(report, best, "单日最高盈利"),
    `${items.length} 天有记录，${matched} 天核对一致。`,
    mismatch && `${mismatch} 天对账有差异。`,
    items.length > matched + mismatch &&
      `${items.length - matched - mismatch} 天资料不全。`,
    "缺失日不补零。回撤按净值计算。",
  ]
    .filter(Boolean)
    .join("");
}
function message(report: Analysis, card: ReviewDrawdownDays) {
  const { account, peak, trough, start, currency, count, offset, items } = card;
  const unit = currency ?? "币种未知，仅列账本原值";
  const previous = offset > 0 && "上一页";
  const next = offset + items.length < count && "下一页";
  const options = [previous, next, "返回曲线"].filter(Boolean).join("」「");
  const end = offset + items.length;
  const range = items.length === 1 ? end : `${offset + 1}–${end}`;
  return [
    `**账户 ${account} · 最大回撤 ${amount(report.maxDrawdownPct)}%** · ${unit}  \n峰值 ${peak}，谷底 ${trough}。`,
    summary(report),
    [
      `- 从 ${start} 起核对，第 ${range} 天。品种金额仅说明当日盈亏来源。`,
      ...items.map(detail),
      `- 可问「${items[0]?.date} 的收益归因」或查当日交易流水。回复「${options}」继续。`,
    ].join("\n"),
  ].join("\n\n");
}
function pageAt(report: Analysis, offset: number) {
  return report.items.slice(offset, offset + drawdownPageSize);
}
function checked(report: Analysis, page: Page) {
  const actual = pageAt(report, page.offset);
  return (
    actual.length === page.dates.length &&
    actual.every((r, i) => r.date === page.dates[i])
  );
}
function pageOf(report: Analysis, offset: number): Page {
  return { offset, dates: pageAt(report, offset).map((r) => r.date) };
}

// The full curve determines both endpoints. Recompute it from one snapshot
// even when the user only asks about a single recorded day or changes page.
export function drawdownDays(
  turn: PeriodTurn,
  entry: Evidence,
  source: Source,
  request: CurveQuery,
  months: StoredThsMonth[]
): ChatResponse | { day: Page } | undefined {
  if (
    request.action !== "days" &&
    !(request.date && turn.prior?.drawdownPage && request.action !== "calendar")
  ) {
    return;
  }
  const { account, books } = entry;
  const { prior, data } = turn;
  const report = buildThsDrawdownDays(books, source.start, source.end);
  if (typeof report === "string") {
    return { text: report, review: prior };
  }
  const saved = prior?.drawdownPage ?? prior?.curveOrigin?.drawdownPage;
  if (request.anchor && saved && !checked(report, saved)) {
    return { text: expired };
  }
  const { offset, date } = request;
  if (date) {
    const index = report.items.findIndex((r) => r.date === date);
    if (index < 0) {
      return {
        text: "请选回撤区间内有记录的日期，或先返回曲线。",
        review: prior,
      };
    }
    return { day: pageOf(report, index - (index % drawdownPageSize)) };
  }
  if (offset < 0 || offset >= report.items.length) {
    return {
      text: offset < 0 ? "已是第一页。" : "已是最后一页。",
      review: prior,
    };
  }
  const accounts = [...data.accounts, ...months.flatMap((m) => m.accounts)];
  const card = {
    account,
    peak: report.peak,
    trough: report.trough,
    start: report.start,
    currency: report.currency,
    count: report.items.length,
    offset,
    items: pageAt(report, offset).map((row) => visible(accounts, row)),
  };
  return {
    text: message(report, card),
    drawdownDays: card,
    review: {
      kind: "ths",
      view: "curve",
      month: data.month,
      revision: data.revision,
      account,
      curve: { ...source, accounts: [account] },
      drawdownPage: pageOf(report, offset),
    },
  };
}
