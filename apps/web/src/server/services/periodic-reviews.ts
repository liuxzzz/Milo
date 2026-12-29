import "server-only";
import {
  changeWatchSchema,
  periodicInboxSchema,
  periodicUnreadSchema,
  readHoldingAlertSchema,
  readPeriodicEditionSchema,
  savePeriodicPlanSchema,
} from "@milo/contracts";
import { holdingWatchRepository, periodicRepository } from "@milo/db";
import { latestReviewDue } from "@milo/domain";
import { readBoundedJson } from "../agent-client/chat";
import { LedgerHttpError, ledgerJson } from "../ledger-access";
import { businessDatabase } from "./database";

function invalid() {
  return new LedgerHttpError(
    400,
    "invalid_periodic_request",
    "请核对定期复盘设置或报告编号。"
  );
}
function conflict() {
  return new LedgerHttpError(
    409,
    "periodic_changed",
    "定期复盘设置或报告已更新，请重新载入后核对。"
  );
}

export async function loadPeriodicInbox(request: Request) {
  const params = new URL(request.url).searchParams;
  const before = params.get("before");
  if (
    params.size &&
    (params.size !== 1 ||
      !readPeriodicEditionSchema.shape.id.safeParse(before).success)
  ) {
    throw invalid();
  }
  const repo = periodicRepository(businessDatabase());
  return periodicInboxSchema.parse(await repo.inbox(before ?? undefined));
}
export async function loadPeriodicUnread() {
  const unread = await periodicRepository(businessDatabase()).unread();
  return periodicUnreadSchema.parse({ unread });
}
export async function changePeriodicPlan(request: Request) {
  const input = savePeriodicPlanSchema.safeParse(
    await readBoundedJson(request, 1024)
  );
  if (!input.success) {
    throw invalid();
  }
  const dueAt = latestReviewDue(input.data.cadence, new Date());
  const plan = await periodicRepository(businessDatabase()).save(
    input.data,
    dueAt
  );
  if (!plan) {
    throw conflict();
  }
  return plan;
}
export async function readPeriodicEdition(request: Request) {
  const input = readPeriodicEditionSchema.safeParse(
    await readBoundedJson(request, 1024)
  );
  if (!input.success) {
    throw invalid();
  }
  const edition = await periodicRepository(businessDatabase()).read(
    input.data,
    new Date()
  );
  if (!edition) {
    throw conflict();
  }
  return edition;
}

export function periodicErrorResponse(error: unknown) {
  if (error instanceof LedgerHttpError) {
    return ledgerJson(
      { error: { code: error.code, message: error.message } },
      error.status
    );
  }
  return ledgerJson(
    {
      error: {
        code: "storage_unavailable",
        message: "无法访问定期复盘，请检查本机数据库和迁移。",
      },
    },
    503
  );
}

export function loadHoldingInbox(request: Request) {
  const params = new URL(request.url).searchParams;
  const before = params.get("before");
  if (
    params.size &&
    (params.size !== 1 ||
      !readHoldingAlertSchema.shape.id.safeParse(before).success)
  ) {
    throw invalid();
  }
  return holdingWatchRepository(businessDatabase()).inbox(before ?? undefined);
}
export async function changeHoldingWatch(request: Request) {
  const input = changeWatchSchema.safeParse(
    await readBoundedJson(request, 1024)
  );
  if (!input.success) {
    throw invalid();
  }
  const saved = await holdingWatchRepository(businessDatabase()).save(
    input.data
  );
  if (!saved) {
    throw conflict();
  }
  return saved;
}
export async function readHoldingAlert(request: Request) {
  const input = readHoldingAlertSchema.safeParse(
    await readBoundedJson(request, 1024)
  );
  if (!input.success) {
    throw invalid();
  }
  const item = await holdingWatchRepository(businessDatabase()).read(
    input.data.id,
    new Date()
  );
  if (!item) {
    throw conflict();
  }
  return item;
}
