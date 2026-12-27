import type { ToolsInput } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import {
  type ChatRequest,
  type ChatResponse,
  type IssuerKey,
  issuerKeySchema,
} from "@milo/contracts";
import {
  type createDatabase,
  IssuerThesisConflictError,
  MandateConflictError,
  prepareResearchDraft,
  readChatFiling,
  readResearchDraft,
  resolveResearchDraft,
  setFilingRead,
} from "@milo/db";
import { issuerName } from "@milo/domain";
import { z } from "zod";
import { type ChatTurn, issuerInText } from "./chat-intent.js";

type Converse = (tools: ToolsInput) => Promise<unknown>;
type Database = ReturnType<typeof createDatabase>["db"];
type Draft = NonNullable<Awaited<ReturnType<typeof readResearchDraft>>>;
const confirm =
  /^(?:确认(?:并?保存|记录|修订)?|确定保存|保存这版|confirm|save it)[。.!！]?$/iu;
const cancel = /^(?:取消(?:保存)?|先不保存|不保存|放弃草稿|cancel)[。.!！]?$/iu;
const seen =
  /^(?:(?:好的[，,]\s*)?(?:(?:这|這)(?:条|條|份)(?:公告|更新|披露|消息)?|这份披露|我)?(?:我)?(?:已读|已讀|看过了|看過了|已看过|标为已读|标记为已读|读过了)|(?:mark (?:this|it) (?:as )?read|i.ve read (?:it|this)))[。.!！]?$/iu;
const noteTopic =
  /(?:投资理由|投资判断|持有理由|投资逻辑|关注.{0,16}(?:理由|因为)|我的(?:判断|看法)|这份(?:公告|披露)|这次(?:公告|披露)|我(?:改主意|现在更关注|判断|认为)|复查问题|thesis|my assessment)/iu;
const edit =
  /(?:记下|记录|记住|记下来|保存|修订|修改|更新|改为|改成|补充|追加|我改主意|我现在更关注|save|record|revise|update)/iu;
const asksAboutNote =
  /^(?:请)?(?:对比|比较|查看|回顾|列出|查询|读取|查一下|怎么|如何|如果|假设|假如|不要|别|先别|请别|请不要)|(?:有哪些|是什么|了吗)[。?？]?$/u;
const historicalReference = /保存过|记录过|记下过|记过|保存的|之前的|历史版本/u;
const revisesNote = /修订|修改|更新|改为|改成|补充|追加/u;
const refersToCurrent =
  /^(?:我(?:现在|改主意)|现在)|这(?:家|项|份|次|条)|刚才|它的|这只|my assessment|this (?:company|filing)/iu;
const displayedFiling =
  /(?:这|這|该|該|刚才的?|上面的?)(?:份|条|次|篇)?(?:公告|披露|季报|财报|报告|委托更新)|(?:this|the displayed) (?:filing|report|disclosure)/iu;
const explicitRationale =
  /(?:投资理由|持有理由|投资逻辑)[：:]\s*(?<value>[^\n]{1,2000})$/u;
const filingOpinion =
  /(?:披露|公告)(?:的)?(?:个人)?判断[：:]\s*(?<value>[^\n]{1,1000})$/u;
const judgesDisclosure =
  /(?:披露|公告)(?:的)?(?:个人)?(?:判断|看法)|my assessment of (?:this|the) filing/iu;
const labelEnd = /[，,。；;！!?？]/u;
const nextReview =
  /(?:^|[，,。；;])\s*下次核对[：:\s]*(?<question>[^。\n]{1,1000})/u;
const assessments = ["keep", "revisit", "insufficient"] as const;
const endingPunctuation = /[。？?！!.]+$/u;
const multipleFields = /[？?]|复查问题|下次核对|确认保存/u;
const names = {
  keep: "维持原判断",
  revisit: "需要复查",
  insufficient: "证据不足",
} as const;

export function requestsResearchEdit(text: string) {
  return (
    edit.test(text) &&
    noteTopic.test(text) &&
    !asksAboutNote.test(text) &&
    (!historicalReference.test(text) || revisesNote.test(text))
  );
}

