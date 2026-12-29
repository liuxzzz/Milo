import type {
  ChatRequest,
  ChatResponse,
  InvestmentProfileSnapshot,
  LedgerAccountList,
  ReviewScope,
  StoredThsMonth,
  TradeJournal,
  TradePriceBook,
} from "@milo/contracts";
import {
  analyzePortfolio,
  formatPortfolioHolding,
  formatPortfolioReport,
  formatPortfolioScenario,
  isAllocationScenarioRequest,
  isInvestigationRequest,
  isTradeHabitRequest,
  isTradeTimingRequest,
  type PortfolioView,
  simulatePortfolio,
} from "@milo/domain";
import type { InvestigationPlanner } from "../agents/investigation-planner.js";
import type { ReviewIntent } from "../agents/local-planner.js";
import { reviewAllocation } from "./allocation-review.js";
import { type FilingTools, reviewHoldingFilings } from "./holding-filings.js";
import { hasUnknownTicker, reviewJournal } from "./journal-review.js";
import { portfolioCharts } from "./review-charts.js";
import { mentions } from "./review-query.js";
import { type ReadThsRange, reviewThsHistory } from "./ths-cycle-review.js";
import { reviewHabits } from "./ths-habit-review.js";
import { reviewInvestigation } from "./ths-investigation.js";

interface ReviewTools {
  filings?: FilingTools;
  history?: (month: string) => Promise<StoredThsMonth | null>;
  historyRange?: ReadThsRange;
  investigate?: InvestigationPlanner | undefined;
  journal: () => Promise<TradeJournal>;
  plan?:
    | ((question: string, signal: AbortSignal) => Promise<ReviewIntent>)
    | undefined;
  positionSnapshots?: (
    start: string,
    end: string
  ) => Promise<LedgerAccountList[]>;
  prices?: () => Promise<TradePriceBook>;
  profile?: () => Promise<InvestmentProfileSnapshot>;
  snapshots: () => Promise<LedgerAccountList[]>;
}
const changes = /变化|变了|变动|怎么变|有变|对比|相比|差别|加仓|减仓/u;
const snapshotTopic =
  /持仓|仓位|快照|投资组合|我的组合|组合概况|体检|持股|重仓|市值|资产配置|分布/u;
const profit = /浮动盈亏|浮盈|浮亏|持仓盈亏|持仓收益|持仓成本/u;
const risk = /风险|集中|最大持仓|最大.{0,4}仓位|前三|重仓/u;
const trade =
  /交易|流水|#|买入|卖出|买卖|成交|分红|费用|转入|转出|加仓|减仓|清仓|操作|胜率|卖飞|没卖|不卖|刚才那一笔|那笔|这笔|成本怎么算|手续费|买了|卖了|卖得|买得|卖早|入金|备注|持有对照|一直持有|当时怎么想|怎么算|最近一笔|上一笔|最后一笔/u;
const gains = /赚|亏|损益|盈亏|收益|回报|拖累|归因|贡献|复盘|日历|表现|盈利/u;
const follow =
  /刚才|之前|只看|那只|这只|它|呢|再看|账户|手续费|[年月日周季]|明细|总结|为什么|多少/u;
const target = /(?:至|到|为|成)\s*(?<percentage>\d+(?:\.\d+)?)\s*[%％]/u;
const reusePosition = /这只|那只|它|^再(?:降|升|调)|^那(?:降|升|调)/u;
const adjust = /假设|试算|调到|调至|降到|降至|提高到|升到|加到|减到/u;
const unsupported = /最大回撤|年化|夏普|基准|换手率|实时|推荐股票|帮我下单/u;
const timeSpecific = /(?:月|年|季度|上周|本周|天|\d{4}-\d{2})/u;
const shanghaiDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const guide =
  "本机复盘可以核对持仓快照和交易流水。试试「组合体检」「复盘全部流水」「最近一笔卖出赚了多少」或「2026年10月的收益归因」。\n\n查已收录的公告或发起跟踪，可在首页打开「持仓分布」，再点「持仓财报」。";

