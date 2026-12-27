import { type InvestmentPreferences, investmentRules } from "@milo/contracts";
import {
  filingSelectionText,
  matchSecMetrics,
  matchSmicMetrics,
  readComparisonBasis,
  unsupportedSmicMetrics,
} from "@milo/domain";
import type { FilingMetric } from "./filing-metrics.js";
import { hasSmicPeriod } from "./smic-comparison.js";

const mentionsCriteria =
  /我的(?:投资|选股)?(?:原则|标准|偏好|关注点)|my (?:investment |investing )?(?:criteria|preferences|principles)/iu;
const declinesCriteria =
  /(?:不(?:要|再|用|必|需要)?|无需|别)(?:按(?:照)?|根据|参考|使用|遵循|考虑)我的(?:投资|选股)?(?:原则|标准|偏好|关注点)|(?:do not|don['’]t|never) (?:use|follow|apply) my (?:investment |investing )?(?:criteria|preferences|principles)/iu;

export function usesOwnerCriteria(question: string) {
  return mentionsCriteria.test(question) && !declinesCriteria.test(question);
}

interface Source<Metric> {
  gaps?: (text: string) => string[];
  hasPeriod: (text: string) => boolean;
  match: (text: string) => Metric[];
}

// Explicit instructions constrain both the deterministic lookup and the
// model. An empty selection after exclusion must not reopen the full catalog.
function selectReview<Metric>(
  question: string,
  profile: InvestmentPreferences | null | undefined,
  source: Source<Metric>
) {
  const direct = filingSelectionText(question);
  const restricted = direct !== question;
  const explicit = source.match(question);
  const unavailable = source.gaps?.(direct) ?? [];
  const personal = mentionsCriteria.test(question);
  const delegate =
    usesOwnerCriteria(question) &&
    !restricted &&
    !explicit.length &&
    !unavailable.length;
  const criteria = delegate ? (profile?.criteria ?? "") : "";
  const selected = delegate ? filingSelectionText(criteria) : direct;
  const metrics = delegate ? source.match(criteria) : explicit;
  const gaps = delegate ? (source.gaps?.(selected) ?? []) : unavailable;
  const inheritPeriod = delegate && !source.hasPeriod(direct);
  return {
    metrics,
    gaps,
    direct,
    inheritPeriod,
    scope: inheritPeriod ? selected : direct,
    allowModel: metrics.length > 0 || !(personal || restricted || gaps.length),
  };
}

export function selectSecReview(
  question: string,
  profile?: InvestmentPreferences | null
) {
  const selection = selectReview(question, profile, {
    match: matchSecMetrics,
    hasPeriod: (text) => readComparisonBasis(text).bases.length > 0,
  });
  // A year-over-year request on one profile line does not apply to an
  // unrelated metric on a different line. A basis in the mandate overrides both.
  const rules = selection.inheritPeriod
    ? investmentRules(profile ?? null).map(filingSelectionText)
    : [];
  return {
    ...selection,
    scopeFor(metric: FilingMetric) {
      const specific = rules.filter((rule) =>
        matchSecMetrics(rule).includes(metric)
      );
      return specific.length ? specific.join("\n") : selection.scope;
    },
  };
}

export function selectSmicReview(
  question: string,
  profile?: InvestmentPreferences | null
) {
  return selectReview(question, profile, {
    match: matchSmicMetrics,
    gaps: unsupportedSmicMetrics,
    hasPeriod: hasSmicPeriod,
  });
}
