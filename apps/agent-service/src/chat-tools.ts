import { createTool } from "@mastra/core/tools";
import {
  type AgentRuntime,
  matchSecMetrics,
  matchSmicMetrics,
  outsideSmicQuarter,
  refreshChatHoldings,
} from "@milo/agent";
import {
  type ChatFiling,
  filingCitations,
  filingInboxCursorSchema,
  filingPreferences,
  type Mandate,
  type StoredFilingEvidence,
  watchLabels,
} from "@milo/contracts";
import {
  type createDatabase,
  createLedgerRepository,
  createMandateRepository,
  listFilingDecisions,
  listFilingInbox,
  MandateConflictError,
  readChatFiling,
  readInvestmentProfile,
  researchHistory,
  saveChatProfileField,
} from "@milo/db";
import {
  filingSelectionText,
  isAllocationScenarioRequest,
  isHoldScenarioRequest,
  isInvestigationRequest,
  isPeriodicRequest,
  isPersonalMemoryRequest,
  issuerName,
  isTradeHabitRequest,
  pendingReviews,
  unsupportedSmicMetrics,
} from "@milo/domain";
import { z } from "zod";
import { createChangeMandateTool } from "./chat-change-mandate.js";
import { chatHoldings } from "./chat-holdings.js";
import {
  type ChatTurn,
  issuerInText,
  mandateCadence,
  mandateResearch,
  mandateSubject,
  namesTonghuashun,
  permitsWrite,
  quotedPreference,
} from "./chat-intent.js";

const decisionCursor = /^[1-9][0-9]{0,17}$/u;
const replaceCriteria =
  /(?:替换|覆盖|改为|改成|改成了|设为|更新为|replace|instead of|change my|set my)/iu;
const emptyInput = z.strictObject({});
const offset = z.int().nonnegative().max(100_000).default(0);
const issuerDescription =
  "用于定位发行人的公司全名、交易代码或明确的 SEC CIK，例如 中芯国际、TSM、NVDA、AAPL、CIK 320193。";
const issuerText = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .describe(issuerDescription);
const limitedToRequest = {
  status: "needs_clarification",
  message: "请确认希望 Milo 查阅的个人资料或执行的操作。",
};
const unknownIssuer = {
  status: "issuer_needed",
  message: "请提供一个明确的公司名称、带市场的股票代码或 SEC CIK。",
};
const secUnavailable = {
  status: "source_unavailable",
  message: "本机尚未配置 SEC 公告访问，当前无法核对或跟踪该发行人。",
};

function evidence(filing: StoredFilingEvidence, maxLength = 5000) {
  const { title, url, form, filedOn, summary } = filing;
  const combined = [filing.watch?.evidence, summary].filter(Boolean).join("\n");
  const excerpt = combined.slice(0, maxLength);
  const sources = new Map<string, string>();
  for (const part of filingCitations(excerpt, filing)) {
    if (typeof part !== "string") {
      sources.set(
        part.href,
        part.archivedAccession ? part.label : [title, part.label].join("，")
      );
    }
  }
  return {
    ...(filing.watch && { watch: filing.watch }),
    pageSources: Array.from(sources, ([href, label]) => ({ label, href })),
    title,
    url,
    form,
    filedOn,
    summary: excerpt,
    excerptTruncated: combined.length > maxLength,
  };
}

// Older mandates and notes may contain a scenario copied from a prior chat.
function noteForModel<T extends string | null | undefined>(text: T) {
  return text &&
    (isAllocationScenarioRequest(text) ||
      isHoldScenarioRequest(text) ||
      isInvestigationRequest(text))
    ? "原记录涉及私人持仓，请在本机查看。"
    : text;
}

function thesisForModel<
  T extends { rationale: string; reviewQuestion: string },
>(entry: T) {
  return {
    ...entry,
    rationale: noteForModel(entry.rationale),
    reviewQuestion: noteForModel(entry.reviewQuestion),
  };
}

