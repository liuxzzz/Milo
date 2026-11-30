import { createHash } from "node:crypto";
import type { IssuerKey, MandateAction } from "@milo/contracts";
import { and, eq, ne } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { changeMandateStatus } from "./mandate-repository.js";
import { chatMandateReceipts, mandates } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
export type ChatMandateTarget = { id: string } | IssuerKey;
const selection = {
  id: mandates.id,
  question: mandates.question,
  status: mandates.status,
  source: mandates.source,
  issuerId: mandates.issuerId,
};

export function changeChatMandate(
  database: Database,
  requestId: string,
  target: ChatMandateTarget,
  action: MandateAction
) {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        action,
        "id" in target ? target.id : [target.source, target.issuerId],
      ])
    )
    .digest("hex");
  return database.transaction(async (tx) => {
    // Insert before resolving the target. A replay cannot select another mandate
    // after the original was stopped or a later one was created for the issuer.
    const [claimed] = await tx
      .insert(chatMandateReceipts)
      .values({ requestId, commandDigest: digest, outcome: "missing" })
      .onConflictDoNothing()
      .returning({ id: chatMandateReceipts.requestId });
    if (!claimed) {
      const [receipt] = await tx
        .select()
        .from(chatMandateReceipts)
        .where(eq(chatMandateReceipts.requestId, requestId));
      if (receipt?.commandDigest !== digest) {
        return { outcome: "conflict" } as const;
      }
      if (!receipt.mandateId) {
        return { outcome: receipt.outcome };
      }
      const [mandate] = await tx
        .select(selection)
        .from(mandates)
        .where(eq(mandates.id, receipt.mandateId));
      return { outcome: "already_applied", mandate } as const;
    }
    const condition =
      "id" in target
        ? eq(mandates.id, target.id)
        : and(
            eq(mandates.source, target.source),
            eq(mandates.issuerId, target.issuerId),
            ne(mandates.status, "stopped")
          );
    const candidates = await tx
      .select(selection)
      .from(mandates)
      .where(condition)
      .orderBy(mandates.id)
      .limit(6)
      .for("update");
    const [only] = candidates;
    if (!only) {
      return { outcome: "missing" } as const;
    }
    if (candidates.length > 1) {
      await tx
        .update(chatMandateReceipts)
        .set({ outcome: "ambiguous" })
        .where(eq(chatMandateReceipts.requestId, requestId));
      return {
        outcome: "ambiguous",
        candidates: candidates.slice(0, 5),
        more: candidates.length > 5,
      } as const;
    }
    if (only.status === "stopped" && action !== "stop") {
      await tx
        .update(chatMandateReceipts)
        .set({ outcome: "stopped" })
        .where(eq(chatMandateReceipts.requestId, requestId));
      return { outcome: "stopped" } as const;
    }
    const status = await changeMandateStatus(tx, only.id, action);
    await tx
      .update(chatMandateReceipts)
      .set({ outcome: "changed", mandateId: only.id })
      .where(eq(chatMandateReceipts.requestId, requestId));
    return { outcome: "changed", mandate: { ...only, status } } as const;
  });
}
