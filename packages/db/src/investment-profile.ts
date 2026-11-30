import { randomUUID } from "node:crypto";
import {
  type InvestmentProfileSnapshot,
  type SaveInvestmentProfile,
  saveInvestmentProfileSchema,
} from "@milo/contracts";
import { and, eq } from "drizzle-orm";
import type { createDatabase } from "./index.js";
import { investmentProfiles } from "./schema.js";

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
  database: Database,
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