function questionForModel(question: string | null | undefined) {
  if (question && isPeriodicRequest(question)) {
    return "原问题涉及定期复盘，请在本机查看。";
  }
  if (question && isTradeHabitRequest(question)) {
    return "原问题涉及操作习惯，请在本机查看。";
  }
  return question && isPersonalMemoryRequest(question)
    ? "原问题涉及个人记忆，请在本机查看。"
    : noteForModel(question);
}

function mandateSummary(mandate: Mandate) {
  return {
    mandateId: mandate.id,
    ...(mandate.watchMetric && {
      reviewWhen: `${watchLabels[mandate.watchMetric]}同比下降`,
    }),
    company: issuerName(mandate),
    question: questionForModel(mandate.question),
    cadence: mandate.cadence,
    status: mandate.status,
    checkedAt: mandate.checkedAt,
    nextCheckAt: mandate.nextCheckAt,
    lastCheckFailed: mandate.lastCheckFailed,
    lastCheckNewCount: mandate.lastCheckNewCount ?? null,
  };
}

function resolveDisclosureQuestion(
  ownerQuestion: string,
  issuer: string,
  question: string
) {
  if (
    isInvestigationRequest(ownerQuestion) ||
    isInvestigationRequest(question) ||
    isHoldScenarioRequest(ownerQuestion) ||
    isHoldScenarioRequest(question) ||
    isAllocationScenarioRequest(ownerQuestion) ||
    isAllocationScenarioRequest(question)
  ) {
    return limitedToRequest;
  }
  const named = issuerInText(ownerQuestion);
  const key = named ?? issuerInText(issuer);
  if (!key) {
    return unknownIssuer;
  }
  // The workflow runs locally. Public feeds receive only issuer or report identifiers.
  // Keep a named metric and its period together. Resolve missing context with the tool argument.
  // A tool rewrite must not put back a metric the owner explicitly excluded,
  // including when the issuer was identified from a previous turn.
  const direct =
    filingSelectionText(ownerQuestion) !== ownerQuestion ||
    (named &&
      (key.source === "sec"
        ? matchSecMetrics(ownerQuestion).length
        : matchSmicMetrics(ownerQuestion).length ||
          unsupportedSmicMetrics(ownerQuestion).length));
  const researchQuestion = direct ? ownerQuestion : question;
  if (researchQuestion.length > 2000) {
    return {
      status: "needs_clarification",
      message:
        "请将本次公告核对的问题缩短到 2000 字以内，保留发行人、指标和报告期。",
    };
  }
  if (
    key.source === "smic" &&
    outsideSmicQuarter(ownerQuestion) &&
    !outsideSmicQuarter(researchQuestion)
  ) {
    return {
      status: "period_needs_clarification",
      message:
        "提取的报告期与本人提问不一致。请按原报告期说明可用证据，不能用单季数字代替累计或年度数字。",
    };
  }
  return { key, question: researchQuestion };
}