// The CSV journal already reports buy/sell counts, fees and realized wins.
// Principle checks, grouped activity and G/E evidence require a synced month.
const journalHabit = /(?:交易|操作|买卖)的?习惯|频繁/u;
const habitReference = /(?<!\w)[GE]\s*\d+(?!\w)/iu;
const monthlyHabit =
  /月报|同花顺|所选月|原则|偏差|偏离|频率|频次|反复|重复交易|来回|双向|又买又卖|既买又卖|返回|回到|切回/u;

function supportsJournalHabit(q: string) {
  const text = q.normalize("NFKC");
  return (
    trade.test(q) &&
    journalHabit.test(q) &&
    !isTradeTimingRequest(q) &&
    !habitReference.test(text) &&
    !monthlyHabit.test(text.replaceAll(/\s+/gu, ""))
  );
}

function route(q: string, prior: ReviewScope | undefined): ReviewIntent {
  if (target.test(q) || (adjust.test(q) && !trade.test(q))) {
    return "risk";
  }
  if (timeSpecific.test(q) && snapshotTopic.test(q) && !q.includes("快照")) {
    return "summary";
  }
  if (profit.test(q) && !q.includes("#")) {
    return "profit";
  }
  if (
    snapshotTopic.test(q) &&
    changes.test(q) &&
    (!timeSpecific.test(q) || q.includes("快照"))
  ) {
    return "changes";
  }
  if (
    trade.test(q) ||
    gains.test(q) ||
    (prior?.kind === "journal" && timeSpecific.test(q))
  ) {
    return "summary";
  }
  return snapshotIntent(q, prior);
}

function snapshotIntent(
  q: string,
  prior: ReviewScope | undefined
): ReviewIntent {
  if (risk.test(q)) {
    return "risk";
  }
  if (snapshotTopic.test(q)) {
    return q.includes("体检") || q.includes("分布") || q.includes("组合")
      ? "overview"
      : "positions";
  }
  if (prior && follow.test(q)) {
    return prior.kind === "journal" ? "summary" : "overview";
  }
  return "unknown";
}

function portfolioReply(
  snapshots: LedgerAccountList[],
  q: string,
  prior: ReviewScope | undefined,
  view: PortfolioView
): ChatResponse {
  const [current, previous] = snapshots;
  if (!current?.importedAt) {
    return {
      text: "本机还没有持仓快照。请在首页连接同花顺并同步持仓。交易流水单独复盘。",
    };
  }
  const priorItem = prior?.kind === "portfolio" ? prior : undefined;
  const focus = selectPortfolio(q, current, previous, priorItem, view);
  if (typeof focus === "string") {
    return { text: focus };
  }
  const { report, named, account } = focus;
  const scope = {
    kind: "portfolio",
    importedAt: current.importedAt,
    ...(account ? { account } : {}),
  } as const;
  const answer = renderPortfolio(report, q, scope, view, named, priorItem);
  if (account) {
    answer.text = `账户 \`${account.replace(unsafe, " ")}\`\n\n${answer.text}`;
  }
  return answer;
}

