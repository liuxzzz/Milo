import { createTool } from "@mastra/core/tools";
import { type MandateAction, mandateIdSchema } from "@milo/contracts";
import {
  type ChatMandateTarget,
  changeChatMandate,
  type createDatabase,
} from "@milo/db";
import { isAllocationScenarioRequest, namedIssuer } from "@milo/domain";
import { z } from "zod";
import type { ChatTurn } from "./chat-intent.js";

const leading =
  /^(?:(?:麻烦|麻煩|请|請|帮我|幫我|给我|替我|先|please\b)\s*)+/iu;
const ending = /[。.!！]\s*$/u;
const leadingAction =
  /^(?<verb>暂停|暫停|恢复|恢復|继续执行|结束|結束|终止|終止|永久停止|停止|pause\b|resume\b|stop\b|end\b)\s*(?:一下)?\s*/iu;
const trailingAction =
  /(?:先)?(?<verb>暂停|暫停|恢复|恢復|结束|結束|终止|終止|永久停止|停止)$/u;
const coverb = /^(?:把|将|將)\s*/u;
const subjectPrefix =
  /^(?:我?刚才(?:创建|建立)的|我?刚刚(?:创建|建立)的|对|對|我的|这项|這項|该项|該項|my\s+|the\s+)\s*/iu;
const trackingNoun =
  /^(?:长期|長期|后台|後台|财报|財報|公告|投资|投資|披露|每日|每周|每週)*(?:跟踪委托|跟蹤委託|跟踪任务|跟蹤任務|委托|委託|任务|任務|跟踪|跟蹤|跟进|跟進|追踪|追蹤|tracking\b|monitoring\b|mandate\b|task\b|watch\b)(?:\s+(?:of|for)\b)?\s*/iu;
const trackingSuffix =
  /(?:的|['’]s\s+|\s+)?(?:长期|長期|后台|後台|财报|財報|公告|投资|投資|披露|每日|每周|每週)*(?:跟踪委托|跟蹤委託|跟踪任务|跟蹤任務|委托|委託|任务|任務|跟踪|跟蹤|跟进|跟進|追踪|追蹤|mandate|tracking|task)$/iu;
const pauseVerb = /^(?:暂|暫|pause)/iu;
const resumeVerb = /^(?:恢|继续|resume)/iu;
const cik = /^CIK\s*[:：#]?\s*(?<code>\d{1,10})$/iu;
function targetFor(raw: string): ChatMandateTarget | null {
  const subject = raw.trim();
  if (mandateIdSchema.safeParse(subject).success) {
    return { id: subject.toLowerCase() };
  }
  const key = namedIssuer(subject);
  if (key?.source === "smic") {
    return { source: "smic", issuerId: "688981" };
  }
  if (key?.source === "sec") {
    return { source: "sec", issuerId: key.issuerId };
  }
  const code = cik.exec(subject)?.groups?.code;
  return code && Number(code) > 0
    ? { source: "sec", issuerId: code.padStart(10, "0") }
    : null;
}

/** The model supplies no action or target. Only an explicit current-turn command can change a mandate. */
export function parseChatMandateChange(userText: string) {
  if (isAllocationScenarioRequest(userText)) {
    return null;
  }
  const text = userText
    .normalize("NFKC")
    .trim()
    .replace(ending, "")
    .trim()
    .replace(leading, "");
  const suffix = coverb.test(text);
  const actionMatch = suffix
    ? trailingAction.exec(text)
    : leadingAction.exec(text);
  const verb = actionMatch?.groups?.verb;
  if (!(actionMatch && verb)) {
    return null;
  }
  const phrase = (
    suffix
      ? text.slice(0, actionMatch.index).replace(coverb, "")
      : text.slice(actionMatch[0].length)
  )
    .trim()
    .replace(subjectPrefix, "");
  const subject = phrase
    .replace(trackingNoun, "")
    .replace(trackingSuffix, "")
    .trim()
    .replace(subjectPrefix, "");
  if (subject === phrase) {
    return null;
  }
  const target = targetFor(subject);
  if (!target) {
    return null;
  }
  let action: MandateAction = "stop";
  if (pauseVerb.test(verb)) {
    action = "pause";
  } else if (resumeVerb.test(verb)) {
    action = "resume";
  }
  return { action, target };
}

export function createChangeMandateTool(
  database: ReturnType<typeof createDatabase>["db"],
  signal: AbortSignal,
  turn: ChatTurn
) {
  return createTool({
    id: "change_mandate",
    description:
      "本人明确要求暂停、恢复、结束一项长期委托时使用。动作及对象由当前用户原话确定。多项匹配请展示候选问题与编号，请用户用一条新消息明确动作和委托编号。",
    inputSchema: z.strictObject({}),
    execute: async () => {
      signal.throwIfAborted();
      const command = parseChatMandateChange(turn.userText);
      if (!(command && turn.requestId)) {
        return {
          outcome: "clarify",
          message:
            "请明确要执行的动作及公司或委托编号，例如“暂停中芯国际的委托”或“恢复委托 <编号>”。",
        };
      }
      try {
        return await changeChatMandate(
          database,
          turn.requestId,
          command.target,
          command.action
        );
      } catch {
        signal.throwIfAborted();
        return {
          outcome: "unavailable",
          message: "未能核实委托状态，稍后可以重试或查询。",
        };
      }
    },
  });
}
