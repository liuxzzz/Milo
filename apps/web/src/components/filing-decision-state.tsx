"use client";

import type { ReviewContext } from "@milo/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

interface Decisions {
  byFiling: Record<string, ReviewContext>;
  latest: ReviewContext;
  revision: number;
}

const DecisionState = createContext<{
  updates: Record<string, Decisions>;
  record: (mandateId: string, decision: ReviewContext) => void;
} | null>(null);

export function FilingDecisionProvider({ children }: { children: ReactNode }) {
  const [updates, setUpdates] = useState<Record<string, Decisions>>({});
  const record = useCallback((mandateId: string, decision: ReviewContext) => {
    setUpdates((current) => {
      const prior = current[mandateId];
      const previous = prior?.byFiling[decision.accession];
      if (previous && previous.createdAt > decision.createdAt) {
        return current;
      }
      return {
        ...current,
        [mandateId]: {
          latest:
            prior && prior.latest.createdAt > decision.createdAt
              ? prior.latest
              : decision,
          byFiling: { ...prior?.byFiling, [decision.accession]: decision },
          revision: (prior?.revision ?? 0) + 1,
        },
      };
    });
  }, []);
  const state = useMemo(() => ({ updates, record }), [record, updates]);
  return (
    <DecisionState.Provider value={state}>{children}</DecisionState.Provider>
  );
}

export function useFilingDecisions(
  mandateId: string,
  serverContext: ReviewContext | null
) {
  const state = useContext(DecisionState);
  if (!state) {
    throw new Error("Missing filing decision provider");
  }
  const { record, updates } = state;
  const local = updates[mandateId];
  const reviewContext =
    local &&
    (!serverContext || local.latest.createdAt > serverContext.createdAt)
      ? local.latest
      : serverContext;
  const onSaved = useCallback(
    (decision: ReviewContext) => record(mandateId, decision),
    [mandateId, record]
  );
  return { local, reviewContext, onSaved };
}

// Focus an existing editor even when the user collapsed its disclosure.
export function focusDecisionDraft(container: ParentNode) {
  const form = container.querySelector<HTMLFormElement>(
    "form[data-milo-decision-draft]"
  );
  if (!form) {
    return false;
  }
  let details = form.closest("details");
  while (details) {
    details.open = true;
    details = details.parentElement?.closest("details") ?? null;
  }
  form.querySelector<HTMLElement>("select, textarea")?.focus();
  return true;
}
