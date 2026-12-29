import {
  allocationPageSize,
  type ChatResponse,
  type LedgerAccountList,
  type ReviewScope,
} from "@milo/contracts";
import { buildAllocation, isAllocationScenarioRequest } from "@milo/domain";
import { scenarioQuery } from "./allocation-scenario.js";
import { readAccount } from "./review-query.js";

type Scope = Extract<ReviewScope, { kind: "allocation" }>;
const latest =
  /^(?:请)?(?:查看|看看|显示|看)?(?:最新|当前)?(?:的)?(?:持仓|仓位)分布图?[。？！!?]*$/u;
const all = /(?:全部|所有)账[户号]/gu;
const currencyToken =
  /(?<![A-Z])[A-Z]{3}(?![A-Z])|人民币|美元|港币|港元|欧元|日元|币种未知|未知币种/gu;
const aliases = new Map([
  ["人民币", "CNY"],
  ["美元", "USD"],
  ["港币", "HKD"],
  ["港元", "HKD"],
  ["欧元", "EUR"],
  ["日元", "JPY"],
  ["币种未知", "unknown"],
  ["未知币种", "unknown"],
]);
const rankToken = /H\s*(?<rank>\d+)/gu;
const page = /下(?:一)?页|上(?:一)?页|首页|第一页|返回(?:持仓)?分布图?/gu;
const reference = /这只|这一项|该持仓|那只|它/u;
const overview = /分布|集中|最大|第一大|前[三3]|持仓/u;
const phrases =
  /这只|这一项|该持仓|那只|它|持仓|持有|仓位|市值|分布图?|集中度?|最大|第一大|前[三3]大?|合计|总计|数量|详情|明细|占[比了]?|比例|多少|几成|哪些|哪[只项]|百分比|排行|情况|现在|当前|最新|组合|怎么[样看]|有没有|高吗|请问?|帮我|我的?|只[看查]|切换到?|查看|看[看下]?|显示|选[择中]?|分析|一下|再|呢|吗|吧|是|有|的|[项个和及、，。？！,!?\s]/gu;
const guide =
  "这里查看最近一次同步的持仓。试试「持仓分布」「账户1」「只看 CNY」「前三大持仓占比」或「持仓财报」。也可以按图中 H 编号查看详情或问「H1 的财报」。要查历史交易、收益或仓位变化，请在「本机复盘」中选择月份。";

function queryFor(
  snapshot: LedgerAccountList,
  question: string,
  prior?: Scope
) {
  const q = question.normalize("NFKC").toUpperCase().trim();
  // Do not carry a previous account number or rank across imports.
  if (latest.test(q)) {
    return {};
  }
  if (prior && prior.importedAt !== snapshot.importedAt) {
    return "持仓已更新，原账户序号与持仓编号可能已变化。请先问「查看最新持仓分布」，再按新图选择。";
  }
  return isAllocationScenarioRequest(q)
    ? scenarioQuery(snapshot, q, prior)
    : allocationSelection(snapshot, q, prior);
}

function allocationSelection(
  snapshot: LedgerAccountList,
  q: string,
  prior?: Scope
) {
  const match = readAccount(q, snapshot, "当前快照");
  if (typeof match === "string") {
    return match;
  }
  const parsed = parseSelection(match.input, match.explicit);
  if (typeof parsed === "string") {
    return parsed;
  }
  const { changeAccount, unit, command, rank, relative } = parsed;
  if ((command || rank || relative) && !prior) {
    return "请先问「持仓分布」，再按图中编号查看明细或翻页。";
  }
  const inherited = relative ? prior?.selected : undefined;
  const selected = rank ? Number(rank) : inherited;
  if ((rank || relative) && !(selected && Number.isSafeInteger(selected))) {
    return "请按图中编号选择一项持仓，例如「H1」。";
  }
  const account = changeAccount ? match.explicit : prior?.account;
  const group = changeAccount ? undefined : prior?.currency;
  const currency = unit ? (aliases.get(unit) ?? unit) : group;
  const offset = pageOffset(command, prior?.offset ?? 0);
  if (offset < 0) {
    return "已经是第一页。";
  }
  return { account, currency, offset, selected };
}

function parseSelection(input: string, explicit: number | undefined) {
  const accounts = input.match(all) ?? [];
  const currencies = input.match(currencyToken) ?? [];
  const ranks = [...input.matchAll(rankToken)];
  const commands = input.match(page) ?? [];
  if (
    accounts.length + Number(!!explicit) > 1 ||
    currencies.length > 1 ||
    ranks.length > 1 ||
    commands.length > 1
  ) {
    return "每次请选一个账户范围、一个币种和一项操作。";
  }
  const unit = currencies.at(0);
  const command = commands.at(0);
  const rank = ranks[0]?.groups?.rank;
  const relative = reference.test(input);
  const changeAccount = !!explicit || !!accounts.length;
  const newGroup = changeAccount || !!unit;
  const rest = input
    .replace(all, " ")
    .replace(currencyToken, " ")
    .replace(rankToken, " ")
    .replace(page, " ");
  const hasAction = !!(command || relative || rank);
  if (
    rest.replace(phrases, "") ||
    !(newGroup || hasAction || overview.test(input))
  ) {
    return guide;
  }
  if ((newGroup && hasAction) || (command && (relative || rank))) {
    return "请先切换到目标账户或币种，再按新图翻页或选择持仓。";
  }
  return { changeAccount, unit, command, rank, relative };
}

function pageOffset(command: string | undefined, current: number) {
  if (command?.startsWith("上")) {
    return current - allocationPageSize;
  }
  if (command?.startsWith("下")) {
    return current + allocationPageSize;
  }
  return command?.startsWith("返回") ? current : 0;
}

export function reviewAllocation(
  snapshot: LedgerAccountList | undefined,
  question: string,
  prior: Scope | undefined
): ChatResponse {
  if (!snapshot?.importedAt) {
    return { text: "本机还没有持仓快照，请先连接同花顺并同步持仓。" };
  }
  const query = queryFor(snapshot, question, prior);
  if (typeof query === "string") {
    return { text: query, review: prior };
  }
  const result = buildAllocation(snapshot, query);
  if (!result.allocationChart) {
    return {
      text: result.text,
      review: prior?.importedAt === snapshot.importedAt ? prior : undefined,
    };
  }
  const { importedAt, account, currency, offset, selected } =
    result.allocationChart;
  return {
    ...result,
    text:
      "instructions" in query
        ? [query.instructions, result.text].join("\n\n")
        : result.text,
    review: {
      kind: "allocation",
      importedAt,
      account,
      currency,
      offset,
      selected,
    },
  };
}
