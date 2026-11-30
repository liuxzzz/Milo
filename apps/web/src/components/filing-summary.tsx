import type { StoredFilingEvidence } from "@milo/contracts";
import { readComparisonBasis, requestedSmicCashMetrics } from "@milo/domain";
import type { ReactNode } from "react";

const pageCitation = /公告[ \t]*第[ \t]*(?<page>[1-9]\d*)[ \t]*页/gu;
const labeledComparison = /(?:同比|环比)：/u;
const cashMeasure = {
  netProfit: "合并本期净利润",
  operatingCashFlow: "经营活动现金流量净额",
} as const;

function linkCitations(text: string, filing: StoredFilingEvidence) {
  if (!("source" in filing) || filing.source !== "smic") {
    return text;
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pageCitation)) {
    const [citation, page] = match;
    parts.push(
      text.slice(cursor, match.index),
      <a
        aria-label={`${citation}，${filing.title}原文（PDF，新标签页）`}
        className="focus-visible:outline-ring rounded-sm whitespace-nowrap underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
        href={`${filing.url}#page=${page}`}
        key={match.index}
        referrerPolicy="no-referrer"
        rel="noreferrer"
        target="_blank"
      >
        {citation}
      </a>
    );
    cursor = match.index + citation.length;
  }
  parts.push(text.slice(cursor));
  return parts;
}

export function FilingQuestion({
  question,
}: {
  question?: string | null | undefined;
}) {
  return (
    <p className="text-muted-foreground my-1 text-sm leading-6 wrap-anywhere whitespace-pre-wrap">
      {question
        ? `收录时的跟踪问题　${question}`
        : "这份披露没有保存收录时的跟踪问题。"}
    </p>
  );
}

export function FilingSummary({
  filing,
  question,
  text,
}: {
  filing: StoredFilingEvidence;
  question: string;
  text: string;
}) {
  const { bases } = readComparisonBasis(question);
  const notes: string[] = [];
  if ("source" in filing && filing.source === "smic") {
    const lines = text.split("\n");
    const missing = requestedSmicCashMetrics(question)
      .map((metric) => cashMeasure[metric])
      .filter(
        (label) =>
          !lines.some(
            (line) =>
              line.startsWith(`${label}（`) || line.startsWith(`${label}：`)
          )
      );
    if (missing.length) {
      notes.push(
        `这份已保存的结果未逐项核对${missing.join("、")}。请打开公告原文查看。`
      );
    }
    if (
      bases.includes("year") &&
      text.includes("，上季（") &&
      !text.includes("同比")
    ) {
      notes.push(
        "这份已保存的结果比较了上季度。核对同比时，请查阅原公告中去年同季度的数值。"
      );
    }
  } else if (
    bases.length &&
    text.includes("与披露中的 ") &&
    !labeledComparison.test(text)
  ) {
    notes.push(
      "这份已保存的结果按当时可取的两期数据计算。请根据原申报和下列日期核对是否符合你指定的比较期间。"
    );
  }
  return (
    <>
      {notes.map((note) => (
        <p
          className="border-border my-2 border-l-2 pl-3 text-sm leading-6 font-medium"
          key={note}
        >
          {note}
        </p>
      ))}
      <p className="text-sm leading-6 wrap-anywhere whitespace-pre-wrap">
        {linkCitations(text, filing)}
      </p>
    </>
  );
}
