/** A lower observation requests attention. It cannot change an owner's judgment. */
export function declineOutcome(
  direction: "up" | "down" | "flat" | undefined
): "unknown" | "triggered" | "clear" {
  if (!direction) {
    return "unknown";
  }
  return direction === "down" ? "triggered" : "clear";
}

interface Reviewable {
  filedOn: string;
  latestDecision: unknown;
  watch?: { outcome: "triggered" | "clear" | "unknown" } | undefined;
}
function priority(filing: Reviewable) {
  if (filing.latestDecision) {
    return 3;
  }
  if (filing.watch?.outcome === "triggered") {
    return 0;
  }
  if (filing.watch?.outcome === "unknown") {
    return 1;
  }
  return 2;
}
export function compareReviews(a: Reviewable, b: Reviewable) {
  return priority(a) - priority(b) || b.filedOn.localeCompare(a.filedOn);
}
export function pendingReviews<
  T extends { status: string; findings: Reviewable[] },
>(mandates: readonly T[]) {
  return mandates
    .flatMap((mandate) =>
      mandate.status === "active"
        ? (mandate.findings as T["findings"][number][])
            .filter((filing) => !filing.latestDecision)
            .map((filing) => ({ mandate, filing }))
        : []
    )
    .sort((a, b) => compareReviews(a.filing, b.filing));
}
