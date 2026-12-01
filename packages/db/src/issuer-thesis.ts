import {
  type IssuerKey,
  type IssuerThesis,
  type IssuerThesisDirectory,
  type IssuerThesisHistory,
  issuerKeySchema,
  issuerThesisSchema,
  type SaveIssuerThesis,
  saveIssuerThesisSchema,
} from "@milo/contracts";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { issuerThesisRevisions as revisions } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Key = Pick<IssuerKey, "issuerId" | "source">;
type RevisionRow = typeof revisions.$inferSelect;
const pageSize = 20;

export class IssuerThesisConflictError extends Error {
  readonly code = "thesis_conflict";
}

export function toIssuerThesis(row: RevisionRow): IssuerThesis {
  return issuerThesisSchema.parse({
    ...row,
    createdAt: row.createdAt.toISOString(),
  });
}

function canonicalKey({ source, issuerId }: Key) {
  return issuerKeySchema.parse({ source, issuerId });
}

function hasIssuer(key: Key) {
  return and(
    eq(revisions.source, key.source),
    eq(revisions.issuerId, key.issuerId)
  );
}

// There may be no row to lock before the first thesis. Shared publication locks and
// exclusive edit locks use the same per-issuer key until their transaction commits.
function lockIssuer(tx: Transaction, key: Key, forPublication: boolean) {
  const identity = `${key.source}/${key.issuerId}`;
  const lock = forPublication
    ? sql`pg_advisory_xact_lock_shared`
    : sql`pg_advisory_xact_lock`;
  return tx.execute(sql`select ${lock}(41322, hashtext(${identity}))`);
}

export async function readIssuerThesis(
  database: Pick<Database, "query">,
  input: Key
) {
  const row = await database.query.issuerThesisRevisions.findFirst({
    where: hasIssuer(canonicalKey(input)),
    orderBy: desc(revisions.revision),
  });
  return row ? toIssuerThesis(row) : null;
}

export async function readIssuerThesisIdForPublication(
  tx: Transaction,
  input: Key
) {
  const key = canonicalKey(input);
  await lockIssuer(tx, key, true);
  const latest = await tx.query.issuerThesisRevisions.findFirst({
    columns: { id: true },
    where: hasIssuer(key),
    orderBy: desc(revisions.revision),
  });
  return latest?.id ?? null;
}

function replay(
  row: RevisionRow | undefined,
  key: Key,
  input: SaveIssuerThesis
) {
  if (
    !row ||
    row.source !== key.source ||
    row.issuerId !== key.issuerId ||
    row.revision !== input.expectedRevision + 1 ||
    row.rationale !== input.rationale ||
    row.reviewQuestion !== input.reviewQuestion
  ) {
    throw new IssuerThesisConflictError(
      "这次提交已用于其他内容，请重新确认投资理由。"
    );
  }
  return toIssuerThesis(row);
}

export function saveIssuerThesis(
  database: Pick<Database, "transaction">,
  issuer: Key,
  input: SaveIssuerThesis
) {
  const key = canonicalKey(issuer);
  const draft = saveIssuerThesisSchema.parse(input);
  return database.transaction(async (tx) => {
    await lockIssuer(tx, key, false);
    const readRequest = () =>
      tx.query.issuerThesisRevisions.findFirst({
        where: eq(revisions.id, draft.requestId),
      });
    const prior = await readRequest();
    if (prior) {
      return replay(prior, key, draft);
    }
    const current = await readIssuerThesis(tx, key);
    if (draft.expectedRevision !== (current?.revision ?? 0)) {
      throw new IssuerThesisConflictError(
        "投资理由已有新版本，请查看后再确认。"
      );
    }
    const [saved] = await tx
      .insert(revisions)
      .values({
        ...key,
        id: draft.requestId,
        revision: draft.expectedRevision + 1,
        rationale: draft.rationale,
        reviewQuestion: draft.reviewQuestion,
      })
      .onConflictDoNothing()
      .returning();
    // A different issuer can claim the same request ID while holding its own lock.
    return saved
      ? toIssuerThesis(saved)
      : replay(await readRequest(), key, draft);
  });
}

export async function listIssuerThesisHistory(
  database: Pick<Database, "query">,
  issuer: Key,
  before: number | null = null
): Promise<IssuerThesisHistory> {
  if (
    before !== null &&
    !(Number.isInteger(before) && before > 0 && before <= 2_147_483_647)
  ) {
    throw new RangeError("投资理由历史的分页位置无效。");
  }
  const rows = await database.query.issuerThesisRevisions.findMany({
    where: and(
      hasIssuer(canonicalKey(issuer)),
      before === null ? undefined : lt(revisions.revision, before)
    ),
    orderBy: desc(revisions.revision),
    limit: pageSize + 1,
  });
  const entries = rows.slice(0, pageSize).map(toIssuerThesis);
  return {
    entries,
    nextCursor:
      rows.length > pageSize ? (entries.at(-1)?.revision ?? null) : null,
  };
}

export async function listThesisIssuers(
  database: Pick<Database, "selectDistinctOn">,
  after: IssuerKey | null = null
): Promise<IssuerThesisDirectory> {
  const key = after && canonicalKey(after);
  const rows = await database
    .selectDistinctOn([revisions.source, revisions.issuerId], {
      source: revisions.source,
      issuerId: revisions.issuerId,
      revision: revisions.revision,
      createdAt: revisions.createdAt,
    })
    .from(revisions)
    .where(
      key
        ? sql`(${revisions.source}, ${revisions.issuerId}) > (${key.source}, ${key.issuerId})`
        : undefined
    )
    .orderBy(revisions.source, revisions.issuerId, desc(revisions.revision))
    .limit(pageSize + 1);
  const entries = rows.slice(0, pageSize).map((row) => ({
    ...canonicalKey(row),
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
  }));
  const last = entries.at(-1);
  return {
    entries,
    nextCursor:
      rows.length > pageSize && last ? `${last.source}:${last.issuerId}` : null,
  };
}
