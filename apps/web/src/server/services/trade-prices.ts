import "server-only";
import {
  csvMaxBytes,
  LedgerCsvError,
  parseTradePrices,
  priceTemplateSchema,
  saveTradePricesSchema,
  thsMonthKey,
} from "@milo/contracts";
import { createThsHistoryRepository, tradePriceRepository } from "@milo/db";
import { priceTemplate } from "@milo/domain";
import { readBoundedJson } from "../agent-client/chat";
import { LedgerHttpError } from "../ledger-access";
import { businessDatabase } from "./database";

export async function readTradePrices(params: URLSearchParams) {
  if (params.size === 0) {
    return tradePriceRepository(businessDatabase(), "local").read();
  }
  const key = thsMonthKey.safeParse(params.get("month"));
  if (params.size !== 1 || !key.success) {
    throw new LedgerHttpError(400, "bad_month", "请选择一个有效月份。");
  }
  const data = await createThsHistoryRepository(businessDatabase()).read(
    "local",
    key.data
  );
  if (!data) {
    throw new LedgerHttpError(404, "missing_month", "请先同步所选月报。");
  }
  const template = priceTemplate(data);
  if (typeof template === "string" || template.keys.length > 2000) {
    throw new LedgerHttpError(
      422,
      "template_unavailable",
      "无法为此月准备模板，请检查月报或使用空表。"
    );
  }
  return priceTemplateSchema.parse(template);
}

export async function updateTradePrices(request: Request) {
  const input = saveTradePricesSchema.safeParse(
    await readBoundedJson(request, csvMaxBytes * 2 + 1024)
  );
  if (!input.success) {
    throw new LedgerHttpError(
      400,
      "invalid_prices",
      "请确认行情来源、版本及文件大小后再提交。"
    );
  }
  const { csv, expectedRevision } = input.data;
  try {
    const rows =
      csv === null
        ? []
        : parseTradePrices(
            csv,
            new Intl.DateTimeFormat("en-CA", {
              timeZone: "Asia/Shanghai",
            }).format(new Date())
          );
    const saved = await tradePriceRepository(
      businessDatabase(),
      "local"
    ).replace(expectedRevision, rows);
    if (!saved) {
      throw new LedgerHttpError(
        409,
        "price_changed",
        "行情已更新，请重新载入核对。"
      );
    }
    return saved;
  } catch (error) {
    if (error instanceof LedgerCsvError) {
      // biome-ignore lint/style/useErrorCause: Only return the validated row number and rule, never the original input.
      throw new LedgerHttpError(400, "invalid_prices", error.message);
    }
    throw error;
  }
}
