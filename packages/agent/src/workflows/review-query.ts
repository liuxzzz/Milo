import type { ReviewScope, ThsHistoryAccount } from "@milo/contracts";

// Shared by local queries. Keep text matching independent of report rendering
// and data access so an ambiguous account or security fails the same way.
type Scope = Extract<ReviewScope, { kind: "ths" }>;
export type Security = Pick<
  ThsHistoryAccount["transactions"][number],
  "name" | "symbol"
>;

export const nextPage =
  /^(?:请|继续|再看)?(?:下一页|下页|继续翻页)[呢吧。？！!?]*$/u;
const asciiToken = /[A-Za-z0-9_]/u;
const accountOnly = /^(?:只看|再看|单看|仅看|查看|[请看的呢吧，。？！!?\s])*$/u;
const accountIndex =
  /(?:账户|账号)\s*(?<after>(?:(?!一共)[0-9一二两三四五六七八九十])+)|第\s*(?<before>[0-9一二两三四五六七八九十]+)\s*个?(?:账户|账号)/gu;
const codeToken = /^(?:#\d+-\d+|\d{4}-\d{2})$/u;
const protectedParts = /(?<token>#\d+-\d+|\d{4}-\d{2})/gu;

export function mentions(text: string, value: string) {
  if (!value) {
    return false;
  }
  const input = text.toUpperCase();
  const token = value.toUpperCase();
  let index = input.indexOf(token);
  while (index >= 0) {
    const before = input[index - 1] ?? "";
    const after = input[index + token.length] ?? "";
    if (
      !(
        (asciiToken.test(token[0] ?? "") && asciiToken.test(before)) ||
        (asciiToken.test(token.at(-1) ?? "") && asciiToken.test(after))
      )
    ) {
      return true;
    }
    index = input.indexOf(token, index + 1);
  }
  return false;
}

function accountNumber(value: string) {
  const digits = "零一二三四五六七八九十";
  if (value.length === 1 && digits.includes(value)) {
    return digits.indexOf(value);
  }
  return Number(value.replace("两", "2"));
}

export function readAccount(
  question: string,
  data: { accounts: readonly unknown[] },
  period = "本月"
) {
  return accountInQuestion(question, data.accounts.length, period);
}

export function accountInQuestion(
  question: string,
  count: number,
  period: string
) {
  const numbers: number[] = [];
  const input = question.replace(
    accountIndex,
    (_, a: string | undefined, b: string, offset: number) => {
      numbers.push(accountNumber(a ?? b));
      const before = question.slice(0, offset);
      return before.endsWith("股票") || before.endsWith("基金") ? "账户 " : " ";
    }
  );
  const [explicit] = numbers;
  if (
    numbers.length > 1 ||
    (numbers.length && !(explicit && explicit <= count))
  ) {
    return `请指定一个有效账户序号，${period}共有 ${count} 个账户。`;
  }
  return { explicit, input };
}

export function isAccountFilter(question: string) {
  return (
    question.search(accountIndex) !== -1 &&
    accountOnly.test(question.replace(accountIndex, " "))
  );
}

export function itemMatches(type: string, filter: Scope["instrument"]) {
  if (!filter) {
    return true;
  }
  const normalized = type.toLowerCase();
  return filter === "fund"
    ? ["fund", "基金", "etf", "lof"].includes(normalized)
    : normalized === "stock" || normalized === "股票";
}

// Position checks compare market and type across reports. Only confirmed
// stock aliases can share an identity. Keep all other source labels intact.
export function positionInstrumentKey(row: { market: string; type: string }) {
  const type = itemMatches(row.type, "stock") ? "stock" : row.type;
  return JSON.stringify([row.market, type]);
}

function securityLabels(accounts: ThsHistoryAccount[], extra: Security[]) {
  const labels = new Map<string, Set<string | null>>();
  function add(rows: Security[]) {
    for (const row of rows) {
      for (const name of [row.symbol, row.name]) {
        if (!name) {
          continue;
        }
        const word = name.toUpperCase();
        const targets = labels.get(word) ?? new Set<string | null>();
        targets.add(row.symbol);
        labels.set(word, targets);
      }
    }
  }
  for (const account of accounts) {
    add(account.transactions);
    add(account.cleared ?? []);
    add(account.attribution?.items ?? []);
  }
  add(extra);
  return labels;
}
export function securityIn(
  q: string,
  accounts: ThsHistoryAccount[],
  extra: Security[] = []
) {
  const labels = securityLabels(accounts, extra);
  const chunks = q.toUpperCase().split(protectedParts);
  const symbols = new Set<string | null>();
  for (const word of [...labels.keys()].sort((a, b) => b.length - a.length)) {
    for (const [index, part] of chunks.entries()) {
      if (codeToken.test(part) || !mentions(part, word)) {
        continue;
      }
      for (const symbol of labels.get(word) ?? []) {
        symbols.add(symbol);
      }
      chunks[index] = part.replaceAll(word, " ");
    }
  }
  const [symbol] = symbols;
  return {
    text: chunks.join(""),
    symbol,
    ambiguous: symbols.size > 1 || symbol === null,
  };
}

export function symbolIssue(
  accounts: ThsHistoryAccount[],
  symbol: string,
  instrument?: Scope["instrument"],
  options?: { position: boolean }
): string | undefined {
  const matches = (row: Security) => row.symbol === symbol;
  const selected = accounts.filter(
    (account) =>
      account.transactions.some(matches) ||
      account.cleared?.some(matches) ||
      account.attribution?.items.some(matches)
  );
  if (new Set(selected.map((account) => account.kind)).size > 1) {
    return "股票和基金有相同代码，请再指定一个账户序号。";
  }
  const instruments = new Set(
    selected.flatMap(
      (a) =>
        a.attribution?.items
          .filter((r) => matches(r) && itemMatches(r.type, instrument))
          .map((r) =>
            options?.position
              ? positionInstrumentKey(r)
              : JSON.stringify([r.market, r.type])
          ) ?? []
    )
  );
  if (instruments.size > 1) {
    return "相同代码对应多个市场或品种类型，无法唯一定位。请查看分账户的收益归因明细。";
  }
}
