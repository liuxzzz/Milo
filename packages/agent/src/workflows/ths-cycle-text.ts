import {
  type ChatResponse,
  type ReviewScope,
  type ReviewTimeline,
  type StoredThsMonth,
  timelinePageSize,
} from "@milo/contracts";
import { replayThsCycle, thsTradeSide, traceThsQuantity } from "@milo/domain";
import type {
  ClosingTarget,
  CycleEvidence,
  SourceRow,
} from "./ths-cycle-evidence.js";
import { timelineItem } from "./ths-timeline.js";
import { textField } from "./ths-trade-detail.js";

type Scope = Extract<ReviewScope, { kind: "ths" }>;
type Replay = ReturnType<typeof replayThsCycle>;
type Volume = ReturnType<typeof traceThsQuantity>;
const value = (s: string | null) => s ?? "未提供";

function note(
  evidence: Pick<CycleEvidence, "accounts">,
  raw: string | null | undefined,
  limit: number
) {
  if (!raw) {
    return "未提供";
  }
  const clean = textField(evidence, raw);
  return clean.length > limit ? `${clean.slice(0, limit)}…\`` : clean;
}

export function closingText(data: StoredThsMonth, target: ClosingTarget) {
  const { closing: c, account, index, book } = target;
  const name = [c.name, c.symbol]
    .filter(Boolean)
    .map((part) => textField(data, part))
    .join(" ");
  const currency = book.currency ? textField(data, book.currency) : "币种未知";
  const grouped = c.cycleCount && c.cycleCount > 1;
  return [
    `清仓复盘 C${account}-${index} · 账户 ${account} · ${currency}`,
    grouped
      ? `${name}　${c.openDate} 至 ${c.closeDate}。账本该行汇总了 ${c.cycleCount} 次清仓。`
      : `${name}　${c.openDate} 建仓，${c.closeDate} 清仓。`,
    `账本列示${grouped ? "合计" : "持有期"}盈亏 ${value(c.profit)}，费用 ${value(c.fee)}。`,
  ].join("\n\n");
}

function overview(rows: SourceRow[], volume: Volume, replay: Replay) {
  const buys = rows.filter(
    ({ row }) => thsTradeSide(row.operation) === "买入"
  ).length;
  const sells = rows.filter(
    ({ row }) => thsTradeSide(row.operation) === "卖出"
  ).length;
  const facts = [
    `区间内查到 ${rows.length} 条流水，买入 ${buys} 笔、卖出 ${sells} 笔。`,
  ];
  if (volume.ok) {
    const count = volume.cycles.length;
    facts.push(
      `建仓后加仓 ${buys - count} 次，清仓前减仓 ${sells - count} 次。累计买入 ${volume.bought}，卖出 ${volume.sold}，清仓后余量为 0。`
    );
  } else {
    facts.push(volume.reason);
  }
  if (replay.ok) {
    facts.push(
      `按移动加权平均法分摊含费成本，卖出时扣除当笔费用。费用合计 ${replay.fees.toFixed(2)}，已实现盈亏 ${replay.profit.toFixed(2)}，与清仓记录核对一致。`
    );
  } else {
    if (volume.ok || volume.reason !== replay.reason) {
      facts.push(replay.reason);
    }
    facts.push("无法核实逐笔成本与已实现盈亏。");
  }
  return facts.join("");
}

function renderRow(
  evidence: CycleEvidence,
  step: number,
  volume: Volume,
  replay: Replay,
  detail: boolean
) {
  const record = evidence.rows[step - 1];
  if (!record) {
    return "";
  }
  const { row, account, entry } = record;
  const qty = volume.ok ? volume.effects[step - 1] : undefined;
  const cash = replay.ok ? replay.effects[step - 1] : undefined;
  const operation = textField(evidence, row.operation);
  const fields = [
    `T${step}　${row.date} ${operation} 数量 ${value(row.quantity)}，单价 ${value(row.price)}，费用 ${value(row.fee)}`,
    qty && `持仓数量 ${qty.before} → ${qty.after}`,
    detail && `原流水金额 ${value(row.amount)}`,
  ];
  if (cash?.realized) {
    fields.push(
      `分摊成本 ${cash.basis.toFixed(2)}，已实现盈亏 ${cash.realized.toFixed(2)}`
    );
  } else if (cash) {
    fields.push(`含费买入成本 ${cash.basis.toFixed(2)}`);
  }
  if (row.note || detail) {
    fields.push(`备注 ${note(evidence, row.note, detail ? 4200 : 220)}`);
  }
  if (detail) {
    fields.push(`原月报 ${record.month} · 流水 #${account}-${entry}`);
  }
  return fields.filter(Boolean).join("，");
}

