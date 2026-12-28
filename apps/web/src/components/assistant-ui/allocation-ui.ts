import {
  type AllocationChart,
  allocationTargetSchema,
  type ConversationTurn,
  conversationTurnSchema,
} from "@milo/contracts";
import { Decimal, thsCurrencyCode } from "@milo/domain";
import { allocationMode, sameScope } from "./history-ui";
import {
  allFilings,
  filingQuestions,
  holdingFilingQuestion,
} from "./holding-filings-ui";
import type { ReviewAction } from "./review-action";

export const latestAllocation = "查看最新持仓分布";
const accountQuestion = /^账户(?<account>[1-9]\d*)$/u;
const scenarioCommand = /^试算 H[1-9]\d* 调至 (?<target>[\d.]+)%$/u;
export type AllocationAction = ReviewAction<string> & {
  canOpenArchive?: boolean;
};

export function allocationCurrency(value: string) {
  return value === "unknown" ? "币种未知" : value;
}

export function scenarioLimit(chart: AllocationChart) {
  const row = chart.items.find((item) => item.rank === chart.selected);
  if (!row) {
    return "请先在当前页选择一项持仓。";
  }
  if (!thsCurrencyCode(chart.currency)) {
    return "无法确认持仓币种，暂不能试算。请切换到币种明确的持仓。";
  }
  if (!row.symbol.trim() || row.symbol.trim() === "已隐藏") {
    return "无法核实证券代码，暂不能试算。";
  }
  if (
    chart.total === null ||
    !new Decimal(chart.total).gt(0) ||
    chart.topThreePercent === null ||
    row.marketValue === null ||
    row.weightPercent === null
  ) {
    return "市值不完整或总市值为零，暂不能试算。请核对持仓后重新同步。";
  }
  return null;
}

export function scenarioQuestion(chart: AllocationChart, value: string) {
  const target = allocationTargetSchema.safeParse(value);
  if (!target.success || scenarioLimit(chart)) {
    return null;
  }
  return `试算 H${chart.selected} 调至 ${target.data}%`;
}

export function allocationOptions(chart: AllocationChart) {
  // Large directories use an account-number input instead of materializing
  // one dropdown item per account.
  const accounts =
    chart.accountCount <= 100
      ? [
          "全部账户",
          ...Array.from(
            { length: chart.accountCount },
            (_, index) => `账户${index + 1}`
          ),
        ]
      : [];
  const currencies = chart.currencies.map((code) => ({
    label: allocationCurrency(code),
    question: code === "unknown" ? "只看币种未知" : `只看 ${code}`,
  }));
  const more = chart.offset + chart.items.length < chart.count;
  return {
    accounts,
    currencies,
    account: chart.account ? `账户${chart.account}` : "全部账户",
    currency: currencies.find(
      (item) => item.label === allocationCurrency(chart.currency)
    ),
    more,
    back: chart.offset > 0,
  };
}

export function allocationAction(
  latest: ConversationTurn | undefined,
  mode: string | null,
  blocked: boolean,
  submit: (question: string, after: string) => void
): AllocationAction | undefined {
  if (
    blocked ||
    mode !== allocationMode ||
    !latest?.answer ||
    !sameScope(latest, mode)
  ) {
    return;
  }
  if (latest.review?.kind === "holding-filings" && latest.holdingFilings) {
    const { navigation, companies, archives } = filingQuestions(
      latest.holdingFilings
    );
    const canOpenArchive = Boolean(
      latest.holdingFilings.detail && latest.review.pageIds
    );
    const choices = new Set([
      ...navigation,
      ...companies,
      ...(canOpenArchive ? archives : []),
    ]);
    if (!latest.holdingFilings.archive) {
      choices.add(allFilings);
    }
    return {
      canOpenArchive,
      messageId: `${latest.id}-answer`,
      ask(question) {
        if (choices.has(question)) {
          submit(question, latest.id);
        }
      },
    };
  }
  if (latest.review?.kind !== "allocation" || !latest.allocationChart) {
    return;
  }
  const { allocationChart: chart } = latest;
  // Bind the selection, page, account and currency to the same snapshot.
  if (chart.selected && !conversationTurnSchema.safeParse(latest).success) {
    return;
  }
  const { currencies, more, back } = allocationOptions(chart);
  const allowed = new Set([
    latestAllocation,
    allFilings,
    "全部账户",
    ...currencies.map(({ question }) => question),
    ...chart.items.map(({ rank }) => `H${rank}`),
  ]);
  if (back) {
    allowed.add("上一页");
  }
  if (more) {
    allowed.add("下一页");
  }
  if (chart.selected !== undefined) {
    allowed.add("返回分布");
    allowed.add(holdingFilingQuestion(chart.selected));
  }
  return {
    messageId: `${latest.id}-answer`,
    ask(question) {
      const account = accountQuestion.exec(question)?.groups?.account;
      const target = scenarioCommand.exec(question)?.groups?.target;
      if (
        allowed.has(question) ||
        (target && scenarioQuestion(chart, target) === question) ||
        (account && Number(account) <= chart.accountCount)
      ) {
        submit(question, latest.id);
      }
    },
  };
}

export function allocationWidth(
  chart: AllocationChart,
  item: AllocationChart["items"][number]
) {
  if (
    chart.currency === "unknown" ||
    chart.total === null ||
    item.marketValue === null ||
    item.weightPercent === null
  ) {
    return null;
  }
  // Only CSS geometry is converted. The label always retains source precision.
  const value = Number(item.weightPercent);
  return Number.isFinite(value) && value >= 0 && value <= 100
    ? `${value}%`
    : null;
}
