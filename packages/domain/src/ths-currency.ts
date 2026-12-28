import type { ThsHistoryAccount } from "@milo/contracts";
import { thsCurrencyCode } from "./ths-cycle.js";

const unknown = /^(?:-+|未知|币种未知|null|N\/A|unknown)$/iu;

export function directoryUnit(book: ThsHistoryAccount) {
  const raw = book.currency?.trim();
  return raw && !unknown.test(raw) ? raw.toUpperCase() : null;
}

// Check the directory and the statement separately. A matching label on a
// statement cannot fill a gap in the directory, even in the same month.
export function thsReportCurrencyIssue(
  books: readonly ThsHistoryAccount[]
): string | undefined {
  const directories = new Set<string | null>();
  const statements = new Set<string | null>();
  for (const book of books) {
    const directory = directoryUnit(book);
    const statement = thsCurrencyCode(book.statementCurrency ?? null);
    if (directory && book.statementCurrency && directory !== statement) {
      return "账户目录与月报记录的币种不一致";
    }
    // A single report can still show its raw amounts. Never carry an
    // unrecognized marker across reports as if it were absent.
    if (
      books.length > 1 &&
      ((directory && !thsCurrencyCode(directory)) ||
        (book.statementCurrency !== undefined && !statement))
    ) {
      return "月报记录的币种无法识别";
    }
    directories.add(directory);
    if (!directory) {
      statements.add(statement);
    }
  }
  if (directories.size > 1 || statements.size > 1) {
    return "同一账户的月报币种不一致或部分缺失";
  }
}