function renderDraft(draft: Draft, title?: string) {
  const company = issuerName(draft);
  const label = draft.assessment
    ? `公告判断（${names[draft.assessment]}）`
    : "投资理由";
  if (draft.status === "cancelled") {
    return { text: "这份草稿已取消。" };
  }
  if (draft.status === "saved") {
    const version = draft.assessment
      ? ""
      : `第 ${draft.expectedRevision + 1} 版`;
    return {
      text: `已保存你对${company}的${label}${version}。\n\n${draft.rationale}`,
    };
  }
  return {
    draftId: draft.id,
    text: `这是准备保存的${company}${label}：\n\n${draft.rationale}${draft.reviewQuestion ? `\n\n下次核对：${draft.reviewQuestion}` : ""}${title ? `\n\n关联披露：${title}` : ""}\n\n回复“确认保存”或“取消”。`,
  };
}

export async function handleResearchNote(
  db: Database,
  request: ChatRequest,
  turn: ChatTurn,
  signal: AbortSignal,
  converse: Converse
): Promise<ChatResponse | null> {
  const text = turn.userText.trim();
  if (confirm.test(text) || cancel.test(text)) {
    if (!request.draftId) {
      return { text: "当前没有待确认的投资判断草稿。" };
    }
    try {
      signal.throwIfAborted();
      const draft = await resolveResearchDraft(
        db,
        request.draftId,
        confirm.test(text)
      );
      return draft
        ? renderDraft(draft)
        : { text: "找不到这份草稿，请重新说明要记录的判断。" };
    } catch (err) {
      signal.throwIfAborted();
      if (
        err instanceof IssuerThesisConflictError ||
        err instanceof MandateConflictError
      ) {
        return {
          text: "这段时间已保存了更新的判断。请先查看最新版本，再提出修订。",
        };
      }
      return {
        text: "保存结果暂时无法核实。可重新发送本次确认。",
        draftId: request.draftId,
      };
    }
  }
  if (seen.test(text)) {
    if (!request.filing) {
      return { text: "当前对话没有对应的委托更新。" };
    }
    signal.throwIfAborted();
    const saved = await setFilingRead(db, { ...request.filing, isRead: true });
    return {
      text: saved
        ? "这条委托更新已标记为已读。"
        : "找不到这份披露，未能标记已读。",
    };
  }
  if (!requestsResearchEdit(text)) {
    return null;
  }
  if (!turn.requestId) {
    return { text: "请重新发送要保存的判断。" };
  }
  const id = turn.requestId;
  return proposeNote(db, request, turn, id, signal, converse);
}

function contextualIssuer(
  turn: ChatTurn,
  filing: IssuerKey | null,
  sinceFiling?: number
) {
  if (displayedFiling.test(turn.userText)) {
    return filing;
  }
  if (!refersToCurrent.test(turn.userText)) {
    return null;
  }
  const history = turn.recentUserTexts ?? [];
  const relevant =
    filing && sinceFiling !== undefined
      ? history.slice(history.length - sinceFiling)
      : history;
  const latest = relevant.map(issuerInText).filter(Boolean).at(-1);
  // Older clients omit the announcement position. Two different issuers then need clarification.
  if (
    filing &&
    latest &&
    sinceFiling === undefined &&
    (filing.source !== latest.source || filing.issuerId !== latest.issuerId)
  ) {
    return null;
  }
  return latest ?? filing;
}