export interface CyclePage {
  cycleNumber?: number | undefined;
  offset: number;
  step?: number | undefined;
}

export function cycleOffset(step: number) {
  return Math.floor((step - 1) / timelinePageSize) * timelinePageSize;
}

function resolveOffset(
  { step, offset, cycleNumber }: CyclePage,
  count: number,
  volume: Volume
) {
  if (cycleNumber !== undefined) {
    const selected = volume.ok && volume.cycles[cycleNumber - 1];
    return selected
      ? cycleOffset(selected.first)
      : "请按时间顺序选择这条记录中的一次清仓，例如「第2次清仓」。要查单笔买卖，请使用 T 编号。";
  }
  if (step !== undefined) {
    return Number.isSafeInteger(step) && step > 0 && step <= count
      ? cycleOffset(step)
      : "本次持有期中未找到该笔流水，请核对 T 编号。";
  }
  if (offset < 0) {
    return "已是第一页。";
  }
  if (!Number.isSafeInteger(offset) || offset % timelinePageSize) {
    return "页码无效，请回复「完整复盘」重新查看。";
  }
  return offset && offset >= count ? "已是最后一页。" : offset;
}

// Summaries are bounded to the visible page, or just the requested cycle.
// A step may be on a different page from the beginning of its cycle.
function cycleSummaries(
  rows: SourceRow[],
  volume: Volume,
  replay: Replay,
  chart: ReviewTimeline | undefined,
  focus?: number
) {
  if (!(volume.ok && chart?.cycleCount)) {
    return;
  }
  const visible = chart.items.filter(
    (r) => !chart.selected || r.ref === chart.selected
  );
  const numbers = focus
    ? [focus]
    : [...new Set(visible.map((r) => r.cycleNumber))];
  return numbers
    .map((n) => {
      if (!n) {
        return "";
      }
      const segment = volume.cycles[n - 1];
      const priced = replay.ok && replay.cycles[n - 1];
      if (!segment) {
        return "";
      }
      const { first, last, bought, sold } = segment;
      const dates = `${rows[first - 1]?.row.date} 至 ${rows[last - 1]?.row.date}`;
      const buys = rows
        .slice(first - 1, last)
        .filter(({ row }) => thsTradeSide(row.operation) === "买入").length;
      const changes =
        last > first + 1
          ? `，加仓 ${buys - 1} 次、减仓 ${last - first - buys} 次`
          : "";
      const money = priced
        ? `，复算费用 ${priced.fees.toFixed(2)}，盈亏 ${priced.profit.toFixed(2)}`
        : "";
      return `**第 ${n} 次清仓** · ${dates} · T${first}–T${last}  \n买入 ${bought}，卖出 ${sold}${changes}${money}。`;
    })
    .join("\n\n");
}

function addMovement(
  item: ReviewTimeline["items"][number],
  volume: Volume,
  index: number
) {
  if (!volume.ok) {
    return;
  }
  const qty = volume.effects[index];
  if (!qty) {
    return;
  }
  if (volume.cycles.length > 1) {
    item.cycleNumber = volume.cycles.findIndex((c) => c.last > index) + 1;
  }
  item.before = qty.before.toString();
  item.after = qty.after.toString();
  if (qty.side === "买入") {
    item.phase = qty.before.isZero() ? "建仓" : "加仓";
  } else {
    item.phase = qty.after.isZero() ? "清仓" : "减仓";
  }
}

