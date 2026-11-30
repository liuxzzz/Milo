import "server-only";
import {
  type filingDecisionTimelineSchema,
  type Mandate,
  type mandateListSchema,
  mandateQuestionHeaders,
  type PatchMandate,
} from "@milo/contracts";
import { ledgerJson } from "./ledger-access";

type MandatePayload =
  | { mandate: Mandate }
  | ReturnType<typeof mandateListSchema.parse>
  | ReturnType<typeof filingDecisionTimelineSchema.parse>;

// Older pages validate each filing as a strict object, including past decisions.
function legacyFiling<
  T extends { questionAtReview?: string | null | undefined },
>({ questionAtReview: _question, ...filing }: T) {
  return filing;
}

function legacyMandate({
  questionRevision: _revision,
  findings,
  ...mandate
}: Mandate) {
  return { ...mandate, findings: findings.map(legacyFiling) };
}

function legacyPayload(payload: MandatePayload) {
  if ("mandate" in payload) {
    return { mandate: legacyMandate(payload.mandate) };
  }
  if ("mandates" in payload) {
    return { ...payload, mandates: payload.mandates.map(legacyMandate) };
  }
  return {
    ...payload,
    entries: payload.entries.map(({ filing, decision }) => ({
      decision,
      filing: legacyFiling(filing),
    })),
  };
}

export function mandateJson(
  request: Request,
  payload: MandatePayload,
  status = 200,
  action?: PatchMandate["action"]
) {
  const header = "X-Milo-Question-History";
  const includeHistory =
    action === "revise-question" ||
    request.headers.get(header) === mandateQuestionHeaders[header];
  const response = ledgerJson(
    includeHistory ? payload : legacyPayload(payload),
    status
  );
  response.headers.set("Vary", header);
  return response;
}
