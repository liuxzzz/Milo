import { randomUUID } from "node:crypto";
import {
  type ChatResponse,
  type ConversationPage,
  type ConversationTurn,
  conversationMessageSchema,
  conversationTurnSchema,
  type FilingInboxEntry,
} from "@milo/contracts";
import { and, desc, eq, exists, inArray, lt, sql } from "drizzle-orm";
import { readChatFiling } from "./filing-inbox.js";
import type { createDatabase } from "./index.js";
import {
  conversations,
  mandateFindings,
  mandates,
  conversationTurns as messages,
} from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Record = typeof conversations.$inferSelect;

export class ConversationError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
function summary(row: Pick<Record, "id" | "title" | "updatedAt">) {
  return {
    id: row.id,
    title: row.title,
    updatedAt: row.updatedAt.toISOString(),
  };
}
async function lock(tx: Tx, id: string) {
  const [row] = await tx
    .select()
    .from(conversations)
    .where(eq(conversations.id, id))
    .for("update");
  if (!row) {
    throw new ConversationError(404, "找不到这段对话。");
  }
  return row;
}
function recent(tx: Tx, id: string, before?: bigint, limit = 61) {
  return tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, id),
        before === undefined ? undefined : lt(messages.sequence, before)
      )
    )
    .orderBy(desc(messages.sequence))
    .limit(limit);
}
function titleFrom(question?: string) {
  return Array.from(question?.trim().replaceAll(whitespace, " ") || "新对话")
    .slice(0, 36)
    .join("");
}
const whitespace = /\s+/gu;

export async function listConversations(db: Database) {
  const [rows, tracking] = await Promise.all([
    db
      .select({
        id: conversations.id,
        title: conversations.title,
        updatedAt: conversations.updatedAt,
      })
      .from(conversations)
      .orderBy(desc(conversations.updatedAt), desc(conversations.id)),
    db
      .select({
        id: mandates.id,
        question: mandates.question,
        issuerId: mandates.issuerId,
        source: mandates.source,
        cadence: mandates.cadence,
      })
      .from(mandates)
      .where(eq(mandates.status, "active"))
      .orderBy(desc(mandates.createdAt))
      .limit(3),
  ]);
  return { conversations: rows.map(summary), tracking };
}
export function createConversation(
  db: Database,
  id: string,
  imported: ConversationTurn[] = []
) {
  return db.transaction(async (tx) => {
    // A duplicated legacy tab may retain only a suffix of the original transcript.
    const [prior] = imported.length
      ? await tx
          .select({ conversationId: messages.conversationId })
          .from(messages)
          .where(
            inArray(
              messages.id,
              imported.map((turn) => turn.id)
            )
          )
          .limit(1)
      : [];
    const conversationId = prior?.conversationId ?? id;
    const [newRow] = await tx
      .insert(conversations)
      .values({
        id: conversationId,
        title: titleFrom(imported.find((t) => !t.announcement)?.question),
      })
      .onConflictDoNothing()
      .returning();
    const row = newRow ?? (await lock(tx, conversationId));
    if (imported.length) {
      await tx
        .insert(messages)
        .values(imported.map((turn) => ({ id: turn.id, conversationId, turn })))
        .onConflictDoNothing();
    }
    return summary(row);
  });
}
export function readConversation(
  db: Database,
  id: string,
  before?: bigint
): Promise<ConversationPage> {
  return db.transaction(async (tx) => {
    const row = await lock(tx, id);
    const rows = await recent(tx, id, before);
    const page = rows.slice(0, 60).reverse();
    return {
      conversation: summary(row),
      turns: page.map((m) => m.turn),
      before: rows.length > 60 ? String(page[0]?.sequence) : null,
      busyUntil: row.busyUntil?.toISOString() ?? null,
    };
  });
}

function busy(row: Record) {
  return row.busyUntil && row.busyUntil.getTime() > Date.now();
}

type ChatMode = Pick<
  ConversationTurn,
  "local" | "holdingsOnly" | "historyMonth" | "allocation"
>;

function turnContext(turns: ConversationTurn[], mode: ChatMode) {
  if (mode.holdingsOnly) {
    return { holdingsOnly: mode.holdingsOnly };
  }
  if (mode.local) {
    return {
      local: mode.local,
      ...(mode.allocation ? { allocation: mode.allocation } : {}),
      ...(mode.historyMonth ? { historyMonth: mode.historyMonth } : {}),
    };
  }
  return {
    filing: turns.filter((t) => t.announcement).at(-1)?.filing,
    confirmingDraftId: turns
      .filter((t) => !(t.announcement || t.local || t.holdingsOnly))
      .at(-1)?.draftId,
  };
}

