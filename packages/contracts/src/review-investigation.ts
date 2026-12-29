import { z } from "zod";
import { reviewPeriodSchema, thsMonthKey } from "./ths-history.js";

export const investigationPageSize = 3;
export const investigationSources = {
  attribution: "收益归因",
  cash: "资产变动",
  trades: "交易时间线",
  curve: "收益曲线",
  focus: "主要品种流水",
  stress: "回撤逐日归因",
  behavior: "操作习惯",
  rules: "原则偏差",
} as const;
const accountSource = z.enum([
  "attribution",
  "cash",
  "trades",
  "curve",
  "focus",
  "stress",
]);
const activitySource = z.enum(["behavior", "rules"]);
const index = z.int().positive();

function unique(values: string[]) {
  return new Set(values).size === values.length;
}

const accountReview = z
  .strictObject({
    account: index,
    evidence: z.array(accountSource).max(6),
    steps: z.array(accountSource).min(1).max(6),
  })
  .refine(
    ({ steps, evidence }) =>
      unique(steps) &&
      unique(evidence) &&
      evidence.every((v) => steps.includes(v)) &&
      (!steps.includes("stress") || steps.includes("curve")) &&
      (!steps.includes("focus") ||
        (steps.includes("trades") && steps.includes("attribution")))
  );

export type InvestigationSource = keyof typeof investigationSources;
export type InvestigationAccount = z.infer<typeof accountReview>;
export const investigationScopeSchema = z
  .strictObject({
    kind: z.literal("investigation"),
    month: thsMonthKey,
    revision: z.uuid(),
    period: reviewPeriodSchema,
    profileRevision: z.uuid().nullable(),
    guided: z
      .array(z.enum(["cash", "attribution", "curve", "focus", "stress"]))
      .min(1)
      .max(3)
      .refine(unique)
      .optional(),
    objective: z.enum(["loss", "gain", "overview", "drawdown"]),
    account: index.optional(),
    activity: z.array(activitySource).max(2).refine(unique),
    offset: z.int().nonnegative().multipleOf(investigationPageSize),
    count: index,
    page: z.array(accountReview).min(1).max(investigationPageSize),
  })
  .refine((s) => {
    const serial = (v: string) =>
      Number(v.slice(0, 4)) * 12 + Number(v.slice(5, 7));
    const revision =
      s.period.versions[serial(s.month) - serial(s.period.start)];
    return (
      (!revision || revision === s.revision) &&
      (!s.guided ||
        s.guided.every((step) => s.page.some((p) => p.steps.includes(step)))) &&
      s.page.length === Math.min(s.count - s.offset, investigationPageSize) &&
      (!s.account || (s.count === 1 && s.page[0]?.account === s.account)) &&
      s.page.every(({ account }, i) => account > (s.page[i - 1]?.account ?? 0))
    );
  });
export type InvestigationScope = z.infer<typeof investigationScopeSchema>;

export function investigationActions(scope: InvestigationScope) {
  const action = (account: number | undefined, source: InvestigationSource) => {
    const label = investigationSources[source];
    const owner = account ? `账户${account}` : "全部账户";
    return {
      question: `复盘依据 · ${owner}的${label}`,
      label,
      account,
      source,
    };
  };
  return [
    ...scope.page.flatMap(({ account, evidence }) =>
      evidence.map((source) => action(account, source))
    ),
    ...scope.activity.map((source) => action(scope.account, source)),
  ];
}

export const backToInvestigation =
  /^(?:请)?(?:返回|回到|切回)(?:原来的?|刚才的?)?综合复盘[吧。？！!?]*$/u;
