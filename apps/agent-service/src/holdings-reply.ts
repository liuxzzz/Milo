import { createTool } from "@mastra/core/tools";
import type { createDeepSeekChat } from "@milo/agent";
import type {
  ChatRequest,
  ChatResponse,
  LedgerAccountList,
} from "@milo/contracts";
import { createLedgerRepository } from "@milo/db";
import { analyzePortfolio, Decimal } from "@milo/domain";
import { z } from "zod";
import { chatHoldings } from "./chat-holdings.js";

type Conversation = Pick<
  ReturnType<typeof createDeepSeekChat>,
  "replyToHoldings"
>;
type Database = Parameters<typeof createLedgerRepository>[0];
const selectionSchema = z.strictObject({
  view: z.enum(["summary", "positions"]).default("summary"),
  offset: z.int().nonnegative().default(0),
  accountNumber: z.int().positive().optional(),
  instrument: z.string().trim().min(1).max(100).optional(),
});
type Selection = z.infer<typeof selectionSchema>;
const needsTransactions =
  /交易流水|历史交易|买入成本|持仓成本|成本价|盈亏|收益率|赚了|亏了|最近一笔|买卖记录|分红金额|已实现收益|交易费用|成交记录|profit|loss|cost basis|trade history/iu;

function anonymize(
  messages: ChatRequest["messages"],
  snapshot: LedgerAccountList
) {
  // Names and ledger keys are never tool arguments. If an owner types one,
  // replace the known alias with the same one-based snapshot number.
  const aliases = snapshot.accounts
    .flatMap(({ externalId, name }, i) => {
      const number = `账户 ${i + 1}`;
      const rawId = externalId.slice(externalId.indexOf(":") + 1);
      return [name, externalId, rawId.length >= 4 ? rawId : ""]
        .filter(Boolean)
        .map((value) => ({ value, number }));
    })
    .sort((a, b) => b.value.length - a.value.length);
  return messages.map(({ role, content }) => ({
    role,
    content: aliases.reduce(
      (text, { value, number }) => text.replaceAll(value, number),
      content
    ),
  }));
}

function evidence(snapshot: LedgerAccountList, selection: Selection) {
  const result = chatHoldings(snapshot, selection);
  if (!("accountCount" in result)) {
    return result;
  }
  const accounts = snapshot.accounts.filter(
    (_, i) => !selection.accountNumber || selection.accountNumber === i + 1
  );
  const { groups, warnings } = analyzePortfolio({ ...snapshot, accounts });
  if ("positions" in result) {
    const positions = result.positions.map((row) => {
      const group = groups.find(
        (item) => item.currency === row.currency?.toUpperCase()
      );
      const total = group?.total;
      const weightPercent =
        total && row.marketValue && new Decimal(total).gt(0)
          ? new Decimal(row.marketValue).times(100).div(total).toFixed(2)
          : null;
      return { ...row, weightPercent };
    });
    return {
      ...result,
      warnings,
      positions,
      weightBasis: "本行市值占所选账户范围内同币种全部持仓市值的百分比。",
    };
  }
  return {
    ...result,
    warnings,
    totalsIncomplete:
      result.totalsIncomplete || groups.some((group) => group.total === null),
    byCurrency: groups.map((group) => ({
      currency: group.currency,
      marketValue: group.total,
      topThreePercent: group.topThreePercent,
      topPositions: group.positions
        .slice(0, 3)
        .map(({ symbol, name, marketValue, weightPercent }) => ({
          symbol,
          name,
          marketValue,
          weightPercent,
        })),
    })),
  };
}

export async function answerFromSnapshot(
  request: ChatRequest,
  signal: AbortSignal,
  conversation: Conversation | undefined,
  snapshot: LedgerAccountList
): Promise<ChatResponse> {
  signal.throwIfAborted();
  if (!request.holdingsOnly || request.local) {
    throw new Error("Expected a holdings-only question.");
  }
  if (snapshot.source !== "ths" || !snapshot.importedAt) {
    return { text: "还没有可用的同花顺持仓快照。请先授权并导入当前持仓。" };
  }
  if (
    !snapshot.accounts.some(
      (account) => account.holdingsImported && account.holdings.length > 0
    )
  ) {
    return { text: "本次同花顺快照没有可供分析的持仓明细。" };
  }
  if (needsTransactions.test(request.messages.at(-1)?.content ?? "")) {
    return {
      text: "同花顺持仓快照只有持仓数量和可用市值，缺少历史成交、实际成本和资金流水，无法核实这项数据。",
    };
  }
  if (!conversation) {
    return { text: "请先配置 DeepSeek 密钥和模型，再询问持仓。" };
  }
  let read = false;
  const readHoldings = createTool({
    id: "read_holdings",
    description:
      "只读本次同花顺持仓。summary 返回按币种汇总的市值与前三项占比，positions 返回持仓明细、数量和占比，可用 instrument 按名称或代码筛选。accountNumber 仅限本次快照序号。每页最多八行，使用 nextOffset 读取必要的后续页。",
    inputSchema: selectionSchema,
    execute: (selection) => {
      signal.throwIfAborted();
      const data = evidence(snapshot, selection);
      read = true;
      return Promise.resolve(data);
    },
  });
  const reply = await conversation.replyToHoldings(
    anonymize(request.messages, snapshot),
    readHoldings,
    signal
  );
  signal.throwIfAborted();
  return read
    ? { text: reply.text }
    : {
        text: "本次未能从同花顺持仓快照核实答案。请说明要查看的证券或持仓范围。",
      };
}

export async function replyToHoldings(
  request: ChatRequest,
  signal: AbortSignal,
  conversation: Conversation | undefined,
  db: Database
) {
  signal.throwIfAborted();
  // All pagination for this answer refers to exactly one version of the ledger.
  const snapshot = await createLedgerRepository(db).listAccounts("local");
  return answerFromSnapshot(request, signal, conversation, snapshot);
}
