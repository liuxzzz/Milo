import type { IssuerThesis } from "@milo/contracts";

const shortDate = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function ThesisText({ thesis }: { thesis: IssuerThesis }) {
  return (
    <div className="grid min-w-0 gap-1.5 text-sm leading-6">
      <p className="text-muted-foreground">
        第 {thesis.revision} 版 ·{" "}
        <time dateTime={thesis.createdAt}>
          {shortDate.format(new Date(thesis.createdAt))}
        </time>
      </p>
      <p className="wrap-anywhere whitespace-pre-wrap">{thesis.rationale}</p>
      {thesis.reviewQuestion ? (
        <p className="wrap-anywhere whitespace-pre-wrap">
          <span className="text-muted-foreground">想复查的问题　</span>
          {thesis.reviewQuestion}
        </p>
      ) : null}
    </div>
  );
}

export function FilingThesis({ thesis }: { thesis: IssuerThesis | null }) {
  if (!thesis) {
    return null;
  }
  return (
    <details className="border-border my-3 border-l-2 pl-3" open>
      <summary className="min-h-11 cursor-pointer content-center rounded-sm text-sm font-medium focus-visible:outline-2">
        收录这份披露时，我写下的投资理由
      </summary>
      <ThesisText thesis={thesis} />
    </details>
  );
}
