import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  type ConversationTurn,
  conversationMessageSchema,
} from "@milo/contracts";
import { createWorkspaceApi, type RequestOptions } from "../src/workspace-api";

const createdAt = "2026-12-20T08:00:00.000Z";
const wrongTurn = /与问题不符/u;
const wrongConversation = /核对新对话/u;
const wrongHistory = /核对这段历史消息/u;
const wrongReadState = /已读状态/u;

test("pagination uses the Web before cursor and escapes the issuer key", async () => {
  const requested: string[] = [];
  const id = randomUUID();
  const api = createWorkspaceApi((path) => {
    requested.push(path);
    return Promise.resolve(
      path.startsWith("/api/conversations/")
        ? {
            conversation: { id, title: "本机复盘", updatedAt: createdAt },
            turns: [],
            before: null,
            busyUntil: null,
          }
        : { entries: [], nextCursor: null }
    );
  });
  await api.inbox("unread");
  await api.inbox("all", "u_G8-A");
  await api.theses("sec:0000000001");
  await api.conversation(id, "20");
  assert.deepEqual(requested, [
    "/api/filing-inbox?scope=unread",
    "/api/filing-inbox?scope=all&before=u_G8-A",
    "/api/theses?before=sec%3A0000000001",
    `/api/conversations/${id}?before=20`,
  ]);
});

test("read the newest thesis from a history page only for the requested issuer", async () => {
  const latest = {
    id: randomUUID(),
    source: "smic",
    issuerId: "688981",
    revision: 2,
    createdAt,
    rationale: "收入增长",
    reviewQuestion: "",
  };
  const older = {
    ...latest,
    id: randomUUID(),
    revision: 1,
    rationale: "旧理由",
  };
  const api = createWorkspaceApi(() =>
    Promise.resolve({ entries: [latest, older], nextCursor: null })
  );
  assert.deepEqual(await api.thesis("smic", "688981"), latest);
  await assert.rejects(api.thesis("sec", "0000000001"));
  const empty = createWorkspaceApi(() =>
    Promise.resolve({ entries: [], nextCursor: null })
  );
  await assert.rejects(empty.thesis("smic", "688981"));
});

test("the data panel only requests a summary, including empty imported portfolios", async () => {
  const snapshot = {
    source: "ths",
    authorized: false,
    holdingCount: 0,
    importedAt: createdAt,
  };
  const api = createWorkspaceApi((path) => {
    assert.equal(path, "/api/ledger/status");
    return Promise.resolve(snapshot);
  });
  assert.deepEqual(await api.ledgerStatus(), snapshot);
});

async function verifyRoute(turn: ConversationTurn) {
  const id = randomUUID();
  const after = randomUUID();
  const api = createWorkspaceApi((path, options: RequestOptions) => {
    assert.equal(path, `/api/conversations/${id}/messages`);
    assert.equal(options.method, "POST");
    const body = conversationMessageSchema.parse(
      JSON.parse(JSON.stringify(options.data))
    );
    assert.deepEqual({ ...body, answer: null }, { ...turn, after });
    return Promise.resolve({ turn: { ...turn, answer: "完成" } });
  });
  await api.message(id, turn, after);
}

test("a retry retains the original message id, version and local or provider route", async () => {
  const base = { id: randomUUID(), question: "上一页", answer: null };
  await verifyRoute(base);
  await verifyRoute({ ...base, local: true });
  await verifyRoute({ ...base, local: true, historyMonth: "2026-11" });
  await verifyRoute({ ...base, local: true, allocation: true });
  await verifyRoute({ ...base, holdingsOnly: true });
});

test("a response from another turn or mode cannot acknowledge a local question", async () => {
  const turn: ConversationTurn = {
    id: randomUUID(),
    question: "复盘",
    answer: null,
    local: true,
    historyMonth: "2026-11",
  };
  const id = randomUUID();
  await Promise.all(
    [{ id: randomUUID() }, { historyMonth: "2026-10" }, { answer: null }].map(
      (patch) => {
        const api = createWorkspaceApi(() =>
          Promise.resolve({ turn: { ...turn, answer: "完成", ...patch } })
        );
        return assert.rejects(api.message(id, turn, null), wrongTurn);
      }
    )
  );
});

test("a successful status without the matching conversation or filing receipt is insufficient", async () => {
  const id = randomUUID();
  const conversation = {
    id: randomUUID(),
    title: "对话",
    updatedAt: createdAt,
  };
  const api = createWorkspaceApi((path) =>
    Promise.resolve(
      path === "/api/conversations"
        ? conversation
        : { conversation, turns: [], before: null, busyUntil: null }
    )
  );
  await assert.rejects(api.createConversation(id), wrongConversation);
  await assert.rejects(api.conversation(id), wrongHistory);
  const accession = "0000000123-26-000001";
  const filing = createWorkspaceApi(() =>
    Promise.resolve({ mandateId: id, accession, isRead: false })
  );
  await assert.rejects(filing.readFiling(id, accession, true), wrongReadState);
  await filing.readFiling(id, accession, false);
});
