import { createHash, randomUUID } from "node:crypto";
import {
  type InvestmentProfileSnapshot,
  type SaveInvestmentProfile,
  saveInvestmentProfileSchema,
} from "@milo/contracts";
import { and, eq } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { chatProfileReceipts, investmentProfiles } from "./schema.js";

type Database = ReturnType<typeof createDatabase>["db"];
const ownerId = "local";
const response = {
  profile: investmentProfiles.profile,
  revision: investmentProfiles.revision,
};

export async function readInvestmentProfile(
  database: Pick<Database, "select">
): Promise<InvestmentProfileSnapshot> {
  const [row] = await database
    .select(response)
    .from(investmentProfiles)
    .where(eq(investmentProfiles.ownerId, ownerId));
  return row ?? { profile: null, revision: null };
}

export async function saveInvestmentProfile(
  database: Pick<Database, "insert" | "update">,
  input: SaveInvestmentProfile
) {
  const { profile, expectedRevision } =
    saveInvestmentProfileSchema.parse(input);
  const revision = randomUUID();
  // Retain an empty revision after clearing so an old screen cannot restore a
  // removed preference. No previous profile text is kept in the business row.
  const [saved] = expectedRevision
    ? await database
        .update(investmentProfiles)
        .set({ profile, revision })
        .where(
          and(
            eq(investmentProfiles.ownerId, ownerId),
            eq(investmentProfiles.revision, expectedRevision)
          )
        )
        .returning(response)
    : await database
        .insert(investmentProfiles)
        .values({ profile, revision, ownerId })
        .onConflictDoNothing()
        .returning(response);
  return saved ?? null;
}

/** Record the single owner's explicit edit and its retry key in one transaction. */
export function saveChatProfileField(
  database: Pick<Database, "transaction">,
  requestId: string,
  field: "horizon" | "criteria",
  value: string,
  mode: "append" | "replace"
) {
  const editDigest = createHash("sha256")
    .update(JSON.stringify([field, value, mode]))
    .digest("hex");
  return database.transaction(async (tx) => {
    const [fresh] = await tx
      .insert(chatProfileReceipts)
      .values({ requestId, editDigest })
      .onConflictDoNothing()
      .returning({ requestId: chatProfileReceipts.requestId });
    if (!fresh) {
      const [previous] = await tx
        .select({ editDigest: chatProfileReceipts.editDigest })
        .from(chatProfileReceipts)
        .where(eq(chatProfileReceipts.requestId, requestId));
      return previous?.editDigest === editDigest
        ? "already_applied"
        : "conflict";
    }
    const current = await readInvestmentProfile(tx);
    const previous = current.profile?.[field];
    let updated = value;
    if (mode === "append" && previous) {
      updated = previous.split("\n").includes(value)
        ? previous
        : [previous, value].join("\n");
    }
    const saved = await saveInvestmentProfile(tx, {
      expectedRevision: current.revision,
      profile: {
        horizon: "",
        criteria: "",
        ...current.profile,
        [field]: updated,
      },
    });
    // Roll back the receipt too so an unapplied save never appears successful.
    if (!saved) {
      throw new Error("Investment preferences changed concurrently");
    }
    return "saved";
  });
}
