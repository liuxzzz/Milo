import { z } from "zod";

export const watchMetricSchema = z.enum([
  "revenue",
  "grossMargin",
  "operatingCashFlow",
]);
export type WatchMetric = z.infer<typeof watchMetricSchema>;
export const watchLabels: Record<WatchMetric, string> = {
  revenue: "营收",
  grossMargin: "毛利率",
  operatingCashFlow: "经营现金流",
};
export const watchResultSchema = z.strictObject({
  metric: watchMetricSchema,
  outcome: z.enum(["triggered", "clear", "unknown"]),
  evidence: z.string().trim().min(1).max(4000),
});
export type WatchResult = z.infer<typeof watchResultSchema>;
