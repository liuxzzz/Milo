import { z } from "zod";
import { reviewPeriodSchema, thsMonthKey } from "./ths-history.js";

const redemption = /^(?:基金)?赎回(?:确认)?$/u;
export function isFundRedemption(operation: string) {
  return redemption.test(operation);
}

const money = z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/u);
const tier = z.strictObject({
  days: z.int().min(0).max(365_000),
  rate: z
    .string()
    .regex(/^\d{1,3}(?:\.\d{1,6})?$/u)
    .refine((r) => Number(r) <= 100),
});

export const redemptionTermsSchema = z
  .strictObject({
    startMonth: thsMonthKey,
    navDate: z.iso.date(),
    nav: z
      .string()
      .regex(/^\d{1,12}(?:\.\d{1,8})?$/u)
      .refine((n) => Number(n) > 0),
    validFrom: z.iso.date(),
    validThrough: z.iso.date(),
    tiers: z
      .array(tier)
      .min(1)
      .max(12)
      .refine(
        (tiers) =>
          tiers[0]?.days === 0 &&
          tiers.every(({ days }, i) => days > (tiers[i - 1]?.days ?? -1))
      ),
    fee: money.optional(),
    net: money.optional(),
  })
  .refine((t) => t.validFrom <= t.navDate && t.navDate <= t.validThrough);

export type RedemptionTerms = z.infer<typeof redemptionTermsSchema>;

export function isRedemptionPeriodValid(
  t: RedemptionTerms,
  confirmation: string
) {
  return (
    z.iso.date().safeParse(confirmation).success &&
    t.startMonth <= confirmation.slice(0, 7) &&
    t.validFrom <= t.navDate &&
    t.navDate <= confirmation &&
    confirmation <= t.validThrough
  );
}

// Only the explicit, round-trippable confirmation can authorize these assumptions.
export function formatRedemptionQuestion(
  ref: string,
  t: RedemptionTerms
): string {
  const tiers = t.tiers
    .map(({ days, rate }) => `${days}天起${rate}%`)
    .join("、");
  const fee = t.fee === undefined ? "" : `实收费 ${t.fee}。`;
  const net = t.net === undefined ? "" : `实到账 ${t.net}。`;
  return `试算赎回费 ${ref}。人民币场外基金，${t.startMonth} 月初 0 份，先进先出，按确认日差计天，逐批四舍五入到分。净值 ${t.navDate} ${t.nav}。费率 ${t.validFrom} 至 ${t.validThrough}，${tiers}。${fee}${net}`;
}

const question =
  /^试算赎回费 (?<ref>#[1-9]\d{0,6}-[1-9]\d{0,4}|L[1-9]\d{0,8})。人民币场外基金，(?<startMonth>[\d-]+) 月初 0 份，先进先出，按确认日差计天，逐批四舍五入到分。净值 (?<navDate>[\d-]+) (?<nav>[\d.]+)。费率 (?<validFrom>[\d-]+) 至 (?<validThrough>[\d-]+)，(?<rates>[\d.天起%、]+)。(?:实收费 (?<fee>[\d.]+)。)?(?:实到账 (?<net>[\d.]+)。)?$/u;
const band = /^(?<days>\d+)天起(?<rate>[\d.]+)%$/u;
export function parseRedemptionQuestion(q: string) {
  if (q.length > 1000) {
    return;
  }
  const { ref, rates, fee, net, ...fields } = question.exec(q)?.groups ?? {};
  if (!(ref && rates)) {
    return;
  }
  const tiers = rates.split("、").map((item) => {
    const { days, rate } = band.exec(item)?.groups ?? {};
    return { days: Number(days), rate };
  });
  const result = redemptionTermsSchema.safeParse({
    ...fields,
    tiers,
    ...(fee && { fee }),
    ...(net && { net }),
  });
  if (result.success && formatRedemptionQuestion(ref, result.data) === q) {
    return { ref, terms: result.data };
  }
}

// Receipt fields are user-supplied in this local conversation. Retain only
// source coordinates and versions for the ledger, never the calculated amounts.
const source = z.strictObject({
  ref: z.string().regex(/^(?:#[1-9]\d{0,6}-[1-9]\d{0,4}|L[1-9]\d{0,8})$/u),
  account: z.int().positive(),
  entry: z.int().positive(),
});
export const redemptionScopeSchema = z.union([
  source.extend({ date: z.iso.date() }),
  source
    .extend({
      terms: redemptionTermsSchema,
      history: reviewPeriodSchema,
      offset: z.int().nonnegative().multipleOf(6),
    })
    .refine(
      ({ terms, history }) =>
        history.start === `${terms.startMonth}-01` &&
        isRedemptionPeriodValid(terms, history.end)
    ),
]);
