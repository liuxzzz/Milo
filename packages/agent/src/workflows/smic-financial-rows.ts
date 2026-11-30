const minusSign = /^-/u;
const integer = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/u;
const percentage = /^(?:N\/A|-?\d[\d,]*(?:\.\d+)?%)$/iu;
const millions = Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

export function thousandsToMillions(value: string) {
  const negative = value.startsWith("(") && value.endsWith(")");
  const unsigned = negative ? value.slice(1, -1) : value.replace(minusSign, "");
  if (!integer.test(unsigned)) {
    return;
  }
  const amount = Number(unsigned.replaceAll(",", ""));
  if (Number.isSafeInteger(amount)) {
    return millions.format(
      (negative || value.startsWith("-") ? -amount : amount) / 1000
    );
  }
}

// pdf.js flattens the table to a single line. Unqualified total rows start
// the table or follow the preceding row's percentage. The allocation heading
// and owners' share use different labels.
const profitLabel =
  /(?:^|(?:%|N\/A) )Profit for the period (?!attributable to:)/giu;
const profitCells =
  /^(?<current>\S+) (?<prior>\S+) (?<qoq>\S+) (?<yearValue>\S+) (?<yoy>\S+)(?= Profit for the period attributable to:| Gross margin |$)/iu;

export function consolidatedProfit(body: string) {
  let result: { current: string; prior: string; yearValue: string } | undefined;
  for (const match of body.matchAll(profitLabel)) {
    const cells = profitCells.exec(
      body.slice(match.index + match[0].length)
    )?.groups;
    if (
      !(
        cells &&
        percentage.test(cells.qoq ?? "") &&
        percentage.test(cells.yoy ?? "")
      )
    ) {
      return;
    }
    const current = thousandsToMillions(cells.current ?? "");
    const prior = thousandsToMillions(cells.prior ?? "");
    const yearValue = thousandsToMillions(cells.yearValue ?? "");
    if (
      current === undefined ||
      prior === undefined ||
      yearValue === undefined
    ) {
      return;
    }
    if (
      result &&
      (result.current !== current ||
        result.prior !== prior ||
        result.yearValue !== yearValue)
    ) {
      return;
    }
    result = { current, prior, yearValue };
  }
  return result;
}

// This cash-flow summary starts at its own unit and period headers even if
// the preceding capital-structure table on the same page also names cash.
const cashHeader = /\bCash Flow Amounts in /iu;
const operatingLabel = /\boperating activities\b/giu;
const operatingCashRow =
  /^US\$ thousands (?<periods>[1-4]Q\d{2}(?: [1-4]Q\d{2}){1,2}) Net cash (?:generated from(?:\/\(used in\))?|used in) operating activities (?<amounts>[-\d(), ]+?)(?= Net cash (?:used in|generated from) investing activities|$)/iu;

export function operatingCashFlow(
  page: string,
  currentPeriod: string,
  previousPeriod: string,
  yearAgo?: string
) {
  const tables = page.split(cashHeader).slice(1);
  if (!tables.length) {
    return;
  }
  const values = new Map<string, string>();
  for (const table of tables) {
    const fields = operatingCashRow.exec(table)?.groups;
    const periods = fields?.periods?.split(" ") ?? [];
    const amounts = fields?.amounts?.split(" ") ?? [];
    if (
      periods[0] !== currentPeriod ||
      periods.length !== amounts.length ||
      new Set(periods).size !== periods.length ||
      Array.from(table.matchAll(operatingLabel)).length !== 1
    ) {
      return null;
    }
    for (const [index, period] of periods.entries()) {
      const amount = thousandsToMillions(amounts[index] ?? "");
      if (
        ![currentPeriod, previousPeriod, yearAgo].includes(period) ||
        amount === undefined ||
        (values.has(period) && values.get(period) !== amount)
      ) {
        return null;
      }
      values.set(period, amount);
    }
  }
  const current = values.get(currentPeriod);
  if (current !== undefined) {
    return {
      current,
      period: currentPeriod,
      previous: previousPeriod,
      prior: values.get(previousPeriod),
      yearPeriod: yearAgo,
      yearValue: yearAgo ? values.get(yearAgo) : undefined,
    };
  }
  return null;
}