function timeline(
  evidence: CycleEvidence,
  volume: Volume,
  replay: Replay,
  { offset, step }: CyclePage
): ReviewTimeline | undefined {
  const { rows, currency } = evidence;
  if (!rows.length) {
    return;
  }
  const items = rows
    .slice(offset, offset + timelinePageSize)
    .map(({ account, row }, i) => {
      const index = offset + i;
      const item = timelineItem(evidence, {
        ref: `T${index + 1}`,
        account,
        book: "stock",
        currency,
        currencyConflict: evidence.currencyConflict,
        row,
      });
      // A verified inventory path can stand alone when the cash ledger fails
      // reconciliation. An unverified path must retain only the source fields.
      addMovement(item, volume, index);
      const cash = replay.ok ? replay.effects[index] : undefined;
      if (cash) {
        item.basis = cash.basis.toFixed(2);
        if (cash.realized !== null) {
          item.realized = cash.realized.toFixed(2);
        }
      }
      return item;
    });
  return {
    kind: "cycle",
    ...(volume.ok &&
      volume.cycles.length > 1 && { cycleCount: volume.cycles.length }),
    offset,
    count: rows.length,
    ...(step ? { selected: `T${step}` } : {}),
    items,
  };
}

function navigation(chart: ReviewTimeline | undefined) {
  if (!chart) {
    return;
  }
  if (chart.selected) {
    return "回复「返回时间线」回到当笔所在页，或回复「完整复盘」从头查看全部流水。";
  }
  const paging =
    chart.offset + timelinePageSize < chart.count ? "回复「下一页」继续。" : "";
  const select = chart.cycleCount
    ? "回复「第2次清仓」等可按时间顺序定位，回复「完整复盘」从头查看。"
    : "";
  return `${select}回复 T 编号可查当笔详情。${paging}`;
}

function pricingNote(detail: boolean, replay: Replay) {
  if (replay.ok) {
    return "按移动加权平均法分摊含费成本，卖出费用已扣除。已核对整条清仓记录的费用和盈亏。";
  }
  const missing = detail ? "当笔成本与已实现盈亏" : "各次清仓的费用和盈亏";
  return `${replay.reason}无法核实${missing}。`;
}

export function cycleResponse(
  data: StoredThsMonth,
  target: ClosingTarget,
  evidence: CycleEvidence,
  page: CyclePage,
  prior?: Scope
): ChatResponse {
  const { step } = page;
  const { rows, versions, currency } = evidence;
  const { closing, account, index } = target;
  const transactions = rows.map((r) => r.row);
  const replay = replayThsCycle(transactions, closing, currency);
  const volume = replay.ok ? replay : traceThsQuantity(transactions, closing);
  if (!volume.ok && closing.cycleCount && closing.cycleCount > 1) {
    return {
      text: `${closingText(data, target)}\n\n${volume.reason}仅保留账本汇总，无法核实各次清仓。\n\n同花顺投资账本 · ${data.month} 月报`,
    };
  }
  const offset = resolveOffset(page, rows.length, volume);
  if (typeof offset === "string") {
    return { text: offset, review: prior };
  }
  const chart = timeline(evidence, volume, replay, { step, offset });
  const focus = chart?.cycleCount ? page.cycleNumber : undefined;
  const selected =
    chart?.items.flatMap((item, i) => {
      if (step) {
        return step === i + offset + 1 ? [step] : [];
      }
      return !focus || item.cycleNumber === focus ? [offset + i + 1] : [];
    }) ?? [];
  const detail = Boolean(step);
  const lines = selected.map(
    (n) => `- ${renderRow(evidence, n, volume, replay, detail)}`
  );
  const hasNote = Boolean(closing.note || transactions.some((r) => r.note));
  const versionRange =
    versions.length > 1
      ? `${closing.openDate.slice(0, 7)} 至 ${data.month}，共 ${versions.length} 份本机月报`
      : data.month;
  return {
    ...(chart ? { timeline: chart } : {}),
    review: {
      kind: "ths",
      view: "cleared",
      month: data.month,
      revision: data.revision,
      account,
      symbol: closing.symbol ?? undefined,
      offset,
      cycle: { index, versions, step, ...(focus && { cycleNumber: focus }) },
    },
    text: [
      closingText(data, target),
      !(detail || focus) && overview(rows, volume, replay),
      cycleSummaries(rows, volume, replay, chart, focus),
      lines.join("\n"),
      (detail || focus) && pricingNote(detail, replay),
      !detail &&
        closing.note &&
        `${chart?.cycleCount ? "汇总" : "清仓"}备注　${note(evidence, closing.note, 700)}`,
      !(hasNote || detail) && "未找到交易备注，无法确认当时的买卖理由。",
      navigation(chart),
      `同花顺投资账本 · ${versionRange} · 期间按建仓日到清仓日取流水。`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
