import {
  type InvestmentProfileSnapshot,
  investmentProfileSchema,
  investmentRules,
  type PeriodicDigest,
  reviewPeriodSchema,
  type StoredThsMonth,
  type ThsHistoryAccount,
  thsMonthSchema,
} from "@milo/contracts";
import type { Decimal } from "decimal.js";
import { z } from "zod";
import type { ContributionLine } from "./ths-attribution.js";
import {
  analyzeThsHabits,
  type HabitAnalysis,
  habitRule,
} from "./ths-habits.js";
import { attributeThsPeriod } from "./ths-period.js";

interface Input {
  end: string;
  months: StoredThsMonth[];
  profile: InvestmentProfileSnapshot;
  start: string;
}

type Account = PeriodicDigest["accounts"][number];
type Habits = NonNullable<PeriodicDigest["habits"]>;
const currencies = new Set(Intl.supportedValuesOf("currency"));
const imported = z.iso.datetime();
const invalidMonth = "月报来源无效或未完整覆盖报告区间。";
const maxExamples = 6;
const maxDuration = 31 * 86_400_000;

function validSource(
  { month, through, accounts, importedAt }: StoredThsMonth,
  expected: string,
  end: string
) {
  // A week crossing a month boundary needs the complete first month.
  return (
    month === expected &&
    imported.safeParse(importedAt).success &&
    thsMonthSchema.safeParse({ month, through, accounts }).success &&
    (month === end.slice(0, 7)
      ? through >= end
      : new Date(Date.parse(through) + 86_400_000).getUTCDate() === 1)
  );
}

function validate({ months, start, end, profile }: Input) {
  const versions = months.map((m) => m.revision);
  const directory = months.at(-1);
  if (
    !directory ||
    months.length > 2 ||
    new Set(versions).size !== versions.length ||
    !reviewPeriodSchema.safeParse({ start, end, versions }).success ||
    Date.parse(end) - Date.parse(start) >= maxDuration ||
    !months.every((m, i) => validSource(m, (i ? end : start).slice(0, 7), end))
  ) {
    throw new Error(invalidMonth);
  }
  if (
    !investmentProfileSchema.safeParse(profile).success ||
    (profile.profile && !profile.revision)
  ) {
    throw new Error("无法核实当前投资原则的版本。");
  }
  return directory;
}

// Only short security identifiers are needed for attribution. Keep free-form
// names, remarks and private account aliases out of persisted report labels.
const identifier = /^[A-Z0-9][A-Z0-9.-]{0,15}$/iu;
const sensitive =
  /sk-|api[.-]?key|private|password|secret|token|bearer|\d{9,}/iu;
function labeler(months: StoredThsMonth[]) {
  const privateNames = months.flatMap(({ accounts }) =>
    accounts.flatMap(({ name, externalId }) => [
      name.trim().toUpperCase(),
      externalId
        .slice(externalId.indexOf(":") + 1)
        .trim()
        .toUpperCase(),
    ])
  );
  const allowed = (value: string) => {
    const code = value.toUpperCase();
    return (
      identifier.test(value) &&
      !sensitive.test(code) &&
      !privateNames.some((id) => id && code.includes(id))
    );
  };
  return (line: ContributionLine) =>
    allowed(line.symbol)
      ? [line.symbol, line.market, line.type].filter(allowed).join(" · ")
      : "品种标识已隐藏";
}

function amount(value: Decimal | null) {
  if (!value) {
    return null;
  }
  const rounded = value.toDecimalPlaces(2);
  return rounded.isZero() ? "0.00" : rounded.toFixed(2);
}

function contributor(
  line: ContributionLine | undefined,
  direction: "gain" | "loss",
  label: ReturnType<typeof labeler>
) {
  if (
    !line ||
    (direction === "gain" ? line.profit.lte(0) : line.profit.gte(0))
  ) {
    return null;
  }
  const value = amount(line.profit);
  return value && value !== "0.00"
    ? { label: label(line), amount: value }
    : null;
}

function currencyOf(books: ThsHistoryAccount[]) {
  const units = new Set(books.map((b) => b.currency?.trim().toUpperCase()));
  const [code] = units;
  return units.size === 1 && code && currencies.has(code) ? code : null;
}

