import { z } from "zod";
import type { ReviewScope } from "./trades.js";

export const holdTermsSchema = z.strictObject({
  date: z.iso.date(),
  price: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/u)
    .refine((s) => Number(s) > 0),
});
export type HoldTerms = z.infer<typeof holdTermsSchema>;

export const holdScopeSchema = z
  .strictObject({
    ref: z.string().regex(/^(?:#[1-9]\d{0,6}-[1-9]\d{0,4}|[TL][1-9]\d{0,8})$/u),
    account: z.int().positive(),
    soldOn: z.iso.date(),
    terms: holdTermsSchema.optional(),
  })
  .refine(({ soldOn, terms }) => !terms || terms.date >= soldOn);

type Scope = Extract<ReviewScope, { kind: "ths" }>;
export function selectedTradeRef(scope: Scope): string | undefined {
  const page = scope.windowRows;
  const replay = page?.replay ?? scope.cycle;
  if (replay) {
    return replay.step ? `T${replay.step}` : undefined;
  }
  if (page) {
    return page.kind === "trades" && page.selected
      ? `L${page.selected}`
      : undefined;
  }
  if (scope.view === "trades" && scope.account && scope.entry) {
    return `#${scope.account}-${scope.entry}`;
  }
}

export function formatHoldQuestion(ref: string, terms: HoldTerms) {
  return `假如当时没卖 ${ref}，估值日 ${terms.date}，按原币单价 ${terms.price}`;
}

const formQuestion =
  /^假如当时没卖 (?<ref>[#TL][\d-]+)，估值日 (?<date>[\d-]+)，按原币单价 (?<price>[\d.]+)$/u;
export function parseHoldQuestion(text: string) {
  const fields = formQuestion.exec(text)?.groups;
  if (fields) {
    const { ref, date, price } = fields;
    const result = holdTermsSchema.safeParse({ date, price });
    if (ref && result.success) {
      return { ref, terms: result.data };
    }
  }
}
