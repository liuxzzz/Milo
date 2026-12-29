import type {
  Finding,
  InvestigationPlanner,
  InvestigationStep,
} from "../agents/investigation-planner.js";
import {
  type AccountEntry,
  type AccountFindings,
  checkAccount,
  type InvestigationContext,
  prepareAccount,
} from "./ths-investigation-tools.js";

interface Plan {
  completed: InvestigationStep[];
  context: InvestigationContext;
  entries: AccountEntry[];
  items: AccountFindings[];
}

function findings(item: AccountFindings) {
  const signals: Finding[] = [];
  if (item.page.evidence.includes("trades")) {
    signals.push("transactions");
  }
  if (item.cash?.kind === "monthly") {
    signals.push(item.cash.reconciled ? "flow_verified" : "flow_mismatch");
  }
  if (item.totals?.report) {
    signals.push(
      item.totals.report.reconciled ? "daily_verified" : "daily_mismatch"
    );
  }
  if (item.ties === 1) {
    signals.push("unique_driver");
  }
  if (item.focus && typeof item.focus !== "string") {
    signals.push(
      item.focus.trades.length ? "driver_traded" : "no_driver_trade"
    );
  }
  if (item.curve?.maxDrawdownPct === null) {
    signals.push("no_nav");
  } else if (item.curve) {
    signals.push(item.curve.drawdown ? "drawdown" : "no_drawdown");
  }
  if (
    item.stress &&
    typeof item.stress !== "string" &&
    item.stress.worst.length
  ) {
    signals.push("bad_day");
  }
  return signals;
}

function candidates(plan: Plan) {
  const { items, completed, context } = plan;
  const choices: InvestigationStep[] =
    context.objective === "drawdown"
      ? ["curve", "stress", "cash", "attribution", "focus"]
      : ["cash", "attribution", "focus", "curve", "stress"];
  return choices.filter((step) => {
    if (completed.includes(step)) {
      return false;
    }
    if (step === "stress") {
      return items.some((item) => item.curve?.drawdown);
    }
    if (step === "focus") {
      return items.some((item) => item.ties === 1);
    }
    return items.some((item) => !item.gap);
  });
}

function execute(plan: Plan, step: InvestigationStep) {
  for (const [i, item] of plan.items.entries()) {
    const entry = plan.entries[i];
    if (entry) {
      checkAccount(plan.context, entry.books, item, step);
    }
  }
  plan.completed.push(step);
}

async function guide(
  plan: Plan,
  choose: InvestigationPlanner,
  signal: AbortSignal
): Promise<void> {
  const available = candidates(plan);
  if (plan.completed.length >= 3 || available.length < 2 || signal.aborted) {
    return;
  }
  const evidence = new Set(plan.items.flatMap(findings));
  const { activity, objective } = plan.context;
  if (typeof activity !== "string" && activity.deviations.length) {
    evidence.add("rule_deviation");
  }
  let next: InvestigationStep | undefined;
  try {
    next = await choose(
      {
        objective,
        available: [...available],
        findings: [...evidence],
        completed: [...plan.completed],
      },
      signal
    );
  } catch {
    // Optional local inference may time out, reject a tool call, or fail the
    // cloud-disabled check. Only the remaining deterministic checks run.
    return;
  }
  if (!next || signal.aborted || !available.includes(next)) {
    return;
  }
  execute(plan, next);
  return guide(plan, choose, signal);
}

interface Options {
  choose: InvestigationPlanner | undefined;
  replay: InvestigationStep[] | undefined;
  signal: AbortSignal;
}

export async function investigatePage(
  context: InvestigationContext,
  entries: AccountEntry[],
  options: Options
) {
  const plan: Plan = {
    context,
    entries,
    items: entries.map((e) => prepareAccount(context, e)),
    completed: [],
  };
  const { choose, replay, signal } = options;
  if (replay) {
    for (const step of replay) {
      if (!candidates(plan).includes(step)) {
        break;
      }
      execute(plan, step);
    }
  } else if (choose) {
    await guide(
      plan,
      choose,
      AbortSignal.any([signal, AbortSignal.timeout(12_000)])
    );
  }
  signal.throwIfAborted();
  const guided = plan.completed.length ? [...plan.completed] : undefined;
  // A model can prioritize a branch, but never omit a required cross-check.
  // Each step runs at most once, and each conditional step has a prerequisite.
  for (let [next] = candidates(plan); next; [next] = candidates(plan)) {
    execute(plan, next);
  }
  return { items: plan.items, guided };
}
