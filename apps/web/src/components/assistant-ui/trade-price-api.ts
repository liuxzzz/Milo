import {
  csvMaxBytes,
  LedgerCsvError,
  parseTradePrices,
  priceTemplateSchema,
  saveTradePricesSchema,
  type TradePrice,
  type TradePriceBook,
  thsMonthKey,
  tradePriceBookSchema,
  tradePriceCsv,
} from "@milo/contracts";

const url = "/api/ledger/trade-prices";
const refresh = "无法确认保存结果，请重新载入行情核对。";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" });

export class PriceIssue extends Error {}
export async function previewPrices(file: File) {
  if (file.size > csvMaxBytes) {
    throw new PriceIssue("CSV 文件不能超过 512 KiB。");
  }
  const csv = await file.text();
  return { csv, rows: parseTradePrices(csv, today.format(new Date())) };
}
export function priceMessage(error: unknown) {
  return error instanceof PriceIssue || error instanceof LedgerCsvError
    ? error.message
    : "无法读取行情，请检查文件或本机服务后重试。";
}
function options(signal: AbortSignal): RequestInit {
  return {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    redirect: "error",
    cache: "no-store",
  };
}

export async function readPrices(signal: AbortSignal) {
  const response = await fetch(url, options(signal));
  if (!response.ok) {
    throw new PriceIssue("无法读取已存行情，请稍后重新载入。");
  }
  return tradePriceBookSchema.parse(await response.json());
}

export async function templateFor(month: string, signal: AbortSignal) {
  const response = await fetch(
    `${url}?month=${thsMonthKey.parse(month)}`,
    options(signal)
  );
  if (!response.ok) {
    throw new PriceIssue("无法准备当月模板，请重新载入月报或下载空表。");
  }
  const result = priceTemplateSchema.parse(await response.json());
  if (result.keys.some((row) => !row.date.startsWith(month))) {
    throw new PriceIssue("模板月份不符，请重新载入月报。");
  }
  return result;
}

export async function replacePrices(
  snapshot: TradePriceBook,
  csv: string | null,
  signal: AbortSignal
) {
  const expected =
    csv === null ? [] : parseTradePrices(csv, today.format(new Date()));
  const payload = saveTradePricesSchema.parse({
    expectedRevision: snapshot.revision,
    confirm: true,
    csv,
  });
  let saved: TradePriceBook | undefined;
  try {
    const response = await fetch(url, {
      ...options(signal),
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (response.status === 409) {
      throw new PriceIssue("其他窗口已更新行情，请重新载入后核对。");
    }
    if (!response.ok) {
      throw new PriceIssue(refresh);
    }
    saved = tradePriceBookSchema.safeParse(await response.json()).data;
  } catch (error) {
    if (error instanceof PriceIssue) {
      throw error;
    }
    // biome-ignore lint/style/useErrorCause: Transport errors can include private CSV contents.
    throw new PriceIssue(refresh);
  }
  if (
    !saved?.revision ||
    saved.revision === snapshot.revision ||
    tradePriceCsv(saved.rows) !== tradePriceCsv(expected)
  ) {
    throw new PriceIssue(refresh);
  }
  return saved;
}
export function priceRange(rows: TradePrice[]) {
  const dates = rows.map((row) => row.date).sort();
  if (!dates.length) {
    return "暂无已存行情";
  }
  const range =
    dates[0] === dates.at(-1) ? dates[0] : `${dates[0]} 至 ${dates.at(-1)}`;
  return `${rows.length} 行 · ${range}`;
}
