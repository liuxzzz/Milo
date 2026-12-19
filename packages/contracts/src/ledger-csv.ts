import { z } from "zod";
import type { LedgerAccount } from "./index.js";

export const csvMaxBytes = 512 * 1024;
const rowLimit = 2000;
const lineBreak = /\r\n?|\n/u;
const unsafeText = /[\p{Cc}\p{Cs}\uFFFD]/u;
export const holdingsCsvHeader = [
  "账户",
  "代码",
  "名称",
  "数量",
  "市值",
  "币种",
  "总成本",
  "数据日期",
] as const;

export const confirmHoldingsCsvSchema = z.strictObject({
  csv: z.string().min(1).max(csvMaxBytes),
  expectedImportedAt: z.iso.datetime().nullable(),
  confirm: z.literal(true),
});

// Messages identify the location and rule, never the contents of a private row.
export class LedgerCsvError extends Error {}

function readFields(text: string, line: number, width: number) {
  // This import format permits quoted commas and doubled quotes but only one
  // physical line per record, so each error points at a spreadsheet row.
  const field = /(?<raw>"(?:""|[^"])*"|[^",]*)(?<delimiter>,|$)/uy;
  const fields: string[] = [];
  while (fields.length < width) {
    const match = field.exec(text)?.groups;
    if (match?.raw === undefined) {
      throw new LedgerCsvError(
        `第 ${line} 行引号格式有误，请每行只填一条记录。`
      );
    }
    const { raw } = match;
    fields.push(
      (raw.startsWith('"')
        ? raw.slice(1, -1).replaceAll('""', '"')
        : raw
      ).trim()
    );
    if (match.delimiter !== ",") {
      if (
        fields.length === width &&
        !fields.some((value) => unsafeText.test(value))
      ) {
        return fields;
      }
      break;
    }
  }
  throw new LedgerCsvError(
    `第 ${line} 行需要 ${width} 列，请检查逗号和文件编码。`
  );
}

export function parseCsvRows(csv: string, header: readonly string[]) {
  if (new TextEncoder().encode(csv).byteLength > csvMaxBytes) {
    throw new LedgerCsvError("CSV 文件不能超过 512 KiB。");
  }
  const lines = csv.split(lineBreak);
  const columns = readFields(lines[0]?.trim() ?? "", 1, header.length);
  if (columns.some((column, i) => column !== header[i])) {
    throw new LedgerCsvError(`表头需按顺序填写 ${header.join(",")}`);
  }
  const rows: { fields: string[]; line: number }[] = [];
  for (const [index, text] of lines.entries()) {
    if (index === 0 || !text.trim()) {
      continue;
    }
    if (rows.length === rowLimit) {
      throw new LedgerCsvError(`每份 CSV 最多导入 ${rowLimit} 行数据。`);
    }
    rows.push({
      fields: readFields(text, index + 1, header.length),
      line: index + 1,
    });
  }
  if (rows.length === 0) {
    throw new LedgerCsvError("表头下方请至少填写一行数据。");
  }
  return rows;
}

const symbolFormat = /^[A-Z0-9][A-Z0-9.:/_-]{0,31}$/u;
const currencyFormat = /^[A-Z]{3}$/u;
const decimalFormat = /^\d{1,18}(?:\.\d{1,18})?$/u;
const date = z.iso.date();

function readPosition(fields: string[], line: number) {
  const [account, code, name, quantity, marketValue, unit, costBasis, asOf] =
    fields;
  const symbol = code?.toUpperCase() ?? "";
  const currency = unit?.toUpperCase() ?? "";
  if (!(account && account.length <= 80) || (name?.length ?? 0) > 120) {
    throw new LedgerCsvError(
      `第 ${line} 行账户必填，最多 80 字，证券名称最多 120 字。`
    );
  }
  if (!(symbolFormat.test(symbol) && currencyFormat.test(currency))) {
    throw new LedgerCsvError(
      `第 ${line} 行请填写证券代码和三字母币种，如 688981.SH、CNY。`
    );
  }
  if (
    [quantity, marketValue, costBasis].some((v) => v && !decimalFormat.test(v))
  ) {
    throw new LedgerCsvError(
      `第 ${line} 行数量、市值和总成本可留空或填非负十进制数，整数和小数各限 18 位。`
    );
  }
  if (asOf && !date.safeParse(asOf).success) {
    throw new LedgerCsvError(`第 ${line} 行数据日期请用 YYYY-MM-DD 格式。`);
  }
  return {
    account,
    sourceAsOf: asOf || null,
    holding: {
      symbol,
      currency,
      name: name || null,
      quantity: quantity || null,
      marketValue: marketValue || null,
      ...(costBasis ? { costBasis } : {}),
    },
  };
}

export function parseHoldingsCsv(csv: string): LedgerAccount[] {
  const accounts = new Map<string, LedgerAccount>();
  const positions = new Set<string>();
  for (const { fields, line } of parseCsvRows(csv, holdingsCsvHeader)) {
    const { account: name, sourceAsOf, holding } = readPosition(fields, line);
    const key = JSON.stringify([name, holding.symbol, holding.currency]);
    if (positions.has(key)) {
      throw new LedgerCsvError(
        `第 ${line} 行有重复持仓。同一账户、代码和币种只填一行。`
      );
    }
    positions.add(key);
    const account: LedgerAccount = accounts.get(name) ?? {
      name,
      externalId: `csv:${name}`,
      sourceAsOf,
      holdingsImported: true,
      currency: holding.currency,
      holdings: [],
    };
    if (account.sourceAsOf !== sourceAsOf) {
      throw new LedgerCsvError(
        `第 ${line} 行数据日期不一致。同一账户请填写同一天或全部留空。`
      );
    }
    if (account.currency !== holding.currency) {
      account.currency = null;
    }
    account.holdings.push(holding);
    accounts.set(name, account);
  }
  return [...accounts.values()];
}
