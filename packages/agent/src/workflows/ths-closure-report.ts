import type {
  ChatResponse,
  ReviewClosures,
  StoredThsMonth,
} from "@milo/contracts";
import { thsTradeSide } from "@milo/domain";
import {
  type Anchor,
  type ClosureEvidence,
  type ClosureScope,
  closureEvidence,
  type Group,
} from "./ths-closure-evidence.js";
import { staleHistory } from "./ths-cycle-evidence.js";
import { type CyclePage, cycleResponse } from "./ths-cycle-text.js";
import type { PeriodTurn } from "./ths-period-review.js";
import { textField } from "./ths-trade-detail.js";

type Item = ClosureEvidence["items"][number];
type Directory = Pick<StoredThsMonth, "accounts">;
export interface Drill {
  action?: string | undefined;
  page?: CyclePage;
  selected: string;
}

function money(value: NonNullable<Item["profit"]>) {
  return !value.isZero() && value.toDecimalPlaces(2).isZero()
    ? value.toFixed(value.decimalPlaces())
    : value.toFixed(2);
}
function source(group: Group) {
  return `C${group.target.account}-${group.target.index}`;
}
function cardOf(evidence: ClosureEvidence): ReviewClosures {
  const { groups, limit, currency } = evidence;
  return {
    limit,
    currency,
    items: evidence.items.flatMap((item, i) => {
      const group = groups[item.group];
      if (!group) {
        return [];
      }
      const {
        openDate,
        closeDate,
        cycleNumber,
        days,
        buys,
        sells,
        profit,
        fee,
      } = item;
      return [
        {
          ref: `K${i + 1}`,
          source: source(group),
          sourceMonth: group.month.month,
          openDate,
          closeDate,
          cycleNumber,
          days,
          buys,
          sells,
          profit: profit ? money(profit) : null,
          fee: fee ? money(fee) : null,
        },
      ];
    }),
  };
}

function note(data: Directory, raw: string) {
  const safe = textField(data, raw);
  return safe.length > 140 ? `${safe.slice(0, 140)}…\`` : safe;
}

function notes(data: Directory, group: Group, item: Item) {
  const { first, last } = item;
  const rows = group.evidence.rows.slice(first - 1, last);
  const found = rows.flatMap(({ row, account, entry }, i) =>
    row.note?.trim() ? [{ row, account, entry, step: first + i }] : []
  );
  const lines = found
    .filter((_, i) => i === 0 || i === found.length - 1)
    .map(
      ({ row, account, entry, step }) =>
        `T${step} · ${row.date} #${account}-${entry}　${note(data, row.note ?? "")}`
    );
  if (found.length > 2) {
    lines.push(`另有 ${found.length - 2} 条备注，可在时间线查看。`);
  }
  const { closing } = group.target;
  if (closing.cycleCount === 1 && closing.note?.trim()) {
    lines.push(`清仓备注　${note(data, closing.note)}`);
  }
  return lines.length ? lines.join("  \n") : "没有单独记在这次交易上的备注。";
}

function delta(value: number, unit: string) {
  return value
    ? `${value > 0 ? "多" : "少"} ${Math.abs(value)} ${unit}`
    : "相同";
}
function comparison({ items, stats }: ClosureEvidence) {
  const [now, then] = items;
  if (!(now && then)) {
    return "只有一次完整清仓，暂时无法比较。";
  }
  const facts = [
    `与 K2 相比，K1 持有天数${delta(now.days - then.days, "天")}，加仓次数${delta(now.buys - then.buys, "次")}，减仓次数${delta(now.sells - then.sells, "次")}。`,
  ];
  if (stats) {
    facts.unshift(
      `盈利 ${stats.wins} 次、亏损 ${stats.losses} 次、持平 ${stats.flat} 次。已实现盈亏合计 **${money(stats.profit)}**，已扣费用 ${money(stats.fees)}。`,
      `K1 减 K2，盈亏差 **${money(stats.profitChange)}**，费用差 ${money(stats.feeChange)}。`
    );
  } else {
    facts.push("部分金额未能核对，不合计盈亏、费用或统计胜负。");
  }
  return facts.join(" ");
}