export function beginConversationReply(
  db: Database,
  id: string,
  input: ChatMode & {
    id: string;
    question: string;
    after: string | null;
  }
) {
  if (!conversationMessageSchema.safeParse(input).success) {
    return Promise.reject(new ConversationError(400, "请指定一种对话模式。"));
  }
  return db.transaction(async (tx) => {
    const row = await lock(tx, id);
    const [previous] = await tx
      .select()
      .from(messages)
      .where(eq(messages.id, input.id));
    if (
      previous &&
      (previous.conversationId !== id ||
        previous.turn.question !== input.question ||
        previous.turn.local !== input.local ||
        previous.turn.allocation !== input.allocation ||
        previous.turn.historyMonth !== input.historyMonth ||
        previous.turn.holdingsOnly !== input.holdingsOnly)
    ) {
      throw new ConversationError(409, "这条消息已用于其他提问。");
    }
    if (previous?.turn.answer) {
      return { saved: previous.turn } as const;
    }
    if (busy(row)) {
      throw new ConversationError(409, "这段对话还有一条回答正在生成。");
    }
    // A retry already has a pending row. Keep the same 48 preceding turns as
    // the first attempt, including a local scope at the edge of that window.
    const turns = (await recent(tx, id, undefined, previous ? 49 : 48))
      .reverse()
      .map((m) => m.turn);
    const last = turns.at(-1);
    if ((last?.id ?? null) !== (previous ? previous.id : input.after)) {
      throw new ConversationError(409, "对话已有更新，请查看最新消息后再发。");
    }
    if (!previous) {
      const turn: ConversationTurn = {
        id: input.id,
        question: input.question,
        answer: null,
        ...turnContext(turns, input),
      };
      await tx
        .insert(messages)
        .values({ conversationId: id, id: input.id, turn });
      turns.push(turn);
    }
    const attempt = randomUUID();
    await tx
      .update(conversations)
      .set({
        activeAttempt: attempt,
        busyUntil: new Date(Date.now() + 135_000),
        updatedAt: new Date(),
        title: row.title === "新对话" ? titleFrom(input.question) : row.title,
      })
      .where(eq(conversations.id, id));
    return { attempt, turns } as const;
  });
}

function answeredTurn(turn: ConversationTurn, reply: ChatResponse) {
  const { text, ...details } = reply;
  // Check local answers before stripping provider metadata. Otherwise a
  // mismatched private answer could enter the provider transcript as text.
  const localAnswer =
    reply.positionChart ||
    reply.timeline ||
    reply.closures ||
    reply.habits ||
    reply.review?.kind === "habits" ||
    reply.review?.kind === "investigation" ||
    reply.calendars ||
    reply.curves ||
    reply.drawdownDays ||
    reply.allocationChart ||
    reply.holdingFilings ||
    reply.review?.kind === "holding-filings" ||
    reply.review?.kind === "ths" ||
    reply.review?.kind === "allocation";
  const completed = conversationTurnSchema.safeParse({
    ...turn,
    ...(turn.holdingsOnly && !localAnswer ? {} : details),
    answer: text,
  });
  if (!completed.success) {
    throw new ConversationError(502, "回复与当前对话模式不符，请重试。");
  }
  return completed.data;
}

export function finishConversationReply(
  db: Database,
  id: string,
  attempt: string,
  turn: ConversationTurn,
  answer?: ChatResponse
) {
  return db.transaction(async (tx) => {
    const row = await lock(tx, id);
    if (row.activeAttempt !== attempt) {
      throw new ConversationError(409, "本次回复已由新的重试接管。");
    }
    const completed = answer ? answeredTurn(turn, answer) : turn;
    if (answer) {
      await tx
        .update(messages)
        .set({ turn: completed })
        .where(and(eq(messages.id, turn.id), eq(messages.conversationId, id)));
    }
    await tx
      .update(conversations)
      .set({ activeAttempt: null, busyUntil: null, updatedAt: new Date() })
      .where(eq(conversations.id, id));
    return completed;
  });
}

export function deliverConversationFiling(
  db: Pick<Database, "transaction">,
  id: string,
  format: (entry: FilingInboxEntry) => string
) {
  return db.transaction(async (tx) => {
    const row = await lock(tx, id);
    if (busy(row)) {
      return null;
    }
    const [last] = await recent(tx, id, undefined, 1);
    if (last?.turn.answer === null || last?.turn.holdingsOnly) {
      return null;
    }
    const [candidate] = await tx
      .select({
        mandateId: mandateFindings.mandateId,
        accession: mandateFindings.accession,
        collectedAt: mandateFindings.collectedAt,
      })
      .from(mandateFindings)
      // Chat-created mandates use the creation turn ID as their mandate ID. Form-created mandates stay in the review queue, outside unrelated model context.
      .where(
        and(
          exists(
            tx
              .select({ id: messages.id })
              .from(messages)
              .where(
                and(
                  eq(messages.id, mandateFindings.mandateId),
                  eq(messages.conversationId, id)
                )
              )
          ),
          eq(mandateFindings.announcedInChat, false),
          eq(mandateFindings.isRead, false)
        )
      )
      .orderBy(
        sql`${mandateFindings.collectedAt} desc nulls last`,
        desc(mandateFindings.filedOn),
        desc(mandateFindings.accession)
      )
      .limit(1)
      .for("update", { skipLocked: true });
    if (!candidate) {
      return null;
    }
    const ref = {
      mandateId: candidate.mandateId,
      accession: candidate.accession,
    };
    const item = await readChatFiling(tx, ref);
    if (!item) {
      return null;
    }
    const turn: ConversationTurn = {
      id: randomUUID(),
      question: "",
      answer: format({
        ...item,
        isRead: false,
        collectedAt: candidate.collectedAt?.toISOString() ?? null,
      }),
      filing: ref,
      announcement: true,
    };
    await tx.insert(messages).values({ id: turn.id, conversationId: id, turn });
    await tx
      .update(mandateFindings)
      .set({ announcedInChat: true })
      .where(
        and(
          eq(mandateFindings.mandateId, ref.mandateId),
          eq(mandateFindings.accession, ref.accession)
        )
      );
    await tx
      .update(conversations)
      .set({ updatedAt: new Date() })
      .where(eq(conversations.id, id));
    return turn;
  });
}