function accountReader({ months, start, end }: Input) {
  const directories = months.map(
    ({ accounts }) =>
      new Map(
        accounts.map((book, i) => [book.externalId, { book, index: i + 1 }])
      )
  );
  const label = labeler(months);
  return ({ externalId, kind }: ThsHistoryAccount, index: number): Account => {
    const books: ThsHistoryAccount[] = [];
    const references: string[] = [];
    for (const [i, directory] of directories.entries()) {
      const source = directory.get(externalId);
      if (source) {
        references.push(`${months[i]?.month} 账户 ${source.index}`);
        books.push(source.book);
      }
    }
    const { report, days, lastDay, note } = attributeThsPeriod(
      books,
      start,
      end
    );
    const currency = currencyOf(books);
    const notes = [`${references.join("、")}。`];
    if (lastDay) {
      notes.push(`最近一条盈亏记录为 ${lastDay}。`);
    }
    if (note) {
      notes.push(note);
    }
    if (!(currency || note.includes("币种"))) {
      notes.push("币种未核实，仅保留账本原值。");
    }
    if (report && !report.reconciled) {
      notes.push("仅列出已知品种贡献，差额不分摊。");
    }
    return {
      number: index + 1,
      kind,
      currency,
      days,
      reconciled: report?.reconciled ?? false,
      profit: amount(report?.total ?? null),
      difference: amount(report?.difference ?? null),
      gain: contributor(report?.lines[0], "gain", label),
      loss: contributor(report?.lines.at(-1), "loss", label),
      note: notes.join(""),
    };
  };
}

function examples(analysis: HabitAnalysis, rules: string[]) {
  const result: Habits["examples"] = [];
  const seen = new Set<number>();
  for (const group of analysis.deviations) {
    for (const number of group.breaches) {
      if (seen.has(number)) {
        continue;
      }
      const rule = habitRule(rules[number - 1] ?? "");
      if (!rule || rule.kind !== group.kind) {
        continue;
      }
      seen.add(number);
      result.push({
        number,
        kind: rule.kind,
        limit: rule.kind === "both" ? null : rule.limit,
        account: group.account ?? null,
        date: group.key,
        count: group.trades.length,
      });
      if (result.length === maxExamples) {
        return result;
      }
    }
  }
  return result;
}

function summarize(analysis: HabitAnalysis, rules: string[]): Habits {
  const [peak] = analysis.days;
  const buys = analysis.trades.filter((t) => t.side === "buy").length;
  return {
    buys,
    sells: analysis.trades.length - buys,
    activeDays: analysis.days.length,
    peak: peak ? { date: peak.key, count: peak.trades.length } : null,
    repeated: analysis.repeated.length,
    both: analysis.both.length,
    excluded: analysis.excluded,
    checked: analysis.checked.length,
    skipped: analysis.skipped.length,
    deviations: analysis.deviations.length,
    examples: examples(analysis, rules),
  };
}

/** Freeze the source versions and compare only reported dates. Account
 * ordinals refer to the final month even if earlier directories were sorted
 * differently. The only cross-account aggregates are trade counts. */
export function buildPeriodicDigest(input: Input): PeriodicDigest {
  const directory = validate(input);
  const { months, start, end, profile } = input;
  const accounts = directory.accounts.map(accountReader(input));
  const rules = investmentRules(profile.profile);
  const analysis = analyzeThsHabits(directory, months, { start, end, rules });
  const warnings = [
    "逐户核对已返回的盈亏记录，缺失日期不补零，不跨账户或币种加总。",
  ];
  const unresolved = accounts.filter((a) => !a.reconciled).length;
  if (unresolved) {
    warnings.push(
      `有 ${unresolved} 个账户的区间盈亏未能核对一致，详见各账户说明。`
    );
  }
  if (typeof analysis === "string") {
    warnings.push(
      "账户按末月目录列示。各月账户范围或类型不一致，未汇总交易习惯。"
    );
  } else {
    warnings.push(...analysis.warnings);
    warnings.push(
      "按入账日或基金确认日统计可识别的买卖与申赎，同日不推断先后。"
    );
    if (rules.length) {
      warnings.push(
        "按报告生成时的原则回看，不能判定交易当时违规。偏差组可能包含同一笔交易。"
      );
    }
  }
  return {
    sources: months.map(({ month, through, importedAt, revision }) => ({
      month,
      through,
      importedAt,
      revision,
    })),
    profileRevision: profile.revision,
    accounts,
    habits: typeof analysis === "string" ? null : summarize(analysis, rules),
    warnings,
  };
}