function summary(
  data: Directory,
  evidence: ClosureEvidence,
  card: ReviewClosures
) {
  const { groups, items, gap, limit, currency } = evidence;
  const [first] = groups;
  const [latest] = items;
  if (!(first && latest)) {
    return staleHistory;
  }
  const { closing, account } = first.target;
  const security = [closing.name, closing.symbol]
    .filter(Boolean)
    .map((s) => textField(data, s))
    .join(" ");
  const lines = items.map((item, i) => {
    const group = groups[item.group];
    const row = card.items[i];
    if (!(row && group)) {
      return "";
    }
    const cost =
      row.profit === null
        ? "盈亏和费用未核实。"
        : `盈亏 ${row.profit}，费用 ${row.fee}。`;
    return [
      `**${row.ref}**　${item.openDate} 至 ${item.closeDate} · ${item.days} 天 · 加仓 ${item.buys - 1} 次、减仓 ${item.sells - 1} 次。${cost}`,
      `原月报 ${row.sourceMonth} ${row.source} 第 ${item.cycleNumber} 次 · T${item.first}–T${item.last}`,
      notes(data, group, item),
    ].join("  \n");
  });
  return [
    `${security} · ${first.month.month} 账户 ${account} · ${currency ?? "币种未核实"}。截至 ${latest.closeDate}，已核对 ${items.length} 次清仓${items.length < limit ? `（请求 ${limit} 次）` : ""}。`,
    gap &&
      `${gap} 缺少完整的同账户清仓记录，已停止向前查找。请补齐该月月报后重查。`,
    comparison(evidence),
    ...new Set(items.flatMap(({ reason }) => (reason ? [reason] : []))),
    lines.map((line) => `- ${line}`).join("\n"),
    groups.some(
      (g) => g.target.closing.note && g.target.closing.cycleCount !== 1
    ) && "汇总备注见原时间线，不能归到单次清仓。",
    "持有天数按自然日差计算。以上仅统计完整持仓，不代表期间账户收益。备注仅供回看。",
    "回复 K 编号查看原始时间线，或指定最近 2 到 6 次清仓。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function review(turn: PeriodTurn, closures: ClosureScope) {
  return {
    kind: "ths",
    view: "cleared",
    month: turn.data.month,
    revision: turn.data.revision,
    closures,
  } as const;
}

function drillDown(
  turn: PeriodTurn,
  data: Directory,
  evidence: ClosureEvidence,
  base: ClosureScope,
  drill: Drill
): ChatResponse {
  const { selected, action } = drill;
  const item = evidence.items[base.choices.indexOf(selected)];
  const group = item && evidence.groups[item.group];
  if (!(item && group)) {
    return { text: staleHistory };
  }
  const { month, target } = group;
  const page = drill.page ?? { cycleNumber: item.cycleNumber, offset: 0 };
  const saved = turn.prior?.closures?.replay;
  if (
    drill.page &&
    (saved?.month !== month.month || saved.account !== target.account)
  ) {
    return { text: staleHistory };
  }
  const row = page.step && group.evidence.rows[page.step - 1]?.row;
  if (action && !(row && thsTradeSide(row.operation) === action)) {
    return {
      text: "请核对原时间线中的 T 编号与买卖方向。",
      review: turn.prior,
    };
  }
  const result = cycleResponse(
    { ...month, ...data },
    target,
    { ...group.evidence, ...data },
    page
  );
  if (result.review?.kind !== "ths" || !result.review.cycle) {
    return { text: result.text, review: turn.prior };
  }
  const { cycle, offset } = result.review;
  const replay = {
    month: month.month,
    account: target.account,
    offset: offset ?? 0,
    step: cycle.step,
    cycleNumber: cycle.cycleNumber,
  };
  return {
    ...result,
    review: review(turn, { ...base, selected, replay }),
    text: [
      `${selected} 对应 ${month.month} ${source(group)} 第 ${item.cycleNumber} 次清仓（T${item.first}–T${item.last}）。时间线保留原记录全部分段和编号。`,
      result.text,
      "回复「返回清仓比较」回到原样本。",
    ].join("\n\n"),
  };
}

export async function closureReport(
  turn: PeriodTurn,
  anchor: Anchor,
  limit: number,
  prior?: ClosureScope,
  drill?: Drill
): Promise<ChatResponse> {
  const evidence = await closureEvidence(turn, anchor, limit, prior);
  if (typeof evidence === "string") {
    return { text: evidence };
  }
  const card = cardOf(evidence);
  const [latest] = card.items;
  if (!latest || card.items.length !== evidence.items.length) {
    return { text: staleHistory };
  }
  const base: ClosureScope = {
    history: evidence.history,
    account: anchor.account,
    index: anchor.index,
    cutoff: latest.closeDate,
    limit,
    choices: card.items.map((r) => r.ref),
  };
  const data = { accounts: evidence.anchors.flatMap((m) => m.accounts) };
  if (drill) {
    return drillDown(turn, data, evidence, base, drill);
  }
  return {
    text: summary(data, evidence, card),
    closures: card,
    review: review(turn, base),
  };
}