export function createChatTools(
  database: ReturnType<typeof createDatabase>["db"],
  review: AgentRuntime["review"],
  secConfigured: boolean,
  signal: AbortSignal,
  turn: ChatTurn,
  displayedFiling?: ChatFiling
) {
  const mandates = createMandateRepository(database);
  async function perform<T>(work: () => Promise<T>) {
    signal.throwIfAborted();
    try {
      return await work();
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof MandateConflictError) {
        return {
          status: "conflict",
          message: "委托已经发生变化，请核对当前内容。",
        };
      }
      // Service errors can contain transport addresses, provider text and SQL parameters.
      return {
        status: "unavailable",
        message: "本次操作未能核实结果，请稍后查询或重试。",
      };
    }
  }

  return {
    ...(displayedFiling && {
      read_displayed_filing: createTool({
        id: "read_displayed_filing",
        description:
          "用户追问对话中展示的这条委托更新时优先读取，取得这份历史披露、当时的投资理由和复查问题。",
        inputSchema: emptyInput,
        execute: () =>
          perform(async () => {
            const row = await readChatFiling(database, displayedFiling);
            if (!row) {
              return { status: "not_found" };
            }
            const { thesisAtReview, latestDecision } = row.filing;
            return {
              company: issuerName(row),
              question: questionForModel(row.filing.questionAtReview),
              filing: evidence(row.filing),
              thesisAtReview: thesisAtReview && thesisForModel(thesisAtReview),
              followUp: noteForModel(row.filing.followUpSummary),
              decision: latestDecision && {
                ...latestDecision,
                note: noteForModel(latestDecision.note),
                followUpQuestion: noteForModel(latestDecision.followUpQuestion),
              },
            };
          }),
      }),
    }),
    read_holdings: createTool({
      id: "read_holdings",
      description:
        "按需查看本人最近导入的持仓。summary 按币种计算总市值和各账户前三大头寸占比；positions 查询股票名称、数量和市值。一页至多八行，限必要页。账户序号只指本快照。",
      inputSchema: z.strictObject({
        view: z.enum(["summary", "positions"]).default("summary"),
        offset,
        accountNumber: z.int().positive().optional(),
        instrument: z.string().trim().min(1).max(100).optional(),
      }),
      execute: (selection) =>
        perform(async () =>
          chatHoldings(
            await createLedgerRepository(database).listAccounts("local"),
            selection
          )
        ),
    }),
    refresh_holdings: createTool({
      id: "refresh_holdings",
      description:
        "本人要求导入、同步或连接同花顺持仓时执行。CSV 请引导到首页导入。需要授权则原样给出本机授权链接。",
      inputSchema: emptyInput,
      execute: () =>
        perform(async () => {
          if (!permitsWrite("refresh", turn)) {
            return limitedToRequest;
          }
          const result = await refreshChatHoldings(
            signal,
            namesTonghuashun(turn)
          );
          if (result.status === "source_required") {
            return {
              status: result.status,
              message:
                "未更新持仓。若确认用同花顺整批替换当前快照，请说「导入同花顺持仓」。若要导入 CSV，请在首页打开「导入持仓快照」。",
            };
          }
          if (result.status === "snapshot_changed") {
            return {
              status: result.status,
              message: "当前快照已变化，本次同步未保存。请先核对当前快照。",
            };
          }
          if (result.status === "authorization_required") {
            return {
              status: result.status,
              message:
                "[在这台电脑授权同花顺](/api/ledger/connect)。授权后回到这里说“导入同花顺持仓”。",
            };
          }
          return {
            status: result.status,
            message:
              result.status === "imported"
                ? "已导入持仓快照。"
                : "导入结果未能核实，请稍后重试。",
          };
        }),
    }),
    read_preferences: createTool({
      id: "read_preferences",
      description:
        "在用户询问个人投资原则或要求按自己的偏好分析时，读取本机保存的投资期限和原则。",
      inputSchema: emptyInput,
      execute: () =>
        perform(async () => ({
          profile: filingPreferences(
            (await readInvestmentProfile(database)).profile
          ),
        })),
    }),
    save_preference: createTool({
      id: "save_preference",
      description:
        "本人明确要求记住或更新偏好时，逐字摘取本人陈述的完整新原则（criteria）或完整投资期限（horizon）。默认追加原则，明确要求替换时更新原则。投资期限只有一个当前值。不要代替用户决定措辞。",
      inputSchema: z.strictObject({
        field: z.enum(["horizon", "criteria"]),
        value: z.string().trim().min(1).max(2000),
      }),
      execute: ({ field, value }) =>
        perform(async () => {
          if (
            !(
              turn.requestId &&
              permitsWrite("preference", turn) &&
              quotedPreference(turn, value)
            ) ||
            value.includes("\u0000") ||
            (field === "horizon" && value.length > 240)
          ) {
            return limitedToRequest;
          }
          const status = await saveChatProfileField(
            database,
            turn.requestId,
            field,
            value,
            field === "criteria" && !replaceCriteria.test(turn.userText)
              ? "append"
              : "replace"
          );
          return { status, field };
        }),
    }),
    read_review_queue: createTool({
      id: "read_review_queue",
      description:
        "本人询问哪些长期判断值得复查时，列出活跃委托各自最近十份中尚未记录判断的披露。优先同比下降，其次缺少可比证据。每页两份。",
      inputSchema: z.strictObject({ offset }),
      execute: ({ offset: start }) =>
        perform(async () => {
          const queue = pendingReviews(await mandates.list());
          return {
            total: queue.length,
            nextOffset: start + 2 < queue.length ? start + 2 : null,
            entries: queue
              .slice(start, start + 2)
              .map(({ mandate, filing }) => ({
                company: issuerName(mandate),
                mandateId: mandate.id,
                question: questionForModel(filing.questionAtReview),
                rationale: noteForModel(filing.thesisAtReview?.rationale),
                followUp: noteForModel(filing.followUpSummary),
                filing: evidence(filing, 1600),
              })),
          };
        }),
    }),
    read_mandates: createTool({
      id: "read_mandates",
      description:
        "列出本人委托、检查状态与下次日期。按公司或委托编号过滤。只有需要某项历史结果时才提供 mandateId 及 findingsOffset，最近十份结果每页两份。每页五项委托。",
      inputSchema: z.strictObject({
        issuer: issuerText.optional(),
        mandateId: z.uuid().optional(),
        offset,
        findingsOffset: z.int().min(0).max(9).optional(),
      }),
      execute: ({ issuer, mandateId, offset: start, findingsOffset }) =>
        perform(async () => {
          const key = issuer && issuerInText(issuer);
          if (issuer && !key) {
            return unknownIssuer;
          }
          const rows = (await mandates.list()).filter(
            (row) =>
              (!key ||
                (row.source === key.source && row.issuerId === key.issuerId)) &&
              (!mandateId || row.id === mandateId)
          );
          return {
            total: rows.length,
            mandates: rows.slice(start, start + 5).map((row) => ({
              ...mandateSummary(row),
              ...(mandateId &&
                findingsOffset !== undefined && {
                  recentFindings: row.findings
                    .slice(findingsOffset, findingsOffset + 2)
                    .map((finding) => evidence(finding)),
                  availableRecentResults: row.findings.length,
                }),
            })),
            nextOffset: start + 5 < rows.length ? start + 5 : null,
          };
        }),
    }),
    change_mandate: createChangeMandateTool(database, signal, turn),
    create_mandate: createTool({
      id: "create_mandate",
      description:
        "本人已给出公司和跟踪目标时，第一步直接调用，沿用其原话及已指定频率；无需查询投资偏好、另加指标或重复确认。支持每日或每周，未指定时每周。单次查询、举例与假设不可建立委托。",
      inputSchema: emptyInput,
      execute: () =>
        perform(async () => {
          if (!(turn.requestId && permitsWrite("mandate", turn))) {
            return limitedToRequest;
          }
          const subject = mandateSubject(turn);
          if (!subject || subject.question.length > 2000) {
            return unknownIssuer;
          }
          const { issuer } = subject;
          const research = mandateResearch(turn, subject.question);
          if (!research) {
            return {
              status: "unsupported_condition",
              message:
                "本次没有新建委托。目前支持在站内优先复查营收、毛利率或经营现金流同比下降的披露。可在跟踪问题后加上「，若经营现金流同比下降，优先复查」。",
            };
          }
          const cadence = mandateCadence(turn.userText);
          if (!cadence) {
            return {
              status: "cadence_needed",
              message: "目前可选每日或每周核对公司公告。",
            };
          }
          if (issuer.source === "sec" && !secConfigured) {
            return secUnavailable;
          }
          const saved = await mandates.create({
            ...issuer,
            ...research,
            cadence,
            requestId: turn.requestId,
          });
          return { status: "recorded", mandate: mandateSummary(saved) };
        }),
    }),
    read_filing_inbox: createTool({
      id: "read_filing_inbox",
      description:
        "查本人收件箱最近五条未读或全部更新，返回公告摘要、官方来源、收集日期及已读状态。",
      inputSchema: z.strictObject({
        scope: z.enum(["unread", "all"]).default("unread"),
        before: filingInboxCursorSchema.optional(),
      }),
      execute: ({ scope, before }) =>
        perform(async () => {
          const page = await listFilingInbox(database, scope, before ?? null);
          return {
            updates: page.entries.map((entry) => ({
              company: issuerName(entry),
              collectedAt: entry.collectedAt,
              isRead: entry.isRead,
              filing: evidence(entry.filing, 1000),
            })),
            nextCursor: page.nextCursor,
          };
        }),
    }),
    read_investment_thesis: createTool({
      id: "read_investment_thesis",
      description:
        "查询或比较本人对一家公司的历次投资理由、当时的复查问题、版本日期和修订所依据的原文。按版本倒序。需要更早历史时传 before。",
      inputSchema: z.strictObject({
        issuer: issuerText,
        before: z.int().positive().optional(),
      }),
      execute: ({ issuer, before }) =>
        perform(async () => {
          const key = issuerInText(issuer);
          if (!key) {
            return unknownIssuer;
          }
          const page = await researchHistory(database, key, before);
          return {
            company: issuerName(key),
            entries: page.entries.map(thesisForModel),
            nextCursor: page.nextCursor,
          };
        }),
    }),
    read_decisions: createTool({
      id: "read_decisions",
      description:
        "查询本人对某公司委托公告的最新五条个人判断和对应原文。公司有多项委托时，让用户选择。",
      inputSchema: z.strictObject({
        issuer: issuerText,
        mandateId: z.uuid().optional(),
        before: z.string().regex(decisionCursor).optional(),
      }),
      execute: ({ issuer, mandateId, before }) =>
        perform(async () => {
          const key = issuerInText(issuer);
          if (!key) {
            return unknownIssuer;
          }
          const matches = (await mandates.list()).filter(
            (row) =>
              row.source === key.source &&
              row.issuerId === key.issuerId &&
              (!mandateId || row.id === mandateId)
          );
          const [match] = matches;
          if (!match || matches.length !== 1) {
            return {
              status: match ? "choose_mandate" : "not_found",
              mandates: matches.slice(0, 5).map(({ id, question }) => ({
                mandateId: id,
                question: questionForModel(question),
              })),
            };
          }
          const page = await listFilingDecisions(
            database,
            match.id,
            before ? BigInt(before) : null,
            5
          );
          return {
            company: issuerName(key),
            decisions:
              page?.entries.map(({ filing, decision }) => ({
                title: filing.title,
                filedOn: filing.filedOn,
                url: filing.url,
                assessment: decision.assessment,
                note: noteForModel(decision.note),
                followUpQuestion: noteForModel(decision.followUpQuestion),
                createdAt: decision.createdAt,
              })) ?? [],
            nextCursor: page?.nextCursor ?? null,
          };
        }),
    }),
    research_public_disclosures: createTool({
      id: "research_public_disclosures",
      description:
        "按提问核对中芯国际官方季度公告或 SEC 定期财报、公司结构化财务数字与公开来源。只传本题公司、指标和报告期，禁止发送私人持仓、原则或整段历史。自选指标不一定被数据源覆盖。",
      inputSchema: z.strictObject({
        issuer: issuerText,
        question: z.string().trim().min(1).max(1200),
      }),
      execute: ({ issuer, question }) =>
        perform(async () => {
          const request = resolveDisclosureQuestion(
            turn.userText.trim(),
            issuer,
            question
          );
          if ("status" in request) {
            return request;
          }
          const { key } = request;
          if (key.source === "sec" && !secConfigured) {
            return secUnavailable;
          }
          const result = await review(
            {
              ...(key.source === "smic" ? key : { cik: key.issuerId }),
              question: request.question,
              latestAccession: null,
            },
            signal
          );
          return {
            company: issuerName(key),
            findings: result.findings
              .slice(0, 4)
              .map((finding) => evidence(finding)),
            moreAvailable: result.hasMore || result.findings.length > 4,
          };
        }),
    }),
  };
}