type PortfolioScope = Extract<ReviewScope, { kind: "portfolio" }>;
const unsafe = /[`\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const allAccounts = /全部账户|所有账户|整体组合|整个组合/u;
const accountFilter = /只看|单看|仅看|只分析/u;
const unknownAccount = /(?<!我的|所有|全部|各|这个|该|按|^)(?:账户|账号|账本)/u;

function selectPortfolio(
  q: string,
  current: LedgerAccountList,
  previous: LedgerAccountList | undefined,
  prior: PortfolioScope | undefined,
  view: PortfolioView
) {
  const { accounts } = current;
  const candidates = accounts.filter((row) => mentions(q, row.name));
  const [explicit] = candidates;
  if (candidates.length > 1 || (explicit && explicit.name.length > 160)) {
    return "无法唯一定位账户，请用快照中的完整账户名。";
  }
  const inherited = !(explicit || allAccounts.test(q)) && prior?.account;
  if (inherited && prior.importedAt !== current.importedAt) {
    return "持仓已经更新。请重新指定账户，或说「查看全部账户持仓」。";
  }
  const selected = explicit ?? accounts.find((row) => row.name === inherited);
  if ((!explicit && unknownAccount.test(q)) || (!selected && inherited)) {
    return "没有找到指定账户，请核对快照中的完整账户名。";
  }
  const restrict = (snapshot: LedgerAccountList) =>
    selected
      ? {
          ...snapshot,
          accounts: snapshot.accounts.filter(
            (row) => row.externalId === selected.externalId
          ),
        }
      : snapshot;
  const report = analyzePortfolio(
    restrict(current),
    previous?.importedAt ? restrict(previous) : undefined
  );
  return identifyPosition(
    q,
    report,
    view,
    selected?.name,
    accounts.map((row) => row.name),
    Boolean(explicit)
  );
}

function identifyPosition(
  q: string,
  report: ReturnType<typeof analyzePortfolio>,
  view: PortfolioView,
  account: string | undefined,
  accounts: string[],
  explicit: boolean
) {
  const positions = report.groups.flatMap((g) => g.positions);
  if (view === "changes") {
    for (const group of report.changes) {
      for (const item of group.positions) {
        if (item.before) {
          positions.push(item.before);
        }
      }
    }
  }
  const known = [
    ...accounts,
    ...positions.flatMap((item) => [item.symbol, item.name ?? ""]),
    ...report.groups.map((g) => g.currency),
    "CSV",
  ];
  const names = new Set(
    positions
      .filter((p) => mentions(q, p.symbol) || (p.name && mentions(q, p.name)))
      .map((p) => p.symbol)
  );
  if (names.size > 1) {
    return "匹配到多个持仓，请指定一个完整证券代码。";
  }
  const [named] = names;
  if (
    hasUnknownTicker(q, known) ||
    (!(explicit || named) &&
      accountFilter.test(q) &&
      !allAccounts.test(q) &&
      !reusePosition.test(q))
  ) {
    return "请核对快照中的账户名或完整证券代码，未找到唯一匹配项。";
  }
  return { report, named, account };
}

function renderPortfolio(
  report: ReturnType<typeof analyzePortfolio>,
  q: string,
  scope: PortfolioScope,
  view: PortfolioView,
  named: string | undefined,
  priorItem: PortfolioScope | undefined
): ChatResponse {
  if (
    !named &&
    priorItem &&
    priorItem.importedAt !== scope.importedAt &&
    reusePosition.test(q)
  ) {
    return { text: "持仓已经更新。请核对新快照后重新指定证券和目标比例。" };
  }
  const instrument =
    named ?? (reusePosition.test(q) ? priorItem?.instrument : undefined);
  const percent = target.exec(q)?.[1];
  if (percent || adjust.test(q)) {
    if (!(percent && instrument)) {
      return {
        text: "请明确持仓代码或全名与目标仓位，例如「假设把中芯国际降到 10%」。",
        review: scope,
      };
    }
    const currency = report.groups.find((group) =>
      mentions(q, group.currency)
    )?.currency;
    return {
      text: formatPortfolioScenario(
        simulatePortfolio(report, {
          instrument,
          targetPercent: percent,
          currency,
        })
      ),
      review: { ...scope, instrument },
    };
  }
  if (instrument && view !== "changes") {
    return {
      review: { ...scope, instrument },
      text: formatPortfolioHolding(report, instrument),
    };
  }
  return {
    text: formatPortfolioReport(report, view, instrument),
    review: instrument ? { ...scope, instrument } : scope,
    charts: portfolioCharts(report, view),
  };
}

async function reviewCurrentHoldings(
  tools: ReviewTools,
  q: string,
  prior: ReviewScope | undefined,
  signal: AbortSignal
) {
  const [snapshot] = await tools.snapshots();
  signal.throwIfAborted();
  if (isAllocationScenarioRequest(q)) {
    return reviewAllocation(
      snapshot,
      q,
      prior?.kind === "allocation" ? prior : undefined
    );
  }
  const filing = await reviewHoldingFilings(
    snapshot,
    q,
    prior,
    tools.filings,
    signal
  );
  if (filing) {
    return filing;
  }
  const source = prior?.kind === "holding-filings" ? prior.origin : prior;
  return reviewAllocation(
    snapshot,
    q,
    source?.kind === "allocation" ? source : undefined
  );
}

async function reviewMonthlyLedger(
  month: string,
  q: string,
  prior: ReviewScope | undefined,
  tools: ReviewTools,
  signal: AbortSignal,
  today: string
): Promise<ChatResponse> {
  // The optional local planner sees only categorical signals during a comprehensive review.
  const data = await tools.history?.(month);
  signal.throwIfAborted();
  if (!data || data.month !== month) {
    return {
      text: "本机还没有所选月份的同花顺数据。请在「本机复盘」中同步该月。",
    };
  }
  const turn = {
    data,
    readRange: tools.historyRange,
    investigate: tools.investigate,
    profile: tools.profile,
    prices: tools.prices,
    today,
    signal,
  };
  const investigation = reviewInvestigation(
    turn,
    q,
    prior?.kind === "investigation" ? prior : undefined
  );
  if (investigation) {
    return investigation;
  }
  const habits = reviewHabits(
    { ...turn, prior: prior?.kind === "habits" ? prior : undefined },
    q
  );
  if (habits) {
    return habits;
  }
  return reviewThsHistory(
    data,
    q,
    prior?.kind === "ths" ? prior : undefined,
    today,
    tools.historyRange,
    signal,
    tools.positionSnapshots
  );
}

export async function localReview(
  request: ChatRequest,
  tools: ReviewTools,
  signal: AbortSignal,
  today = shanghaiDay.format(new Date())
): Promise<ChatResponse> {
  signal.throwIfAborted();
  const q = request.messages.at(-1)?.content.trim() ?? "";
  const prior = request.review;
  if (!request.historyMonth && isInvestigationRequest(q)) {
    return { text: "请在「本机复盘」中选择已同步的月份，再查综合复盘。" };
  }
  if (
    !request.historyMonth &&
    isTradeHabitRequest(q) &&
    (request.allocation || !supportsJournalHabit(q))
  ) {
    return {
      text: "请在「本机复盘」中选择已同步的月份，再查看交易风格、操作习惯和原则偏差。",
    };
  }
  if (request.allocation) {
    return reviewCurrentHoldings(tools, q, prior, signal);
  }
  if (request.historyMonth) {
    return reviewMonthlyLedger(
      request.historyMonth,
      q,
      prior,
      tools,
      signal,
      today
    );
  }
  if (unsupported.test(q)) {
    return {
      text: `本机没有足够的行情、净值或交易执行能力来完成这项请求。\n\n${guide}`,
    };
  }
  let intent = route(q, prior);
  if (intent === "unknown" && tools.plan && !isAllocationScenarioRequest(q)) {
    intent = await tools.plan(q, signal);
  }
  if (intent === "unknown") {
    return { text: guide, review: prior };
  }
  if (
    intent === "summary" ||
    intent === "trades" ||
    intent === "calendar" ||
    intent === "behavior"
  ) {
    const journal = await tools.journal();
    signal.throwIfAborted();
    return reviewJournal(
      journal,
      q,
      today,
      prior?.kind === "journal" ? prior : undefined,
      intent
    );
  }
  const snapshots = await tools.snapshots();
  signal.throwIfAborted();
  return portfolioReply(snapshots, q, prior, intent);
}
