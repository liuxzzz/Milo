import { z } from "zod";

// Only fixed reason codes can leave an unsuccessful read of the remote ledger.
export const ledgerImportReasonSchema = z.enum([
  "account_mismatch",
  "position_mismatch",
  "period_mismatch",
  "currency_mismatch",
  "incomplete",
  "pagination",
  "invalid_data",
  "rate_limited",
  "timeout",
  "unavailable",
]);
export type LedgerImportReason = z.infer<typeof ledgerImportReasonSchema>;
export const ledgerSyncFailureSchema = z.object({
  error: z.discriminatedUnion("code", [
    z.object({
      code: z.literal("ledger_import_failed"),
      reason: ledgerImportReasonSchema,
    }),
    z.object({ code: z.literal("ledger_auth_unavailable") }),
  ]),
});
