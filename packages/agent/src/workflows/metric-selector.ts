import type { InvestmentPreferences } from "@milo/contracts";
import { matchMetrics } from "./filing-metrics.js";

const mentionsCriteria =
  /我的(?:投资|选股)?(?:原则|标准|偏好|关注点)|my (?:investment |investing )?(?:criteria|preferences|principles)/iu;

export function usesOwnerCriteria(question: string) {
  return mentionsCriteria.test(question);
}

export function selectDefaultMetrics(
  question: string,
  profile?: InvestmentPreferences | null
) {
  const explicit = matchMetrics(question);
  if (explicit.length || !profile || !usesOwnerCriteria(question)) {
    return explicit;
  }
  return matchMetrics(profile.criteria);
}