async function proposeNote(
  db: Database,
  request: ChatRequest,
  turn: ChatTurn,
  id: string,
  signal: AbortSignal,
  converse: Converse
) {
  const text = turn.userText.trim();
  const filing = request.filing && (await readChatFiling(db, request.filing));
  const named = issuerInText(text);
  const contextual = filing
    ? issuerKeySchema.parse({
        source: filing.source,
        issuerId: filing.issuerId,
      })
    : null;
  const key =
    named ?? contextualIssuer(turn, contextual, request.turnsSinceFiling);
  if (!key) {
    return {
      text: "你想记录哪家公司的判断？请把公司名和想保存的原话放在一起。",
    };
  }
  const linked =
    filing &&
    filing.source === key.source &&
    filing.issuerId === key.issuerId &&
    (!named || displayedFiling.test(text))
      ? filing
      : null;
  const prior = await readResearchDraft(db, id);
  if (prior) {
    return prior.source === key.source &&
      prior.issuerId === key.issuerId &&
      prior.filing?.mandateId === linked?.mandateId &&
      prior.filing?.accession === linked?.accession &&
      text.includes(prior.rationale)
      ? renderDraft(prior, linked?.filing.title)
      : { text: "这条消息已用于另一份草稿。请另发新消息。" };
  }
  const extracted = await extractNote(text, Boolean(linked), signal, converse);
  if (!extracted) {
    return { text: "请写出想保存的具体理由或判断，以及对应的公司。" };
  }
  const draft = await prepareResearchDraft(db, {
    id,
    issuer: key,
    ...extracted,
    filing: linked ? request.filing : undefined,
  });
  return draft
    ? renderDraft(draft, linked?.filing.title)
    : { text: "未能创建草稿，请重试。" };
}

async function extractNote(
  text: string,
  hasFiling: boolean,
  signal: AbortSignal,
  converse: Converse
) {
  // A colon after the owner’s field label explicitly delimits their own text.
  // This also preserves exact wording if the model paraphrases a clearly quoted thesis.
  const literal = explicitRationale.exec(text)?.groups?.value?.trim();
  if (literal && !multipleFields.test(literal)) {
    return { rationale: literal };
  }
  const opinion = filingOpinion.exec(text)?.groups?.value?.trim();
  const filingJudgment = judgesDisclosure.test(text);
  if (filingJudgment && !hasFiling) {
    return;
  }
  if (opinion) {
    const label = opinion.split(labelEnd, 1)[0]?.trim();
    const assessment = assessments.find((item) => names[item] === label);
    if (assessment) {
      return {
        rationale: opinion,
        assessment,
        reviewQuestion: nextReview.exec(opinion)?.groups?.question,
      };
    }
  }
  let extracted:
    | {
        rationale: string;
        reviewQuestion?: string | undefined;
        assessment?: "keep" | "revisit" | "insufficient" | undefined;
      }
    | undefined;
  const tool = createTool({
    id: "draft_investment_judgment",
    description: [
      "提取本人本轮明确表达的公司投资理由或判断原话，生成待本人确认的草稿。rationale 必须是本轮逐字连续原文，保留否定和条件；有明确下次核对问题才提供 reviewQuestion。不要把 Milo 的分析写成本人的观点。",
      filingJudgment
        ? "当前已定位本人正在看的公告。这次记录公告判断，须提供 assessment。维持原判断用 keep，需要复查用 revisit，证据不足用 insufficient。"
        : "仅当用户表明对当前披露的态度时提供 assessment；修改公司投资理由则省略。",
    ].join("\n"),
    inputSchema: z.strictObject({
      rationale: z.string().trim().min(1).max(2000),
      reviewQuestion: z.string().trim().min(1).max(1000).optional(),
      assessment: filingJudgment
        ? z.enum(assessments)
        : z.enum(assessments).optional(),
    }),
    execute: (input) => {
      const rationale = opinion || input.rationale;
      const question = input.reviewQuestion
        ?.replace(endingPunctuation, "")
        .trim();
      if (
        !text.includes(rationale) ||
        (filingJudgment && !input.assessment) ||
        (input.assessment && (!hasFiling || rationale.length > 1000))
      ) {
        return Promise.resolve({ status: "clarify" });
      }
      // Optional follow-up wording must be supported by the owner's message too.
      // Generated punctuation or paraphrasing cannot invalidate a verbatim judgment.
      extracted ??= {
        rationale,
        assessment: input.assessment,
        reviewQuestion:
          question && text.includes(question) ? question : undefined,
      };
      return Promise.resolve({ status: "draft_only" });
    },
  });
  try {
    await converse({ draft_investment_judgment: tool });
  } catch (err) {
    if (!extracted) {
      throw err;
    }
  }
  signal.throwIfAborted();
  return extracted;
}
