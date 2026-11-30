import "server-only";
import {
  createFilingDecisionSchema,
  filingEvidenceSchema,
} from "@milo/contracts";
import { listFilingDecisions, recordFilingDecision } from "@milo/db";
import { LedgerHttpError } from "../ledger-access";
import { businessDatabase } from "./database";

const cursorPattern = /^[1-9]\d{0,18}$/u;

function validateId(id: string) {
  if (!createFilingDecisionSchema.shape.requestId.safeParse(id).success) {
    throw new LedgerHttpError(400, "invalid_id", "委托编号无效。");
  }
}

export async function addFilingDecision(
  id: string,
  accession: string,
  body: unknown
) {
  validateId(id);
  const input = createFilingDecisionSchema.safeParse(body);
  if (
    !(
      filingEvidenceSchema.shape.accession.safeParse(accession).success &&
      input.success
    )
  ) {
    throw new LedgerHttpError(
      400,
      "invalid_decision",
      "请选择有效的披露与判断，备注最多 1000 字。"
    );
  }
  const decision = await recordFilingDecision(
    businessDatabase(),
    id,
    accession,
    input.data
  );
  if (!decision) {
    throw new LedgerHttpError(404, "missing_filing", "这项委托没有这份披露。");
  }
  return { decision };
}

export async function loadDecisionTimeline(id: string, before: string | null) {
  validateId(id);
  if (
    before !== null &&
    (!cursorPattern.test(before) || BigInt(before) > 9_223_372_036_854_775_807n)
  ) {
    throw new LedgerHttpError(
      400,
      "invalid_cursor",
      "判断记录的分页位置无效。"
    );
  }
  const result = await listFilingDecisions(
    businessDatabase(),
    id,
    before === null ? null : BigInt(before)
  );
  if (!result) {
    throw new LedgerHttpError(404, "mandate_missing", "找不到这项委托。");
  }
  return result;
}
