import "server-only";
import {
  fetchTransactionCoverage,
  LedgerConnectionError,
  monthEnd,
} from "@milo/connectors/ledger";
import { getLedgerAccessToken } from "../src/server/ledger-oauth.js";

const reconnect = {
  ok: false,
  message: "请先在 Milo 首页连接同花顺，授权失效时请重新连接。",
};
const usage = {
  ok: false,
  message:
    "请指定一个当前或过去的月份。用法为 pnpm ledger:coverage YYYY-MM [--check-pages]。",
};

export async function inspectCoverage(
  args: string[],
  configured?: string,
  authorize = getLedgerAccessToken,
  read = fetchTransactionCoverage,
  now = new Date()
) {
  const [month, flag] = args;
  if (
    !(month && monthEnd(month, now)) ||
    args.length > 2 ||
    (flag !== undefined && flag !== "--check-pages")
  ) {
    return usage;
  }
  try {
    const token = configured?.trim() || (await authorize());
    if (!token) {
      return reconnect;
    }
    const data = await read(token, month, now, flag === "--check-pages");
    const pageReplay = {
      off: "未请求",
      no_sample: "没有可拆页的单页样本",
      matched: "拆为两页后与原单页逐笔一致",
    }[data.pageReplay];
    const fields = [
      data.stockAccounts,
      data.stockMultiPageAccounts,
      data.fundAccounts,
      data.fundAccountsWithRecords,
      data.subscriptions,
      data.redemptions,
    ];
    if (
      !fields.every((n) => Number.isSafeInteger(n) && n >= 0) ||
      typeof pageReplay !== "string"
    ) {
      throw new Error("Invalid coverage summary");
    }
    const message = [
      `${month} 同花顺流水核验（只读，未保存月报）`,
      `股票账户 ${data.stockAccounts} 个，默认每页 100 笔时跨页 ${data.stockMultiPageAccounts} 个。`,
      `基金账户 ${data.fundAccounts} 个，有确认记录 ${data.fundAccountsWithRecords} 个。识别到申购 ${data.subscriptions} 笔，赎回 ${data.redemptions} 笔。`,
      `小样本分页复查结果为「${pageReplay}」。`,
    ].join("\n");
    if (!message.includes(token)) {
      return { ok: true, message };
    }
  } catch (error) {
    if (error instanceof LedgerConnectionError) {
      if (error.unauthorized) {
        return reconnect;
      }
      return {
        ok: false,
        message: `流水核验未完成（${error.reason}）。未保存月报。`,
      };
    }
  }
  return { ok: false, message: "暂时无法核验同花顺流水，请稍后重试。" };
}

if (import.meta.main) {
  const result = await inspectCoverage(
    process.argv.slice(2),
    process.env.MILO_LEDGER_ACCESS_TOKEN
  );
  (result.ok ? process.stdout : process.stderr).write(`${result.message}\n`);
  if (!result.ok) {
    process.exitCode = 1;
  }
}
